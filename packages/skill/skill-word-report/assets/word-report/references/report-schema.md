# build_report.py 输入说明

`scripts/build_report.py --input report.json --output report.docx` 接受 UTF-8 JSON。所有字段都会校验；未知字段、错误类型和缺失文件会以非零退出并在 stderr 指出具体路径。

## 顶层字段

| 字段 | 必填 | 说明 |
|---|---|---|
| `meta` | 是 | 封面与文档属性；`meta.title` 必填。 |
| `theme` | 否 | 覆盖默认字体、字号、颜色和页边距的子集。 |
| `options` | 否 | 封面、目录、页眉页脚和分页开关。 |
| `blocks` | 是 | 非空内容块数组。 |

`meta` 可用字段：`title`、`subtitle`、`author`、`department`、`date`、`organization`、`classification`、`version`、`keywords`、`subject`、`language`（默认 `zh-CN`）。未提供的可选字段不会显示；姓名/日期/组织等请使用真实信息。

`options` 默认值：

| 字段 | 默认 | 说明 |
|---|---|---|
| `cover` | `true` | 生成封面并另起正文分节；关闭后正文从第 1 页开始。 |
| `toc` | `true` | 插入目录域；要求至少有一个不高于 `toc_level` 的标题。 |
| `toc_level` | `3` | 目录收录到第几级标题（1–4）。 |
| `toc_page_break` | `true` | 目录后另起一页。 |
| `header` | `true` | 正文分节显示页眉。 |
| `header_left` | `meta.title` | 页眉左侧文字；空字符串可隐藏左侧。 |
| `header_right` | `meta.classification` | 页眉右侧文字。 |
| `footer` | `true` | 页脚左侧文字开关（页码由 `page_numbers` 控制）。 |
| `footer_left` | `meta.organization` 或标题 | 页脚左侧文字。 |
| `page_numbers` | `true` | 页脚右侧显示「第 X 页 / 共 Y 页」域。 |
| `heading1_page_break` | `false` | 每个一级标题（除首个内容块外）前分页。 |

## 内容块

### heading

`{"type":"heading","level":1,"text":"一、总体进展"}`。`level` 为 1–4；使用 Word 内置标题样式，供目录与导航使用。默认一级标题带细分隔线。

### paragraph

`{"type":"paragraph","text":"..."}`。可选：`lead`（true 时为无首行缩进的导语，字号略大）、`align`（`left`/`center`/`right`/`justify`）、`indent`（默认 true；标题式居中/右对齐或 `lead` 自动不缩进）、`keep_with_next`。文本支持 `**加粗**` 与 `` `行内代码` ``。

### bullets / numbered

`{"type":"bullets","items":["要点一",{"text":"要点二","level":1}]}`。`items` 元素为字符串或 `{text, level}`，`level` 为 0 或 1。`numbered` 每个块从 1 重新编号；需要跨块连续编号时把它们放进同一个块。

### table

```json
{
  "type": "table",
  "caption": "表 1 关键指标完成情况",
  "headers": ["指标", "目标", "实际", "结论"],
  "rows": [["交付准时率", "95%", "98%", "达成"]],
  "widths": [2, 1, 1, 1],
  "align": ["left", "center", "center", "center"],
  "source": "资料来源：项目周报（2026-12）。"
}
```

`headers` 至少一列，`rows` 至少一行且每行长度与表头一致；单元格可为字符串、数字、布尔值或 `null`（空）。`caption` 显示在表格上方，`source` 显示在下方；`widths` 是相对列宽权重（省略时按内容自动估算）；`align` 可统一给一个值或按列给数组。表头行跨页重复、行不跨页拆分。

### callout

`{"type":"callout","tone":"warning","title":"风险提示","text":"..."}`。`tone` 为 `info`、`warning`、`success`、`danger`，默认 `info`；`title` 与 `text` 至少提供一项。用于关键结论、风险、决策请求，不要整页堆叠。

### image

`{"type":"image","path":"charts/trend.png","caption":"图 1 月度趋势","width_cm":14}`。`path` 可为绝对路径或相对 `--base-dir`（默认 JSON 所在目录）的路径；支持 PNG/JPEG/GIF/BMP/TIFF（SVG 需先转 PNG）。省略 `width_cm` 时默认约 14cm 并受版心宽度约束；过宽会等比缩小，不要手动拉伸宽高比。图片下方可加图注。

### divider / page_break

`{"type":"divider"}` 插入细分隔线；`{"type":"page_break"}` 强制分页。

## theme（可选覆盖）

常用键：`body_font_latin`、`body_font_east_asia`、`heading_font_latin`、`heading_font_east_asia`、`mono_font`、`body_size_pt`、`line_spacing`、`heading_sizes_pt`（四个正数数组）、`cover_title_size_pt`、`cover_subtitle_size_pt`、`ink`、`heading`、`accent`、`muted`、`border`、`surface`、`table_header_fill`、`table_header_text`、`table_alt_fill`、`callout_info_fill`、`callout_info_accent`、`callout_warning_fill`、`callout_warning_accent`、`callout_success_fill`、`callout_success_accent`、`callout_danger_fill`、`callout_danger_accent`、`margins_cm`（`{top,bottom,left,right}`）。颜色为 6 位十六进制（可带 `#`）。未知键会被拒绝。

## 输出、覆盖与失败

- 成功时向 stdout 打印一行 JSON：`{"ok":true,"output":"...","bytes":...,"paragraphs":...,"tables":...,"images":...,"sections":...,"toc":true}`。
- 默认拒绝覆盖已有输出文件；重建自己的草稿时显式传 `--overwrite`。绝不把 `--output` 指向用户的原始文件，除非用户明确要求替换。
- 输入字段错误、未知键、缺失图片、JSON 语法错误、已有输出未加 `--overwrite` 等都会使脚本以退出码 2 结束，并在 stderr 输出 `error: ...`。根据错误修正后重跑。
- 脚本会重新打开生成的临时文件做结构校验（标题/段落/表格非空、无替换字符 `U+FFFD`），校验通过后才原子替换目标文件。视觉检查仍需按技能正文使用 `document_render` 或等价渲染器完成。
- 依赖 `python-docx`；先按技能正文检查 Python 环境。不要在本脚本中安装依赖或联网。
