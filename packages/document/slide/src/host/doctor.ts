import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'

import type { ResolvedPluginAssets } from './assets.ts'
import type { DoctorCheck, DoctorReport } from '../shared/types.ts'

const execFileAsync = promisify(execFile)

const REQUIRED_SCRIPTS = [
  'html_to_pptx.py',
  'deck_shell.py',
  'measure_slide_layout.py',
  'prepare_plate.py',
  'verify_deck.py',
] as const

interface PythonProbeOutput {
  version: string
  major: number
  minor: number
  pillow: boolean
  pptx: boolean
  playwright: boolean
  chromiumPath: string | null
  /** Browser the skill scripts would launch, found the same way they find it. */
  browserPath: string | null
}

const PYTHON_PROBE_SCRIPT = `
import json, sys, os
out = {
  "version": f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}",
  "major": sys.version_info.major,
  "minor": sys.version_info.minor,
  "pillow": False,
  "pptx": False,
  "playwright": False,
  "chromiumPath": None,
  "browserPath": None,
}
try:
  import PIL
  out["pillow"] = True
except Exception:
  pass
try:
  import pptx
  out["pptx"] = True
except Exception:
  pass
try:
  import playwright
  out["playwright"] = True
  from playwright.sync_api import sync_playwright
  try:
    with sync_playwright() as p:
      exe = p.chromium.executable_path
      if exe and os.path.exists(exe):
        out["chromiumPath"] = exe
  except Exception:
    pass
except Exception:
  pass
# The scripts resolve Chrome/Edge from the system installs and CHROME_BIN; ask them
# instead of trusting only Playwright's own browser cache.
scripts_dir = os.environ.get("SLIDE_SCRIPTS_DIR") or ""
if scripts_dir:
  try:
    sys.path.insert(0, scripts_dir)
    import _runtime_utils as ru
    out["browserPath"] = ru.find_browser()
  except Exception:
    pass
print(json.dumps(out))
`.trim()

/**
 * Interpreter candidates, most specific first.
 *
 * A packaged desktop launch inherits the session manager's environment, so a bare
 * `python3` can name the OS interpreter while the one carrying Pillow, python-pptx and
 * Playwright lives under a user-managed prefix. The absolute candidates cover those
 * installs, and an explicit `pythonPath` from configuration wins over all of them.
 */
function candidatePythonBins(explicit?: string): string[] {
  const list: string[] = []
  const configured = explicit?.trim() ?? ''
  if (configured !== '') list.push(configured)
  const envPy = (process.env.SLIDE_PYTHON)?.trim()
  if (envPy !== undefined && envPy !== '') list.push(envPy)
  list.push('python3', 'python')
  const home = process.env.HOME ?? ''
  if (home !== '') {
    list.push(
      `${home}/anaconda3/bin/python3`,
      `${home}/miniconda3/bin/python3`,
      `${home}/.pyenv/shims/python3`,
    )
  }
  list.push(
    '/opt/homebrew/bin/python3',
    '/opt/anaconda3/bin/python3',
    '/opt/miniconda3/bin/python3',
    '/usr/local/bin/python3',
    '/Library/Frameworks/Python.framework/Versions/Current/bin/python3',
    '/usr/bin/python3',
  )
  return [...new Set(list)]
}

async function probePython(
  bin: string,
  scriptsDir: string,
  signal?: AbortSignal,
): Promise<PythonProbeOutput | null> {
  try {
    const { stdout } = await execFileAsync(bin, ['-c', PYTHON_PROBE_SCRIPT], {
      timeout: 8000,
      signal,
      env: { ...process.env, SLIDE_SCRIPTS_DIR: scriptsDir },
    })
    const parsed = JSON.parse(stdout.trim()) as PythonProbeOutput
    if (typeof parsed.version === 'string') return parsed
    return null
  } catch {
    return null
  }
}

let cachedBestPython:
  | { key: string; value: { bin: string; probe: PythonProbeOutput } | null; expiresAt: number }
  | null = null
let cachedFastPython: { key: string; bin: string | null; expiresAt: number } | null = null

function pythonCacheKey(assets: ResolvedPluginAssets): string {
  return `${assets.pluginRoot}|${process.env.SLIDE_PYTHON ?? ''}`
}

/**
 * 为只用标准库的脚本（如 deck_shell.py）找一个 Python 3.10+ 解释器，不探测 Pillow、Playwright 或浏览器驱动。
 * @param assets - 随包素材目录，参与缓存键。
 * @param signal - 调用方取消信号，会中断候选探测。
 * @param explicit - 配置指定的解释器路径，优先于自动发现。
 * @returns 可用解释器路径；都没找到时为 null，并短暂缓存以免反复探测。
 */
export async function resolvePythonBinFast(
  assets: ResolvedPluginAssets,
  signal?: AbortSignal,
  explicit?: string,
): Promise<string | null> {
  const key = `${pythonCacheKey(assets)}|${explicit ?? ''}`
  const now = Date.now()
  if (cachedFastPython !== null && cachedFastPython.key === key && cachedFastPython.expiresAt > now) {
    return cachedFastPython.bin
  }
  if (cachedBestPython !== null && cachedBestPython.key === key && cachedBestPython.expiresAt > now) {
    return cachedBestPython.value?.bin ?? null
  }
  for (const bin of candidatePythonBins(explicit)) {
    try {
      const { stdout } = await execFileAsync(
        bin,
        ['-c', "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')"],
        { timeout: 3000, signal },
      )
      const [maj = Number.NaN, min = Number.NaN] = stdout.trim().split('.').map(s => Number.parseInt(s, 10))
      if (Number.isFinite(maj) && Number.isFinite(min) && (maj > 3 || (maj === 3 && min >= 10))) {
        cachedFastPython = { key, bin, expiresAt: now + 60_000 }
        return bin
      }
    } catch {
      // try next candidate
    }
  }
  cachedFastPython = { key, bin: null, expiresAt: now + 15_000 }
  return null
}

/**
 * 找一个装齐 Pillow、python-pptx 与 Playwright 的解释器，供渲染与核验脚本使用。
 * @param assets - 随包素材目录，参与缓存键。
 * @param signal - 调用方取消信号，会中断候选探测。
 * @param options - 是否绕过缓存，以及配置指定的解释器路径。
 * @returns 选中的解释器与其探测结果；一个都不合格时返回第一个候选作为降级，找不到时为 null。
 */
export async function resolveBestPython(
  assets: ResolvedPluginAssets,
  signal?: AbortSignal,
  options?: { forceRefresh?: boolean; explicit?: string | undefined },
): Promise<{ bin: string; probe: PythonProbeOutput } | null> {
  const key = `${pythonCacheKey(assets)}|${options?.explicit ?? ''}`
  const now = Date.now()
  if (
    !options?.forceRefresh &&
    cachedBestPython !== null &&
    cachedBestPython.key === key &&
    cachedBestPython.expiresAt > now
  ) {
    return cachedBestPython.value
  }
  let fallback: { bin: string; probe: PythonProbeOutput } | null = null
  for (const bin of candidatePythonBins(options?.explicit)) {
    const probe = await probePython(bin, assets.scriptsDir, signal)
    if (probe === null) continue
    const isPy310 = probe.major > 3 || (probe.major === 3 && probe.minor >= 10)
    if (isPy310 && probe.pillow && probe.pptx && probe.playwright) {
      const result = { bin, probe }
      cachedBestPython = { key, value: result, expiresAt: now + 60_000 }
      return result
    }
    if (fallback === null) {
      fallback = { bin, probe }
    }
  }
  cachedBestPython = { key, value: fallback, expiresAt: now + 30_000 }
  return fallback
}

/**
 * 跑一次环境体检：技能脚本、解释器与依赖库，配置了生图网关时再探一次连通性。
 * @param options - 随包素材目录、取消信号、网关探测与展示用信息，以及配置的解释器路径。
 * @returns 逐项结论；`ok` 为 true 只要求必需项可用，网关不通记为 warn。
 */
export async function runEnvironmentDoctor(options: {
  assets: ResolvedPluginAssets
  signal?: AbortSignal | undefined
  /** Probes the image gateway; omitted when the plugin has no gateway configured. */
  probeImage?: (() => Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string; readonly detail: string }>) | undefined
  /** Model id the image tool submits, shown in the report. */
  imageModel?: string | undefined
  /** Credential reference the gateway key is read from, shown in the report. */
  imageKeyRef?: string | undefined
  /** Configured interpreter path, preferred over discovery. */
  pythonPath?: string | undefined
}): Promise<DoctorReport> {
  const { assets, signal } = options
  const checks: DoctorCheck[] = []

  // 1. Skill & scripts
  const missingScripts = REQUIRED_SCRIPTS.filter(
    name => !existsSync(join(assets.scriptsDir, name)),
  )
  checks.push(
    missingScripts.length === 0
      ? {
        id: 'scripts',
        label: 'slide 脚本',
        status: 'ok',
        detail: `已就绪（${REQUIRED_SCRIPTS.length} 个核心脚本，目录：${assets.scriptsDir}）`,
      }
      : {
        id: 'scripts',
        label: 'slide 脚本',
        status: 'missing',
        detail: `缺少脚本: ${missingScripts.join(', ')}`,
        fixHint: '请检查插件包内的 skill/scripts/ 目录是否完整',
      },
  )

  // 2. Python + Pillow + python-pptx + Playwright/Chromium
  const py = await resolveBestPython(assets, signal, { forceRefresh: true, explicit: options.pythonPath })
  if (py === null) {
    checks.push({
      id: 'python',
      label: 'Python 3.10+',
      status: 'missing',
      detail: '未检测到可用 Python 3.10+ 运行时',
      fixHint: '安装 Python 3.10+ 或设置环境变量 SLIDE_PYTHON',
    })
    checks.push({
      id: 'python-deps',
      label: 'Pillow / python-pptx / Playwright',
      status: 'missing',
      detail: '因缺少 Python 运行时跳过依赖检查',
      fixHint: 'pip install pillow python-pptx playwright && playwright install chromium',
    })
  } else {
    const pyOk = py.probe.major > 3 || (py.probe.major === 3 && py.probe.minor >= 10)
    checks.push({
      id: 'python',
      label: 'Python 3.10+',
      status: pyOk ? 'ok' : 'warn',
      detail: `Python ${py.probe.version} (${py.bin})`,
      ...(pyOk ? {} : { fixHint: '建议升级至 Python 3.10+' }),
    })

    const missingLibs: string[] = []
    if (!py.probe.pillow) missingLibs.push('Pillow')
    if (!py.probe.pptx) missingLibs.push('python-pptx')
    if (!py.probe.playwright) missingLibs.push('playwright')

    if (missingLibs.length > 0) {
      checks.push({
        id: 'python-deps',
        label: '渲染与 PPTX 依赖',
        status: 'missing',
        detail: `缺少: ${missingLibs.join(', ')}`,
        fixHint: `${py.bin} -m pip install pillow python-pptx playwright && ${py.bin} -m playwright install chromium`,
      })
    } else {
      const browser = py.probe.browserPath ?? py.probe.chromiumPath
      checks.push(
        browser === null
          ? {
            id: 'python-deps',
            label: '渲染与 PPTX 依赖',
            status: 'warn',
            detail: 'Pillow / python-pptx / playwright 已安装，但没有可用的 Chrome/Chromium 浏览器',
            fixHint: `安装 Chrome，或执行 ${py.bin} -m playwright install chromium，或设置 CHROME_BIN`,
          }
          : {
            id: 'python-deps',
            label: '渲染与 PPTX 依赖',
            status: 'ok',
            detail: `Pillow、python-pptx、Playwright 已就绪；渲染浏览器：${browser}`,
          },
      )
    }
  }

  // 3. Image gateway: endpoint reachability and the stored key it authorizes with.
  if (options.probeImage !== undefined) {
    const probe = await options.probeImage()
    checks.push(
      probe.ok
        ? {
          id: 'image-gateway',
          label: '生图网关',
          status: 'ok',
          detail: `已连通（模型 ${options.imageModel ?? '未配置'}，凭据 ${options.imageKeyRef ?? '未配置'}）`,
        }
        : {
          id: 'image-gateway',
          label: '生图网关',
          status: probe.reason === 'no-credential' ? 'missing' : 'warn',
          detail: probe.detail,
          fixHint:
              probe.reason === 'no-credential'
                ? `在设置里配置凭据 ${options.imageKeyRef ?? 'AURORA_API_KEY'}`
                : '检查网关地址与网络连通性',
        },
    )
  }

  const ok = checks.every(c => c.status !== 'missing')

  return {
    ok,
    pythonBin: py?.bin ?? null,
    skillDir: assets.skillDir,
    checks,
  }
}
