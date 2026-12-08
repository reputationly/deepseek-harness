import type { Context } from '@deepseek-ai/cordis'
import { credentialRef, type CredentialProvider } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-typert-registry'
import Schema from '@deepseek-ai/schemastery'

import { resolvePluginAssets } from './assets.ts'
import { ImageGateway } from './imageGateway.ts'
import { SlideService, type SlideConfig } from './service.ts'
import { registerSlideSkill } from './skillProvider.ts'
import { registerSlideTools } from './tools.ts'
import { TYPERT } from './typert.ts'
import { PACKAGE_NAME } from '../shared/remote-contract.ts'

export const name = PACKAGE_NAME

/** Image endpoint the plugin generates with. */
export interface ImageConfig {
  /** Gateway root that already carries its API prefix. */
  readonly baseURL: string
  /** Credential reference holding the key; resolved once per generation. */
  readonly apiKeyEnv: string
  /** Model id that renders a full page draft. */
  readonly model: string
  /** Model id that renders a transparent cutout. */
  readonly cutoutModel: string
  /** Model id that decomposes a page into layers. */
  readonly layersModel: string
  /** Billed pixel tier the ratio presets resolve against. */
  readonly tier: '2k' | '16mp'
  /** Request budget of one generation. */
  readonly timeoutMs: number
  /** Delay between two task reads on the asynchronous path. */
  readonly pollIntervalMs: number
  /** Append this package's per-mode prompt instructions; turn off once the gateway aggregate adds them. */
  readonly appendModePrompts: boolean
}

/** Plugin configuration. */
export interface Config extends SlideConfig {
  /** Image gateway used by `slide_generate_image`. */
  readonly image: ImageConfig
}

export const Config: Schema<Config> = Schema.object({
  defaultWorkspaceRoot: Schema.string().description(
    'Optional fallback workspace directory when no session cwd is provided.',
  ),
  pythonPath: Schema.string().description(
    'Interpreter the bundled skill scripts run with; overrides discovery when set.',
  ),
  image: Schema.object({
    baseURL: Schema.string().required().description('Image gateway root including its API prefix.'),
    apiKeyEnv: Schema.string().required().role('credential-ref').description(
      'Credential reference holding the gateway key.',
    ),
    model: Schema.string().default('slide-image').description(
      'Image model id that renders a full page draft (the gateway aggregate, not the bare model).',
    ),
    cutoutModel: Schema.string().default('slide-cutout').description(
      'Model id that renders one object on a transparent background (gateway aggregate).',
    ),
    layersModel: Schema.string().default('slide-layers').description(
      'Model id that decomposes a page into a composite plus transparent layers (gateway aggregate).',
    ),
    tier: Schema.union(['2k', '16mp']).default('2k').description(
      'Billed pixel tier the ratio presets resolve against.',
    ),
    timeoutMs: Schema.natural().min(1000).default(300_000).description(
      'Request budget of one generation, in milliseconds.',
    ),
    pollIntervalMs: Schema.natural().min(200).default(2000).description(
      'Delay between two task reads when a generation runs asynchronously.',
    ),
    appendModePrompts: Schema.boolean().default(false).description(
      "Append this package's cutout and layer instructions. Off by default: the slide-* aggregates carry them server-side.",
    ),
  }).description('Image gateway, without which only prompt-only delivery is available.'),
})

export type { SlideConfig as ConfigType }

export function apply(ctx: Context, config: Config): void {
  const assets = resolvePluginAssets()
  const service = new SlideService(ctx, config, assets)

  // Cordis serves a service to a fiber only after that fiber injects it, so the
  // credential reader is bound inside an injected context rather than read off the
  // plugin's own context. Reading it eagerly throws in the Host.
  let credentials: CredentialProvider | undefined
  const gateway = new ImageGateway(
    {
      baseURL: config.image.baseURL,
      apiKeyEnv: config.image.apiKeyEnv,
      model: config.image.model,
      cutoutModel: config.image.cutoutModel,
      layersModel: config.image.layersModel,
      timeoutMs: config.image.timeoutMs,
      pollIntervalMs: config.image.pollIntervalMs,
      appendModePrompts: config.image.appendModePrompts,
    },
    assets,
    async () => {
      if (credentials === undefined) return undefined
      const stored = await credentials.resolve(credentialRef(config.image.apiKeyEnv))
      return stored?.value
    },
  )

  ctx.inject(['credentials'], (credentialsCtx) => {
    credentials = credentialsCtx.credentials
    service.doctorExtras = {
      probeImage: () => gateway.probe(),
      imageModel: config.image.model,
      imageKeyRef: config.image.apiKeyEnv,
    }
    return () => {
      credentials = undefined
      service.doctorExtras = {}
    }
  })

  ctx.inject(['skills'], (skillsCtx) => {
    registerSlideSkill(skillsCtx, assets)
  })

  ctx.inject(['tools'], (toolsCtx) => {
    registerSlideTools(toolsCtx, service, gateway)
  })

  // The Client mounts the matching descriptor set through `ctx.remote`; the Host
  // dispatch table needs the same strict definitions before a call can resolve.
  ctx.inject(['typert'], typertCtx => typertCtx.typert.register(TYPERT))
}
