/** Trusted-window Chromium downloads and clipboard fallback reads. */
import { app, ipcMain, session } from 'electron'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { accessSync, constants, copyFileSync, linkSync, mkdirSync, rmdirSync, rmSync } from 'node:fs'
import { dirname, extname, join } from 'node:path'
import { resolveDragFileName } from '@deepseek-ai/dsh-util-file-drag'
import { randomUUID } from 'node:crypto'
import type { FileSaveResult } from '@deepseek-ai/dsh-client-ui-file-actions/types'
import { DESKTOP_IPC } from './ipc.ts'
import { resolveDurationMs } from './duration-env.ts'

/** @param value - untrusted IPC input. @returns captured URL and destination policy. */
function saveRequest(value: unknown): { url: URL; name?: string; mediaType?: string; mode: 'download' | 'saveAs' } {
  if (typeof value !== 'object' || value === null
    || !('url' in value) || typeof value.url !== 'string'
    || ('name' in value && typeof value.name !== 'string')
    || ('mediaType' in value && typeof value.mediaType !== 'string')
    || !('mode' in value) || (value.mode !== 'download' && value.mode !== 'saveAs')) throw new Error('Invalid file save request')
  const url = new URL(value.url)
  if (!['https:', 'http:', 'blob:', 'data:'].includes(url.protocol) || url.username || url.password) throw new Error('Unsupported file source')
  return { url, mode: value.mode,
    ...'name' in value ? { name: value.name as string } : {},
    ...'mediaType' in value ? { mediaType: value.mediaType as string } : {},
  }
}

/** Directory visible to the user for finished downloads. */
function downloadsDirectory(): string {
  const directory = app.getPath('downloads')
  accessSync(directory, constants.W_OK)
  return directory
}

/** UUID-only staging keeps partial bytes unambiguously owned by this process. */
function stagedDownloadPath(downloads: string): string {
  const staging = join(downloads, '.dsh-downloads')
  mkdirSync(staging, { recursive: true })
  return join(staging, randomUUID())
}

function errorCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}

function removeStagedDownload(path: string): void {
  try { rmSync(path, { force: true }) }
  catch (error) { console.warn('desktop file actions: could not remove a staged download', error) }
  try { rmdirSync(dirname(path)) }
  catch (error) {
    const code = errorCode(error)
    if (code !== 'ENOENT' && code !== 'ENOTEMPTY' && code !== 'EEXIST') {
      console.warn('desktop file actions: could not remove the download staging directory', error)
    }
  }
}

/**
 * Move a completed staging file into Downloads without replacing a path that appeared concurrently.
 * Hard-linking is atomic on the same volume and fails with EEXIST instead of overwriting; volumes without
 * hard links fall back to an exclusive copy, which still refuses to replace an existing destination.
 */
function publishCompletedDownload(stagedPath: string, downloads: string, name: string): string {
  const extension = extname(name)
  const stem = name.slice(0, name.length - extension.length)
  for (let index = 0; ; index++) {
    const candidateName = index === 0 ? `${stem}${extension}` : `${stem} (${index})${extension}`
    const destination = join(downloads, candidateName)
    try {
      linkSync(stagedPath, destination)
    } catch (error) {
      if (errorCode(error) === 'EEXIST') continue
      try {
        copyFileSync(stagedPath, destination, constants.COPYFILE_EXCL)
      } catch (copyError) {
        if (errorCode(copyError) === 'EEXIST') continue
        throw copyError
      }
    }
    removeStagedDownload(stagedPath)
    return destination
  }
}

/**
 * Install trusted-window original-file operations.
 * @param assertOwner - rejects shell pages, subframes, and unowned windows.
 * @param hostUrl - current application Host excluded from image reads.
 */
export function installFileActions(
  assertOwner: (event: IpcMainInvokeEvent) => BrowserWindow, hostUrl: () => string | undefined = () => undefined,
): void {
  const timeoutMs = resolveDurationMs(process.env, 'DSH_DESKTOP_IMAGE_READ_TIMEOUT_MS', 30_000)
  const maxBytes = Number(process.env.DSH_DESKTOP_IMAGE_READ_MAX_BYTES ?? 64 * 1024 * 1024)
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error('DSH_DESKTOP_IMAGE_READ_MAX_BYTES must be a positive integer')
  const pending = new Map<string, {
    event: IpcMainInvokeEvent
    owner: BrowserWindow
    request: ReturnType<typeof saveRequest>
    finish: (result: FileSaveResult | Error) => void
    started: () => void
    transferStarted: () => void
    item?: Electron.DownloadItem
  }>()
  session.defaultSession.on('will-download', (_event, item, contents) => {
    const url = item.getURLChain()[0]
    if (url === undefined || !new URL(url).hash.startsWith('#dsh-download=')) return
    const entry = pending.get(url)
    if (entry === undefined || entry.owner.webContents !== contents) { item.cancel(); return }
    entry.started()
    entry.item = item
    let stagedPath: string | undefined
    try {
      assertOwner(entry.event)
      const name = resolveDragFileName({
        name: entry.request.name ?? item.getFilename(),
        mediaType: item.getMimeType() || entry.request.mediaType || '',
      })
      const downloads = entry.request.mode === 'download' ? downloadsDirectory() : app.getPath('downloads')
      if (entry.request.mode === 'saveAs') {
        item.setSaveDialogOptions({ defaultPath: join(downloads, name), properties: ['showOverwriteConfirmation', 'createDirectory'] })
        let transferTimerStarted = false
        item.on('updated', () => {
          if (!transferTimerStarted && item.getSavePath()) {
            transferTimerStarted = true
            entry.transferStarted()
          }
        })
      } else {
        stagedPath = stagedDownloadPath(downloads)
        item.setSavePath(stagedPath)
      }
      item.once('done', (_event, state) => {
        try {
          if (state !== 'completed') {
            if (stagedPath !== undefined) removeStagedDownload(stagedPath)
            entry.finish(state === 'cancelled' ? { status: 'cancelled' } : new Error('File download interrupted'))
            return
          }
          if (!pending.has(url)) {
            if (stagedPath !== undefined) removeStagedDownload(stagedPath)
            return
          }
          assertOwner(entry.event)
          if (entry.request.mode === 'saveAs') {
            entry.finish({ status: 'saved', path: item.getSavePath() })
            return
          }
          if (stagedPath === undefined) throw new Error('File download staging unavailable')
          entry.finish({ status: 'saved', path: publishCompletedDownload(stagedPath, downloads, name) })
        } catch (error) {
          if (stagedPath !== undefined) removeStagedDownload(stagedPath)
          entry.finish(error instanceof Error ? error : new Error('File download unavailable'))
        }
      })
    } catch (error) {
      item.cancel()
      if (stagedPath !== undefined) removeStagedDownload(stagedPath)
      entry.finish(error instanceof Error ? error : new Error('File download unavailable'))
    }
  })
  const downloadTimeoutMs = resolveDurationMs(process.env, 'DSH_DESKTOP_FILE_DOWNLOAD_TIMEOUT_MS', 300_000)
  ipcMain.handle(DESKTOP_IPC.fileSave, (event, value: unknown): Promise<FileSaveResult> => {
    const owner = assertOwner(event)
    const request = saveRequest(value)
    // Fragments do not change the fetched resource; each native request has its own completion identity.
    request.url.hash = `dsh-download=${randomUUID()}`
    const url = request.url.href
    return new Promise((resolve, reject) => {
      const contents = owner.webContents
      const finish = (result: FileSaveResult | Error): void => {
        if (!pending.delete(url)) return
        clearTimeout(timer)
        owner.removeListener('closed', cancel)
        contents.removeListener('did-start-navigation', navigate)
        if (result instanceof Error) reject(result)
        else resolve(result)
      }
      const cancel = (): void => {
        const item = pending.get(url)?.item
        finish({ status: 'cancelled' })
        item?.cancel()
      }
      const navigate = (_event: Electron.Event, _url: string, inPlace: boolean, mainFrame: boolean): void => {
        if (mainFrame && !inPlace) cancel()
      }
      const expire = (): void => {
        const item = pending.get(url)?.item
        finish(new Error('File download timed out'))
        item?.cancel()
      }
      let timer = setTimeout(expire, downloadTimeoutMs)
      const transferStarted = (): void => {
        clearTimeout(timer)
        timer = setTimeout(expire, downloadTimeoutMs)
      }
      pending.set(url, { event, owner, request, finish, transferStarted, started: () => {
        clearTimeout(timer)
        if (request.mode === 'download') transferStarted()
      } })
      owner.once('closed', cancel)
      contents.on('did-start-navigation', navigate)
      try { contents.downloadURL(url) }
      catch (error) { finish(error instanceof Error ? error : new Error('File download unavailable')) }
    })
  })
  ipcMain.handle(DESKTOP_IPC.clipboardImageRead, async (event, value: unknown) => {
    const owner = assertOwner(event)
    if (typeof value !== 'string') throw new Error('Invalid image URL')
    const checkedUrl = (value: string): URL => {
      const url = new URL(value)
      const host = hostUrl()
      const application = host === undefined ? undefined : new URL(host)
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password
        || application !== undefined && url.port === application.port
        && (url.hostname === application.hostname || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
        throw new Error('Invalid image URL')
      }
      return url
    }
    let url = checkedUrl(value)
    const contents = owner.webContents
    const lifetime = new AbortController()
    const abort = (): void => { lifetime.abort() }
    owner.once('closed', abort)
    const navigate = (_event: Electron.Event, _url: string, inPlace: boolean, mainFrame: boolean): void => {
      if (mainFrame && !inPlace) abort()
    }
    contents.on('did-start-navigation', navigate)
    try {
      const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(timeoutMs)])
      let response: Response
      for (let redirects = 0; ; redirects++) {
        response = await fetch(url, { signal, redirect: 'manual', credentials: 'omit', referrerPolicy: 'no-referrer' })
        if (![301, 302, 303, 307, 308].includes(response.status)) break
        await response.body?.cancel()
        const location = response.headers.get('location')
        if (redirects >= 20 || location === null) throw new Error('Invalid image redirect')
        url = checkedUrl(new URL(location, url).href)
      }
      if (!response.ok) throw new Error('Original image unavailable')
      const reader = response.body?.getReader()
      if (reader === undefined) throw new Error('Original image unavailable')
      const chunks: Uint8Array[] = []
      let size = 0
      try {
        for (;;) {
          const chunk = await reader.read()
          if (chunk.done) break
          size += chunk.value.byteLength
          if (size > maxBytes) throw new Error('Original image exceeds the download limit')
          chunks.push(chunk.value)
        }
      } finally { await reader.cancel(); reader.releaseLock() }
      assertOwner(event)
      lifetime.signal.throwIfAborted()
      return { bytes: new Uint8Array(Buffer.concat(chunks)), mediaType: response.headers.get('content-type') ?? '' }
    } finally {
      owner.removeListener('closed', abort)
      contents.removeListener('did-start-navigation', navigate)
    }
  })
}
