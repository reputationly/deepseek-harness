#!/usr/bin/env python3
"""Build a polished Word report from structured JSON with python-docx.

The helper owns cover, table of contents field, heading hierarchy, body
paragraphs, lists, tables, callouts, images, headers, footers and page
numbers. It validates its input and reopens the generated document before
reporting success. Existing output files are kept unless --overwrite is given.
"""

from __future__ import annotations

import argparse
import copy
import json
import os
import re
import sys
import tempfile
import unicodedata
from pathlib import Path
from typing import Any, Iterable, Sequence

try:
    from docx import Document
    from docx.enum.section import WD_SECTION
    from docx.enum.style import WD_STYLE_TYPE
    from docx.enum.table import WD_ALIGN_VERTICAL, WD_TABLE_ALIGNMENT
    from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_TAB_ALIGNMENT
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    from docx.shared import Cm, Pt, RGBColor
except ImportError as exc:  # pragma: no cover - exercised by a missing install
    raise SystemExit(
        "build_report.py requires python-docx. Use the Python interpreter returned by "
        "load_workspace_dependencies (its bundled libraries include python-docx), or ask "
        "the user before installing python-docx into another environment."
    ) from exc

PROGRAM = "build_report.py"

DEFAULT_THEME: dict[str, Any] = {
    "body_font_latin": "Calibri",
    "body_font_east_asia": "宋体",
    "heading_font_latin": "Arial",
    "heading_font_east_asia": "微软雅黑",
    "mono_font": "Consolas",
    "body_size_pt": 11.0,
    "line_spacing": 1.5,
    "heading_sizes_pt": [16.0, 13.5, 12.0, 11.0],
    "cover_title_size_pt": 28.0,
    "cover_subtitle_size_pt": 15.0,
    "ink": "1F2937",
    "heading": "17365D",
    "accent": "2F5D8A",
    "muted": "6B7280",
    "border": "CBD5E1",
    "surface": "F2F6FA",
    "table_header_fill": "1F4E79",
    "table_header_text": "FFFFFF",
    "table_alt_fill": "F5F8FC",
    "callout_info_fill": "F2F6FA",
    "callout_info_accent": "2F5D8A",
    "callout_warning_fill": "FEF3C7",
    "callout_warning_accent": "B45309",
    "callout_success_fill": "ECFDF5",
    "callout_success_accent": "047857",
    "callout_danger_fill": "FEF2F2",
    "callout_danger_accent": "B91C1C",
    "margins_cm": {"top": 2.5, "bottom": 2.3, "left": 2.6, "right": 2.6},
}

NUMERIC_THEME_KEYS = {
    "body_size_pt",
    "line_spacing",
    "cover_title_size_pt",
    "cover_subtitle_size_pt",
}
COLOR_THEME_KEYS = {
    key for key in DEFAULT_THEME
    if key not in NUMERIC_THEME_KEYS and key not in {"margins_cm", "heading_sizes_pt",
                                                       "body_font_latin", "body_font_east_asia",
                                                       "heading_font_latin", "heading_font_east_asia",
                                                       "mono_font"}
}
FONT_THEME_KEYS = {
    "body_font_latin",
    "body_font_east_asia",
    "heading_font_latin",
    "heading_font_east_asia",
    "mono_font",
}

DEFAULT_OPTIONS: dict[str, Any] = {
    "cover": True,
    "toc": True,
    "toc_level": 3,
    "toc_page_break": True,
    "header": True,
    "header_left": None,
    "header_right": None,
    "footer": True,
    "footer_left": None,
    "page_numbers": True,
    "heading1_page_break": False,
}

META_KEYS = [
    "title",
    "subtitle",
    "author",
    "department",
    "date",
    "organization",
    "classification",
    "version",
    "keywords",
    "subject",
    "language",
]

BLOCK_TYPES = {
    "heading",
    "paragraph",
    "bullets",
    "numbered",
    "table",
    "callout",
    "image",
    "divider",
    "page_break",
}

ALIGNMENTS = {
    "left": WD_ALIGN_PARAGRAPH.LEFT,
    "center": WD_ALIGN_PARAGRAPH.CENTER,
    "right": WD_ALIGN_PARAGRAPH.RIGHT,
    "justify": WD_ALIGN_PARAGRAPH.JUSTIFY,
}

CALLOUT_TONES = {
    "info": ("callout_info_fill", "callout_info_accent"),
    "warning": ("callout_warning_fill", "callout_warning_accent"),
    "success": ("callout_success_fill", "callout_success_accent"),
    "danger": ("callout_danger_fill", "callout_danger_accent"),
}

INLINE_PATTERN = re.compile(r"(\*\*.+?\*\*|`[^`]+?`)", re.DOTALL)

PPR_ORDER = [
    "pStyle", "keepNext", "keepLines", "pageBreakBefore", "framePr", "widowControl", "numPr",
    "suppressLineNumbers", "pBdr", "shd", "tabs", "suppressAutoHyphens", "kinsoku", "wordWrap",
    "overflowPunct", "topLinePunct", "autoSpaceDE", "autoSpaceDN", "bidi", "adjustRightInd",
    "snapToGrid", "spacing", "ind", "contextualSpacing", "mirrorIndents", "suppressOverlap", "jc",
    "textDirection", "textAlignment", "textboxTightWrap", "outlineLvl", "divId", "cnfStyle", "rPr",
    "sectPr", "pPrChange",
]

TBLPR_ORDER = [
    "tblStyle", "tblpPr", "tblOverlap", "bidiVisual", "tblStyleRowBandSize", "tblStyleColBandSize",
    "tblW", "jc", "tblCellSpacing", "tblInd", "tblBorders", "shd", "tblLayout", "tblCellMar",
    "tblLook", "tblCaption", "tblDescription", "tblPrChange",
]

TCPR_ORDER = [
    "cnfStyle", "tcW", "gridSpan", "hMerge", "vMerge", "tcBorders", "shd", "noWrap", "tcMar",
    "textDirection", "tcFitText", "vAlign", "hideMark", "headers", "cellIns", "cellDel",
    "cellMerge", "tcPrChange",
]


class ReportBuildError(Exception):
    """Actionable input, environment, or output error reported by the CLI."""


def _error(message: str) -> ReportBuildError:
    return ReportBuildError(message)


def _ensure_keys(mapping: Any, allowed: Iterable[str], label: str) -> dict[str, Any]:
    if not isinstance(mapping, dict):
        raise _error(f"{label} must be an object")
    unknown = sorted(set(mapping) - set(allowed))
    if unknown:
        raise _error(f"{label} has unknown key(s): {', '.join(unknown)}")
    return mapping


def _required_text(value: Any, label: str) -> str:
    if not isinstance(value, str) or value.strip() == "":
        raise _error(f"{label} must be a non-empty string")
    return value.strip()


def _optional_text(value: Any, label: str) -> str:
    if value is None:
        return ""
    if not isinstance(value, str):
        raise _error(f"{label} must be a string")
    return value


def _positive_number(value: Any, label: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value <= 0:
        raise _error(f"{label} must be a positive number")
    return float(value)


def _boolean(value: Any, label: str) -> bool:
    if not isinstance(value, bool):
        raise _error(f"{label} must be true or false")
    return value


def _hex_color(value: Any, label: str) -> str:
    if not isinstance(value, str):
        raise _error(f"{label} must be a 6-digit hex color")
    text = value.strip().lstrip("#").upper()
    if not re.fullmatch(r"[0-9A-F]{6}", text):
        raise _error(f"{label} must be a 6-digit hex color such as 1F4E79")
    return text


def _resolve_theme(raw: Any) -> dict[str, Any]:
    if raw is None:
        raw = {}
    raw = _ensure_keys(raw, DEFAULT_THEME.keys(), "theme")
    theme = copy.deepcopy(DEFAULT_THEME)
    for key, value in raw.items():
        label = f"theme.{key}"
        if key in FONT_THEME_KEYS:
            if not isinstance(value, str) or value.strip() == "":
                raise _error(f"{label} must be a non-empty font name")
            theme[key] = value.strip()
        elif key in NUMERIC_THEME_KEYS:
            theme[key] = _positive_number(value, label)
        elif key in COLOR_THEME_KEYS:
            theme[key] = _hex_color(value, label)
        elif key == "heading_sizes_pt":
            if not isinstance(value, list) or len(value) != 4:
                raise _error("theme.heading_sizes_pt must be a list of four positive numbers")
            theme[key] = [_positive_number(item, f"theme.heading_sizes_pt[{index}]")
                          for index, item in enumerate(value)]
        elif key == "margins_cm":
            entry = _ensure_keys(value, DEFAULT_THEME["margins_cm"].keys(), "theme.margins_cm")
            merged = dict(theme["margins_cm"])
            for side, size in entry.items():
                merged[side] = _positive_number(size, f"theme.margins_cm.{side}")
            theme[key] = merged
    return theme


def _resolve_meta(raw: Any) -> dict[str, str]:
    if raw is None:
        raise _error("meta is required")
    raw = _ensure_keys(raw, META_KEYS, "meta")
    meta = {key: _optional_text(raw.get(key), f"meta.{key}") for key in META_KEYS}
    if meta["title"].strip() == "":
        raise _error("meta.title is required")
    meta["title"] = meta["title"].strip()
    if meta["language"].strip() == "":
        meta["language"] = "zh-CN"
    return meta


def _resolve_options(raw: Any) -> dict[str, Any]:
    if raw is None:
        raw = {}
    raw = _ensure_keys(raw, DEFAULT_OPTIONS.keys(), "options")
    options = dict(DEFAULT_OPTIONS)
    for key, value in raw.items():
        if key == "toc_level":
            if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= 4:
                raise _error("options.toc_level must be an integer from 1 to 4")
            options[key] = value
        elif key in {"header_left", "header_right", "footer_left"}:
            options[key] = None if value is None else _optional_text(value, f"options.{key}")
        else:
            options[key] = _boolean(value, f"options.{key}")
    return options


def _validate_items(items: Any, label: str) -> list[dict[str, Any]]:
    if not isinstance(items, list) or len(items) == 0:
        raise _error(f"{label} must be a non-empty list")
    normalized: list[dict[str, Any]] = []
    for index, item in enumerate(items):
        if isinstance(item, str):
            normalized.append({"text": _required_text(item, f"{label}[{index}]"), "level": 0})
            continue
        entry = _ensure_keys(item, ["text", "level"], f"{label}[{index}]")
        text = _required_text(entry.get("text"), f"{label}[{index}].text")
        level = entry.get("level", 0)
        if isinstance(level, bool) or not isinstance(level, int) or level not in (0, 1):
            raise _error(f"{label}[{index}].level must be 0 or 1")
        normalized.append({"text": text, "level": level})
    return normalized


def _validate_blocks(raw: Any, base_dir: Path) -> list[dict[str, Any]]:
    if not isinstance(raw, list) or len(raw) == 0:
        raise _error("blocks must be a non-empty list")
    blocks: list[dict[str, Any]] = []
    for index, block in enumerate(raw):
        label = f"blocks[{index}]"
        if not isinstance(block, dict):
            raise _error(f"{label} must be an object")
        kind = block.get("type")
        if not isinstance(kind, str) or kind not in BLOCK_TYPES:
            raise _error(f"{label}.type must be one of: {', '.join(sorted(BLOCK_TYPES))}")
        if kind == "heading":
            _ensure_keys(block, ["type", "text", "level"], label)
            text = _required_text(block.get("text"), f"{label}.text")
            level = block.get("level")
            if isinstance(level, bool) or not isinstance(level, int) or not 1 <= level <= 4:
                raise _error(f"{label}.level must be an integer from 1 to 4")
            blocks.append({"type": kind, "text": text, "level": level})
        elif kind == "paragraph":
            _ensure_keys(block, ["type", "text", "lead", "align", "indent", "keep_with_next"], label)
            text = _required_text(block.get("text"), f"{label}.text")
            align = block.get("align", "left")
            if align not in ALIGNMENTS:
                raise _error(f"{label}.align must be one of: {', '.join(sorted(ALIGNMENTS))}")
            lead = _boolean(block.get("lead", False), f"{label}.lead")
            indent = _boolean(block.get("indent", True), f"{label}.indent")
            keep = _boolean(block.get("keep_with_next", False), f"{label}.keep_with_next")
            blocks.append({"type": kind, "text": text, "align": align, "lead": lead,
                           "indent": indent, "keep_with_next": keep})
        elif kind in {"bullets", "numbered"}:
            _ensure_keys(block, ["type", "items"], label)
            blocks.append({"type": kind, "items": _validate_items(block.get("items"), f"{label}.items")})
        elif kind == "table":
            _ensure_keys(block, ["type", "headers", "rows", "caption", "source", "widths", "align"], label)
            headers = block.get("headers")
            if not isinstance(headers, list) or len(headers) == 0:
                raise _error(f"{label}.headers must be a non-empty list")
            headers = [_required_text(cell, f"{label}.headers[{i}]") for i, cell in enumerate(headers)]
            rows = block.get("rows")
            if not isinstance(rows, list) or len(rows) == 0:
                raise _error(f"{label}.rows must be a non-empty list")
            normalized_rows: list[list[str]] = []
            for row_index, row in enumerate(rows):
                if not isinstance(row, list) or len(row) != len(headers):
                    raise _error(f"{label}.rows[{row_index}] must have {len(headers)} cells")
                normalized_rows.append([_cell_text(cell, f"{label}.rows[{row_index}]") for cell in row])
            caption = _optional_text(block.get("caption"), f"{label}.caption").strip()
            source = _optional_text(block.get("source"), f"{label}.source").strip()
            widths = block.get("widths")
            if widths is not None:
                if not isinstance(widths, list) or len(widths) != len(headers):
                    raise _error(f"{label}.widths must list {len(headers)} positive weights")
                widths = [_positive_number(item, f"{label}.widths[{i}]") for i, item in enumerate(widths)]
            align = block.get("align")
            if align is None:
                align_list = ["left"] * len(headers)
            elif isinstance(align, str):
                if align not in {"left", "center", "right"}:
                    raise _error(f"{label}.align must be left, center, or right")
                align_list = [align] * len(headers)
            elif isinstance(align, list) and len(align) == len(headers) and all(
                    item in {"left", "center", "right"} for item in align):
                align_list = list(align)
            else:
                raise _error(f"{label}.align must be a column alignment or {len(headers)} alignments")
            blocks.append({"type": kind, "headers": headers, "rows": normalized_rows, "caption": caption,
                           "source": source, "widths": widths, "align": align_list})
        elif kind == "callout":
            _ensure_keys(block, ["type", "tone", "title", "text"], label)
            tone = block.get("tone", "info")
            if tone not in CALLOUT_TONES:
                raise _error(f"{label}.tone must be one of: {', '.join(sorted(CALLOUT_TONES))}")
            title = _optional_text(block.get("title"), f"{label}.title").strip()
            text = _optional_text(block.get("text"), f"{label}.text").strip()
            if title == "" and text == "":
                raise _error(f"{label} requires title or text")
            blocks.append({"type": kind, "tone": tone, "title": title, "text": text})
        elif kind == "image":
            _ensure_keys(block, ["type", "path", "caption", "width_cm"], label)
            raw_path = _required_text(block.get("path"), f"{label}.path")
            image_path = Path(raw_path).expanduser()
            if not image_path.is_absolute():
                image_path = base_dir / image_path
            image_path = image_path.resolve()
            if not image_path.is_file():
                raise _error(f"{label}.path does not name an existing file: {image_path}")
            if image_path.suffix.lower() not in {".png", ".jpg", ".jpeg", ".gif", ".bmp", ".tif", ".tiff"}:
                raise _error(f"{label}.path must be a PNG, JPEG, GIF, BMP, or TIFF image; convert SVG first")
            caption = _optional_text(block.get("caption"), f"{label}.caption").strip()
            width = block.get("width_cm")
            width_value = None if width is None else _positive_number(width, f"{label}.width_cm")
            blocks.append({"type": kind, "path": image_path, "caption": caption, "width_cm": width_value})
        else:
            _ensure_keys(block, ["type"], label)
            blocks.append({"type": kind})
    return blocks


def _cell_text(value: Any, label: str) -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return "是" if value else "否"
    if isinstance(value, (str, int, float)):
        return str(value)
    raise _error(f"{label} cells must be strings, numbers, booleans, or null")


def _set_rfonts(r_pr: Any, latin: str, east_asia: str) -> None:
    r_fonts = r_pr.get_or_add_rFonts()
    for attribute in ("w:asciiTheme", "w:hAnsiTheme", "w:eastAsiaTheme", "w:cstheme"):
        r_fonts.attrib.pop(qn(attribute), None)
    r_fonts.set(qn("w:ascii"), latin)
    r_fonts.set(qn("w:hAnsi"), latin)
    r_fonts.set(qn("w:eastAsia"), east_asia)
    r_fonts.set(qn("w:cs"), latin)


def _set_style_fonts(style: Any, latin: str, east_asia: str) -> None:
    _set_rfonts(style.element.get_or_add_rPr(), latin, east_asia)


def _remove_theme_color(style: Any) -> None:
    r_pr = style.element.get_or_add_rPr()
    color = r_pr.find(qn("w:color"))
    if color is not None:
        for attribute in ("w:themeColor", "w:themeShade", "w:themeTint"):
            color.attrib.pop(qn(attribute), None)


def _reorder_children(parent: Any, order: Sequence[str]) -> None:
    ranks = {qn(f"w:{name}"): index for index, name in enumerate(order)}
    children = sorted(list(parent), key=lambda child: ranks.get(child.tag, len(order)))
    for child in children:
        parent.remove(child)
    for child in children:
        parent.append(child)


def _style(doc: Any, name: str, base: str = "Normal") -> Any:
    try:
        return doc.styles[name]
    except KeyError:
        style = doc.styles.add_style(name, WD_STYLE_TYPE.PARAGRAPH)
        style.base_style = doc.styles[base]
        return style


def _configure_style(doc: Any, name: str, theme: dict[str, Any], *, size: float,
                     color: str, bold: bool = False, heading_font: bool = False,
                     align: Any = None, line_spacing: Any = None,
                     before: float = 0, after: float = 0, keep_with_next: bool = False) -> Any:
    style = _style(doc, name)
    latin = theme["heading_font_latin"] if heading_font else theme["body_font_latin"]
    east_asia = theme["heading_font_east_asia"] if heading_font else theme["body_font_east_asia"]
    _set_style_fonts(style, latin, east_asia)
    style.font.size = Pt(size)
    style.font.bold = bold
    style.font.italic = False
    style.font.color.rgb = RGBColor.from_string(color)
    _remove_theme_color(style)
    paragraph_format = style.paragraph_format
    paragraph_format.space_before = Pt(before)
    paragraph_format.space_after = Pt(after)
    paragraph_format.line_spacing = theme["line_spacing"] if line_spacing is None else line_spacing
    paragraph_format.first_line_indent = Pt(0)
    paragraph_format.left_indent = Pt(0)
    paragraph_format.right_indent = Pt(0)
    paragraph_format.keep_with_next = keep_with_next
    if align is not None:
        paragraph_format.alignment = align
    return style


def _configure_styles(doc: Any, theme: dict[str, Any]) -> None:
    normal = _style(doc, "Normal")
    _set_style_fonts(normal, theme["body_font_latin"], theme["body_font_east_asia"])
    normal.font.size = Pt(theme["body_size_pt"])
    normal.font.color.rgb = RGBColor.from_string(theme["ink"])
    normal.paragraph_format.space_before = Pt(0)
    normal.paragraph_format.space_after = Pt(4)
    normal.paragraph_format.line_spacing = theme["line_spacing"]

    heading_spacing = [(18, 8), (14, 6), (10, 4), (8, 2)]
    for index, name in enumerate(("Heading 1", "Heading 2", "Heading 3", "Heading 4")):
        before, after = heading_spacing[index]
        _configure_style(doc, name, theme, size=theme["heading_sizes_pt"][index],
                         color=theme["heading"] if index < 2 else theme["ink"],
                         bold=True, heading_font=True, line_spacing=1.2,
                         before=before, after=after, keep_with_next=True)

    for name in ("List Bullet", "List Number", "List Bullet 2", "List Number 2",
                 "List Bullet 3", "List Number 3"):
        try:
            style = doc.styles[name]
        except KeyError:
            continue
        _set_style_fonts(style, theme["body_font_latin"], theme["body_font_east_asia"])
        style.font.size = Pt(theme["body_size_pt"])
        style.font.color.rgb = RGBColor.from_string(theme["ink"])
        style.paragraph_format.space_before = Pt(0)
        style.paragraph_format.space_after = Pt(2)
        style.paragraph_format.line_spacing = theme["line_spacing"]
        style.paragraph_format.first_line_indent = Pt(0)

    small = max(theme["body_size_pt"] - 2.0, 8.0)
    tiny = max(theme["body_size_pt"] - 2.5, 7.5)
    _configure_style(doc, "Report Lead", theme, size=theme["body_size_pt"] + 0.5,
                     color=theme["ink"], after=8)
    _configure_style(doc, "Report Table Text", theme, size=max(theme["body_size_pt"] - 1.0, 8.5),
                     color=theme["ink"], line_spacing=1.2)
    _configure_style(doc, "Report Caption", theme, size=small, color=theme["muted"],
                     align=WD_ALIGN_PARAGRAPH.CENTER, line_spacing=1.2, before=3, after=6)
    _configure_style(doc, "Report Source", theme, size=tiny, color=theme["muted"],
                     line_spacing=1.2, before=2, after=10)
    _configure_style(doc, "Report Callout Title", theme, size=theme["body_size_pt"],
                     color=theme["heading"], bold=True, line_spacing=1.25, after=2)
    _configure_style(doc, "Report Callout Text", theme, size=theme["body_size_pt"],
                     color=theme["ink"], line_spacing=1.35)
    _configure_style(doc, "Report TOC Heading", theme, size=theme["heading_sizes_pt"][0] + 2,
                     color=theme["heading"], bold=True, heading_font=True,
                     align=WD_ALIGN_PARAGRAPH.CENTER, line_spacing=1.2, after=16,
                     keep_with_next=True)
    _configure_style(doc, "Report Header", theme, size=small, color=theme["muted"],
                     line_spacing=1.0)
    _configure_style(doc, "Report Footer", theme, size=tiny, color=theme["muted"],
                     line_spacing=1.0)
    _configure_style(doc, "Report Cover Org", theme, size=theme["body_size_pt"] - 0.5,
                     color=theme["muted"], line_spacing=1.2)
    _configure_style(doc, "Report Cover Title", theme, size=theme["cover_title_size_pt"],
                     color=theme["heading"], bold=True, heading_font=True,
                     line_spacing=1.15, after=10)
    _configure_style(doc, "Report Cover Subtitle", theme, size=theme["cover_subtitle_size_pt"],
                     color=theme["ink"], line_spacing=1.4, after=6)
    _configure_style(doc, "Report Cover Meta", theme, size=theme["body_size_pt"] - 0.5,
                     color=theme["ink"], line_spacing=1.3, after=6)


def _add_inline(paragraph: Any, text: str, *, base_size_pt: float, color: str,
                theme: dict[str, Any], bold: bool = False, italic: bool = False) -> None:
    for part in INLINE_PATTERN.split(text):
        if part == "":
            continue
        if part.startswith("**") and part.endswith("**") and len(part) > 4:
            run = paragraph.add_run(part[2:-2])
            run.bold = True
            run.italic = italic
            run.font.size = Pt(base_size_pt)
            run.font.color.rgb = RGBColor.from_string(color)
        elif part.startswith("`") and part.endswith("`") and len(part) > 2:
            run = paragraph.add_run(part[1:-1])
            run.bold = bold
            run.italic = italic
            run.font.size = Pt(max(base_size_pt * 0.9, 8.0))
            run.font.color.rgb = RGBColor.from_string(color)
            _set_rfonts(run._r.get_or_add_rPr(), theme["mono_font"], theme["mono_font"])
        else:
            run = paragraph.add_run(part)
            run.bold = bold
            run.italic = italic
            run.font.size = Pt(base_size_pt)
            run.font.color.rgb = RGBColor.from_string(color)


def _set_first_line_chars(paragraph: Any, size_pt: float, chars: int = 200) -> None:
    p_pr = paragraph._p.get_or_add_pPr()
    ind = p_pr.get_or_add_ind()
    ind.set(qn("w:firstLine"), str(int(size_pt * (chars / 100.0) * 20)))
    ind.set(qn("w:firstLineChars"), str(chars))


def _set_bottom_border(paragraph: Any, size_pt: float, color: str) -> None:
    p_pr = paragraph._p.get_or_add_pPr()
    borders = p_pr.find(qn("w:pBdr"))
    if borders is None:
        borders = OxmlElement("w:pBdr")
        p_pr.append(borders)
    bottom = OxmlElement("w:bottom")
    bottom.set(qn("w:val"), "single")
    bottom.set(qn("w:sz"), str(max(int(round(size_pt * 8)), 2)))
    bottom.set(qn("w:space"), "4")
    bottom.set(qn("w:color"), color)
    borders.append(bottom)
    _reorder_children(p_pr, PPR_ORDER)


def _set_top_border(paragraph: Any, size_pt: float, color: str) -> None:
    p_pr = paragraph._p.get_or_add_pPr()
    borders = p_pr.find(qn("w:pBdr"))
    if borders is None:
        borders = OxmlElement("w:pBdr")
        p_pr.append(borders)
    top = OxmlElement("w:top")
    top.set(qn("w:val"), "single")
    top.set(qn("w:sz"), str(max(int(round(size_pt * 8)), 2)))
    top.set(qn("w:space"), "4")
    top.set(qn("w:color"), color)
    borders.append(top)
    _reorder_children(p_pr, PPR_ORDER)


def _add_field(paragraph: Any, instruction: str, placeholder: str = "") -> list[Any]:
    prefix = " " if not instruction.startswith(" ") else ""
    suffix = " " if not instruction.endswith(" ") else ""
    instruction_text = f"{prefix}{instruction}{suffix}"

    begin_run = paragraph.add_run()
    begin = OxmlElement("w:fldChar")
    begin.set(qn("w:fldCharType"), "begin")
    begin.set(qn("w:dirty"), "true")
    begin_run._r.append(begin)

    instruction_run = paragraph.add_run()
    instr = OxmlElement("w:instrText")
    instr.set(qn("xml:space"), "preserve")
    instr.text = instruction_text
    instruction_run._r.append(instr)

    separate_run = paragraph.add_run()
    separate = OxmlElement("w:fldChar")
    separate.set(qn("w:fldCharType"), "separate")
    separate_run._r.append(separate)

    result_run = paragraph.add_run(placeholder)
    end_run = paragraph.add_run()
    end = OxmlElement("w:fldChar")
    end.set(qn("w:fldCharType"), "end")
    end_run._r.append(end)
    return [begin_run, instruction_run, separate_run, result_run, end_run]


def _enable_update_fields(doc: Any) -> None:
    settings = doc.settings.element
    update = settings.find(qn("w:updateFields"))
    if update is None:
        update = OxmlElement("w:updateFields")
        anchor = settings.find(qn("w:compat"))
        if anchor is None:
            anchor = settings.find(qn("w:rsids"))
        if anchor is not None:
            anchor.addprevious(update)
        else:
            settings.append(update)
    update.set(qn("w:val"), "true")


def _set_page_number_start(section: Any, start: int = 1) -> None:
    sect_pr = section._sectPr
    page_number = sect_pr.find(qn("w:pgNumType"))
    if page_number is None:
        page_number = OxmlElement("w:pgNumType")
        cols = sect_pr.find(qn("w:cols"))
        if cols is not None:
            cols.addprevious(page_number)
        else:
            sect_pr.append(page_number)
    page_number.set(qn("w:start"), str(start))


def _set_section_layout(section: Any, theme: dict[str, Any]) -> None:
    margins = theme["margins_cm"]
    section.page_width = Cm(21.0)
    section.page_height = Cm(29.7)
    section.top_margin = Cm(margins["top"])
    section.bottom_margin = Cm(margins["bottom"])
    section.left_margin = Cm(margins["left"])
    section.right_margin = Cm(margins["right"])
    section.header_distance = Cm(1.2)
    section.footer_distance = Cm(1.2)


def _content_width_cm(theme: dict[str, Any]) -> float:
    margins = theme["margins_cm"]
    return 21.0 - margins["left"] - margins["right"]


def _add_cover(doc: Any, meta: dict[str, str], theme: dict[str, Any]) -> None:
    content_width = _content_width_cm(theme)
    organization = meta["organization"].strip()
    classification = meta["classification"].strip()
    if organization or classification:
        paragraph = doc.add_paragraph(style="Report Cover Org")
        paragraph.paragraph_format.space_before = Pt(48)
        if organization and classification:
            paragraph.paragraph_format.tab_stops.add_tab_stop(
                Cm(content_width), WD_TAB_ALIGNMENT.RIGHT)
            paragraph.add_run(organization)
            paragraph.add_run("\t")
            paragraph.add_run(classification)
        elif organization:
            paragraph.add_run(organization)
        else:
            paragraph.alignment = WD_ALIGN_PARAGRAPH.RIGHT
            paragraph.add_run(classification)

    title = doc.add_paragraph(style="Report Cover Title")
    title.paragraph_format.space_before = Pt(78)
    title.add_run(meta["title"])

    accent = doc.add_paragraph()
    accent.paragraph_format.space_before = Pt(2)
    accent.paragraph_format.space_after = Pt(14)
    accent.paragraph_format.right_indent = Cm(max(content_width - 4.2, 0))
    accent.paragraph_format.line_spacing = Pt(4)
    accent_run = accent.add_run(" ")
    accent_run.font.size = Pt(2)
    _set_bottom_border(accent, 4, theme["accent"])

    if meta["subtitle"].strip():
        subtitle = doc.add_paragraph(style="Report Cover Subtitle")
        subtitle.add_run(meta["subtitle"].strip())

    rows = [
        ("汇报人", meta["author"].strip()),
        ("部门", meta["department"].strip()),
        ("日期", meta["date"].strip()),
        ("版本", meta["version"].strip()),
    ]
    present_rows = [(label, value) for label, value in rows if value]
    if present_rows:
        first = True
        for label, value in present_rows:
            paragraph = doc.add_paragraph(style="Report Cover Meta")
            if first:
                paragraph.paragraph_format.space_before = Pt(54)
                first = False
            paragraph.paragraph_format.tab_stops.add_tab_stop(Cm(2.2))
            label_run = paragraph.add_run(f"{label}：")
            label_run.font.size = Pt(theme["body_size_pt"] - 1.5)
            label_run.font.color.rgb = RGBColor.from_string(theme["muted"])
            value_run = paragraph.add_run(value)
            value_run.font.size = Pt(theme["body_size_pt"] - 0.5)
            value_run.font.color.rgb = RGBColor.from_string(theme["ink"])


def _configure_header_footer(section: Any, meta: dict[str, str], options: dict[str, Any],
                             theme: dict[str, Any]) -> None:
    content_width = _content_width_cm(theme)
    header_left = options["header_left"]
    if header_left is None:
        header_left = meta["title"]
    header_right = options["header_right"]
    if header_right is None:
        header_right = meta["classification"]
    header_left = header_left.strip()
    header_right = header_right.strip()
    if options["header"] and (header_left or header_right):
        header = section.header
        header.is_linked_to_previous = False
        paragraph = header.paragraphs[0]
        paragraph.style = "Report Header"
        paragraph.text = ""
        paragraph.paragraph_format.tab_stops.add_tab_stop(Cm(content_width), WD_TAB_ALIGNMENT.RIGHT)
        if header_left:
            paragraph.add_run(header_left)
        if header_right:
            if header_left:
                paragraph.add_run("\t")
            else:
                paragraph.alignment = WD_ALIGN_PARAGRAPH.RIGHT
            paragraph.add_run(header_right)
        _set_bottom_border(paragraph, 0.5, theme["border"])

    footer_left = options["footer_left"]
    if footer_left is None:
        footer_left = meta["organization"].strip() or meta["title"]
    footer_left = footer_left.strip()
    if options["footer"] or options["page_numbers"]:
        footer = section.footer
        footer.is_linked_to_previous = False
        paragraph = footer.paragraphs[0]
        paragraph.style = "Report Footer"
        paragraph.text = ""
        paragraph.paragraph_format.tab_stops.add_tab_stop(Cm(content_width), WD_TAB_ALIGNMENT.RIGHT)
        left_text = footer_left if options["footer"] else ""
        if left_text:
            paragraph.add_run(left_text)
        if options["page_numbers"]:
            if left_text:
                paragraph.add_run("\t")
            else:
                paragraph.alignment = WD_ALIGN_PARAGRAPH.RIGHT
            paragraph.add_run("第 ")
            _add_field(paragraph, " PAGE ", "1")
            paragraph.add_run(" 页 / 共 ")
            _add_field(paragraph, " SECTIONPAGES ", "1")
            paragraph.add_run(" 页")
        _set_top_border(paragraph, 0.5, theme["border"])


def _add_toc(doc: Any, options: dict[str, Any]) -> None:
    heading = doc.add_paragraph(style="Report TOC Heading")
    heading.add_run("目录")
    paragraph = doc.add_paragraph()
    paragraph.paragraph_format.first_line_indent = Pt(0)
    paragraph.paragraph_format.line_spacing = 1.5
    instruction = f' TOC \\o "1-{options["toc_level"]}" \\h \\z \\u '
    runs = _add_field(paragraph, instruction, "打开 Word 后更新目录域；如未显示，请右键选择“更新域”。")
    placeholder = runs[3]
    placeholder.font.size = Pt(9.5)
    placeholder.font.color.rgb = RGBColor.from_string("6B7280")
    if options["toc_page_break"]:
        doc.add_page_break()


def _add_heading(doc: Any, block: dict[str, Any], theme: dict[str, Any]) -> None:
    level = block["level"]
    paragraph = doc.add_paragraph(style=f"Heading {level}")
    _add_inline(paragraph, block["text"], base_size_pt=theme["heading_sizes_pt"][level - 1],
                color=theme["heading"] if level < 3 else theme["ink"], theme=theme, bold=True)
    if level == 1:
        _set_bottom_border(paragraph, 0.5, theme["border"])


def _add_paragraph(doc: Any, block: dict[str, Any], theme: dict[str, Any]) -> None:
    lead = block["lead"]
    align = block["align"]
    paragraph = doc.add_paragraph(style="Report Lead" if lead else None)
    paragraph.alignment = ALIGNMENTS[align]
    if block["indent"] and not lead and align in {"left", "justify"}:
        _set_first_line_chars(paragraph, theme["body_size_pt"])
    if block["keep_with_next"]:
        paragraph.paragraph_format.keep_with_next = True
    size = theme["body_size_pt"] + (0.5 if lead else 0)
    _add_inline(paragraph, block["text"], base_size_pt=size, color=theme["ink"], theme=theme)


def _abstract_num_id(doc: Any) -> str:
    numbering = doc.part.numbering_part.element
    try:
        num = numbering.num_having_numId(5)
    except KeyError:
        num = numbering.num_lst[0]
    abstract = num.find(qn("w:abstractNumId"))
    return abstract.get(qn("w:val"))


def _new_numbering(doc: Any) -> int:
    numbering = doc.part.numbering_part.element
    num = numbering.add_num(_abstract_num_id(doc))
    override = OxmlElement("w:lvlOverride")
    override.set(qn("w:ilvl"), "0")
    start = OxmlElement("w:startOverride")
    start.set(qn("w:val"), "1")
    override.append(start)
    num.append(override)
    return int(num.numId)


def _add_list(doc: Any, block: dict[str, Any], theme: dict[str, Any]) -> None:
    base_style = "List Bullet" if block["type"] == "bullets" else "List Number"
    num_id = _new_numbering(doc) if block["type"] == "numbered" else None
    for item in block["items"]:
        level = item["level"]
        style = base_style if level == 0 or num_id is not None else f"{base_style} {level + 1}"
        paragraph = doc.add_paragraph(style=style)
        if num_id is not None:
            num_pr = paragraph._p.get_or_add_pPr().get_or_add_numPr()
            num_pr.get_or_add_ilvl().val = level
            num_pr.get_or_add_numId().val = num_id
        _add_inline(paragraph, item["text"], base_size_pt=theme["body_size_pt"],
                    color=theme["ink"], theme=theme)


def _set_cell_width(cell: Any, width_cm: float) -> None:
    cell.width = Cm(width_cm)


def _set_cell_shading(cell: Any, fill: str) -> None:
    tc_pr = cell._tc.get_or_add_tcPr()
    for existing in tc_pr.findall(qn("w:shd")):
        tc_pr.remove(existing)
    shading = OxmlElement("w:shd")
    shading.set(qn("w:val"), "clear")
    shading.set(qn("w:color"), "auto")
    shading.set(qn("w:fill"), fill)
    tc_pr.append(shading)
    _reorder_children(tc_pr, TCPR_ORDER)


def _set_table_borders(table: Any, left_color: str | None = None, left_size_pt: float = 0,
                      color: str = "CBD5E1", size_pt: float = 0.5) -> None:
    tbl_pr = table._tbl.tblPr
    for existing in tbl_pr.findall(qn("w:tblBorders")):
        tbl_pr.remove(existing)
    borders = OxmlElement("w:tblBorders")
    for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
        element = OxmlElement(f"w:{edge}")
        if edge == "left" and left_color is not None:
            element.set(qn("w:val"), "single")
            element.set(qn("w:sz"), str(max(int(round(left_size_pt * 8)), 2)))
            element.set(qn("w:space"), "0")
            element.set(qn("w:color"), left_color)
        elif edge in {"top", "bottom", "insideH"} and left_color is None:
            element.set(qn("w:val"), "single")
            element.set(qn("w:sz"), str(max(int(round(size_pt * 8)), 2)))
            element.set(qn("w:space"), "0")
            element.set(qn("w:color"), color)
        else:
            element.set(qn("w:val"), "nil")
        borders.append(element)
    tbl_pr.append(borders)
    _reorder_children(tbl_pr, TBLPR_ORDER)


def _set_table_cell_margins(table: Any, top_bottom: int = 80, left_right: int = 120) -> None:
    tbl_pr = table._tbl.tblPr
    for existing in tbl_pr.findall(qn("w:tblCellMar")):
        tbl_pr.remove(existing)
    margins = OxmlElement("w:tblCellMar")
    for edge, width in (("top", top_bottom), ("left", left_right),
                        ("bottom", top_bottom), ("right", left_right)):
        element = OxmlElement(f"w:{edge}")
        element.set(qn("w:w"), str(width))
        element.set(qn("w:type"), "dxa")
        margins.append(element)
    tbl_pr.append(margins)
    _reorder_children(tbl_pr, TBLPR_ORDER)


def _set_row_flags(row: Any, header: bool = False) -> None:
    tr_pr = row._tr.get_or_add_trPr()
    if tr_pr.find(qn("w:cantSplit")) is None:
        tr_pr.append(OxmlElement("w:cantSplit"))
    if header and tr_pr.find(qn("w:tblHeader")) is None:
        tr_pr.append(OxmlElement("w:tblHeader"))


def _set_table_width(table: Any, width_cm: float, columns: Sequence[float]) -> None:
    table.autofit = False
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    tbl_pr = table._tbl.tblPr
    for existing in tbl_pr.findall(qn("w:tblW")):
        tbl_pr.remove(existing)
    width = OxmlElement("w:tblW")
    width.set(qn("w:w"), str(int(round(width_cm / 2.54 * 1440))))
    width.set(qn("w:type"), "dxa")
    tbl_pr.append(width)
    _reorder_children(tbl_pr, TBLPR_ORDER)
    for index, column_width in enumerate(columns):
        table.columns[index].width = Cm(column_width)
        for cell in table.columns[index].cells:
            _set_cell_width(cell, column_width)


def _display_width(text: str) -> int:
    return sum(2 if unicodedata.east_asian_width(character) in {"W", "F"} else 1
               for character in text)


def _column_widths(headers: Sequence[str], rows: Sequence[Sequence[str]],
                   weights: Sequence[float] | None, total_cm: float) -> list[float]:
    count = len(headers)
    if weights is None:
        weights = []
        for column in range(count):
            values = [headers[column]] + [row[column] for row in rows]
            width = max(_display_width(value) for value in values)
            weights.append(float(max(6, min(width, 36))))
    min_width = 1.4
    widths = [total_cm * weight / sum(weights) for weight in weights]
    for index, width in enumerate(widths):
        widths[index] = max(width, min_width)
    scale = total_cm / sum(widths)
    return [width * scale for width in widths]


def _add_table(doc: Any, block: dict[str, Any], theme: dict[str, Any]) -> None:
    if block["caption"]:
        caption = doc.add_paragraph(style="Report Caption")
        caption.paragraph_format.keep_with_next = True
        caption.add_run(block["caption"])
    headers = block["headers"]
    rows = block["rows"]
    widths = _column_widths(headers, rows, block["widths"], _content_width_cm(theme))
    table = doc.add_table(rows=1 + len(rows), cols=len(headers))
    _set_table_width(table, _content_width_cm(theme), widths)
    _set_table_borders(table, color=theme["border"])
    _set_table_cell_margins(table)
    table_text_size = max(theme["body_size_pt"] - 1.0, 8.5)
    for row_index, row in enumerate(table.rows):
        _set_row_flags(row, header=row_index == 0)
        values = headers if row_index == 0 else rows[row_index - 1]
        for column_index, value in enumerate(values):
            cell = row.cells[column_index]
            cell.vertical_alignment = WD_ALIGN_VERTICAL.CENTER
            if row_index == 0:
                _set_cell_shading(cell, theme["table_header_fill"])
            elif row_index % 2 == 0:
                _set_cell_shading(cell, theme["table_alt_fill"])
            lines = str(value).split("\n")
            for line_index, line in enumerate(lines):
                paragraph = cell.paragraphs[0] if line_index == 0 else cell.add_paragraph()
                paragraph.style = "Report Table Text"
                paragraph.alignment = ALIGNMENTS[block["align"][column_index]]
                color = theme["table_header_text"] if row_index == 0 else theme["ink"]
                _add_inline(paragraph, line, base_size_pt=table_text_size, color=color,
                            theme=theme, bold=row_index == 0)
    if block["source"]:
        source = doc.add_paragraph(style="Report Source")
        source.add_run(block["source"])
    _add_gap(doc)


def _add_callout(doc: Any, block: dict[str, Any], theme: dict[str, Any]) -> None:
    fill_key, accent_key = CALLOUT_TONES[block["tone"]]
    table = doc.add_table(rows=1, cols=1)
    width = _content_width_cm(theme)
    _set_table_width(table, width, [width])
    _set_table_borders(table, left_color=theme[accent_key], left_size_pt=3.0)
    _set_table_cell_margins(table, top_bottom=120, left_right=180)
    _set_row_flags(table.rows[0])
    cell = table.cell(0, 0)
    _set_cell_shading(cell, theme[fill_key])
    if block["title"]:
        title = cell.paragraphs[0]
        title.style = "Report Callout Title"
        _add_inline(title, block["title"], base_size_pt=theme["body_size_pt"],
                    color=theme["heading"], theme=theme, bold=True)
    if block["text"]:
        if block["title"]:
            paragraph = cell.add_paragraph(style="Report Callout Text")
        else:
            paragraph = cell.paragraphs[0]
            paragraph.style = "Report Callout Text"
        _add_inline(paragraph, block["text"], base_size_pt=theme["body_size_pt"],
                    color=theme["ink"], theme=theme)
    _add_gap(doc)


def _add_image(doc: Any, block: dict[str, Any], theme: dict[str, Any]) -> None:
    content_width = _content_width_cm(theme)
    width = block["width_cm"] if block["width_cm"] is not None else min(content_width * 0.9, 14.0)
    width = min(width, content_width)
    try:
        doc.add_picture(str(block["path"]), width=Cm(width))
    except Exception as exc:  # python-docx raises several image/IO errors
        raise _error(f"cannot insert image {block['path']}: {exc}") from exc
    picture_paragraph = doc.paragraphs[-1]
    picture_paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    picture_paragraph.paragraph_format.first_line_indent = Pt(0)
    picture_paragraph.paragraph_format.keep_with_next = bool(block["caption"])
    if block["caption"]:
        caption = doc.add_paragraph(style="Report Caption")
        caption.add_run(block["caption"])


def _add_divider(doc: Any, theme: dict[str, Any]) -> None:
    paragraph = doc.add_paragraph()
    paragraph.paragraph_format.space_before = Pt(4)
    paragraph.paragraph_format.space_after = Pt(6)
    paragraph.paragraph_format.line_spacing = Pt(2)
    paragraph.paragraph_format.first_line_indent = Pt(0)
    run = paragraph.add_run(" ")
    run.font.size = Pt(2)
    _set_bottom_border(paragraph, 0.5, theme["border"])


def _add_gap(doc: Any, size_pt: float = 6.0) -> None:
    paragraph = doc.add_paragraph()
    paragraph.paragraph_format.space_before = Pt(0)
    paragraph.paragraph_format.space_after = Pt(2)
    paragraph.paragraph_format.line_spacing = Pt(size_pt)
    paragraph.paragraph_format.first_line_indent = Pt(0)
    run = paragraph.add_run(" ")
    run.font.size = Pt(2)


def _build_document(data: Any, base_dir: Path) -> tuple[Any, dict[str, Any], bool]:
    data = _ensure_keys(data, ["meta", "theme", "options", "blocks"], "report")
    meta = _resolve_meta(data.get("meta"))
    theme = _resolve_theme(data.get("theme"))
    options = _resolve_options(data.get("options"))
    blocks = _validate_blocks(data.get("blocks"), base_dir)
    if options["toc"] and not any(block["type"] == "heading" and block["level"] <= options["toc_level"]
                                  for block in blocks):
        raise _error("options.toc requires at least one heading block at or above options.toc_level")

    doc = Document()
    _set_section_layout(doc.sections[0], theme)
    _configure_styles(doc, theme)
    properties = doc.core_properties
    properties.title = meta["title"]
    properties.subject = meta["subject"] or meta["subtitle"]
    properties.author = meta["author"] or meta["organization"]
    properties.last_modified_by = properties.author
    properties.keywords = meta["keywords"]
    properties.category = meta["classification"]
    properties.language = meta["language"]

    has_cover = options["cover"]
    if has_cover:
        _add_cover(doc, meta, theme)
        body_section = doc.add_section(WD_SECTION.NEW_PAGE)
        _set_section_layout(body_section, theme)
    else:
        body_section = doc.sections[0]
    _configure_header_footer(body_section, meta, options, theme)
    if has_cover:
        _set_page_number_start(body_section, 1)

    if options["toc"]:
        _add_toc(doc, options)

    previous: str | None = None
    for block in blocks:
        kind = block["type"]
        if (options["heading1_page_break"] and kind == "heading" and block["level"] == 1
                and previous is not None and previous != "page_break"):
            doc.add_page_break()
        if kind == "heading":
            _add_heading(doc, block, theme)
        elif kind == "paragraph":
            _add_paragraph(doc, block, theme)
        elif kind in {"bullets", "numbered"}:
            _add_list(doc, block, theme)
        elif kind == "table":
            _add_table(doc, block, theme)
        elif kind == "callout":
            _add_callout(doc, block, theme)
        elif kind == "image":
            _add_image(doc, block, theme)
        elif kind == "divider":
            _add_divider(doc, theme)
        elif kind == "page_break":
            doc.add_page_break()
        previous = kind

    _enable_update_fields(doc)
    return doc, meta, options["toc"]


def _validate_output(path: Path, expected_toc: bool) -> dict[str, Any]:
    reopened = Document(str(path))
    text_parts = [paragraph.text for paragraph in reopened.paragraphs]
    for table in reopened.tables:
        for row in table.rows:
            for cell in row.cells:
                text_parts.append(cell.text)
    text = "\n".join(text_parts)
    if "\ufffd" in text:
        raise _error("generated document contains replacement characters; check the input text encoding")
    if len(reopened.paragraphs) == 0 and len(reopened.tables) == 0:
        raise _error("generated document has no content")
    return {
        "ok": True,
        "output": str(path),
        "bytes": path.stat().st_size,
        "paragraphs": len(reopened.paragraphs),
        "tables": len(reopened.tables),
        "images": len(reopened.inline_shapes),
        "sections": len(reopened.sections),
        "toc": expected_toc,
    }


def build_report(data: Any, output: Path, *, base_dir: Path, overwrite: bool = False) -> dict[str, Any]:
    """Build, validate, and atomically publish one report document."""
    output = output.expanduser().resolve()
    if output.suffix.lower() != ".docx":
        raise _error(f"output must end in .docx: {output}")
    if output.exists() and not overwrite:
        raise _error(f"output already exists: {output}; pass --overwrite to replace your draft")
    doc, _meta, expected_toc = _build_document(data, base_dir)
    output.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary_name = tempfile.mkstemp(prefix=".build-report-", suffix=".docx",
                                                  dir=str(output.parent))
    os.close(descriptor)
    temporary = Path(temporary_name)
    try:
        doc.save(str(temporary))
        result = _validate_output(temporary, expected_toc)
        os.replace(temporary, output)
    except Exception:
        try:
            temporary.unlink()
        except FileNotFoundError:
            pass
        raise
    result["output"] = str(output)
    return result


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog=PROGRAM,
        description="Build a polished Word report from structured JSON with python-docx.",
    )
    parser.add_argument("--input", required=True, help="Path to the report JSON file")
    parser.add_argument("--output", required=True, help="Path of the .docx file to create")
    parser.add_argument("--base-dir", help="Directory for relative image paths (defaults to the JSON directory)")
    parser.add_argument("--overwrite", action="store_true", help="Replace an existing output file")
    args = parser.parse_args(argv)
    try:
        input_path = Path(args.input).expanduser().resolve()
        if not input_path.is_file():
            raise _error(f"input file does not exist: {input_path}")
        try:
            data = json.loads(input_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError as exc:
            raise _error(f"invalid JSON in {input_path}: {exc.msg} (line {exc.lineno}, column {exc.colno})") from exc
        base_dir = Path(args.base_dir).expanduser().resolve() if args.base_dir else input_path.parent
        result = build_report(data, Path(args.output), base_dir=base_dir, overwrite=args.overwrite)
    except ReportBuildError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
