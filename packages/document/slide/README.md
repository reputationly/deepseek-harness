---
description: "Slide studio: a two-stage deck pipeline (unified design drafts, then editable HTML and native PPTX) with a right-sidebar preview panel, four Host tools, and a bundled slide skill."
kind: "package-bundle"
---

# @deepseek-ai/dsh-slide

English | [中文](README.zh.md)

## Summary

The slide studio turns a request such as "make me a 10-page product launch deck" into a designed, editable deck. Stage one generates one style-consistent design draft per page through the deployment's own MaaS image gateway; stage two measures each page's pixel skeleton, writes page HTML, assembles `web/index.html`, compares it against the draft, and compiles a native editable `.pptx`. A right-sidebar panel shows the drafts, a live HTML canvas, a draft-versus-build curtain comparison, and the offline HTML and PPTX exports. The plugin carries its own skill and artwork, resolves its image credential through `ctx.credentials`, and contacts no third-party account, relay, or credit system.

-----

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the patch, which inserts one Host row:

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

The entry id `slide` is part of the user-visible composition; keep it when copying the row elsewhere.

| Field | Default | Meaning |
|---|---|---|
| `defaultWorkspaceRoot` | none | Absolute fallback workspace used when the Session has no working directory |
| `pythonPath` | discovered | Interpreter for the bundled skill scripts, overriding discovery |
| `image.baseURL` | required | Image gateway root, already carrying its API prefix |
| `image.apiKeyEnv` | required | Credential reference holding the gateway key; resolved once per generation |
| `image.model` | `slide-image` | Model id for one full-page design draft |
| `image.cutoutModel` | `slide-cutout` | Model id for one object on a real transparent background |
| `image.layersModel` | `slide-layers` | Model id that decomposes a page into a composite plus layers |
| `image.tier` | `2k` | Billed pixel tier the ratio presets resolve against (`2k` or `16mp`) |
| `image.timeoutMs` | `300000` | Request budget of one generation |
| `image.pollIntervalMs` | `2000` | Delay between two reads of an asynchronous generation |
| `image.appendModePrompts` | `false` | Append this package's cutout and layer instructions; the gateway aggregates normally carry them |

The four tools the plugin registers:

| Tool | Purpose |
|---|---|
| `slide_generate_image` | Generates page drafts, transparent cutouts, or page layers and writes them into the workspace |
| `slide_compile_pptx` | Compiles a deck's `web/index.html` into a native `.pptx`, optionally as a background job |
| `slide_open_preview` | Expands and refreshes the right-sidebar preview on the drafts or the HTML canvas |
| `slide_doctor` | Reports Python, Pillow, python-pptx, Playwright/Chromium, skill scripts, and gateway readiness |

Rendering and compilation need Python 3.10+ with `pillow`, `python-pptx`, and `playwright`, plus a Chromium build that Playwright or `CHROME_BIN` supplies. `SLIDE_PYTHON` overrides interpreter discovery for one process. `slide_doctor` reports which of these are missing.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

The Host half is `SlideService`, a Typert Remote service under the `slide` key. Its invocation descriptors are written by hand in [`src/shared/remote-contract.ts`](src/shared/remote-contract.ts) from the zod schemas in [`src/shared/schemas.ts`](src/shared/schemas.ts), and the plugin registers that manifest itself with `ctx.typert.register`, because the workspace generator only emits artifacts for `@Remote`-decorated methods. The browser half mounts the same descriptors through `ctx.remote.$mount`, registers the `slide` sidebar tab type and its slot contributions, and injects the panel stylesheet once per activation.

Every workspace path passes `resolveConfinedWorkspacePath`, which rejects absolute inputs, `..` traversal, and symlink escapes, so a deck cannot read outside the workspace it was scanned in. The bundled `skill/` and `assets/` trees are resolved relative to the installed package root, which is why the manifest publishes both.

-----

<a id="further-exploration"></a>
## Further Exploration

- [Skill service](../../skill/skill/README.md) — how a bundled provider exposes `SKILL.md` to a Session.
- [Typert protocol](../../typert/protocol/README.md) — Remote descriptors, codecs, and invocation modes.
- [Tool authoring reference](../../../docs/cookbook/adding-a-tool.md) — tool execution and presentation contracts for Host tools.

-----

<a id="model-experience"></a>
## Model Experience

### `slide_generate_image`

#### What the model sees

The tool declaration is fixed and always present while the plugin is mounted. Its description names the three modes and tells the model to use it instead of `generate_image`, because the built-in image tool ignores the aspect ratio: `Generate slide imagery through the deployment image gateway and save it inside the workspace.` Inputs are `prompt`, `outRelPath`, and `ratio`, with optional `references`, `mode`, `tier`, `size`, `layers`, `async`, and `workspaceRoot`. The result reports the written paths, the billed tier, and, for cutouts, whether the artifact carries real alpha.

#### Token effect

Four fixed tool declarations whenever the plugin is mounted: this one carries the longest description, roughly 1,200 characters. Each call returns a short status paragraph plus one path line per written file; image bytes never enter the request.

#### KV Cache effect

The declarations are registered when the plugin fiber activates, so a mounted, unchanged plugin keeps the request prefix append-only. Disabling, re-enabling, or hot reloading the plugin rewrites the tool list, and the next request starts a new series. Results append to the conversation.

### `slide_open_preview`

#### What the model sees

`Expand the right-sidebar 幻灯片 preview panel and refresh the deck view`, taking `deckRelPath` and `tab` (`auto`, `reference`, `canvas`). The description instructs the model to call it right after writing drafts, HTML, or a PPTX, so the user sees each step. The result echoes the deck path, the tab it focused, and the new preview sequence number.

#### Token effect

One short declaration and a one-line result per call.

#### KV Cache effect

Registered with the same activation-time tool set as `slide_generate_image`, so its cache behavior matches: rewrite on plugin reload, append-only otherwise.

### `slide_compile_pptx`

#### What the model sees

`Compile a deck's web/index.html into an editable native PowerPoint (.pptx) using the bundled html_to_pptx.py --audit`, taking `deckRelPath`, `outRelPath`, `workspaceRoot`, and `background`. A foreground call returns the output path, the duration, and the compiler's stdout and stderr; a background call returns a job id and the deck path. Failures name the reason rather than dumping a stack.

#### Token effect

One fixed declaration; a successful foreground compile adds a status line, the artifact path, and the tail of the compiler output, which is bounded by the compiler's own log trimming.

#### KV Cache effect

Same activation-time registration as the other three tools. A background compile later appends a job-completion notice through the jobs service rather than rewriting anything.

### `slide_doctor`

#### What the model sees

`Check local slide-deck toolchain readiness`, taking no parameters. The result is a list of tagged lines, `[OK]`, `[WARN]`, or `[MISSING]`, one per check, each with its current value and, when something is wrong, a fix hint.

#### Token effect

One short declaration and a bounded report: seven or fewer lines, each naming one dependency.

#### KV Cache effect

Registered with the other tools at activation. The report itself is a tool result and appends to the conversation.

### `slide-studio` skill

#### What the model sees

The provider lists one skill: the catalog line is the `SKILL.md` frontmatter description below, and loading it delivers the `SKILL.md` body followed by a Host appendix that pins the working rules (generate every draft with `slide_generate_image`, derive later pages from the approved cover, screenshot only through the bundled `screenshot.py`, call `slide_open_preview` after every draft, HTML, or PPTX update, keep each deck in its own directory). Both quoted blocks are package-owned text.

##### Skill description

```markdown
用两段式流水线制作有设计感的演示文稿与图文卡片（16:9/3:4/9:16/1:1）：先出风格统一的设计稿，再还原成可编辑 HTML 与原生 PPTX，并支持旧 PPT 翻新。当用户要求制作汇报、答辩、课件、口播配图、发布会、小红书图文或翻新旧 PPT 时使用；不用于官网、普通文档或就地修补原 PPTX 母版。
```

##### Host appendix, generated-image rule

```markdown
- **生图执行路径（重要）**：幻灯片的设计稿一律用本插件工具 `slide_generate_image` 生成——它把提示词送进部署的 MaaS 生图网关，按 `ratio` + `tier` 出正确画幅，并把结果直接落盘到工作区。**不要用助手自带的 `generate_image`**：它走的是另一套参数约定，宽高比与分辨率当前不生效，出图是正方形，会把整套版式比例做坏。阶段一每张设计稿都用 `slide_generate_image`：
```

#### Token effect

The catalog entry costs the skill name plus the description above whenever skills are listed. Loading it adds the whole `SKILL.md` body and the appendix to the conversation once; the bundled `references/` files are read only when the model asks for them.

#### KV Cache effect

The catalog line is synthesized from the skill list, so it is prefix-stable while the plugin stays mounted; plugin reload re-registers the provider and can reorder the list. Skill content is appended on load and never rewritten, so earlier requests stay reusable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Every tool needs a working toolchain** — `slide_generate_image` requires a reachable MaaS gateway plus the configured credential, and `slide_compile_pptx` requires Python 3.10+ with Pillow, python-pptx, and Playwright/Chromium. Without a gateway the plugin still delivers prompts for a human to paste elsewhere, but it produces no artwork itself.
- **Host tooling runs outside the shell sandbox** — the skill scripts and the PPTX compiler are ordinary child processes of the Host, started with the Host user's permissions. Deck inputs are untrusted content from the model, so the compiler parses untrusted HTML and the renderer visits URLs the model supplied.
- **The preview panel is a browser surface only** — the client half declares `platform: "web"`, so a headless or SDK-only profile gets the tools and the skill without the panel.
- **Tool declarations are unconditional** — the four tools are registered when the plugin mounts rather than activated by a loaded skill, so they are visible to the model for every Session in a profile that mounts this row, and they cost their tokens even when no deck work happens.
- **Panel copy is package-local** — user-facing strings live in [`src/client/locale.ts`](src/client/locale.ts) as inline Chinese and English tables. `verify-client-ui-i18n` accepts that package-owned dictionary, but the repository's shared locale resources and their eight languages do not apply yet, so adding a language means editing that table by hand.
- **The browser half has no per-file coverage** — `src/client/*` is excluded from `test:coverage` (marked `TODO(gui)`) until the client test lane can drive a sidebar tab, an iframe preview, and the live deck gallery. The Host and shared halves stay under the per-file gate.
- **Invocations are hand-authored descriptors** — `ctx.typert.register` keeps working, but the workspace Typert generator does not see these methods, so the package exports no `./typert` or `./remote` artifact and a moving `@Remote` migration has to rewrite `src/shared/remote-contract.ts` together with `src/host/service.ts`.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
