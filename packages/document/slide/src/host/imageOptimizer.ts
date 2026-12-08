/**
 * 预览用图片的 WebP 压缩：优先用随包 Python 脚本（Pillow），并用磁盘与内存两级缓存复用结果。
 * 压缩失败或环境缺 Pillow 时返回空结果，调用方回落到原图，预览不会因此失败。
 */

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'

import type { ResolvedPluginAssets } from './assets.ts'
import { resolvePythonBinFast } from './doctor.ts'

/**
 * 一张待压缩图片的元数据；键由路径、修改时间、大小与压缩参数一起决定，任一变化都重新压缩。
 */
export interface ImageOptimizeSpec {
  realPath: string
  mtimeMs: number
  size: number
  maxWidth?: number | undefined
  quality?: number | undefined
}

/** 压缩后的图片：MIME 固定为 `image/webp`，`bytes` 是可直接内联的编码结果。 */
export interface OptimizedImageResult {
  mime: string
  bytes: Buffer
}

const CACHE_DIR = join(tmpdir(), '@deepseek-ai/dsh-slide-img-cache-v1')
const MAX_MEM_ENTRIES = 128
const MIN_CONVERT_BYTES = 36 * 1024
const CONVERTIBLE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp'])

const memCache = new Map<string, OptimizedImageResult>()
const inFlight = new Map<string, Promise<OptimizedImageResult | null>>()
let pillowAvailable: boolean | null = null

function clampQuality(q: number | undefined): number {
  if (q === undefined || !Number.isFinite(q)) return 85
  return Math.max(40, Math.min(96, Math.round(q)))
}

function clampMaxWidth(w: number | undefined): number {
  if (w === undefined || !Number.isFinite(w) || w <= 0) return 0
  return Math.max(64, Math.min(4096, Math.round(w)))
}

/**
 * 生成压缩缓存的键。
 * @param spec - 图片元数据与压缩参数；宽度与质量会先被夹到允许区间。
 * @returns 供内存缓存与磁盘缓存共用的 SHA-1 键。
 */
export function buildOptimizeKey(spec: ImageOptimizeSpec): string {
  const maxW = clampMaxWidth(spec.maxWidth)
  const quality = clampQuality(spec.quality)
  return createHash('sha1')
    .update(`${spec.realPath}|${spec.mtimeMs}|${spec.size}|${maxW}|${quality}`)
    .digest('hex')
}

function getMemCache(key: string): OptimizedImageResult | undefined {
  const hit = memCache.get(key)
  if (hit !== undefined) {
    memCache.delete(key)
    memCache.set(key, hit)
  }
  return hit
}

function setMemCache(key: string, value: OptimizedImageResult): void {
  memCache.delete(key)
  memCache.set(key, value)
  for (const oldest of memCache.keys()) {
    if (memCache.size <= MAX_MEM_ENTRIES) break
    memCache.delete(oldest)
  }
}

function shouldAttemptOptimize(spec: ImageOptimizeSpec): boolean {
  const ext = extname(spec.realPath).toLowerCase()
  if (!CONVERTIBLE_EXTS.has(ext)) return false
  const maxW = clampMaxWidth(spec.maxWidth)
  if (maxW > 0) return true
  if (ext === '.webp') return false
  return spec.size >= MIN_CONVERT_BYTES
}

const PY_BATCH_WEBP_SCRIPT = `
import io, json, os, sys
try:
    from PIL import Image
except Exception:
    print(json.dumps({"pillow": False, "ok": []}))
    sys.exit(0)

payload = json.loads(sys.stdin.read() or "{}")
jobs = payload.get("jobs") or []
ok = []
for job in jobs:
    src = job.get("src")
    dst = job.get("dst")
    max_w = int(job.get("maxWidth") or 0)
    quality = int(job.get("quality") or 85)
    orig_size = int(job.get("origSize") or 0)
    if not src or not dst:
        continue
    try:
        with Image.open(src) as im:
            resized = False
            if max_w > 0 and im.width > max_w:
                new_h = max(1, round(im.height * max_w / im.width))
                im = im.resize((max_w, new_h), Image.Resampling.LANCZOS)
                resized = True
            if im.mode in ("P", "LA"):
                im = im.convert("RGBA")
            elif im.mode not in ("RGB", "RGBA"):
                im = im.convert("RGB")
            buf = io.BytesIO()
            im.save(buf, format="WEBP", quality=quality, method=4)
            data = buf.getvalue()
            if orig_size > 0 and len(data) >= orig_size:
                continue
            tmp = f"{dst}.{os.getpid()}.tmp"
            with open(tmp, "wb") as fh:
                fh.write(data)
            os.replace(tmp, dst)
            ok.append(job.get("key"))
    except Exception:
        continue

print(json.dumps({"pillow": True, "ok": ok}))
`.trim()

async function runPythonBatchWebp(
  pythonBin: string,
  jobs: Array<{ key: string; src: string; dst: string; maxWidth: number; quality: number; origSize: number }>,
  signal?: AbortSignal,
): Promise<{ pillow: boolean; okKeys: Set<string> }> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (val: { pillow: boolean; okKeys: Set<string> }) => {
      if (settled) return
      settled = true
      resolve(val)
    }

    const child = spawn(pythonBin, ['-c', PY_BATCH_WEBP_SCRIPT], {
      stdio: ['pipe', 'pipe', 'ignore'],
      signal,
    })
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish({ pillow: true, okKeys: new Set() })
    }, 15_000)

    let out = ''
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- no pipes when spawn fails early.
    child.stdout?.setEncoding('utf8')
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- same spawn-failure window as the encoding call above.
    child.stdout?.on('data', (chunk: string) => {
      out += chunk
    })
    child.on('error', () => {
      clearTimeout(timer)
      finish({ pillow: true, okKeys: new Set() })
    })
    child.on('close', () => {
      clearTimeout(timer)
      try {
        const parsed = JSON.parse(out.trim()) as { pillow?: boolean; ok?: string[] }
        finish({
          pillow: parsed.pillow !== false,
          okKeys: new Set(Array.isArray(parsed.ok) ? parsed.ok : []),
        })
      } catch {
        finish({ pillow: true, okKeys: new Set() })
      }
    })

    // oxlint-disable-next-line typescript/no-unnecessary-condition -- the child may exit before stdin is wired.
    child.stdin?.end(JSON.stringify({ jobs }))
  })
}

/**
 * 批量把工作区图片压成 WebP，命中缓存时直接复用。
 *
 * 结果表只包含压缩成功的条目；缺失的键由调用方回落到原图。
 * @param specs - 待压缩图片的元数据；同一键只压缩一次。
 * @param assets - 随包素材目录，用来定位压缩脚本；undefined 表示插件未带脚本，直接跳过。
 * @param signal - 调用方取消信号，会终止正在跑的压缩进程。
 * @returns 键到压缩结果的表，未命中表示该图仍用原文件。
 */
export async function optimizeImagesBatch(
  specs: ImageOptimizeSpec[],
  assets: ResolvedPluginAssets | undefined,
  signal?: AbortSignal,
): Promise<Map<string, OptimizedImageResult>> {
  const results = new Map<string, OptimizedImageResult>()
  if (specs.length === 0 || pillowAvailable === false) return results

  const uniqueSpecs = new Map<string, ImageOptimizeSpec>()
  for (const spec of specs) {
    if (!shouldAttemptOptimize(spec)) continue
    const key = buildOptimizeKey(spec)
    if (!uniqueSpecs.has(key)) {
      uniqueSpecs.set(key, spec)
    }
  }
  if (uniqueSpecs.size === 0) return results

  const missing: Array<{ key: string; spec: ImageOptimizeSpec; dst: string }> = []
  const awaitedPromises: Array<Promise<void>> = []

  for (const [key, spec] of uniqueSpecs) {
    const memHit = getMemCache(key)
    if (memHit !== undefined) {
      results.set(key, memHit)
      continue
    }
    const existingFlight = inFlight.get(key)
    if (existingFlight !== undefined) {
      awaitedPromises.push(
        existingFlight.then((res) => {
          if (res !== null) results.set(key, res)
        }),
      )
      continue
    }
    const dst = join(CACHE_DIR, `${key}.webp`)
    const diskStat = await stat(dst).catch(() => null)
    if (diskStat !== null && diskStat.isFile() && diskStat.size > 0) {
      const bytes = await readFile(dst).catch(() => null)
      if (bytes !== null && bytes.length > 0) {
        const entry: OptimizedImageResult = { mime: 'image/webp', bytes }
        setMemCache(key, entry)
        results.set(key, entry)
        continue
      }
    }
    missing.push({ key, spec, dst })
  }

  if (missing.length > 0 && assets !== undefined) {
    const pythonBin = await resolvePythonBinFast(assets, signal)
    if (pythonBin !== null) {
      await mkdir(CACHE_DIR, { recursive: true }).catch(() => {})
      const batchPromise = (async () => {
        const { pillow, okKeys } = await runPythonBatchWebp(
          pythonBin,
          missing.map(m => ({
            key: m.key,
            src: m.spec.realPath,
            dst: m.dst,
            maxWidth: clampMaxWidth(m.spec.maxWidth),
            quality: clampQuality(m.spec.quality),
            origSize: m.spec.size,
          })),
          signal,
        )
        if (!pillow) {
          pillowAvailable = false
        } else {
          pillowAvailable = true
        }
        const batchOut = new Map<string, OptimizedImageResult>()
        await Promise.all(
          missing.map(async (m) => {
            if (!okKeys.has(m.key)) return
            const bytes = await readFile(m.dst).catch(() => null)
            if (bytes !== null && bytes.length > 0) {
              const entry: OptimizedImageResult = { mime: 'image/webp', bytes }
              setMemCache(m.key, entry)
              batchOut.set(m.key, entry)
            }
          }),
        )
        return batchOut
      })()

      // The batch settles every failure it can meet, so a shared item promise never rejects.
      for (const m of missing) {
        const itemPromise = batchPromise
          .then(map => map.get(m.key) ?? null)
          .finally(() => {
            inFlight.delete(m.key)
          })
        inFlight.set(m.key, itemPromise)
      }

      const produced = await batchPromise
      for (const [key, val] of produced) {
        results.set(key, val)
      }
    }
  }

  if (awaitedPromises.length > 0) {
    await Promise.all(awaitedPromises)
  }
  return results
}

/**
 * 压缩单张图片。
 * @param spec - 图片元数据与压缩参数。
 * @param assets - 随包素材目录；undefined 时直接放弃压缩。
 * @param signal - 调用方取消信号。
 * @returns 压缩结果；未压缩或失败时为 null。
 */
export async function optimizeSingleImage(
  spec: ImageOptimizeSpec,
  assets: ResolvedPluginAssets | undefined,
  signal?: AbortSignal,
): Promise<OptimizedImageResult | null> {
  const key = buildOptimizeKey(spec)
  const map = await optimizeImagesBatch([spec], assets, signal)
  return map.get(key) ?? null
}
