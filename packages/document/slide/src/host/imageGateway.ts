import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { optimizeSingleImage } from './imageOptimizer.ts'
import type { ResolvedPluginAssets } from './assets.ts'
import { resolveConfinedWorkspacePath } from './decks.ts'

/** Canvas ratios the deck pipeline writes slides in. */
export type SlideRatio = '16:9' | '3:4' | '9:16' | '1:1'

/** Billed pixel tiers the image models accept. */
export type ImageTier = '2k' | '16mp'

/**
 * What one generation is for.
 *
 * `image` renders a full page draft, `cutout` renders one object on a
 * transparent background, and `layers` decomposes a reference page into a
 * composite plus transparent layers.
 */
export type ImageMode = 'image' | 'cutout' | 'layers'

/**
 * Pixel sizes the page model (`minimax-h3-image`) bills, per ratio and tier.
 *
 * Every pair is 16-grid aligned and lands inside its tier's billed pixel range
 * (2K: 4,000,000–4,300,000; 16MP: 16,500,000–16,900,000). The 16MP entry is the
 * 2K entry doubled, so both tiers render the same framing.
 */
export const RATIO_SIZES: Readonly<Record<SlideRatio, Readonly<Record<ImageTier, readonly [number, number]>>>> = {
  '16:9': { '2k': [2720, 1536], '16mp': [5440, 3072] },
  '3:4': { '2k': [1760, 2368], '16mp': [3520, 4736] },
  '9:16': { '2k': [2368, 1760], '16mp': [4736, 3520] },
  '1:1': { '2k': [2048, 2048], '16mp': [4096, 4096] },
}

/**
 * Pixel sizes the layered-decomposition model renders by default.
 *
 * `design-layer-2` also accepts the billed 2K table, but a 2K 16:9 decomposition
 * measured ~100 s, so the default keeps the same framing at roughly half the
 * pixels and lets a caller pass an explicit `size` when it wants more.
 */
export const LAYER_SIZES: Readonly<Record<SlideRatio, readonly [number, number]>> = {
  '16:9': [2048, 1152],
  '3:4': [1536, 2048],
  '9:16': [1152, 2048],
  '1:1': [2048, 2048],
}

/** Default square a cutout renders at: the cutout model's native resolution. */
export const CUTOUT_SIZE: readonly [number, number] = [2048, 2048]

/** Inclusive pixel-count window of each billed tier. */
export const TIER_PIXELS: Readonly<Record<ImageTier, readonly [number, number]>> = {
  '2k': [4_000_000, 4_300_000],
  '16mp': [16_500_000, 16_900_000],
}

/** Axis alignment the gateway normalizes to. */
const AXIS_GRID = 16

/** Long edge a reference image is downscaled to before upload. */
const REFERENCE_MAX_EDGE = 1536

/**
 * Instructions appended client-side for a mode that needs behaviour the plain
 * prompt does not carry. A deployment that moves this discipline into a gateway
 * aggregate model turns `appendModePrompts` off.
 */
const MODE_PROMPT_SUFFIX: Readonly<Record<Exclude<ImageMode, 'image'>, string>> = {
  cutout:
    '只画这一个主体，居中、完整、不裁切；背景必须是纯透明（PNG alpha 通道），不要背景色、不要地面、不要投影、不要文字。',
  layers:
    '把这张页面拆成可独立编辑的分层：背景一层、主体图形各一层、文字版面一层；保持原有配色、位置与画法不变。',
}

/** Why a generation produced no image. */
export type ImageFailureReason =
  | 'no-credential'
  | 'unauthorized'
  | 'bad-size'
  | 'bad-mode'
  | 'rejected'
  | 'unreachable'
  | 'timed-out'
  | 'no-artifact'
  | 'unwritable'
  | 'async-failed'

/** One written file of a generation. */
export interface ImageOutputFile {
  /** Absolute path written. */
  readonly path: string
  /** Workspace-relative POSIX path. */
  readonly relPath: string
  /** `composite`, `layer`, or `cutout`. */
  readonly role: 'composite' | 'layer' | 'cutout'
  /** Layer index for `role: "layer"`, absent otherwise. */
  readonly layer?: number
}

/** Result of one generation. */
export type ImageGenerationResult =
  | {
    readonly ok: true
    /** First written file, kept for single-output callers. */
    readonly path: string
    readonly relPath: string
    /** Every written file, in the model's answer order. */
    readonly files: readonly ImageOutputFile[]
    readonly bytes: number
    readonly width: number
    readonly height: number
    readonly size: string
    readonly tier: ImageTier | null
    readonly model: string
    readonly mode: ImageMode
    /** True when the answer carries an alpha channel. */
    readonly hasAlpha: boolean
    /** True when at least one reference image was sent (image-to-image). */
    readonly usedReference: boolean
    /** True when the answer came from the asynchronous task endpoints. */
    readonly usedAsync: boolean
    readonly durationMs: number
  }
  | { readonly ok: false; readonly reason: ImageFailureReason; readonly detail: string }

/** What one generation needs. */
export interface ImageGenerationRequest {
  /** Absolute workspace root the output path resolves against. */
  readonly workspaceRoot: string
  /** Output image path relative to the workspace root. */
  readonly outRelPath: string
  /** Prompt the gateway forwards to the model. */
  readonly prompt: string
  /** What the generation is for; defaults to `image`. */
  readonly mode?: ImageMode
  /** Canvas ratio; ignored when an explicit size is given. */
  readonly ratio?: SlideRatio
  /** Explicit `WIDTHxHEIGHT` override. */
  readonly size?: string
  /** Billed tier the page-model presets resolve against. */
  readonly tier?: ImageTier
  /** Reference images relative to the workspace root; presence switches to image-to-image. */
  readonly references?: readonly string[]
  /** Layer count for `mode: "layers"` (2–10). */
  readonly layers?: number
  /** Submit through the task endpoints instead of blocking on one request. */
  readonly async?: boolean
}

/** How the gateway is reached and which key authorizes it. */
export interface ImageGatewayConfig {
  /** Gateway root that already carries its API prefix. */
  readonly baseURL: string
  /** Credential reference holding the key, resolved once per generation. */
  readonly apiKeyEnv: string
  /** Model that renders a full page draft (`mode: "image"`). */
  readonly model: string
  /** Model that renders a transparent cutout (`mode: "cutout"`). */
  readonly cutoutModel: string
  /** Model that decomposes a page into layers (`mode: "layers"`). */
  readonly layersModel: string
  /** Request budget of one generation. */
  readonly timeoutMs: number
  /** Delay between two task reads on the asynchronous path. */
  readonly pollIntervalMs: number
  /** Append this package's per-mode instructions; turn off when the gateway aggregate adds them. */
  readonly appendModePrompts: boolean
}

/** Answer of one HTTP call, decoded for the caller. */
type Answer =
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly reason: ImageFailureReason; readonly detail: string }

/** Layer count the decomposition model accepts. */
const MIN_LAYERS = 2
const MAX_LAYERS = 10

/**
 * Whether a pixel size is one the gateway bills and will not normalized away.
 * @param size - `WIDTHxHEIGHT` as given.
 * @returns the parsed pair, or why the size is unusable.
 */
export function parseSize(
  size: string,
): { readonly ok: true; readonly width: number; readonly height: number; readonly tier: ImageTier }
| { readonly ok: false; readonly detail: string } {
  const match = /^(\d{2,5})\s*[x×]\s*(\d{2,5})$/u.exec(size.trim())
  if (match === null) return { ok: false, detail: `"${size}" is not a WIDTHxHEIGHT size` }
  const width = Number(match[1])
  const height = Number(match[2])
  if (width <= 0 || height <= 0) return { ok: false, detail: `"${size}" has a non-positive axis` }
  if (width % AXIS_GRID !== 0 || height % AXIS_GRID !== 0) {
    return { ok: false, detail: `each axis must be a multiple of ${AXIS_GRID} (got ${width}x${height})` }
  }
  const pixels = width * height
  const tier = (Object.entries(TIER_PIXELS) as [ImageTier, readonly [number, number]][])
    .find(([, [low, high]]) => pixels >= low && pixels <= high)
  // The tier lookup is also the billed-tier check: a size billed by no tier is refused here.
  if (tier === undefined) {
    const tiers = Object.entries(TIER_PIXELS).map(([name, [low, high]]) => `${name}: ${low}..${high} px`).join('、')
    return { ok: false, detail: `${width}x${height} (${pixels} px) is outside the billed tiers (${tiers})` }
  }
  return { ok: true, width, height, tier: tier[0] }
}

/**
 * Resolve the pixel size one page-model request generates at.
 * @param request - ratio, explicit size, and tier.
 * @returns the chosen size, or why none applies.
 */
export function resolveRequestedSize(
  request: Pick<ImageGenerationRequest, 'ratio' | 'size' | 'tier'>,
): { readonly ok: true; readonly size: string; readonly tier: ImageTier } | { readonly ok: false; readonly detail: string } {
  if (request.size !== undefined && request.size.trim() !== '') {
    const parsed = parseSize(request.size)
    if (!parsed.ok) return { ok: false, detail: parsed.detail }
    return { ok: true, size: `${parsed.width}x${parsed.height}`, tier: parsed.tier }
  }
  const tier = request.tier ?? '2k'
  const ratio = request.ratio ?? '16:9'
  const pair = RATIO_SIZES[ratio][tier]
  return { ok: true, size: `${pair[0]}x${pair[1]}`, tier }
}

/**
 * Resolve the pixel size a mode renders at.
 *
 * The page model bills two tiers; the cutout model renders at its native square;
 * the decomposition model takes the same framing at half the pixels unless a
 * caller asks for an explicit size.
 * @param request - mode, ratio, explicit size, and tier.
 * @returns the chosen size and the billed tier it belongs to (null when unbilled).
 */
export function resolveModeSize(
  request: Pick<ImageGenerationRequest, 'mode' | 'ratio' | 'size' | 'tier'>,
): { readonly ok: true; readonly size: string; readonly tier: ImageTier | null } | { readonly ok: false; readonly detail: string } {
  const mode = request.mode ?? 'image'
  // Pages always bill through the ratio and tier presets; only the asset modes pick their own framing.
  if (mode === 'image') return resolveRequestedSize(request)
  if (request.size !== undefined && request.size.trim() !== '') {
    const parsed = parseSize(request.size)
    if (!parsed.ok) return parsed
    return { ok: true, size: `${parsed.width}x${parsed.height}`, tier: parsed.tier }
  }
  const ratio = request.ratio ?? '16:9'
  const pair = mode === 'cutout' ? CUTOUT_SIZE : LAYER_SIZES[ratio]
  return { ok: true, size: `${pair[0]}x${pair[1]}`, tier: null }
}

/** MIME of a reference image, from its extension. */
function referenceMime(file: string): string {
  switch (path.extname(file).toLowerCase()) {
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg'
    case '.webp':
      return 'image/webp'
    case '.gif':
      return 'image/gif'
    default:
      return 'image/png'
  }
}

/** Width, height, and whether a payload carries an alpha channel, read from its header. */
function imageHeader(bytes: Buffer): { width: number; height: number; alpha: boolean } | null {
  if (bytes.length > 26 && bytes.toString('ascii', 1, 4) === 'PNG') {
    const colorType = bytes[25]
    return {
      width: bytes.readUInt32BE(16),
      height: bytes.readUInt32BE(20),
      alpha: colorType === 4 || colorType === 6,
    }
  }
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1
        continue
      }
      const marker = bytes.readUInt8(offset + 1)
      const length = bytes.readUInt16BE(offset + 2)
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: bytes.readUInt16BE(offset + 5), width: bytes.readUInt16BE(offset + 7), alpha: false }
      }
      offset += 2 + length
    }
    return null
  }
  if (bytes.length > 30 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
    const format = bytes.toString('ascii', 12, 16)
    if (format === 'VP8X') {
      const flags = bytes.readUInt8(20)
      return {
        width: 1 + bytes.readUIntLE(24, 3),
        height: 1 + bytes.readUIntLE(27, 3),
        alpha: (flags & 0x10) !== 0,
      }
    }
    if (format === 'VP8 ') {
      return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff, alpha: false }
    }
    if (format === 'VP8L') {
      const bits = bytes.readUInt32LE(21)
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1, alpha: (bits & 0x10000000) !== 0 }
    }
  }
  return null
}

/**
 * Client for the deployment's OpenAI-shaped image gateway.
 *
 * Text-to-image posts `size` (the only knob the gateway bills on) to
 * `/images/generations`; anything carrying reference images posts to
 * `/images/edits`, because the generations endpoint forces the text-to-image task
 * and silently drops references. Long generations can go through `/videos`, which
 * answers one task id immediately and reports the artifact once the task finishes,
 * so a slow render cannot hold a request open until it times out.
 */
export class ImageGateway {
  constructor(
    private readonly config: ImageGatewayConfig,
    private readonly assets: ResolvedPluginAssets | undefined,
    private readonly resolveKey: () => Promise<string | undefined>,
  ) {}

  /**
   * Report whether the gateway answers for the stored key, without generating.
   * @param signal - caller cancellation.
   * @returns `ok`, or the failure the probe settled on.
   */
  async probe(
    signal?: AbortSignal,
  ): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: ImageFailureReason; readonly detail: string }> {
    const key = await this.key()
    if (key === undefined) return { ok: false, reason: 'no-credential', detail: `no key is stored for ${this.config.apiKeyEnv}` }
    const answer = await this.request('GET', '/models', undefined, key, Math.min(this.config.timeoutMs, 15_000), signal)
    return answer.ok ? { ok: true } : { ok: false, reason: answer.reason, detail: answer.detail }
  }

  /**
   * Generate one or more images and write them inside the workspace.
   * @param request - prompt, mode, framing, and optional reference images.
   * @param signal - caller cancellation.
   * @returns the written files and their geometry, or why nothing was written.
   */
  async generate(request: ImageGenerationRequest, signal?: AbortSignal): Promise<ImageGenerationResult> {
    const started = Date.now()
    if (request.async === true && request.mode === 'layers') {
      return { ok: false, reason: 'bad-mode', detail: 'layered decomposition only runs on the synchronous endpoint' }
    }
    const mode = request.mode ?? 'image'
    const layers = request.layers ?? 2
    if (mode === 'layers' && (!Number.isInteger(layers) || layers < MIN_LAYERS || layers > MAX_LAYERS)) {
      return { ok: false, reason: 'bad-mode', detail: `layers must be an integer in ${MIN_LAYERS}..${MAX_LAYERS} (got ${String(request.layers)})` }
    }

    const resolved = resolveModeSize(request)
    if (!resolved.ok) return { ok: false, reason: 'bad-size', detail: resolved.detail }

    const key = await this.key()
    if (key === undefined) {
      return { ok: false, reason: 'no-credential', detail: `no key is stored for ${this.config.apiKeyEnv}` }
    }

    const model = mode === 'cutout' ? this.config.cutoutModel : mode === 'layers' ? this.config.layersModel : this.config.model
    const prompt = this.promptFor(mode, request.prompt)
    const references = request.references ?? []
    const body: Record<string, unknown> = { model, prompt, n: 1, size: resolved.size }
    let usedReference = false
    if (references.length > 0) {
      const encoded = await this.encodeReferences(request.workspaceRoot, references, signal)
      if (!encoded.ok) return { ok: false, reason: 'rejected', detail: encoded.detail }
      body.image = encoded.images
      usedReference = true
    }
    if (mode === 'layers') body.layers = layers

    const usedAsync = request.async === true
    const answer = usedAsync
      ? await this.generateAsync(body, usedReference ? 'i2i' : 't2i', key, signal)
      : await this.request('POST', usedReference || mode === 'layers' ? '/images/edits' : '/images/generations', body, key, this.config.timeoutMs, signal)
    if (!answer.ok) return { ok: false, reason: answer.reason, detail: answer.detail }

    const artifacts = artifactOf(answer.value)
    if (artifacts === undefined || artifacts.length === 0) {
      return { ok: false, reason: 'no-artifact', detail: 'the gateway answered neither a URL nor inline bytes' }
    }

    const planned = await this.planOutputs(request, mode, artifacts.length)
    if (!planned.ok) return { ok: false, reason: 'unwritable', detail: planned.detail }

    const files: ImageOutputFile[] = []
    let geometry: { width: number; height: number; alpha: boolean } | null = null
    let bytesTotal = 0
    for (const [index, artifact] of artifacts.entries()) {
      const bytes = artifact.bytes ?? await this.download(artifact.url, signal)
      if (bytes === undefined) return { ok: false, reason: 'unreachable', detail: 'the artifact URL could not be downloaded' }
      const target = planned.targets[index]
      if (target === undefined) break
      await mkdir(path.dirname(target.absolute), { recursive: true })
      try {
        await writeFile(target.absolute, bytes)
      } catch (cause) {
        return { ok: false, reason: 'unwritable', detail: cause instanceof Error ? cause.message : String(cause) }
      }
      bytesTotal += bytes.length
      geometry ??= imageHeader(bytes)
      files.push(target.file)
    }
    // `planOutputs` always names at least the requested path, and the first artifact is never
    // skipped, so the first written file is the answer's primary artifact.
    const primary = files[0] as ImageOutputFile

    const [fallbackWidth, fallbackHeight] = resolved.size.split('x')
    return {
      ok: true,
      path: primary.path,
      relPath: primary.relPath,
      files,
      bytes: bytesTotal,
      width: geometry?.width ?? Number(fallbackWidth),
      height: geometry?.height ?? Number(fallbackHeight),
      size: resolved.size,
      tier: resolved.tier,
      model,
      mode,
      hasAlpha: geometry?.alpha ?? false,
      usedReference,
      usedAsync,
      durationMs: Date.now() - started,
    }
  }

  /**
   * Compose the prompt the model receives.
   * @param mode - what the generation is for.
   * @param prompt - the caller's brief.
   * @returns the brief plus the mode instruction when this deployment adds it.
   */
  private promptFor(mode: ImageMode, prompt: string): string {
    if (mode === 'image' || !this.config.appendModePrompts) return prompt
    return `${prompt.trim()}\n\n${MODE_PROMPT_SUFFIX[mode]}`
  }

  /**
   * Name every output file before anything is written.
   * @param request - workspace, target path, and mode.
   * @param mode - what the generation is for.
   * @param count - how many artifacts the model returned.
   * @returns absolute paths with their roles, or why the paths do not resolve.
   */
  private async planOutputs(
    request: ImageGenerationRequest,
    mode: ImageMode,
    count: number,
  ): Promise<
    | { readonly ok: true; readonly targets: { readonly absolute: string; readonly file: ImageOutputFile }[] }
    | { readonly ok: false; readonly detail: string }
  > {
    const first = await resolveConfinedWorkspacePath(request.workspaceRoot, request.outRelPath).catch((cause: unknown) => ({
      error: cause instanceof Error ? cause.message : String(cause),
    }))
    if (typeof first !== 'string') return { ok: false, detail: first.error }
    const targets: { absolute: string; file: ImageOutputFile }[] = []
    // Relative paths come from the caller's own string: the absolute path may have been
    // resolved through symlinks (macOS /tmp → /private/tmp), which would make
    // path.relative() disagree with the path the caller asked for.
    const relBase = request.outRelPath.split(path.sep).join('/')
    const ext = path.posix.extname(relBase)
    const relStem = relBase.slice(0, relBase.length - ext.length)
    if (mode !== 'layers') {
      return {
        ok: true,
        targets: [{
          absolute: first,
          file: { path: first, relPath: relBase, role: mode === 'cutout' ? 'cutout' : 'composite' },
        }],
      }
    }
    const absoluteStem = first.slice(0, first.length - path.extname(first).length)
    for (let index = 0; index < count; index += 1) {
      const absolute = index === 0 ? first : `${absoluteStem}-layer${index}${path.extname(first)}`
      const relPath = index === 0 ? relBase : `${relStem}-layer${index}${ext}`
      targets.push({
        absolute,
        file: {
          path: absolute,
          relPath,
          role: index === 0 ? 'composite' : 'layer',
          ...index === 0 ? {} : { layer: index },
        },
      })
    }
    return { ok: true, targets }
  }

  /**
   * Run one generation through the task endpoints and wait for its artifact.
   * @param body - the generation body the synchronous endpoint would receive.
   * @param taskType - `t2i` or `i2i`; the gateway needs it stated explicitly.
   * @param key - bearer token.
   * @param signal - caller cancellation.
   * @returns the finished task's artifact answer, shaped like a synchronous one.
   */
  private async generateAsync(
    body: Record<string, unknown>,
    taskType: 't2i' | 'i2i',
    key: string,
    signal?: AbortSignal,
  ): Promise<Answer> {
    const submit = await this.request(
      'POST',
      '/videos',
      { ...body, metadata: { task_type: taskType } },
      key,
      Math.min(this.config.timeoutMs, 30_000),
      signal,
    )
    if (!submit.ok) return submit
    const taskId = typeof submit.value.id === 'string' ? submit.value.id : typeof submit.value.task_id === 'string' ? submit.value.task_id : undefined
    if (taskId === undefined) return { ok: false, reason: 'rejected', detail: 'the task endpoint answered no task id' }

    const deadline = Date.now() + this.config.timeoutMs
    let lastProgress = 0
    while (Date.now() < deadline) {
      await this.sleep(this.config.pollIntervalMs, signal)
      if (signal?.aborted === true) return { ok: false, reason: 'timed-out', detail: 'cancelled' }
      const read = await this.request('GET', `/videos/${encodeURIComponent(taskId)}`, undefined, key, Math.min(this.config.timeoutMs, 30_000), signal)
      if (!read.ok) return read
      const status = typeof read.value.status === 'string' ? read.value.status.toLowerCase() : ''
      const metadata = read.value.metadata
      const url = typeof metadata === 'object' && metadata !== null && typeof (metadata as { url?: unknown }).url === 'string'
        ? (metadata as { url: string }).url
        : ''
      if (status === 'completed' || status === 'succeeded' || status === 'success') {
        if (url === '') return { ok: false, reason: 'no-artifact', detail: `task ${taskId} completed without an artifact URL` }
        return { ok: true, value: { data: [{ url }] } }
      }
      if (status === 'failed' || status === 'cancelled' || status === 'canceled') {
        return { ok: false, reason: 'async-failed', detail: `task ${taskId} ended as ${status}` }
      }
      const progress = typeof read.value.progress === 'number' ? read.value.progress : lastProgress
      lastProgress = progress
    }
    return { ok: false, reason: 'timed-out', detail: `task ${taskId} did not finish within ${Math.round(this.config.timeoutMs / 1000)}s (last progress ${lastProgress}%)` }
  }

  /** Sleep between two task reads, honouring cancellation. */
  private async sleep(ms: number, signal?: AbortSignal): Promise<void> {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms)
      signal?.addEventListener('abort', () => {
        clearTimeout(timer)
        resolve()
      }, { once: true })
    })
  }

  /** Resolve the gateway key for one operation. */
  private async key(): Promise<string | undefined> {
    const value = await this.resolveKey()
    const trimmed = value?.trim() ?? ''
    return trimmed === '' ? undefined : trimmed
  }

  /**
   * Downscale each reference and inline it as a data URI.
   * @param workspaceRoot - workspace the paths resolve against.
   * @param references - reference paths relative to that workspace.
   * @param signal - caller cancellation.
   * @returns the encodable references, or why one could not be read.
   */
  private async encodeReferences(
    workspaceRoot: string,
    references: readonly string[],
    signal?: AbortSignal,
  ): Promise<{ readonly ok: true; readonly images: string[] } | { readonly ok: false; readonly detail: string }> {
    const images: string[] = []
    for (const rel of references) {
      let absolute: string
      try {
        absolute = await resolveConfinedWorkspacePath(workspaceRoot, rel)
      } catch (cause) {
        return { ok: false, detail: cause instanceof Error ? cause.message : String(cause) }
      }
      let bytes: Buffer
      try {
        bytes = await readFile(absolute)
      } catch (cause) {
        return { ok: false, detail: `reference ${rel} could not be read: ${cause instanceof Error ? cause.message : String(cause)}` }
      }
      const optimized = await optimizeSingleImage(
        { realPath: absolute, mtimeMs: 0, size: bytes.length, maxWidth: REFERENCE_MAX_EDGE, quality: 88 },
        this.assets,
        signal,
      )
      const payload = optimized?.bytes ?? bytes
      const mime = optimized?.mime ?? referenceMime(absolute)
      images.push(`data:${mime};base64,${payload.toString('base64')}`)
    }
    return { ok: true, images }
  }

  /** Fetch an artifact's bytes. */
  private async download(url: string, signal?: AbortSignal): Promise<Buffer | undefined> {
    try {
      const response = await fetch(url, signal === undefined ? {} : { signal })
      if (!response.ok) return undefined
      return Buffer.from(await response.arrayBuffer())
    } catch {
      return undefined
    }
  }

  /**
   * Perform one gateway call and decode its JSON.
   * @param method - HTTP method.
   * @param pathName - path under the gateway root, starting with a slash.
   * @param body - JSON body, omitted for reads.
   * @param key - bearer token.
   * @param timeoutMs - request budget.
   * @param signal - caller cancellation.
   * @returns the decoded object, or the normalized failure.
   */
  private async request(
    method: 'GET' | 'POST',
    pathName: string,
    body: Record<string, unknown> | undefined,
    key: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<Answer> {
    const controller = new AbortController()
    const timer = setTimeout(() =>{  controller.abort(new Error('timeout')) }, timeoutMs)
    const abort = (): void => {
      controller.abort(signal?.reason)
    }
    signal?.addEventListener('abort', abort, { once: true })
    const url = `${this.config.baseURL.replace(/\/+$/, '')}${pathName}`
    try {
      const response = await fetch(url, {
        method,
        headers: {
          authorization: `Bearer ${key}`,
          ...body === undefined ? {} : { 'content-type': 'application/json' },
        },
        ...body === undefined ? {} : { body: JSON.stringify(body) },
        redirect: 'error',
        signal: controller.signal,
      })
      const text = await response.text()
      if (!response.ok) {
        return { ok: false, ...failureOf(response.status, text) }
      }
      try {
        const parsed = JSON.parse(text) as unknown
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          return { ok: false, reason: 'no-artifact', detail: 'the gateway answered a non-object JSON body' }
        }
        return { ok: true, value: parsed as Record<string, unknown> }
      } catch {
        return { ok: false, reason: 'no-artifact', detail: 'the gateway answered a non-JSON body' }
      }
    } catch (cause) {
      if (controller.signal.aborted && !(signal?.aborted ?? false)) {
        return { ok: false, reason: 'timed-out', detail: `no answer within ${Math.round(timeoutMs / 1000)}s` }
      }
      if (signal?.aborted === true) {
        return { ok: false, reason: 'timed-out', detail: 'cancelled' }
      }
      return { ok: false, reason: 'unreachable', detail: cause instanceof Error ? cause.message : String(cause) }
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
    }
  }
}

/** Map one failed response to a reason and a message worth showing. */
function failureOf(status: number, text: string): { readonly reason: ImageFailureReason; readonly detail: string } {
  const message = errorMessageOf(text)
  if (status === 401 || status === 403) return { reason: 'unauthorized', detail: message }
  if (status === 400 || status === 413 || status === 422) return { reason: 'rejected', detail: message }
  if (status === 408 || status === 504) return { reason: 'timed-out', detail: message }
  return { reason: 'unreachable', detail: `${status}: ${message}` }
}

/** Extract the gateway's own message from an error body. */
function errorMessageOf(text: string): string {
  try {
    const parsed = JSON.parse(text) as { error?: { message?: unknown } }
    const message = parsed.error?.message
    if (typeof message === 'string' && message.trim() !== '') return message.trim()
  } catch {
    // A non-JSON error body is reported verbatim below.
  }
  return text.trim().slice(0, 600)
}

/** Read the artifacts a successful answer carries, in answer order. */
function artifactOf(value: Record<string, unknown>): { readonly url: string; readonly bytes?: Buffer }[] | undefined {
  const data = value.data
  if (!Array.isArray(data) || data.length === 0) return undefined
  const out: { url: string; bytes?: Buffer }[] = []
  for (const entry of data) {
    if (typeof entry !== 'object' || entry === null) continue
    const item = entry as { url?: unknown; b64_json?: unknown }
    if (typeof item.url === 'string' && item.url.trim() !== '') {
      out.push({ url: item.url.trim() })
    } else if (typeof item.b64_json === 'string' && item.b64_json.trim() !== '') {
      out.push({ url: '', bytes: Buffer.from(item.b64_json.trim(), 'base64') })
    }
  }
  return out.length === 0 ? undefined : out
}
