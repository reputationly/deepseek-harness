---
description: "幻灯片工作室：两段式流水线（先出风格统一的设计稿，再还原成可编辑 HTML 与原生 PPTX），配右侧预览面板、四个宿主工具与随包技能。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-slide

[English](README.md) | 中文

## 概述

幻灯片工作室把「做一套 10 页的产品发布会稿子」这类请求变成可编辑的设计成品。阶段一用部署自己的 MaaS 生图网关逐页产出风格统一的设计稿；阶段二量测每页的像素骨架、写分页 HTML、组装 `web/index.html`、与设计稿比对，再编译成原生可编辑 `.pptx`。右侧面板同时给出设计稿画廊、HTML 画布预览、设计稿与成品的拉帘对比，以及离线 HTML 与 PPTX 导出。插件自带技能与美术素材，生图凭据经 `ctx.credentials` 解析，不接任何第三方账号、云端中继或积分体系。

-----

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

挂载 patch，它会插入一行 Host 配置：

```yaml
- id: slide
  name: "@deepseek-ai/dsh-slide"
  config:
    image:
      baseURL: "https://maas.example.com/v1"
      apiKeyEnv: "AURORA_API_KEY"
      model: "slide-image"
      tier: "2k"
```

entry id `slide` 是组合契约的一部分，把这一行复制到别处时请保持不变。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `defaultWorkspaceRoot` | 无 | 会话没有工作目录时使用的兜底工作区（绝对路径） |
| `pythonPath` | 自动发现 | 随包技能脚本使用的解释器，设置后覆盖发现逻辑 |
| `image.baseURL` | 必填 | 生图网关根地址，已包含 API 前缀 |
| `image.apiKeyEnv` | 必填 | 网关密钥的凭据引用，每次生图时解析一次 |
| `image.model` | `slide-image` | 整页设计稿使用的模型 id |
| `image.cutoutModel` | `slide-cutout` | 单物件真透明素材使用的模型 id |
| `image.layersModel` | `slide-layers` | 把一页拆成合成图与图层使用的模型 id |
| `image.tier` | `2k` | 画幅预设换算的计费档位（`2k` 或 `16mp`） |
| `image.timeoutMs` | `300000` | 单次生图的请求预算 |
| `image.pollIntervalMs` | `2000` | 异步任务两次轮询之间的间隔 |
| `image.appendModePrompts` | `false` | 追加本包的抠图与分层指令；网关聚合通常已自带 |

插件注册的四个工具：

| 工具 | 作用 |
|---|---|
| `slide_generate_image` | 生成整页设计稿、透明素材或页面分层，并写入工作区 |
| `slide_compile_pptx` | 把画稿的 `web/index.html` 编译成原生 `.pptx`，可交给后台任务 |
| `slide_open_preview` | 展开并刷新右侧预览面板，定位到设计稿或 HTML 画布 |
| `slide_doctor` | 报告 Python、Pillow、python-pptx、Playwright/Chromium、技能脚本与网关的就绪情况 |

渲染与编译需要 Python 3.10+ 以及 `pillow`、`python-pptx`、`playwright`，再加一份由 Playwright 或 `CHROME_BIN` 提供的 Chromium。`SLIDE_PYTHON` 可覆盖单个进程的解释器发现。缺哪一项由 `slide_doctor` 报告。

-----

<a id="understand-the-implementation"></a>
## 理解实现

Host 半边是 `SlideService`，一个注册在 `slide` 键下的 Typert Remote 服务。它的调用描述符由 [`src/shared/remote-contract.ts`](src/shared/remote-contract.ts) 依据 [`src/shared/schemas.ts`](src/shared/schemas.ts) 的 zod 校验手写成，插件自己用 `ctx.typert.register` 注册这份清单——仓内的 Typert 生成器只为 `@Remote` 装饰的方法产出产物。浏览器半边通过 `ctx.remote.$mount` 挂载同一份描述符，注册 `slide` 这个右侧栏页签类型及其插槽贡献，并在每次激活时注入一次面板样式表。

所有工作区路径都先过 `resolveConfinedWorkspacePath`：它拒绝绝对路径、`..` 穿越与符号链接逃逸，画稿读不到扫描工作区之外的内容。随包的 `skill/` 与 `assets/` 按安装后的包根定位，因此 manifest 必须发布这两棵树。

-----

<a id="further-exploration"></a>
## 进一步探索

- [技能服务](../../skill/skill/README.zh.md) —— 随包 provider 如何把 `SKILL.md` 暴露给会话。
- [Typert 协议](../../typert/protocol/README.zh.md) —— Remote 描述符、编解码与调用方式。
- [工具编写参考](../../../docs/cookbook/adding-a-tool.zh.md) —— Host 工具的执行与展示契约。

-----

<a id="model-experience"></a>
## 模型体验

### `slide_generate_image`

#### 模型看到的内容

工具声明在插件挂载期间固定存在。描述里点明三种模式，并要求模型用本工具替代内置的 `generate_image`，因为内置图片工具忽略宽高比：`Generate slide imagery through the deployment image gateway and save it inside the workspace.` 入参是 `prompt`、`outRelPath` 与 `ratio`，可选 `references`、`mode`、`tier`、`size`、`layers`、`async` 与 `workspaceRoot`。结果报告写入路径、计费档位，抠图时还报告产物是否带真 alpha。

#### Token 影响

插件挂载期间固定存在四份工具声明，本工具的描述最长，约 1,200 个字符。每次调用返回一段简短状态与每个产物一行路径；图片字节从不进入请求。

#### KV Cache 影响

声明在插件 fiber 激活时注册，因此挂载后不变的插件让请求前缀保持只追加。停用、重新启用或热重载会重写工具列表，下一条请求开始新的序列。结果追加到对话末尾。

### `slide_open_preview`

#### 模型看到的内容

`Expand the right-sidebar 幻灯片 preview panel and refresh the deck view`，入参是 `deckRelPath` 与 `tab`（`auto`、`reference`、`canvas`）。描述要求模型在写完设计稿、HTML 或 PPTX 后立刻调用，让用户逐步看到结果。结果回显画稿路径、聚焦的页签与新的预览序号。

#### Token 影响

一份简短声明，每次调用返回一行结果。

#### KV Cache 影响

与 `slide_generate_image` 属于同一批激活时注册的工具，缓存行为一致：插件重载时重写，其余情况只追加。

### `slide_compile_pptx`

#### 模型看到的内容

`Compile a deck's web/index.html into an editable native PowerPoint (.pptx) using the bundled html_to_pptx.py --audit`，入参是 `deckRelPath`、`outRelPath`、`workspaceRoot` 与 `background`。前台调用返回输出路径、耗时以及编译器的 stdout 与 stderr；后台调用返回 job id 与画稿路径。失败时给出原因，而不是转储调用栈。

#### Token 影响

一份固定声明；前台编译成功时追加一行状态、产物路径与编译器输出尾部，尾部长度由编译器自己的日志截断约束。

#### KV Cache 影响

与另外三个工具同批注册。后台编译完成时通过 jobs 服务追加一条任务通知，不重写任何前缀。

### `slide_doctor`

#### 模型看到的内容

`Check local slide-deck toolchain readiness`，无入参。结果是一组带标签的行：`[OK]`、`[WARN]` 或 `[MISSING]`，每项给出当前值，有问题时再给出修复提示。

#### Token 影响

一份简短声明与一份有界报告：至多七行，每行只讲一项依赖。

#### KV Cache 影响

与其他工具一同在激活时注册。报告本身是工具结果，追加到对话末尾。

### `slide-studio` 技能

#### 模型看到的内容

provider 只列出一个技能：目录行是下面这段 `SKILL.md` frontmatter 描述，加载后交付 `SKILL.md` 正文与一段 Host 附录，附录钉住作业规则（设计稿一律用 `slide_generate_image`、后续页从已确认的母图派生、截图只走随包 `screenshot.py`、每次更新设计稿/HTML/PPTX 后调用 `slide_open_preview`、一套稿子放在独立目录）。两段引用都是本包自有文本。

##### 技能描述

```markdown
用两段式流水线制作有设计感的演示文稿与图文卡片（16:9/3:4/9:16/1:1）：先出风格统一的设计稿，再还原成可编辑 HTML 与原生 PPTX，并支持旧 PPT 翻新。当用户要求制作汇报、答辩、课件、口播配图、发布会、小红书图文或翻新旧 PPT 时使用；不用于官网、普通文档或就地修补原 PPTX 母版。
```

##### Host 附录：生图工具规则

```markdown
- **生图执行路径（重要）**：幻灯片的设计稿一律用本插件工具 `slide_generate_image` 生成——它把提示词送进部署的 MaaS 生图网关，按 `ratio` + `tier` 出正确画幅，并把结果直接落盘到工作区。**不要用助手自带的 `generate_image`**：它走的是另一套参数约定，宽高比与分辨率当前不生效，出图是正方形，会把整套版式比例做坏。阶段一每张设计稿都用 `slide_generate_image`：
```

#### Token 影响

只要列出技能，就要付出技能名加上述描述这份代价。加载时把整份 `SKILL.md` 正文与附录一次性加入对话；随包的 `references/` 文件只在模型主动读取时进入上下文。

#### KV Cache 影响

目录行由技能列表合成，插件挂载期间前缀稳定；插件重载会重新注册 provider，可能改变列表顺序。技能内容加载后只追加、不重写，因此更早的请求仍可复用。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **每个工具都依赖完整工具链** —— `slide_generate_image` 需要可达的 MaaS 网关与已配置的凭据，`slide_compile_pptx` 需要 Python 3.10+ 以及 Pillow、python-pptx、Playwright/Chromium。没有网关时插件仍能交付提示词供人工另作处理，但自己不产出美术素材。
- **宿主工具在 shell 沙箱之外运行** —— 技能脚本与 PPTX 编译器是 Host 的普通子进程，以 Host 用户的权限启动。画稿输入是模型给出的不可信内容，编译器会解析不可信 HTML，渲染器会访问模型给出的网址。
- **预览面板只在浏览器表面可用** —— 客户端半边声明 `platform: "web"`，仅 headless 或仅 SDK 的 profile 得到工具与技能，没有面板。
- **工具声明无条件注册** —— 四个工具在插件挂载时注册，而不是由已加载的技能激活，因此只要 profile 挂载了这一行，每个会话的模型都能看到它们，也不做幻灯片时同样消耗这部分 token。
- **面板文案是包内私有实现** —— 用户可见字符串以中英两份内联表存放在 [`src/client/locale.ts`](src/client/locale.ts)。`verify-client-ui-i18n` 认可这种包内字典，但仓内共享的 locale 资源与它的八种语言尚未接入，新增语言要手工改这张表。
- **浏览器半边没有逐文件覆盖率** —— 在客户端测试 lane 能驱动右侧栏页签、iframe 预览与画稿画廊之前，`src/client/*` 被排除在 `test:coverage` 之外（标注 `TODO(gui)`）；Host 与 shared 两边继续受逐文件门禁约束。
- **调用是手写描述符** —— `ctx.typert.register` 这条路径可用，但仓内 Typert 生成器看不到这些方法，因此本包不导出 `./typert` 或 `./remote` 产物；将来迁到 `@Remote` 需要同时改 `src/shared/remote-contract.ts` 与 `src/host/service.ts`。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
