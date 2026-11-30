/** Boot the materialized target runtime without access to a user's Harness profile. */

import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { readPrimaryRuntime, workspaceDependencyPaths } from '../../../packages/skill/tool-workspace-dependencies/src/index.ts'
import { DesktopHostProcess } from '../src/host-process.ts'
import { createPluginProfile } from '../src/project-manager.ts'
import type { DesktopRuntimeDescriptor } from '../src/runtime-tree.ts'

const OFFICE_SKILLS = ['office', 'office-docx', 'office-pptx', 'office-xlsx']
const OFFICE_SMOKE_TIMEOUT_MS = 120_000
// One request covers converter startup and response handling in addition to the engine deadline.
const OFFICE_REQUEST_TIMEOUT_MS = OFFICE_SMOKE_TIMEOUT_MS + 60_000
const OFFICE_SMOKE_PROFILE_PATCH = `- id: webserver
  config:
    host: 127.0.0.1
    port: 0
- id: office-kit
  config:
    timeoutMs: ${OFFICE_SMOKE_TIMEOUT_MS}
`

// Successful Intel runs finish every Office operation together in ~30s, so one operation still running at 45s is already
// the hang, while the engine — which kills at OFFICE_SMOKE_TIMEOUT_MS — still holds the process to sample.
const OFFICE_HANG_SAMPLE_AFTER_MS = 45_000
const OFFICE_ATTEMPTS = 2
const OFFICE_HANG_SAMPLE_LIMIT = 8

/** Per-attempt observers for Office smoke requests. */
export interface OfficeAttemptHooks {
  /** Called once per attempt if that attempt is still pending after hangAfterMs; awaited before the attempt's result is acted on. */
  onHang(attempt: number): Promise<void>
  /** Called before the retry, after a 504 on a non-final attempt. */
  onRetry(attempt: number, response: Response): void
}

/**
 * Fetch one Office smoke operation, retrying only an engine timeout response.
 * @param request - Starts one attempt; the argument is the 1-based attempt number.
 * @param hooks - Hang diagnostics and retry observers.
 * @param options - Retry count and per-attempt hang observation delay.
 * @returns The first non-retryable response or the final timeout response, with its body unread.
 */
export async function fetchOfficeWithRetry(
  request: (attempt: number) => Promise<Response>,
  hooks: OfficeAttemptHooks,
  options: { attempts: number; hangAfterMs: number },
): Promise<Response> {
  for (let attempt = 1; ; attempt += 1) {
    let pending = true
    let hang: Promise<void> | undefined
    const responsePromise = Promise.resolve().then(() => request(attempt))
    const timer = setTimeout(() => {
      if (!pending) return
      hang = Promise.resolve().then(() => hooks.onHang(attempt)).catch((error: unknown) => { console.warn(error) })
    }, options.hangAfterMs)
    void responsePromise.then(() => {
      pending = false
      clearTimeout(timer)
    }, () => {
      pending = false
      clearTimeout(timer)
    })
    let response: Response
    try {
      response = await responsePromise
    } catch (error) {
      if (hang !== undefined) await hang
      throw error
    }
    if (hang !== undefined) await hang
    if (response.status === 504 && attempt < options.attempts) {
      await response.text()
      hooks.onRetry(attempt, response)
      continue
    }
    return response
  }
}

/**
 * Select marker-rooted processes and their descendants from `ps` output.
 * @param psOutput - Output of `ps -axo pid=,ppid=,command=`.
 * @param marker - Text identifying root process commands.
 * @param limit - Maximum number of pids to return.
 * @returns Root pids followed by descendants in breadth-first order, de-duplicated and capped at `limit`.
 */
export function officeProcessTree(psOutput: string, marker: string, limit: number): number[] {
  const entries: { pid: number; ppid: number; command: string }[] = []
  for (const line of psOutput.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line)
    if (match === null) continue
    entries.push({ pid: Number(match[1]), ppid: Number(match[2]), command: match[3] ?? '' })
  }
  const children = new Map<number, number[]>()
  for (const entry of entries) {
    const siblings = children.get(entry.ppid) ?? []
    siblings.push(entry.pid)
    children.set(entry.ppid, siblings)
  }
  const selected: number[] = []
  const seen = new Set<number>()
  const queue = entries.filter(entry => entry.command.includes(marker)).map(entry => entry.pid)
  for (let index = 0; index < queue.length && selected.length < limit; index += 1) {
    const pid = queue[index]
    if (pid === undefined || seen.has(pid)) continue
    seen.add(pid)
    selected.push(pid)
    queue.push(...children.get(pid) ?? [])
  }
  return selected
}

function officeSmokeDiagnosticsDir(): string {
  return process.env.DSH_OFFICE_SMOKE_DIAGNOSTICS_DIR ?? join(tmpdir(), 'dsh-office-smoke-diagnostics')
}

async function captureOfficeHang(home: string, profile: string, label: string, attempt: number): Promise<void> {
  const dir = officeSmokeDiagnosticsDir()
  if (process.platform === 'win32') {
    console.log(`desktop runtime: ${label} still running after 45s; process sampling is not available on win32`)
    return
  }
  try {
    mkdirSync(dir, { recursive: true })
    const prefix = `${basename(home)}-${label}-attempt${attempt}`
    const environment = { PATH: process.env.PATH ?? '', LANG: 'C' }
    const snapshot = await promisify(execFile)('ps', ['-axo', 'pid=,ppid=,etime=,%cpu=,command='], {
      encoding: 'utf8', env: environment, timeout: 10_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024,
    })
    const tree = await promisify(execFile)('ps', ['-axo', 'pid=,ppid=,command='], {
      encoding: 'utf8', env: environment, timeout: 10_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024,
    })
    const pids = officeProcessTree(tree.stdout, profile, OFFICE_HANG_SAMPLE_LIMIT)
    const selected = new Set(pids)
    const lines = snapshot.stdout.split('\n').filter((line) => {
      const match = /^\s*(\d+)\s/.exec(line)
      return match !== null && selected.has(Number(match[1]))
    })
    writeFileSync(join(dir, `${prefix}-ps.txt`), ['  PID  PPID ELAPSED %CPU COMMAND', ...lines].join('\n') + '\n')
    let samples = 0
    if (process.platform === 'darwin') {
      // The engine is the process that hangs; sample it before the Host so it is still alive when its turn comes.
      const engine = new Set(tree.stdout.split('\n').flatMap((line) => {
        const match = /^\s*(\d+)\s+\d+\s+(.*)$/.exec(line)
        return match !== null && /libreoffice|soffice/iu.test(match[2] ?? '') ? [Number(match[1])] : []
      }))
      for (const pid of [...pids].sort((left, right) => Number(!engine.has(left)) - Number(!engine.has(right)))) {
        try {
          await promisify(execFile)('sample', [String(pid), '5', '-file', join(dir, `${prefix}-${pid}.sample.txt`)], {
            env: environment, timeout: 30_000, windowsHide: true,
          })
          samples += 1
        } catch (error) {
          console.warn(`desktop runtime: ${label} could not sample process ${pid}`, error)
        }
      }
    }
    console.log(`desktop runtime: ${label} still running after 45s; saved ${samples} process samples to ${dir}`)
  } catch (error) {
    console.warn(`desktop runtime: ${label} hang diagnostics capture failed`, error)
  }
}

/**
 * Require each bundled Office skill to be listed and loaded with a nonempty body.
 * @param results - Host probe results; `bytes` is the loaded body length, 0 when unlisted or not loaded.
 * @throws Error listing every result when a bundled Office skill is missing or empty.
 */
export function assertOfficeSkillsLoadable(results: ReadonlyArray<{ readonly name: string; readonly bytes: number }>): void {
  if (!OFFICE_SKILLS.every(name => results.some(skill => skill.name === name && skill.bytes > 0))) {
    throw new Error(`desktop runtime: packaged Office skills are not loadable: ${JSON.stringify(results)}`)
  }
}

/**
 * Check CLI package operations, Host startup, its frontend, external plugins, packaged Office skill loading,
 * and real Office rendering, conversion, and recalculation.
 * @param root - Materialized dsh resources.
 * @param node - Prepared target Electron executable.
 * @param runtime - Verified resource descriptor.
 * @param environment - Credential-scrubbed build environment and private native cache.
 * @param resourcesRuntime - Bundled interpreters outside the application archive.
 * @returns Resolves after checks and teardown; rejects on a check or teardown failure.
 */
export async function smokeDesktopRuntime(
  root: string, node: string, runtime: DesktopRuntimeDescriptor, environment: NodeJS.ProcessEnv, resourcesRuntime: string,
): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), 'dsh-desktop-smoke-'))
  const profile = join(home, 'profiles', 'desktop')
  const hostEnvironment = {
    ...Object.fromEntries(Object.entries(environment).filter(([name]) => !/^(?:npm|pnpm|corepack)_/iu.test(name))),
    DSH_HOME: home, HOME: home, USERPROFILE: home,
    XDG_CONFIG_HOME: home, XDG_CACHE_HOME: home, XDG_STATE_HOME: home,
    APPDATA: home, LOCALAPPDATA: home,
    npm_config_userconfig: join(home, 'npmrc'), npm_config_globalconfig: join(home, 'npmrc'),
    npm_config_store_dir: join(home, 'store'), npm_config_enable_global_virtual_store: 'false',
  }
  const host = new DesktopHostProcess(node, root, profile, undefined, hostEnvironment,
    undefined, join(resourcesRuntime, 'primary-runtime'),
    { pnpm: join(resourcesRuntime, 'primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.mjs'), nodeBin: join(resourcesRuntime, 'bin') })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    writeFileSync(join(home, 'npmrc'), '')
    createPluginProfile(profile)
    const pluginName = 'desktop-runtime-smoke-plugin'
    const plugin = join(home, pluginName)
    mkdirSync(plugin, { recursive: true })
    const installedName = 'desktop-installed-smoke-plugin'
    const installedPlugin = join(home, installedName)
    mkdirSync(installedPlugin)
    writeFileSync(join(installedPlugin, 'package.json'), JSON.stringify({
      name: installedName, version: '1.0.0', type: 'module', exports: './index.js', dsh: { bundle: { patch: './bundle.yml' } },
    }))
    writeFileSync(join(installedPlugin, 'index.js'), `
export function apply(ctx) {
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/desktop-smoke-installed',
    handler(_request, response) { response.end('installed plugin ready') } }))
}
`)
    writeFileSync(join(installedPlugin, 'bundle.yml'), `- insert:\n    - id: ${installedName}\n      name: ${installedName}\n      inject: [webServer]\n`)
    appendFileSync(join(profile, 'pnpm-workspace.yaml'), 'offline: true\nupdateNotifier: false\n')
    const cli = join(root, 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')
    const runCli = (args: string[]) => promisify(execFile)(node,
      ['--expose-internals', cli, 'plugin', '--profile', 'desktop', ...args],
      { cwd: home, env: { ...hostEnvironment, ELECTRON_RUN_AS_NODE: '1' }, timeout: 120_000, windowsHide: true })
    await runCli(['add', `file:${installedPlugin}`, '--offline', '--ignore-scripts'])
    const installedEntry = join(profile, 'node_modules', installedName, 'index.js')
    if (readFileSync(installedEntry, 'utf8') !== readFileSync(join(installedPlugin, 'index.js'), 'utf8')) {
      throw new Error('desktop runtime: CLI did not install the local plugin')
    }
    await runCli(['remove', installedName])
    if (existsSync(installedEntry)) throw new Error('desktop runtime: CLI did not remove the local plugin')
    console.log('desktop runtime: CLI offline plugin installation and removal passed')
    const primary = join(resourcesRuntime, 'primary-runtime')
    const dependencies = workspaceDependencyPaths(primary, await readPrimaryRuntime(primary))
    await promisify(execFile)(dependencies.python, ['-I', '-B',
      fileURLToPath(new URL('../tests/fixtures/office-conversion-inputs.py', import.meta.url)), home],
    { env: environment, timeout: 120_000, windowsHide: true })
    const inputs = ['docx', 'xlsx', 'pptx'].map(extension => ({ extension,
      bytes: readFileSync(join(home, `input.${extension}`)).toString('base64') }))
    const cordis = runtime.sharedPackages.find(entry => entry.name === '@deepseek-ai/cordis')
    if (cordis === undefined) throw new Error('desktop runtime: missing shared Cordis package')
    writeFileSync(join(plugin, 'package.json'), JSON.stringify({
      name: pluginName, version: '1.0.0', type: 'module', exports: './index.js',
      peerDependencies: { '@deepseek-ai/cordis': cordis.version }, dsh: { bundle: { patch: './bundle.yml' } },
    }))
    writeFileSync(join(plugin, 'index.js'), `
import { Context } from '@deepseek-ai/cordis'
import { inspect } from 'node:util'
import { readFile } from 'node:fs/promises'
function fail(response, error) {
  response.statusCode = error?.code === 'timeout' ? 504 : 500
  response.end(inspect(error, { depth: 5 }))
}
export function apply(ctx) {
  if (!(ctx instanceof Context)) throw new Error('desktop runtime: external plugin loaded another Cordis instance')
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/desktop-smoke',
    handler(_request, response) { response.end('plugin route ready') } }))
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/desktop-smoke-install',
    async handler(_request, response) {
      try {
        response.end(JSON.stringify(await ctx.pluginManager.installBundle(${JSON.stringify(installedPlugin)})))
      } catch (error) {
        response.statusCode = 500
        response.end(inspect(error, { depth: 5 }))
      }
    } }))
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/desktop-smoke-skills',
    async handler(_request, response) {
      try {
        const names = ${JSON.stringify(OFFICE_SKILLS)}
        const listed = new Set((await ctx.skills.list()).map(skill => skill.name))
        const loaded = await Promise.all(names.map(async name => {
          const skill = listed.has(name) ? await ctx.skills.get(name) : undefined
          return { name, bytes: skill?.content.length ?? 0 }
        }))
        response.end(JSON.stringify(loaded))
      } catch (error) {
        response.statusCode = 500
        response.end(inspect(error, { depth: 5 }))
      }
    } }))
  for (const input of ${JSON.stringify(inputs)}) {
    const bytes = Buffer.from(input.bytes, 'base64')
    const source = (operation) => ({ key: 'desktop-smoke-' + operation + '-' + input.extension, version: 'fixture', bytes: bytes.length,
      async read() { return { bytes, version: 'fixture' } } })
    ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/desktop-smoke-office/' + input.extension,
      async handler(_request, response) {
        try {
          const result = await ctx.officeKit.convert({ extension: input.extension, priority: 'foreground', source: source('pdf') })
          response.end(Buffer.from(result.pdf))
        } catch (error) {
          fail(response, error)
        }
      } }))
    ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/desktop-smoke-office-images/' + input.extension,
      async handler(_request, response) {
        try {
          const rendered = await ctx.officeKit.renderImages({ extension: input.extension, source: source('images'),
            maxImages: 4, maxPixels: 16777216, maxDimension: 8192, maxBytes: 64 * 1024 * 1024 })
          response.end(JSON.stringify(rendered.images.map(image => Buffer.from(image.png.subarray(0, 8)).toString('hex'))))
        } catch (error) {
          fail(response, error)
        }
      } }))
    ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/desktop-smoke-office-convert/' + input.extension,
      async handler(_request, response) {
        try {
          const format = { docx: 'odt', xlsx: 'ods', pptx: 'odp' }[input.extension]
          const converted = await ctx.officeKit.convertTo({ extension: input.extension, format,
            source: source('convert'), output: { owner: 'desktop-smoke', name: 'converted.' + format } })
          response.end((await readFile(converted.path)).subarray(0, 4).toString('hex'))
        } catch (error) {
          fail(response, error)
        }
      } }))
    if (input.extension === 'xlsx') {
      ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/desktop-smoke-office-recalculate/' + input.extension,
        async handler(_request, response) {
          try {
            const recalculated = await ctx.officeKit.recalculate({ extension: 'xlsx', format: 'xlsx', source: source('recalculate'),
              output: { owner: 'desktop-smoke', name: 'recalculated.xlsx' } })
            response.end((await readFile(recalculated.path)).subarray(0, 4).toString('hex'))
          } catch (error) {
            fail(response, error)
          }
        } }))
    }
  }
}
`)
    writeFileSync(join(plugin, 'bundle.yml'), '- insert:\n    - id: desktop-runtime-smoke-plugin\n      name: desktop-runtime-smoke-plugin\n      inject: [webServer, officeKit, pluginManager, skills]\n')
    cpSync(plugin, join(profile, 'node_modules', pluginName), { recursive: true })
    const manifest = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
      dsh: { profile: { bundles: string[] } }
    }
    manifest.dependencies = { ...manifest.dependencies, [pluginName]: `file:${plugin}` }
    manifest.dsh.profile.bundles.push(pluginName)
    writeFileSync(join(profile, 'package.json'), JSON.stringify(manifest))
    // Hosted Intel macOS runners can exceed the product's 60-second deadline even for the tiny xlsx fixture.
    // The smoke profile validates output correctness rather than interactive latency, so only it uses a longer deadline.
    writeFileSync(join(profile, 'cordis.patch.yml'), OFFICE_SMOKE_PROFILE_PATCH)
    const ready = await Promise.race([host.start(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => { reject(new Error('desktop runtime: Host readiness exceeded 120 seconds')) }, 120_000)
    })])
    clearTimeout(timer)
    const login = await fetch(ready.url, { redirect: 'manual' })
    const cookie = login.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
    const response = await fetch(new URL('/', ready.url), { headers: { cookie } })
    if (response.status !== 200 || !(await response.text()).includes('<html')) {
      throw new Error('desktop runtime: packaged frontend smoke failed')
    }
    const pluginResponse = await fetch(new URL('/desktop-smoke', ready.url), { headers: { cookie } })
    if (await pluginResponse.text() !== 'plugin route ready') throw new Error('desktop runtime: plugin HTTP route failed')
    const installation = await fetch(new URL('/desktop-smoke-install', ready.url), {
      headers: { cookie }, signal: AbortSignal.timeout(120_000),
    })
    const installationResult = await installation.text()
    const installed = await fetch(new URL('/desktop-smoke-installed', ready.url), { headers: { cookie } })
    if (!installation.ok || !installed.ok || await installed.text() !== 'installed plugin ready') {
      throw new Error(`desktop runtime: bundled pnpm plugin installation failed: ${installationResult}`)
    }
    const skills = await fetch(new URL('/desktop-smoke-skills', ready.url), { headers: { cookie }, signal: AbortSignal.timeout(120_000) })
    if (!skills.ok) throw new Error(`desktop runtime: Office skill loading failed: ${await skills.text()}`)
    const loadedSkills = await skills.json() as { name: string; bytes: number }[]
    assertOfficeSkillsLoadable(loadedSkills)
    console.log('desktop runtime: packaged Office skills listed and loaded')
    const officeDiagnosticsDir = officeSmokeDiagnosticsDir()
    const requestOffice = (url: URL, label: string) => fetchOfficeWithRetry(
      () => fetch(url, { headers: { cookie }, signal: AbortSignal.timeout(OFFICE_REQUEST_TIMEOUT_MS) }),
      {
        onHang: attempt => captureOfficeHang(home, profile, label, attempt),
        onRetry: (attempt) => {
          console.log(`::warning title=Office smoke retry::desktop runtime: ${label} timed out in LibreOffice (attempt ${attempt}); retrying once. Diagnostics: ${officeDiagnosticsDir}`)
        },
      },
      { attempts: OFFICE_ATTEMPTS, hangAfterMs: OFFICE_HANG_SAMPLE_AFTER_MS },
    )
    for (const { extension } of inputs) {
      const converted = await requestOffice(new URL(`/desktop-smoke-office/${extension}`, ready.url), `${extension}-pdf`)
      if (!converted.ok) throw new Error(`desktop runtime: ${extension} conversion failed: ${await converted.text()}`)
      const pdf = Buffer.from(await converted.arrayBuffer())
      if (!/^%PDF-\d\.\d/u.test(pdf.subarray(0, 8).toString())
        || !pdf.subarray(-1024).toString().trimEnd().endsWith('%%EOF')) {
        throw new Error(`desktop runtime: invalid ${extension} PDF output`)
      }
    }
    for (const { extension } of inputs) {
      const images = await requestOffice(new URL(`/desktop-smoke-office-images/${extension}`, ready.url), `${extension}-images`)
      if (!images.ok) throw new Error(`desktop runtime: ${extension} image rendering failed: ${await images.text()}`)
      const imageSignatures = await images.json() as string[]
      const converted = await requestOffice(new URL(`/desktop-smoke-office-convert/${extension}`, ready.url), `${extension}-convert`)
      if (!converted.ok) throw new Error(`desktop runtime: ${extension} Office conversion failed: ${await converted.text()}`)
      const convertedSignature = await converted.text()
      let recalculatedSignature: string | null = null
      if (extension === 'xlsx') {
        const recalculated = await requestOffice(new URL(`/desktop-smoke-office-recalculate/${extension}`, ready.url), `${extension}-recalculate`)
        if (!recalculated.ok) throw new Error(`desktop runtime: ${extension} Office recalculation failed: ${await recalculated.text()}`)
        recalculatedSignature = await recalculated.text()
      }
      // PNG images, then ZIP containers for OpenDocument and XLSX outputs.
      if (imageSignatures.length === 0 || imageSignatures.some(signature => signature !== '89504e470d0a1a0a')
        || convertedSignature !== '504b0304' || (extension === 'xlsx' ? recalculatedSignature !== '504b0304' : recalculatedSignature !== null)) {
        throw new Error(`desktop runtime: invalid ${extension} Office operation output: ${JSON.stringify({
          images: imageSignatures, converted: convertedSignature, recalculated: recalculatedSignature })}`)
      }
    }
    console.log('desktop runtime: DOCX, XLSX, PPTX to PDF, image rendering, conversion, and recalculation passed')
  } finally {
    clearTimeout(timer)
    try { await host.stop() } finally {
      await rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
    }
  }
}
