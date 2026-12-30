---
name: word-report
description: 生成可交付的 Word 汇报与报告（.docx）：当用户要求「汇报 Word」、工作汇报、项目报告、调研报告、方案或总结并交付 Word 文档时使用。覆盖需求澄清、事实核对、文档结构、专业排版、python-docx 生成与渲染校验。
---

# Word 汇报与报告

交付一份结构清晰、排版专业、数据可核实的 `.docx`。默认先核对事实与需求，再用随包脚本生成、渲染检查，最后用 `present` 交付。

## 1. 需求门禁与事实

- 需求缺少「受众/用途、篇幅或截止时间、已有材料或模板、必须覆盖的重点」中 ≥2 项时，先问 **2–3 个短问题**（推荐项放首位）；宿主有 `ask_user_question` 就用它。需求明确或用户说「直接做 / 你来定」时直接推进，整套最多反问 1 轮。
- **不编造**数据、案例、引用、人名或来源。先读用户提供的文件（docx/xlsx/pdf/md/txt/图片）；需要外部事实时用可用检索工具查证并记录来源。关键数据缺失时在正文和交付说明里标注「待核实」或「示例」，不要写成既成事实。
- 用户提供模板或品牌规范时优先遵循；没有时用默认专业版式。默认输出到新的文件（例如工作区 `reports/<slug>-<日期>.docx`）；除非用户明确要求，否则保留原文件。

## 2. 运行环境检查（先于生成）

按以下优先级选择 Python，并在开始前确认 `python-docx` 可导入：

1. 用户或适用的 AGENTS.md 明确指定的解释器。
2. 若工具列表有 `load_workspace_dependencies`，调用它并读取返回的 `python` 路径（内置环境含 `python-docx`）；使用该解释器运行随包脚本。
3. 否则检查现有 `python3` / `python`：运行 `<python> -c "import docx"`。

- 没有 `python-docx` 时不要擅自全局安装或搜索其他环境；先尝试第 2 步。仍不可用时，如实告诉用户缺少依赖，可提供 Markdown/HTML 版本或经用户同意后安装；若宿主具备 `document_convert`，可先生成 HTML 再转 `.docx`，并确认转换成功。
- Python 与 `load_workspace_dependencies` 都不可用时，明确报告未生成 `.docx`，不要假设文件已存在。

## 3. 结构与写作

先列一份精简大纲再写正文。结论先行：开头给 3–5 条核心结论或摘要；每节首句给判断，再用事实、数据、表格支撑；标题写结论或主题，避免「情况说明」式空标题。

| 类型 | 常用结构 |
|---|---|
| 工作汇报 | 本期概览 → 关键成果（数据）→ 问题与风险 → 下步计划 → 需协调事项 |
| 项目报告 | 项目背景与目标 → 进展/里程碑 → 成果与数据 → 风险与变更 → 后续计划 |
| 调研报告 | 调研背景与问题 → 方法与样本 → 核心发现 3–5 条 → 原因分析 → 建议 |
| 方案 | 背景与目标 → 方案设计/对比 → 实施路径与里程碑 → 资源与风险 → 决策请求 |
| 总结/复盘 | 目标回顾 → 结果与亮点 → 不足与原因 → 经验沉淀 → 改进计划 |

版式基线与分场景细则见 `references/formatting.md`：A4、约 2.5cm 页边距、正文 11pt/1.5 倍行距、首行缩进 2 字符，标题用黑体/微软雅黑、正文宋体，深蓝主色加少量强调色，图表编号并注明来源，克制的商务风格。

## 4. 用随包脚本生成 `.docx`（推荐）

技能资源目录（加载结果里的 `Base directory for this skill`，下文记作 `<skillDir>`）下提供 `scripts/build_report.py`。它用 `python-docx` 统一生成封面、目录域、标题层级、正文、项目符号/编号列表、表格、提示框、图片、页眉页脚与页码，并在保存后重新打开校验；不覆盖已有输出（除非显式 `--overwrite`）。

1. 把报告写成 JSON（完整字段与所有块类型见 `references/report-schema.md`）。最小示例：

```json
{
  "meta": {
    "title": "2026 年度项目进展汇报",
    "subtitle": "重点里程碑、风险与下一步计划",
    "author": "张三",
    "department": "产品部",
    "date": "2026 年 12 月"
  },
  "options": { "toc": true, "header": true, "page_numbers": true },
  "blocks": [
    { "type": "heading", "level": 1, "text": "一、总体进展" },
    { "type": "paragraph", "text": "本季度项目按计划推进，核心指标均达到阶段目标。" },
    { "type": "bullets", "items": ["完成核心功能开发与验收", "上线时间较计划提前 3 天"] },
    {
      "type": "table",
      "caption": "表 1 关键指标完成情况",
      "headers": ["指标", "目标", "实际", "结论"],
      "rows": [["交付准时率", "95%", "98%", "达成"], ["缺陷关闭率", "90%", "92%", "达成"]],
      "source": "资料来源：项目周报（2026-12）。"
    },
    { "type": "callout", "tone": "warning", "title": "风险提示", "text": "供应商接口联调仍有一项未闭环，需在下周例会前确认负责人。" }
  ]
}
```

2. 运行（JSON 与输出路径使用绝对路径；图片相对路径默认相对 JSON 所在目录，也可用 `--base-dir` 指定）：

```text
<python> <skillDir>/scripts/build_report.py --input /path/report.json --output /path/report.docx
```

   重复生成自己的草稿时加 `--overwrite`。脚本成功时输出一行 JSON（含 `ok`、`output`、`paragraphs`、`tables`、`images`、`sections`、`toc`），失败时在 stderr 给出具体字段或文件路径并以非零退出。

3. 支持的块类型：`heading`（level 1–4）、`paragraph`（支持 `**加粗**` 与 `` `代码` `` 行内标记、`lead`、`align`、`indent`）、`bullets`、`numbered`（项目可用字符串或 `{text, level}`，level 0–1）、`table`（`headers`、`rows`、`caption`、`source`、`widths`、`align`）、`callout`（`tone`: info/warning/success/danger、`title`、`text`）、`image`（`path`、`caption`、`width_cm`）、`divider`、`page_break`。

4. 脚本不支持的复杂需求（直接改现有文档、修订痕迹、表单、原生可编辑图表）用 `python-docx` 自行扩展；保留辅助脚本的样式与版式规则。若要用图表：优先在所选 Python 有 `matplotlib` 时生成带中文字体的 PNG，再用 `image` 块插入；否则用带来源的表格或用户提供的图片，不能伪造数据。原生 Word 图表不由辅助脚本生成。

### python-docx 关键注意点

- 中文字体必须同时设置 `w:eastAsia`（以及 `w:ascii`/`w:hAnsi`），只设 `run.font.name` 会导致中文回退字体不一致；修改样式时要清除主题字体/主题色属性。
- 修改已有段落时在 run 内改文字；直接赋值 `paragraph.text` 会丢失 run 格式。
- 目录依赖 Word 内置 `Heading 1`–`Heading 4` 样式和 `TOC` 域；设置 `w:updateFields` 让 Word 打开时更新，必要时由用户右键更新域或按 F9。非 Word 渲染器可能显示占位文字。
- 页码使用 `PAGE` 与 `SECTIONPAGES` 域；分节后正文页码从 1 开始。页眉页脚要与封面分节并取消链接。
- 表格宽度要写到每个单元格并固定布局（`tblLayout fixed`），表头行设置 `tblHeader` 以跨页重复，行设置 `cantSplit` 避免拆行；边框、底纹用 `OxmlElement` 写入。

## 5. 渲染校验（必做）

- 生成后先看脚本返回的结构校验结果，再尽可能做视觉检查：工具列表有 `document_render` 时直接渲染 `.docx` 并逐页查看；没有时若目录提供 `office` 技能，可先加载 `office` 使三个 Office 工具在下一步可用，再调用 `document_render`。
- 重点检查：封面标题与元信息对齐、标题层级一致、目录域、表格是否溢出或列宽失衡、图片清晰度与留白、中文是否缺字/回退异常、页眉页脚与页码、孤行标题/孤行图注、空白页、数据与来源是否对应。
- 没有 `document_render` 且其他转换器（如 LibreOffice/Poppler）也不可用时，只报告结构校验结果，并明确说明未做视觉渲染。发现问题就修正 JSON 或脚本后重新生成（加 `--overwrite`）。
- 交付前不保留草稿中的占位内容；确认最终文件存在、非空、可打开。

## 6. 交付

- 最终文件准备好后，调用 `present`（若工具存在），传入 `files: [{ path: "<最终 .docx 绝对路径>", description: "Word 报告" }]`。`present` 不可用时，直接给出可访问的绝对路径并说明文件已完成。
- 回复中简要说明：交付文件位置、关键内容/结论、标注为「待核实」的数据，以及任何未做的视觉校验或环境限制；不要把整篇文档粘贴到对话里。
- 失败时如实报告缺失的 Python/库/转换器与已完成的部分，并给出可执行的下一步；未生成 `.docx` 时不得声称已交付。
