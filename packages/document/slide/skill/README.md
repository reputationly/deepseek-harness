# Slide studio (`slide-studio`)

English | [中文](README.zh.md)

A 16:9 deck-authoring skill: research the real material first and produce a complete set of design drafts for approval, then measure coordinates and colours to rebuild each page as an HTML canvas whose every word stays editable, and compile a native editable `.pptx` when the user wants one.

The skill ships with the `@deepseek-ai/dsh-slide` plugin. It needs no third-party account, cloud relay, or external image-generation CLI: the Host tool `slide_generate_image` generates imagery through the deployment's MaaS gateway.

## Runtime requirements

Reference-image preparation, coordinate measurement, shell assembly, and native PPTX compilation need local Python 3.10+:

```bash
pip install python-pptx pillow playwright
playwright install chromium   # 也可复用已安装的 Chrome：设置 CHROME_BIN
```

## Execution modes

- **Two-stage, the default and the recommendation** — research and set the direction, deliver the 2K design set plus a 2×2 overview, and wait for approval before rebuilding HTML and compiling `.pptx` on request.
- **Single-pass delivery** — run research, generation, HTML rebuild, native `.pptx` compilation, and side-by-side verification back to back.
- **Web-only deck** — stop after the HTML verification (`--skip-pptx`) and compile no `.pptx`.

Two further modes cover **prompt-only** delivery (no image environment, or the user wants a prompt pack) and **single-page revision** (redraw and re-verify only the named page).

## Design baseline

Every page prompt ends with one paragraph from [`references/design-baseline.txt`](references/design-baseline.txt). It comes from a controlled comparison of 55 1K images and holds the layout level steady, rules out the usual template clutter, and keeps quiet background detail. The full prompt construction and the experiment are in [`references/prompt-compiler.md`](references/prompt-compiler.md).

## Bundled scripts

Kept in step with [`SKILL.md`](SKILL.md). Every script lives in `scripts/`, and `slide_doctor` verifies the five required ones; the table lists the common entry points:

| Script | Purpose |
| --- | --- |
| [`scripts/brand_ref.py`](scripts/brand_ref.py) | Builds a transparent logo (light and dark) plus a `1280×720` brand reference card |
| [`scripts/crop_asset.py`](scripts/crop_asset.py) | Local coordinate cropping with masks, background removal, and edge fading |
| [`scripts/prepare_plate.py`](scripts/prepare_plate.py) | Compresses references above 2 MiB (`prepare-ref`), extracts a composition-free colour swatch (`style-swatch`), and stitches the overview (`stitch`) |
| [`scripts/measure_slide_layout.py`](scripts/measure_slide_layout.py) | Colour picking, background-texture detection, and `1920×1080` coordinate measurement |
| [`scripts/deck_shell.py`](scripts/deck_shell.py) | Deterministically assembles a seamless `1920×1080` HTML stage |
| [`scripts/html_to_pptx.py`](scripts/html_to_pptx.py) | General HTML→native `.pptx` compiler (locks `<p:bg>`, native tables and dashed rules, transcodes WEBP) |
| [`scripts/render_gradient.py`](scripts/render_gradient.py) | Banding-free smooth gradient backgrounds (optional) |
| [`scripts/verify_deck.py`](scripts/verify_deck.py) | Fast HTML verification with `--skip-pptx` and the HTML/PPTX side-by-side comparison |

## Environment and image generation

- **Python and rendering** — Python 3.10+, `Pillow`, `python-pptx`, `Playwright` with Chromium. Visual PPTX verification prefers LibreOffice (`soffice`) and falls back to Keynote plus `pdftoppm` on macOS.
- **Font fallback** — `deck_shell.py` matches installed Alibaba PuHuiTi 3.0, Alimama ShuHeiTi, Zhuque Fangsong, Source Han Serif, and Plus Jakarta Sans / Space Grotesk / IBM Plex Mono first and falls back to system fonts, so nothing is downloaded at run time.
- **Image generation** — done by the Host tool `slide_generate_image` that the plugin registers, through the deployment's MaaS gateway. The key comes from the Host credential service and never enters project files. The tool picks framing from `ratio` plus `tier`, defaulting to the 2K tier; the cover can be sharper with `tier: "16mp"`.

## Scope and licence

- Built for 16:9 presentation decks. It is not for vertically scrolling sites, ordinary document writing, or editing arbitrary pre-existing complex `.pptx` files.
- The skill derives from oil-slide (MIT); see [LICENSE](LICENSE) and the package `NOTICE`.
