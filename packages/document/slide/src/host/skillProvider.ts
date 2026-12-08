import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

import {
  BUNDLED_SKILL_RANK,
  type SkillCandidate,
  type SkillDefinition,
  type SkillProvider,
} from '@deepseek-ai/dsh-skill'

import type { ResolvedPluginAssets } from './assets.ts'

/** 技能 provider 的名字，也是技能在列表里的来源标识。 */
export const SLIDE_PROVIDER_NAME = 'slide-studio'

interface ParsedFrontmatter {
  name: string
  description: string
  body: string
  metadata: Record<string, unknown>
}

const DEFAULT_DESCRIPTION =
  '用两段式流水线制作有设计感的演示文稿与图文卡片（16:9/3:4/9:16/1:1）：先出风格统一的设计稿，再还原成可编辑 HTML 与原生 PPTX，并支持旧 PPT 翻新。'

/**
 * 解析 `SKILL.md` 的 frontmatter；没有 frontmatter 时整篇当正文，并用内置描述兜底。
 * @param raw - 技能文件的完整内容。
 * @returns 名字、描述、正文与 frontmatter 里的其余键。
 */
export function parseSkillMarkdown(raw: string): ParsedFrontmatter {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
  if (match === null) {
    return {
      name: 'slide-studio',
      description: DEFAULT_DESCRIPTION,
      body: raw.trim(),
      metadata: {},
    }
  }

  // Both groups are mandatory in the expression above, so the reads cannot miss.
  const header = match[1] as string
  const body = (match[2] as string).trim()
  const metadata: Record<string, unknown> = {}
  let name = 'slide'
  let description = DEFAULT_DESCRIPTION

  for (const line of header.split(/\r?\n/)) {
    // Same key rule the frontmatter grammar uses: bare word, then a colon.
    if (!/^[a-zA-Z0-9_-]+:/.test(line)) continue
    const colon = line.indexOf(':')
    const key = line.slice(0, colon).trim()
    let value = line.slice(colon + 1).trim()
    const quote = value.charAt(0)
    if ((quote === '"' || quote === "'") && value.endsWith(quote)) {
      value = value.slice(1, -1)
    }
    if (key === 'name' && value !== '') name = value
    else if (key === 'description' && value !== '') description = value
    else if (value !== '') metadata[key] = value
  }

  return { name, description, body, metadata }
}

const DSH_PLUGIN_APPENDIX = `

## DeepSeek Harness 插件工具与宿主适配（@deepseek-ai/dsh-slide）

- **生图执行路径（重要）**：幻灯片的设计稿一律用本插件工具 \`slide_generate_image\` 生成——它把提示词送进部署的 MaaS 生图网关，按 \`ratio\` + \`tier\` 出正确画幅，并把结果直接落盘到工作区。**不要用助手自带的 \`generate_image\`**：它走的是另一套参数约定，宽高比与分辨率当前不生效，出图是正方形，会把整套版式比例做坏。阶段一每张设计稿都用 \`slide_generate_image\`：
  - 纯文生图：只给 \`prompt\`、\`outRelPath\`、\`ratio\`（\`mode\` 默认 \`image\`）；
  - 图生图派生：再加 \`references\`（逗号分隔的工作区相对路径），第一个参考图就是母图。派生其他页必须传 \`s1.png\`，不要用上一页的产物。
  - 尺寸由 \`ratio\` + \`tier\` 决定（默认 2K 档）；需要成片级清晰度时给封面单独传 \`tier: "16mp"\`。**不要自己拼 \`size\`**，除非你确认它落在计费档位内且两轴为 16 的倍数。
  - \`mode: "cutout"\` 出真透明素材（返回 \`hasAlpha\`），\`mode: "layers"\` 把一页拆成合成图 + 背景/主体/文字层（返回 \`files[]\` 按序给出 \`-layer1\`、\`-layer2\`…）；两者都不需要"纯色背板 + 抠图"这类绕路。
  - 2K 页面或大件抠图等慢活加 \`async: true\` 走任务队列（\`mode: "layers"\` 仅同步）。
  - 工具失败时按其 \`reason\` 处理：\`bad-size\` 改用 ratio + tier；\`no-credential\` 或 \`unauthorized\` 说明凭据未配置，转「仅提示词」交付并告诉用户。
- **网页截图**：抓官网/产品页做品牌调研时，一律用 \`<python> <skillDir>/scripts/screenshot.py --url <网址> --out <路径>\`，不要自己拼 \`chrome --headless\`；裸起本机 Chrome 会触发 macOS 钥匙串弹窗，把用户的屏幕卡住。
- **反问工具映射**：需要前期澄清少量关键前提时，使用宿主原生 \`ask_user_question\` 工具结构化提问，无需长段文字追问。
- **自动展开右侧预览栏（重要）**：每当生成或更新设计稿（如 \`s1.png\` / \`deck-2x2.png\`）、组装或更新 \`web/index.html\`、或导出 \`.pptx\` 后，**必须立即调用 \`slide_open_preview\`**（传入 \`deckRelPath\` 和 \`tab: "reference"\` 或 \`"canvas"\`），自动展开并刷新右侧「幻灯片」预览面板给用户查看。
- 执行脚本前若不确定本机依赖，可调用 \`slide_doctor\` 检查 Python 3.10+、Pillow、python-pptx、Playwright/Chromium 与生图网关连通性。
- 需要将 \`web/index.html\` 编译为原生可编辑 \`.pptx\` 时，可直接调用 \`slide_compile_pptx\`（支持 \`background: true\` 托管至后台任务，完成后会自动刷新右侧预览）。
- 目录约定：一套稿子放在工作区的独立目录（如 \`decks/<slug>/\`），设计稿写 \`assets/reference/s1..sN.png\`，HTML 写 \`web/\`，产物落 \`dist/\`。
`

/**
 * 造出只发布随包 `slide-studio` 的 provider；列表与读取都直接读包内的 `skill/` 目录。
 * @param assets - 解析后的随包目录，`skillDir` 同时作为资源基址。
 * @returns 供 `skills` 服务注册的 provider。
 */
export function createSlideSkillProvider(assets: ResolvedPluginAssets): SkillProvider {
  const resourceBase = {
    kind: 'directory' as const,
    path: assets.skillDir,
  }

  return {
    name: SLIDE_PROVIDER_NAME,
    async list(): Promise<readonly SkillCandidate[]> {
      const raw = await readFile(assets.skillFile, 'utf8')
      const parsed = parseSkillMarkdown(raw)
      const candidate: SkillCandidate = {
        name: parsed.name,
        description: parsed.description,
        path: assets.skillFile,
        invocation: {
          modelInvocable: true,
          userInvocable: true,
        },
        provider: SLIDE_PROVIDER_NAME,
        source: 'bundled',
        resourceBase,
        rank: BUNDLED_SKILL_RANK,
        locator: pathToFileURL(assets.skillFile),
        metadata: parsed.metadata,
      }
      return [candidate]
    },
    async get(candidate: SkillCandidate): Promise<SkillDefinition> {
      const raw = await readFile(assets.skillFile, 'utf8')
      const parsed = parseSkillMarkdown(raw)
      return {
        name: candidate.name,
        description: candidate.description,
        path: assets.skillFile,
        invocation: candidate.invocation,
        provider: candidate.provider,
        source: candidate.source,
        resourceBase,
        content: `${parsed.body}${DSH_PLUGIN_APPENDIX}`,
        metadata: parsed.metadata,
      }
    },
  }
}

/** 注册技能所需的最小 `skills` 服务面；插件只用到注册 provider 这一个方法。 */
export interface SkillsRegistryContext {
  skills: {
    registerProvider: (factory: () => SkillProvider) => () => void
  }
}

/**
 * 把随包技能注册进 `skills` 服务。
 * @param ctx - 带 `skills` 服务的 Context。
 * @param assets - 解析后的随包目录。
 * @returns 撤销注册的函数，随插件 fiber 一起调用。
 */
export function registerSlideSkill(
  ctx: SkillsRegistryContext,
  assets: ResolvedPluginAssets,
): () => void {
  const provider = createSlideSkillProvider(assets)
  return ctx.skills.registerProvider(() => provider)
}
