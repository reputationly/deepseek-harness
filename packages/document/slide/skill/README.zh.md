# 幻灯片工坊（`slide-studio`）

[English](README.md) | 中文

16:9 演示文稿创作 Skill：先调研真实资料并生成整套设计稿供确认，再量测坐标与配色还原为每个字都能改的网页画布，需要时导出原生可编辑 `.pptx`。

本 Skill 随 `@deepseek-ai/dsh-slide` 插件分发，不依赖任何第三方账号、云端转发或第三方生图 CLI：生图由宿主工具 `slide_generate_image` 通过部署的 MaaS 网关完成。

## 运行依赖

参考图预处理、坐标量测、壳组装与原生 PPTX 构建需要本机 Python 3.10+：

```bash
pip install python-pptx pillow playwright
playwright install chromium   # 也可复用已安装的 Chrome：设置 CHROME_BIN
```

## 执行模式

- **默认两段式（推荐）**：先调研、定调并交付 2K 设计组图与 2×2 总览，等你确认后再还原 HTML 与按需导出 `.pptx`。
- **一步到位全交付**：连续跑完调研、生图、HTML 还原、原生 `.pptx` 编译与并排核验。
- **仅网页演示**：通过 HTML 核验（`--skip-pptx`）即结束，不编译 `.pptx`。

此外也支持**仅提示词**（无生图环境或只需提示词包）与**单页改稿**（只重绘并复验指定页）。

## 设计基线

每页生图提示词末尾都会固定追加 [`references/design-baseline.txt`](references/design-baseline.txt) 中的一段话，它来自 55 张 1K 图的对照实验，用于稳定版面水准、禁掉常见模板杂物并保留安静的背景细节；完整写法与实验结论见 [`references/prompt-compiler.md`](references/prompt-compiler.md)。

## 随附脚本清单

与 [`SKILL.md`](SKILL.md) 保持一致。全部脚本都在 `scripts/`（`slide_doctor` 会校验其中 5 个必需脚本），下表是常用入口：

| 脚本 | 用途 |
| --- | --- |
| [`scripts/brand_ref.py`](scripts/brand_ref.py) | 生成透明 Logo（深浅双版）与 `1280×720` 品牌参考卡 |
| [`scripts/crop_asset.py`](scripts/crop_asset.py) | 本地坐标裁切，支持遮罩、去底与边缘渐隐 |
| [`scripts/prepare_plate.py`](scripts/prepare_plate.py) | 压缩 >2 MiB 参考图（`prepare-ref`）、提取无构图色卡（`style-swatch`）与拼总览图（`stitch`） |
| [`scripts/measure_slide_layout.py`](scripts/measure_slide_layout.py) | 吸色、底图纹理判定与 `1920×1080` 坐标骨架量测 |
| [`scripts/deck_shell.py`](scripts/deck_shell.py) | 确定性组装无缝 `1920×1080` HTML 舞台 |
| [`scripts/html_to_pptx.py`](scripts/html_to_pptx.py) | 通用 HTML→原生 `.pptx` 编译器（锁定 `<p:bg>`、原生表格/虚线、自动转码 WEBP） |
| [`scripts/render_gradient.py`](scripts/render_gradient.py) | 无色带平滑渐变底图生成（可选） |
| [`scripts/verify_deck.py`](scripts/verify_deck.py) | `--skip-pptx` 快速 HTML 核验与 HTML/PPTX 双端并排对比 |

## 环境要求与生图配置

- **Python 与渲染**：Python 3.10+、`Pillow`、`python-pptx`、`Playwright` + Chromium；PPTX 视觉核验优先 LibreOffice（`soffice`），macOS 可回退 Keynote + `pdftoppm`。
- **字体回退**：`deck_shell.py` 优先匹配本机已安装的阿里巴巴普惠体 3.0、阿里妈妈数黑体、朱雀仿宋、思源宋体与 Plus Jakarta Sans / Space Grotesk / IBM Plex Mono，未安装时自动回退系统字体，无需额外联网下载。
- **生图**：由插件注册的宿主工具 `slide_generate_image` 完成，走部署的 MaaS 网关，密钥由宿主凭据服务提供，不写入项目文件；工具按 `ratio` + `tier` 选档，2K 档为默认，封面需要更清晰时可传 `tier: "16mp"`。

## 适用边界与许可

- 面向 16:9 演示文稿；不用于纵向滚动官网、普通文档撰写，或直接编辑任意来源的复杂存量 `.pptx` 文件。
- 本 Skill 派生自 oil-slide（MIT），见 [LICENSE](LICENSE) 与包内 `NOTICE`。
