/** Dynamic iridescent placeholder card and media-type badge for chat image/video/music/speech generation. */
import { useEffect, useState } from 'react'
import { TextShimmer } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { MediaCallProgress } from '@deepseek-ai/dsh-suanli-media-tasks/types'
import css from './MediaGeneratingPlaceholder.module.css'

/** Media kinds rendered by inline chat generation cards. */
export type PlaceholderMediaKind = 'image' | 'video' | 'music' | 'speech'

/** Reads live progress for an active chat generation tool call, or returns null when unavailable. */
export type ReadMediaProgress = (callId: string) => Promise<MediaCallProgress | null>

/** Props for the in-progress media placeholder card. */
export interface MediaGeneratingPlaceholderProps {
  readonly kind: PlaceholderMediaKind
  readonly callId: string
  readonly args?: unknown
  readonly readProgress?: ReadMediaProgress | undefined
  readonly t: TranslateNS<'gatewayStatus'>
}

/** Poll interval for live Host progress while the placeholder is mounted. */
const PROGRESS_POLL_MS = 1500
/** Maximum placeholder tiles rendered for a multi-image call. */
const MAX_TILES = 4

/**
 * Parse a ratio hint (e.g. `"16:9"`, `"9:16"`, `"竖屏"`) into placeholder tile dimensions.
 * @param kind - media kind.
 * @param raw - raw `aspect_ratio` argument, if provided.
 * @returns CSS width and height in pixels.
 */
function tileDimensions(kind: PlaceholderMediaKind, raw: unknown): { readonly width: number; readonly height: number } {
  if (kind === 'music') return { width: 280, height: 132 }
  if (kind === 'speech') return { width: 280, height: 118 }
  const defaultSize = kind === 'video' ? { width: 280, height: 158 } : { width: 216, height: 216 }
  if (typeof raw !== 'string') return defaultSize
  const text = raw.trim().toLowerCase()
  if (text === '') return defaultSize
  if (text.includes('竖') || text.includes('portrait') || text.includes('vertical')) return { width: 156, height: 256 }
  if (text.includes('横') || text.includes('landscape') || text.includes('wide')) return { width: 280, height: 158 }
  const match = /^(\d+(?:\.\d+)?)\s*[:/x×]\s*(\d+(?:\.\d+)?)$/u.exec(text)
  if (match === null) return defaultSize
  const w = Number(match[1])
  const h = Number(match[2])
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return defaultSize
  const ratio = w / h
  if (ratio >= 1.2) {
    const width = 280
    return { width, height: Math.max(120, Math.min(240, Math.round(width / ratio))) }
  }
  if (ratio <= 0.85) {
    const height = 256
    return { width: Math.max(132, Math.min(220, Math.round(height * ratio))), height }
  }
  return { width: 216, height: 216 }
}

/** Read one field from either a streaming PartialArguments view or a plain object. */
function readArg(raw: unknown, key: string): unknown {
  if (raw === null || raw === undefined || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const view = raw as { readonly text?: unknown; readonly value?: unknown } & Readonly<Record<string, unknown>>
  if (typeof view.text === 'function' && typeof view.value === 'function') {
    const reader = raw as { text(name: string): unknown; value(name: string): unknown }
    return reader.text(key) ?? reader.value(key)
  }
  return view[key]
}

/**
 * Extract the best human-readable prompt/text summary from raw tool arguments.
 * @param args - tool call arguments or PartialArguments view.
 * @returns trimmed prompt, script text, or lyrics; or empty string.
 */
function promptOf(args: unknown): string {
  for (const key of ['prompt', 'text', 'lyrics'] as const) {
    const raw = readArg(args, key)
    if (typeof raw === 'string' && raw.trim() !== '') return raw.trim()
  }
  return ''
}

/**
 * Extract the requested image count from raw tool arguments.
 * @param kind - media kind.
 * @param args - tool call arguments or PartialArguments view.
 * @returns clamped tile count between 1 and {@link MAX_TILES}.
 */
function tileCountOf(kind: PlaceholderMediaKind, args: unknown): number {
  if (kind !== 'image') return 1
  const raw = readArg(args, 'count')
  const parsed = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : 1
  if (!Number.isFinite(parsed) || parsed < 1) return 1
  return Math.min(MAX_TILES, Math.floor(parsed))
}

/**
 * Format elapsed seconds as `12s` or `1m 05s`.
 * @param seconds - whole non-negative seconds.
 * @returns compact elapsed label.
 */
function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${String(seconds)}s`
  const mins = Math.floor(seconds / 60)
  const secs = seconds % 60
  return `${String(mins)}m ${String(secs).padStart(2, '0')}s`
}

/**
 * Minimal stroke icon distinguishing image, video, music, and speech cards.
 * @param props - media kind and icon size.
 * @returns inline SVG element.
 */
export function MediaIcon({ kind, size }: { readonly kind: PlaceholderMediaKind; readonly size: number }) {
  if (kind === 'video') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="2.5" y="4.5" width="19" height="15" rx="3" />
        <polygon points="10 9.2 15.5 12 10 14.8" fill="currentColor" stroke="none" />
      </svg>
    )
  }
  if (kind === 'music') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M9 17.5V6.5l10-2v11" />
        <circle cx="6.5" cy="17.5" r="2.5" />
        <circle cx="16.5" cy="15.5" r="2.5" />
      </svg>
    )
  }
  if (kind === 'speech') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="9" y="3" width="6" height="11" rx="3" />
        <path d="M5.5 10.5a6.5 6.5 0 0 0 13 0" />
        <path d="M12 17v4" />
        <path d="M8.5 21h7" />
      </svg>
    )
  }
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <circle cx="8.5" cy="9.5" r="1.5" />
      <path d="M21 16l-5.2-5.2a1.2 1.2 0 0 0-1.7 0L6 19" />
    </svg>
  )
}

/**
 * Compact media-type pill badge distinguishing image, video, music, and speech cards.
 * @param props - media kind and translation function.
 * @returns styled badge element.
 */
export function MediaTypeBadge({ kind, t }: { readonly kind: PlaceholderMediaKind; readonly t: TranslateNS<'gatewayStatus'> }) {
  return (
    <span className={css.badge} data-media-kind={kind}>
      <MediaIcon kind={kind} size={12} />
      <span>{t(`media.kind.${kind}`)}</span>
    </span>
  )
}

/**
 * WorkBuddy-style flowing pastel placeholder card with live queued/generating progress and prompt preview.
 * @param props - media kind, call id, tool args, optional live progress reader, and translations.
 * @returns the placeholder card.
 */
export function MediaGeneratingPlaceholder(props: MediaGeneratingPlaceholderProps) {
  const { kind, callId, args, readProgress, t } = props
  const [live, setLive] = useState<MediaCallProgress | null>(null)
  const [mountedAt] = useState(() => Date.now())
  const [elapsedSec, setElapsedSec] = useState(0)

  useEffect(() => {
    const origin = live?.startedAt ?? mountedAt
    const tick = (): void => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - origin) / 1000)))
    }
    tick()
    const timer = setInterval(tick, 1000)
    return () => { clearInterval(timer) }
  }, [live?.startedAt, mountedAt])

  useEffect(() => {
    if (readProgress === undefined || callId === '') return
    let active = true
    const poll = (): void => {
      void readProgress(callId).then(
        (snapshot) => { if (active && snapshot !== null) setLive(snapshot) },
        () => {},
      )
    }
    poll()
    const timer = setInterval(poll, PROGRESS_POLL_MS)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [callId, readProgress])

  const count = live?.total ?? tileCountOf(kind, args)
  const current = live?.current ?? 1
  const stage = live?.stage ?? 'generating'
  const progress = live?.progress
  const prompt = promptOf(args)
  const size = tileDimensions(kind, readArg(args, 'aspect_ratio'))

  const stageWord = stage === 'queued'
    ? t('media.stage.queued')
    : stage === 'preparing'
      ? t('media.stage.preparing')
      : stage === 'saving'
        ? t('media.stage.saving')
        : t('media.stage.generating')

  const activeStatusLabel = (): string => {
    if (stage === 'queued') {
      return elapsedSec >= 3
        ? t('media.stage.queued-elapsed', { elapsed: formatElapsed(elapsedSec) })
        : t('media.stage.queued')
    }
    if (stage === 'preparing') return t('media.stage.preparing')
    if (stage === 'saving') return t('media.stage.saving')
    if (progress !== undefined) return t('media.stage.generating-percent', { percent: Math.round(progress) })
    return elapsedSec >= 1
      ? t('media.stage.generating-elapsed', { elapsed: formatElapsed(elapsedSec) })
      : t('media.stage.generating')
  }

  return (
    <div className={css.wrapper} data-media-placeholder={kind} data-stage={stage}>
      <div className={css.header}>
        <MediaTypeBadge kind={kind} t={t} />
        <TextShimmer active><span className={css.title}>{t(`${kind}.generating`)}</span></TextShimmer>
        <span className={css.eta}>{t(`${kind}.eta`)}</span>
      </div>
      <div className={css.tiles}>
        {Array.from({ length: count }, (_, index) => {
          const itemNum = index + 1
          const tileState = count > 1 && itemNum < current
            ? 'done'
            : count > 1 && itemNum > current
              ? 'queued'
              : 'active'
          const tileLabel = tileState === 'done'
            ? t('media.stage.done')
            : tileState === 'queued'
              ? t('media.stage.queued')
              : activeStatusLabel()
          const showDeterminate = tileState === 'active' && progress !== undefined && stage === 'generating'
          return (
            <div
              key={itemNum}
              className={css.tile}
              data-media-kind={kind}
              data-tile-state={tileState}
              style={{ width: `${String(size.width)}px`, height: `${String(size.height)}px` }}
              role="status"
              aria-live="polite"
            >
              <div className={css.tileContent}>
                <span className={css.tileIcon}><MediaIcon kind={kind} size={24} /></span>
                <span className={css.tileStatus}>{tileLabel}</span>
              </div>
              <div className={css.progressTrack} aria-hidden="true">
                {showDeterminate
                  ? <div className={css.progressFill} style={{ width: `${String(Math.max(4, Math.min(100, progress)))}%` }} />
                  : tileState === 'done'
                    ? <div className={css.progressFill} style={{ width: '100%' }} />
                    : <div className={css.progressIndeterminate} />}
              </div>
            </div>
          )
        })}
      </div>
      {prompt !== '' && (
        <div className={css.footer}>
          <span className={css.footerIcon}><MediaIcon kind={kind} size={13} /></span>
          <span className={css.footerStage}>{stageWord}</span>
          <span className={css.footerPrompt} title={prompt}>{prompt}</span>
        </div>
      )}
    </div>
  )
}
