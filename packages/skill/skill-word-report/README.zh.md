---
description: "单个渐进加载的 Word 汇报技能，覆盖结构、排版、辅助脚本、校验与交付，用于产出专业的 .docx 报告。"
kind: "package-reference"
---

# @deepseek-ai/dsh-skill-word-report

[English](README.md) | 中文

## 概述

目录列出单个 `word-report` 技能，用于制作专业的工作汇报、项目报告、调研报告、方案与总结等 `.docx` 文档。其说明按需加载，覆盖需求澄清、事实核对、文档结构、排版、随包 `python-docx` 报告生成脚本、渲染检查与交付。Web 应用默认挂载该提供者；模型选择的环境中必须存在 Python 与 `python-docx`。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在技能注册表和 `dsh-tool-skill` 旁挂载提供者。提供者只列出 `word-report`；模型通过技能目录发现它，并调用 `skill("word-report")` 加载完整工作流，用户也可直接调用 `/word-report`。

```yaml
- name: '@deepseek-ai/dsh-skill'
- name: '@deepseek-ai/dsh-skill-word-report'
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `assetRoot` | 包内 `assets/` | 包含 `word-report` 技能目录（内有 `SKILL.md`、`scripts/` 与 `references/`）的绝对路径。 |

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-skill-word-report)列出该提供者接受的字段。[Web 应用](../../bundle/web-app/README.zh.md)默认挂载该提供者；其他组合需自行挂载该行。

提供者在目录发现和加载时读取 `word-report/SKILL.md`。技能文件缺失或无效时，该技能从完整目录中省略，每种不同失败只记录一次警告；发现之后文件消失时加载失败，技能从目录中移除。其他读取错误（例如文件被锁）会使发现不完整，由注册表重试。相对路径的 `assetRoot` 会阻止注册。加载该技能不准备任何 Python 环境，也不注册工具。

技能正文指引模型使用随包的 `assets/word-report/scripts/build_report.py` 辅助脚本与 `references/` 下的文件。提供者从不运行该脚本；模型自行选择 Python 环境，检查 `python-docx` 能否导入，运行脚本、检查结果并交付 `.docx` 文件。除非存在 Desktop 主运行时，[Web 应用](../../bundle/web-app/README.zh.md)没有随包 Python，因此技能会要求模型检查现有环境并如实报告缺失的依赖。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

提供者在目录发现时读取描述，按需读取正文。注册表优先级、作用域和调用权限适用于该技能，因此优先级更高的同名 `word-report` 技能会替换内置说明。已加载技能把自身资源目录作为 `resourceBase` 报告，模型据此解析 `scripts/` 与 `references/`。默认资源路径使用 `new URL('../assets/', import.meta.url)`，在 `src/index.ts` 源码测试和构建后的 `lib/index.js` 中都解析到包根目录。

提供者把缺失文件和无效 frontmatter 视为持久失败，因此被省略的技能在插件重新加载前保持省略；其他读取错误返回不完整观察。卸载会注销候选并使目录缓存失效。提供者不注册工具、提示词区段或会话事件，辅助脚本只是随包资源。

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 提供者注册、frontmatter 解析、`SKILL.md` 读取、失败跟踪，以及通过注册表 effect 完成卸载。 |
| [`assets/word-report/SKILL.md`](assets/word-report/SKILL.md) | 按需加载的澄清、事实来源、结构、生成、渲染检查与交付工作流。 |
| [`assets/word-report/scripts/build_report.py`](assets/word-report/scripts/build_report.py) | 使用 `python-docx` 生成封面、标题、表格、提示框、图片、域、样式并校验输出。 |
| [`assets/word-report/references/`](assets/word-report/references/) | 排版与结构细则，以及辅助脚本的完整 JSON 输入说明。 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [技能注册表](../skill/README.zh.md) — 提供者发现、优先级与加载。
- [技能工具](../tool-skill/README.zh.md) — 会话目录、`skill` 工具与 `/word-report` 调用。
- [Office 技能](../skill-office/README.zh.md) — Word、PowerPoint 和 Excel 文件工作流与工具激活。
- [文件交付](../../deliverables/tool-present/README.zh.md) — 用 `present` 声明最终 `.docx` 文件。
- [Office 工具](../../document/tool-document/README.zh.md) — `document_render` 与格式转换。

-----

<a id="model-experience"></a>
## 模型体验

### `word-report` 技能

#### 模型看到什么

`dsh-tool-skill` 渲染一行目录项，包含技能名称与从 `assets/word-report/SKILL.md` 复制的描述；技能未加载时，提供者不贡献其他请求内容。调用 `skill("word-report")` 或用户以 `/word-report` 显式调用后，模型收到完整指令正文，以及用于解析 `scripts/build_report.py` 与 `references/*.md` 的资源目录。

##### 打包的技能描述

```markdown
生成可交付的 Word 汇报与报告（.docx）：当用户要求「汇报 Word」、工作汇报、项目报告、调研报告、方案或总结并交付 Word 文档时使用。覆盖需求澄清、事实核对、文档结构、专业排版、python-docx 生成与渲染校验。
```

#### Token 影响

提供者挂载期间，目录项最多占用 117 个字符，按 `ceil(字符数 / 4)` 估算为 30 个 token。加载技能会把 4,499 个字符的正文（约 1,125 个 token）追加到技能工具结果与会话历史。辅助脚本与参考文件仅在模型主动读取时消耗 token；它们的内容不会随目录或已加载正文发送。

#### KV Cache 影响

会话目录是由 `dsh-tool-skill` 追加在既有可复用前缀之后的持久 user 角色消息；技能加载前该提供者不添加任何内容。加载会把指令正文作为普通工具历史追加，因此更早的可复用 token 保持不变，操作结束后已加载文本仍保留。修改或删除 `SKILL.md`，或禁用、重新加载该提供者，会改变目录并可能追加替换目录，从而使从该消息起的后续前缀复用失效。技能包装与其他技能另行计入成本。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 提供者不安装 Python 或 `python-docx`；没有 Desktop 主运行时的 Web 组合依赖用户 Python，必须报告缺失的库。
- 视觉校验依赖 `document_render` 或其他可用渲染器（如 LibreOffice）；否则仅运行结构校验。
- 辅助脚本插入 Word 目录域；Word 在打开时（或按 F9）更新，其他查看器在更新域前可能显示占位文字。
- 原生可编辑 Word 图表、表单、修订痕迹、批注以及任意已有文档编辑不在辅助脚本范围内；图表使用生成的图片或样式化表格。
- 字体必须存在于查看者机器上；缺失字体会回退到本地替代字体。
- `SKILL.md` 缺失或元数据无效的技能被判为持久失败，目录会在不含它的状态下缓存，直到应用重启或插件重新加载。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
