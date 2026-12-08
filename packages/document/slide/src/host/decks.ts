/**
 * 画稿目录的读取与路径约束：扫描、越界防护、图片解码，以及把 HTML 的样式与图片内联成单文件。
 * 所有对外路径都先经过 `resolveConfinedWorkspacePath` 收敛到工作区内部。
 */

import { existsSync } from 'node:fs'
import { lstat, readdir, readFile, readlink, realpath, stat } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'

import type { ResolvedPluginAssets } from './assets.ts'
import {
  buildOptimizeKey,
  optimizeImagesBatch,
  optimizeSingleImage,
  type ImageOptimizeSpec,
  type OptimizedImageResult,
} from './imageOptimizer.ts'
import type {
  DeckHtmlPreviewResult,
  DeckSlideInfo,
  DeckSummary,
  WorkspaceImageResult,
} from '../shared/types.ts'

const IGNORED_DIRS = new Set([
  '.git',
  '.next',
  '.venv',
  '.cache',
  '.oil-ppt',
  'node_modules',
  '__pycache__',
  'slide',
  'dsh-plugin',
  'skill',
  'landing',
  'research',
  'evals',
  'tests',
  'docs',
  'scripts',
])

const IMAGE_EXTENSIONS = new Set(['.png', '.webp', '.jpg', '.jpeg', '.svg', '.gif'])
const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.gif': 'image/gif',
}

const MAX_IMAGE_BYTES = 15 * 1024 * 1024
const MAX_SCAN_DEPTH = 3

function toPosix(p: string): string {
  return p.split(sep).join('/')
}

/**
 * 取引用的路径部分，去掉查询串与片段。
 * @param raw - HTML 或 CSS 里写下的引用。
 * @returns 去掉 `?` 与 `#` 之后的部分，已去掉首尾空白。
 */
function stripQueryAndHash(raw: string): string {
  const marker = raw.search(/[?#]/u)
  return (marker === -1 ? raw : raw.slice(0, marker)).trim()
}

/**
 * 读取正则里的必选分组。
 * @param match - 匹配结果。
 * @param index - 分组序号；该分组没有 `?` 修饰，匹配成功时总有文本。
 * @returns 该分组的文本。
 */
function capture(match: RegExpMatchArray, index: number): string {
  // 下标访问在 noUncheckedIndexedAccess 下是可选类型，而必选分组不会缺失。
  return match[index] as string
}

/**
 * 校验工作区是绝对路径且不含 NUL 字节。
 * @param workspaceRoot - 请求方给的工作区路径。
 * @returns 去掉首尾空白后的绝对路径。
 * @throws 路径为空、不是绝对路径或含 NUL 字节时抛错。
 */
export function assertAbsoluteWorkspace(workspaceRoot: string): string {
  const trimmed = workspaceRoot.trim()
  if (trimmed === '' || !isAbsolute(trimmed)) {
    throw new Error(`Invalid workspaceRoot (must be an absolute path): "${workspaceRoot}"`)
  }
  if (trimmed.includes('\0')) {
    throw new Error('Invalid workspaceRoot containing NUL byte')
  }
  return resolve(trimmed)
}

/**
 * 把工作区相对路径解析成绝对路径，并保证结果仍在工作区内，挡住 `..` 穿越与符号链接逃逸。
 * @param workspaceRoot - 画稿所在工作区的绝对路径。
 * @param relPath - 相对工作区根的路径；绝对路径与含 NUL 字节的输入都拒绝。
 * @returns 解析并校验后的绝对路径。
 * @throws 路径越出工作区或目标无法解析时抛错。
 */
export async function resolveConfinedWorkspacePath(
  workspaceRoot: string,
  relPath: string,
): Promise<string> {
  const normalizedRoot = assertAbsoluteWorkspace(workspaceRoot)
  const cleaned = relPath.replace(/\\/g, '/').trim()
  if (cleaned === '' || cleaned.includes('\0') || cleaned.startsWith('/')) {
    throw new Error(`Invalid workspace-relative path: "${relPath}"`)
  }
  const realRoot = await realpath(normalizedRoot)
  const candidate = resolve(realRoot, cleaned)
  if (candidate !== realRoot && !candidate.startsWith(`${realRoot}${sep}`)) {
    throw new Error(`Path escapes workspace: "${relPath}"`)
  }
  const isInside = (target: string) =>
    target === realRoot || target.startsWith(`${realRoot}${sep}`)

  const assertNearestExistingAncestorInside = async (target: string): Promise<void> => {
    let cur = dirname(target)
    // The target sits inside `realRoot`, which exists, so the walk stops there long before `/`.
    while (!existsSync(cur)) cur = dirname(cur)
    const realAnc = await realpath(cur)
    if (!isInside(realAnc)) {
      throw new Error(`Symlink escapes workspace: "${relPath}"`)
    }
  }

  if (existsSync(candidate)) {
    const realTarget = await realpath(candidate)
    if (!isInside(realTarget)) {
      throw new Error(`Symlink escapes workspace: "${relPath}"`)
    }
    return realTarget
  }

  // Handle dangling symlinks (including multi-hop chains) and symlinked parent directories
  let current = candidate
  for (let hop = 0; hop < 16; hop += 1) {
    let lst
    try {
      lst = await lstat(current)
    } catch (err) {
      // A catch binding is any thrown value, including null, so the code is read structurally.
      const code = (err as { code?: string }).code
      if (code === 'ENOENT') {
        await assertNearestExistingAncestorInside(current)
        return current
      }
      throw err
    }
    if (!lst.isSymbolicLink()) {
      const realTarget = await realpath(current)
      if (!isInside(realTarget)) {
        throw new Error(`Symlink escapes workspace: "${relPath}"`)
      }
      return realTarget
    }
    const linkTarget = await readlink(current)
    const resolvedLink = resolve(dirname(current), linkTarget)
    if (!isInside(resolvedLink)) {
      throw new Error(`Symlink escapes workspace: "${relPath}"`)
    }
    current = resolvedLink
  }
  throw new Error(`Symlink loop or excessive indirection: "${relPath}"`)
}

function parseSlideNumber(filename: string): number | null {
  // A directory entry name is at most 255 bytes, so a digit run in it always fits a number.
  const match = filename.match(/(?:^|[_-])(?:s|slide)[_-]?0*(\d+)/i)
  if (match !== null) return Number.parseInt(capture(match, 1), 10)
  const leading = filename.match(/^0*(\d+)[_.-]/)
  if (leading !== null) return Number.parseInt(capture(leading, 1), 10)
  return null
}

const OVERVIEW_GRID = /(?:^|[._-])(\d+)[x×](\d+)(?=$|[._-])/i

function isOverviewFilename(filename: string): boolean {
  const lower = filename.toLowerCase()
  return (
    OVERVIEW_GRID.test(lower) ||
    lower.includes('overview') ||
    lower.includes('contact-sheet') ||
    lower.includes('grid')
  )
}

function isIgnoredAuxImage(filename: string): boolean {
  const stem = filename.slice(0, -extname(filename).length).toLowerCase()
  return /(?:^|[._-])(?:brand|swatch|compare|preview|full|bg-plate|style-ref)(?=$|[._-])|[._-]ref$/.test(stem)
}

function labelForSlide(
  filename: string,
  slideNumber: number | null,
  kind: 'slide' | 'overview' | 'verify' | 'explore',
): string {
  if (kind === 'overview') {
    const grid = filename.match(OVERVIEW_GRID)
    return grid ? `${grid[1]}×${grid[2]} 总览` : '总览'
  }
  if (kind === 'verify' || kind === 'explore') return filename.replace(/\.[^.]+$/, '')
  if (slideNumber !== null) {
    return `第 ${slideNumber} 页`
  }
  return filename.replace(/\.[^.]+$/, '')
}

async function listImagesInDir(
  workspaceRoot: string,
  dirPath: string,
  forceKind?: 'verify' | 'explore',
): Promise<DeckSlideInfo[]> {
  if (!existsSync(dirPath)) return []
  const entries = await readdir(dirPath, { withFileTypes: true }).catch(() => [])
  const items: DeckSlideInfo[] = []

  for (const entry of entries) {
    if (!entry.isFile()) continue
    const ext = extname(entry.name).toLowerCase()
    if (!IMAGE_EXTENSIONS.has(ext) || ext === '.svg') continue
    if (forceKind !== 'verify' && isIgnoredAuxImage(entry.name)) continue

    const abs = join(dirPath, entry.name)
    const relPath = toPosix(relative(workspaceRoot, abs))
    const info = await stat(abs).catch(() => null)
    if (info === null) continue

    const kind: 'slide' | 'overview' | 'verify' | 'explore' =
      forceKind === 'verify'
        ? 'verify'
        : forceKind === 'explore'
          ? 'explore'
          : isOverviewFilename(entry.name)
            ? 'overview'
            : 'slide'
    const slideNumber = kind === 'slide' ? parseSlideNumber(entry.name) : null

    items.push({
      name: entry.name,
      relPath,
      label: labelForSlide(entry.name, slideNumber, kind),
      slideNumber,
      kind,
      sizeBytes: info.size,
      mtimeMs: info.mtimeMs,
    })
  }

  items.sort((a, b) => {
    if (a.slideNumber !== null && b.slideNumber !== null && a.slideNumber !== b.slideNumber) {
      return a.slideNumber - b.slideNumber
    }
    if (a.slideNumber !== null && b.slideNumber === null) return -1
    if (a.slideNumber === null && b.slideNumber !== null) return 1
    return a.name.localeCompare(b.name, undefined, { numeric: true })
  })

  return items
}

async function findPptxInDist(
  workspaceRoot: string,
  deckDir: string,
): Promise<{ relPath: string; mtimeMs: number } | null> {
  const distDir = join(deckDir, 'dist')
  if (!existsSync(distDir)) return null
  const entries = await readdir(distDir, { withFileTypes: true }).catch(() => [])
  // `rank` orders a timestamp tie: the canonical `deck.pptx` build sorts before any other.
  const pptxFiles: Array<{ relPath: string; mtimeMs: number; rank: number }> = []
  for (const entry of entries) {
    if (!entry.isFile() || extname(entry.name).toLowerCase() !== '.pptx') continue
    if (entry.name.startsWith('~$')) continue
    const abs = join(distDir, entry.name)
    const info = await stat(abs).catch(() => null)
    if (info === null) continue
    pptxFiles.push({
      relPath: toPosix(relative(workspaceRoot, abs)),
      mtimeMs: info.mtimeMs,
      rank: entry.name === 'deck.pptx' ? 0 : 1,
    })
  }
  pptxFiles.sort((a, b) => {
    if (a.mtimeMs !== b.mtimeMs) return b.mtimeMs - a.mtimeMs
    if (a.rank !== b.rank) return a.rank - b.rank
    return a.relPath.localeCompare(b.relPath)
  })
  const top = pptxFiles[0]
  if (top === undefined) return null
  return { relPath: top.relPath, mtimeMs: top.mtimeMs }
}

async function inspectDeckDir(
  workspaceRoot: string,
  deckDir: string,
): Promise<DeckSummary | null> {
  const refDirs = [join(deckDir, 'assets', 'reference'), join(deckDir, 'reference')]
  let rawRefImages: DeckSlideInfo[] = []
  for (const refDir of refDirs) {
    const found = await listImagesInDir(workspaceRoot, refDir)
    if (found.length > 0) {
      rawRefImages = found
      break
    }
  }

  const exploreSlides = await listImagesInDir(
    workspaceRoot,
    join(deckDir, 'assets', 'explore'),
    'explore',
  )

  const htmlAbs = join(deckDir, 'web', 'index.html')
  const htmlInfo = existsSync(htmlAbs) ? await stat(htmlAbs).catch(() => null) : null
  const pptx = await findPptxInDist(workspaceRoot, deckDir)

  if (
    rawRefImages.length === 0 &&
    exploreSlides.length === 0 &&
    htmlInfo === null &&
    pptx === null
  ) {
    return null
  }

  const overview = rawRefImages.find(img => img.kind === 'overview') ?? null
  const slides = rawRefImages.filter(img => img.kind === 'slide')
  const verifyImages = await listImagesInDir(workspaceRoot, join(deckDir, 'verify'), 'verify')

  const rel = toPosix(relative(workspaceRoot, deckDir))
  const relPath = rel === '' ? '.' : rel
  const name = relPath === '.' ? basename(workspaceRoot) : basename(deckDir)

  const mtimes: number[] = []
  for (const img of rawRefImages) mtimes.push(img.mtimeMs)
  for (const img of exploreSlides) mtimes.push(img.mtimeMs)
  for (const img of verifyImages) mtimes.push(img.mtimeMs)
  if (htmlInfo !== null) mtimes.push(htmlInfo.mtimeMs)
  if (pptx !== null) mtimes.push(pptx.mtimeMs)
  // The emptiness guard above requires one of these sources, so the list is never empty.
  const latestMs = Math.max(...mtimes)

  const htmlRelPath = htmlInfo !== null ? toPosix(relative(workspaceRoot, htmlAbs)) : null
  const pptxRelPath = pptx?.relPath ?? null
  const pptxStale =
    htmlInfo !== null && pptx !== null ? htmlInfo.mtimeMs > pptx.mtimeMs + 1000 : false

  return {
    id: relPath,
    name,
    relPath,
    absPath: deckDir,
    slides,
    exploreSlides,
    overview,
    verifyImages,
    htmlRelPath,
    pptxRelPath,
    htmlUpdatedAt: htmlInfo !== null ? new Date(htmlInfo.mtimeMs).toISOString() : null,
    pptxUpdatedAt: pptx !== null ? new Date(pptx.mtimeMs).toISOString() : null,
    pptxStale,
    updatedAt: new Date(latestMs).toISOString(),
  }
}

/**
 * 扫描工作区根及其下三层目录里的画稿，按最近修改时间排序。
 * @param workspaceRoot - 要扫描的工作区绝对路径。
 * @returns 画稿摘要列表；目录不存在时返回空列表。
 */
export async function scanWorkspaceDecks(workspaceRoot: string): Promise<DeckSummary[]> {
  const root = assertAbsoluteWorkspace(workspaceRoot)
  if (!existsSync(root)) return []

  const found: DeckSummary[] = []

  async function walk(dir: string, depth: number): Promise<void> {
    const deck = await inspectDeckDir(root, dir)
    if (deck !== null) {
      found.push(deck)
      if (dir !== root) return
    }

    if (depth >= MAX_SCAN_DEPTH) return
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (entry.name.startsWith('.') || IGNORED_DIRS.has(entry.name)) continue
      if (
        entry.name === 'assets' ||
        entry.name === 'reference' ||
        entry.name === 'media' ||
        entry.name === 'derived' ||
        entry.name === 'web' ||
        entry.name === 'dist' ||
        entry.name === 'verify' ||
        entry.name === 'brand' ||
        entry.name === 'plates' ||
        entry.name === 'spec'
      ) {
        continue
      }
      await walk(join(dir, entry.name), depth + 1)
    }
  }

  await walk(root, 0)

  found.sort((a, b) => {
    const tDiff = Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
    if (tDiff !== 0) return tDiff
    return a.relPath.localeCompare(b.relPath)
  })

  return found
}

/**
 * 读取工作区内的图片转成 data URL，必要时按宽度与质量压缩。
 * @param workspaceRoot - 画稿所在工作区的绝对路径。
 * @param relPath - 图片相对工作区根的路径。
 * @param options - 压缩参数、随包素材目录（决定 WebP 压缩脚本位置）与取消信号。
 * @returns 图片的 MIME 与 data URL；文件缺失、扩展名不支持或过大时 `found` 为 false。
 */
export async function readWorkspaceImageDataUrl(
  workspaceRoot: string,
  relPath: string,
  options?: {
    maxWidth?: number | undefined
    quality?: number | undefined
    assets?: ResolvedPluginAssets | undefined
    signal?: AbortSignal | undefined
  },
): Promise<WorkspaceImageResult> {
  try {
    const absPath = await resolveConfinedWorkspacePath(workspaceRoot, relPath)
    if (!existsSync(absPath)) {
      return { found: false, relPath, mime: '', dataUrl: '', error: 'File not found' }
    }
    const ext = extname(absPath).toLowerCase()
    const mime = MIME_BY_EXT[ext]
    if (mime === undefined) {
      return { found: false, relPath, mime: '', dataUrl: '', error: 'Unsupported image extension' }
    }
    const info = await stat(absPath)
    if (!info.isFile() || info.size > MAX_IMAGE_BYTES) {
      return { found: false, relPath, mime: '', dataUrl: '', error: 'File is not a readable image under 15MB' }
    }
    if (options?.assets !== undefined) {
      const optimized = await optimizeSingleImage(
        {
          realPath: absPath,
          mtimeMs: info.mtimeMs,
          size: info.size,
          maxWidth: options.maxWidth,
          quality: options.quality ?? 85,
        },
        options.assets,
        options.signal,
      )
      if (optimized !== null) {
        return {
          found: true,
          relPath,
          mime: optimized.mime,
          dataUrl: `data:${optimized.mime};base64,${optimized.bytes.toString('base64')}`,
        }
      }
    }
    const bytes = await readFile(absPath)
    return {
      found: true,
      relPath,
      mime,
      dataUrl: `data:${mime};base64,${bytes.toString('base64')}`,
    }
  } catch (error) {
    return {
      found: false,
      relPath,
      mime: '',
      dataUrl: '',
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

function isExternalOrSpecialUrl(raw: string): boolean {
  const s = raw.trim()
  return (
    s === '' ||
    s.startsWith('#') ||
    s.startsWith('data:') ||
    s.startsWith('blob:') ||
    s.startsWith('http://') ||
    s.startsWith('https://') ||
    s.startsWith('//')
  )
}

async function resolveConfinedDeckAsset(
  deckRealRoot: string,
  baseDir: string,
  rawRef: string,
): Promise<string | null> {
  const cleaned = stripQueryAndHash(rawRef)
  if (cleaned === '' || cleaned.includes('\0') || isExternalOrSpecialUrl(cleaned)) {
    return null
  }
  const candidate = resolve(baseDir, cleaned)
  if (candidate !== deckRealRoot && !candidate.startsWith(`${deckRealRoot}${sep}`)) {
    return null
  }
  if (!existsSync(candidate)) return null
  const realTarget = await realpath(candidate).catch(() => null)
  if (realTarget === null) return null
  if (realTarget !== deckRealRoot && !realTarget.startsWith(`${deckRealRoot}${sep}`)) {
    return null
  }
  return realTarget
}

interface InlinedHtmlCacheEntry {
  deps: Array<{ path: string; mtimeMs: number; size: number }>
  result: DeckHtmlPreviewResult
}

const MAX_INLINED_HTML_CACHE = 6
const inlinedHtmlCache = new Map<string, InlinedHtmlCacheEntry>()

async function isCacheEntryFresh(entry: InlinedHtmlCacheEntry): Promise<boolean> {
  for (const dep of entry.deps) {
    const info = await stat(dep.path).catch(() => null)
    if (info === null || !info.isFile() || info.mtimeMs !== dep.mtimeMs || info.size !== dep.size) {
      return false
    }
  }
  return true
}

function setInlinedHtmlCache(key: string, entry: InlinedHtmlCacheEntry): void {
  inlinedHtmlCache.delete(key)
  inlinedHtmlCache.set(key, entry)
  const overflow = [...inlinedHtmlCache.keys()].slice(
    0,
    Math.max(0, inlinedHtmlCache.size - MAX_INLINED_HTML_CACHE),
  )
  for (const stale of overflow) inlinedHtmlCache.delete(stale)
}

const INLINE_WEBP_QUALITY = 86

async function inlineAssetUrl(
  deckRealRoot: string,
  baseDir: string,
  rawRef: string,
  cache: Map<string, string>,
  depMap: Map<string, { mtimeMs: number; size: number }>,
  preOptimized?: Map<string, OptimizedImageResult>,
): Promise<string | null> {
  const realTarget = await resolveConfinedDeckAsset(deckRealRoot, baseDir, rawRef)
  if (realTarget === null) return null
  const cached = cache.get(realTarget)
  if (cached !== undefined) return cached

  const ext = extname(realTarget).toLowerCase()
  const mime = MIME_BY_EXT[ext]
  if (mime === undefined) return null
  const info = await stat(realTarget).catch(() => null)
  if (info === null || !info.isFile() || info.size > MAX_IMAGE_BYTES) return null

  depMap.set(realTarget, { mtimeMs: info.mtimeMs, size: info.size })
  if (preOptimized !== undefined) {
    const optKey = buildOptimizeKey({
      realPath: realTarget,
      mtimeMs: info.mtimeMs,
      size: info.size,
      quality: INLINE_WEBP_QUALITY,
    })
    const hit = preOptimized.get(optKey)
    if (hit !== undefined) {
      const dataUrl = `data:${hit.mime};base64,${hit.bytes.toString('base64')}`
      cache.set(realTarget, dataUrl)
      return dataUrl
    }
  }
  const bytes = await readFile(realTarget)
  const dataUrl = `data:${mime};base64,${bytes.toString('base64')}`
  cache.set(realTarget, dataUrl)
  return dataUrl
}

async function collectCssAssetSpecs(
  cssText: string,
  deckRealRoot: string,
  cssDir: string,
  specsByPath: Map<string, ImageOptimizeSpec>,
): Promise<void> {
  const matches = [...cssText.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi)]
  for (const m of matches) {
    const rawUrl = capture(m, 2)
    const realTarget = await resolveConfinedDeckAsset(deckRealRoot, cssDir, rawUrl)
    if (realTarget === null || specsByPath.has(realTarget)) continue
    const ext = extname(realTarget).toLowerCase()
    if (MIME_BY_EXT[ext] === undefined) continue
    const info = await stat(realTarget).catch(() => null)
    if (info === null || !info.isFile() || info.size > MAX_IMAGE_BYTES) continue
    specsByPath.set(realTarget, {
      realPath: realTarget,
      mtimeMs: info.mtimeMs,
      size: info.size,
      quality: INLINE_WEBP_QUALITY,
    })
  }
}

async function rewriteCssAssetUrls(
  cssText: string,
  deckRealRoot: string,
  cssDir: string,
  cache: Map<string, string>,
  depMap: Map<string, { mtimeMs: number; size: number }>,
  preOptimized?: Map<string, OptimizedImageResult>,
): Promise<string> {
  const matches = [...cssText.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi)]
  if (matches.length === 0) return cssText

  let out = ''
  let cursor = 0
  for (const m of matches) {
    const start = m.index
    const full = m[0]
    const quote = m[1] || '"'
    const rawUrl = capture(m, 2)
    out += cssText.slice(cursor, start)
    const inlined = await inlineAssetUrl(deckRealRoot, cssDir, rawUrl, cache, depMap, preOptimized)
    out += inlined !== null ? `url(${quote}${inlined}${quote})` : full
    cursor = start + full.length
  }
  out += cssText.slice(cursor)
  return out
}

async function buildInlinedDeckHtml(
  workspaceRoot: string,
  deckRelPath: string,
  options: {
    stripScripts: boolean
    assets?: ResolvedPluginAssets | undefined
    signal?: AbortSignal | undefined
  },
): Promise<DeckHtmlPreviewResult> {
  const normalizedDeck = deckRelPath.trim() === '' ? '.' : deckRelPath.trim()
  const root = assertAbsoluteWorkspace(workspaceRoot)
  const deckAbs =
    normalizedDeck === '.'
      ? root
      : await resolveConfinedWorkspacePath(root, normalizedDeck)
  const deckRealRoot = await realpath(deckAbs)
  const htmlAbs = join(deckRealRoot, 'web', 'index.html')
  const htmlRelPath = toPosix(relative(root, htmlAbs))

  const htmlStat = await stat(htmlAbs).catch(() => null)
  if (htmlStat === null || !htmlStat.isFile()) {
    return {
      found: false,
      deckRelPath: normalizedDeck,
      htmlRelPath,
      slideCount: 0,
      html: '',
      error: `Missing HTML deck entry: ${htmlRelPath}`,
    }
  }

  const optMode = options.assets !== undefined ? 'webp' : 'raw'
  const cacheKey = `${htmlAbs}:${options.stripScripts ? 'preview' : 'standalone'}:${optMode}`
  const existing = inlinedHtmlCache.get(cacheKey)
  if (existing !== undefined && (await isCacheEntryFresh(existing))) {
    // Refresh LRU order
    setInlinedHtmlCache(cacheKey, existing)
    return { ...existing.result, deckRelPath: normalizedDeck, htmlRelPath }
  }

  const htmlDir = dirname(htmlAbs)
  const assetCache = new Map<string, string>()
  const depMap = new Map<string, { mtimeMs: number; size: number }>([
    [htmlAbs, { mtimeMs: htmlStat.mtimeMs, size: htmlStat.size }],
  ])
  let html = await readFile(htmlAbs, 'utf8')

  // 1. Collect linked stylesheets & pre-scan all local images so WebP conversion runs in ONE batch
  const linkMatches = [...html.matchAll(/<link\b[^>]*rel=["']stylesheet["'][^>]*>/gi)]
  const resolvedLinks: Array<{ tag: string; href: string; cssAbs: string; cssRaw: string }> = []
  for (const m of linkMatches) {
    const tag = m[0]
    const hrefMatch = tag.match(/\bhref=(["'])([^"']+)\1/i)
    const href = hrefMatch?.[2]
    if (href === undefined || isExternalOrSpecialUrl(href)) continue
    const cssAbs = await resolveConfinedDeckAsset(deckRealRoot, htmlDir, href)
    if (cssAbs === null || extname(cssAbs).toLowerCase() !== '.css') continue
    const cssInfo = await stat(cssAbs).catch(() => null)
    if (cssInfo === null || !cssInfo.isFile()) continue
    const cssRaw = await readFile(cssAbs, 'utf8').catch(() => null)
    if (cssRaw === null) continue
    depMap.set(cssAbs, { mtimeMs: cssInfo.mtimeMs, size: cssInfo.size })
    resolvedLinks.push({ tag, href, cssAbs, cssRaw })
  }

  let preOptimized: Map<string, OptimizedImageResult> | undefined
  if (options.assets !== undefined) {
    const specsByPath = new Map<string, ImageOptimizeSpec>()
    for (const link of resolvedLinks) {
      await collectCssAssetSpecs(link.cssRaw, deckRealRoot, dirname(link.cssAbs), specsByPath)
    }
    await collectCssAssetSpecs(html, deckRealRoot, htmlDir, specsByPath)
    const attrScan = [...html.matchAll(/\b(src|poster|xlink:href|href)=(["'])([^"']+)\2/gi)]
    for (const m of attrScan) {
      const rawUrl = capture(m, 3)
      const ext = extname(stripQueryAndHash(rawUrl)).toLowerCase()
      if (!IMAGE_EXTENSIONS.has(ext) || isExternalOrSpecialUrl(rawUrl)) continue
      const realTarget = await resolveConfinedDeckAsset(deckRealRoot, htmlDir, rawUrl)
      if (realTarget === null || specsByPath.has(realTarget)) continue
      const info = await stat(realTarget).catch(() => null)
      if (info === null || !info.isFile() || info.size > MAX_IMAGE_BYTES) continue
      specsByPath.set(realTarget, {
        realPath: realTarget,
        mtimeMs: info.mtimeMs,
        size: info.size,
        quality: INLINE_WEBP_QUALITY,
      })
    }
    if (specsByPath.size > 0) {
      preOptimized = await optimizeImagesBatch([...specsByPath.values()], options.assets, options.signal)
    }
  }

  for (const link of resolvedLinks) {
    const cssRewritten = await rewriteCssAssetUrls(
      link.cssRaw,
      deckRealRoot,
      dirname(link.cssAbs),
      assetCache,
      depMap,
      preOptimized,
    )
    html = html.replace(link.tag, `<style data-inlined-href="${link.href}">${cssRewritten}</style>`)
  }

  // 2. Rewrite url(...) inside inline <style> blocks and style="..." attributes
  html = await rewriteCssAssetUrls(html, deckRealRoot, htmlDir, assetCache, depMap, preOptimized)

  // 3. Inline relative src="..." / xlink:href="..." / href="..." for image assets
  const attrMatches = [...html.matchAll(/\b(src|poster|xlink:href|href)=(["'])([^"']+)\2/gi)]
  if (attrMatches.length > 0) {
    let rebuilt = ''
    let cursor = 0
    for (const m of attrMatches) {
      const start = m.index
      const full = m[0]
      const attrName = capture(m, 1)
      const quote = capture(m, 2)
      const rawUrl = capture(m, 3)
      rebuilt += html.slice(cursor, start)
      const ext = extname(stripQueryAndHash(rawUrl)).toLowerCase()
      if (IMAGE_EXTENSIONS.has(ext) && !isExternalOrSpecialUrl(rawUrl)) {
        const inlined = await inlineAssetUrl(deckRealRoot, htmlDir, rawUrl, assetCache, depMap, preOptimized)
        rebuilt += inlined !== null ? `${attrName}=${quote}${inlined}${quote}` : full
      } else {
        rebuilt += full
      }
      cursor = start + full.length
    }
    rebuilt += html.slice(cursor)
    html = rebuilt
  }

  // 4. Strip <script> blocks only for sandboxed preview; keep interactive deck navigation for standalone HTML export
  if (options.stripScripts) {
    html = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
  }

  // Count `.slide` elements
  const slideMatches = html.match(/class=(["'])[^"']*\bslide\b[^"']*\1/gi)
  const slideCount = slideMatches?.length ?? 0

  const result: DeckHtmlPreviewResult = {
    found: true,
    deckRelPath: normalizedDeck,
    htmlRelPath,
    slideCount,
    html,
  }
  setInlinedHtmlCache(cacheKey, {
    deps: [...depMap.entries()].map(([path, meta]) => ({ path, ...meta })),
    result,
  })
  return result
}

/**
 * 读取画稿的 `web/index.html`，把本地样式表与图片内联成 `data:` URI，并去掉交互脚本，
 * 让预览在 `dsh web` 与桌面端渲染一致。
 * @param workspaceRoot - 画稿所在工作区的绝对路径。
 * @param deckRelPath - 画稿相对路径；空串表示工作区根就是画稿。
 * @param options - 随包素材目录（品牌素材内联）与取消信号。
 * @returns 内联后的 HTML；文件缺失时 `found` 为 false 并给出原因。
 */
export async function readDeckHtmlPreview(
  workspaceRoot: string,
  deckRelPath: string,
  options?: { assets?: ResolvedPluginAssets | undefined; signal?: AbortSignal | undefined },
): Promise<DeckHtmlPreviewResult> {
  return buildInlinedDeckHtml(workspaceRoot, deckRelPath, {
    stripScripts: true,
    assets: options?.assets,
    signal: options?.signal,
  })
}

/**
 * 生成可离线打开的单文件 HTML：样式与图片内联成 `data:` URI，同时保留翻页键盘与导航脚本。
 * @param workspaceRoot - 画稿所在工作区的绝对路径。
 * @param deckRelPath - 画稿相对路径；空串表示工作区根就是画稿。
 * @param options - 随包素材目录与取消信号。
 * @returns 单文件 HTML；缺失与失败语义与 `readDeckHtmlPreview` 一致。
 */
export async function readStandaloneDeckHtml(
  workspaceRoot: string,
  deckRelPath: string,
  options?: { assets?: ResolvedPluginAssets | undefined; signal?: AbortSignal | undefined },
): Promise<DeckHtmlPreviewResult> {
  return buildInlinedDeckHtml(workspaceRoot, deckRelPath, {
    stripScripts: false,
    assets: options?.assets,
    signal: options?.signal,
  })
}
