import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type { DeckSlideInfo, DeckSummary } from '../shared/types.ts'
import { tUi, type UiLocale } from './locale.ts'
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  ColumnsIcon,
  EyeIcon,
  MinimizeIcon,
  MoveHorizontalIcon,
  PencilIcon,
} from './icons.tsx'
import {
  buildImageCacheKey,
  getCachedImageDataUrl,
  setCachedImageDataUrl,
} from './imageCache.ts'
import { buildStageOverrideCss, buildThumbOverrideCss } from './canvasCss.ts'
import type { SlideClientFace } from './rpc.ts'

const DEFAULT_CANVAS_W = 1920
const DEFAULT_CANVAS_H = 1080
const STUDIO_THUMB_H = 58
const STUDIO_THUMB_W = 104

function parseCanvasSize(doc: Document): { width: number; height: number } {
  const attr = doc.body.getAttribute('data-canvas') ?? ''
  const match = attr.match(/^(\d{3,4})x(\d{3,4})$/i)
  if (match !== null) {
    const w = Number.parseInt(match[1] ?? '', 10)
    const h = Number.parseInt(match[2] ?? '', 10)
    if (w >= 400 && w <= 4096 && h >= 400 && h <= 4096) {
      return { width: w, height: h }
    }
  }
  return { width: DEFAULT_CANVAS_W, height: DEFAULT_CANVAS_H }
}

function escapeAttr(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function resolveSlideBg(doc: Document, slide: HTMLElement): string {
  const dataBg = slide.getAttribute('data-bg')
  if (dataBg !== null && dataBg.startsWith('#')) return dataBg
  const computed = doc.defaultView?.getComputedStyle(slide).backgroundColor
  if (computed !== undefined && computed !== '' && computed !== 'rgba(0, 0, 0, 0)') {
    return computed
  }
  return '#F7F8FA'
}

function buildThumbSnapshot(
  doc: Document,
  canvasW: number,
  canvasH: number,
): { docs: string[]; bgs: string[] } {
  const slides = Array.from(doc.querySelectorAll<HTMLElement>('.slide'))
  if (slides.length === 0) return { docs: [], bgs: [] }

  const headParts: string[] = ['<meta charset="utf-8" />']
  for (const node of Array.from(doc.head.children)) {
    const tag = node.tagName.toLowerCase()
    if (tag === 'style' && !node.hasAttribute('data-oil-preview-override')) {
      headParts.push(`<style>${node.textContent}</style>`)
    }
  }
  headParts.push(`<style>${buildThumbOverrideCss(canvasW, canvasH)}</style>`)
  const headMarkup = headParts.join('\n')

  const stageEl = doc.getElementById('stage') ?? doc.querySelector('.deck-stage')
  const stageClass = stageEl?.className || 'deck-stage'
  const stageIdAttr = stageEl?.id ? ` id="${escapeAttr(stageEl.id)}"` : ''

  const docs: string[] = []
  const bgs: string[] = []

  for (const slide of slides) {
    const bg = resolveSlideBg(doc, slide)
    const clone = slide.cloneNode(true) as HTMLElement
    clone.classList.add('is-active')
    clone.classList.add('active')
    clone.querySelectorAll('script, iframe, object, embed').forEach((n) =>{  n.remove() })

    docs.push(
      `<!DOCTYPE html><html><head>${headMarkup}</head><body class="capture-mode" style="background:${escapeAttr(bg)}"><div class="viewport"><div${stageIdAttr} class="${escapeAttr(stageClass)}">${clone.outerHTML}</div></div></body></html>`,
    )
    bgs.push(bg)
  }

  return { docs, bgs }
}

function matchRefSlideForPage(slides: DeckSlideInfo[], pageNum: number): DeckSlideInfo | null {
  if (slides.length === 0) return null
  const byNum = slides.find(s => s.slideNumber === pageNum)
  if (byNum !== undefined) return byNum
  const slidePat = new RegExp(`(?:^|[^0-9])(?:s|slide)?0?${pageNum}(?:[^0-9]|$)`, 'i')
  const byName = slides.find(s => slidePat.test(s.name.replace(/\.[^.]+$/, '')))
  return byName ?? slides[pageNum - 1] ?? null
}

interface ThumbTileProps {
  index: number
  locale: UiLocale
  isActive: boolean
  thumbDoc: string | undefined
  bg: string
  canvasW: number
  canvasH: number
  thumbW: number
  thumbH: number
  shouldEagerMount: boolean
  scrollRootRef: React.RefObject<HTMLDivElement | null>
  onSelect: () => void
  buttonRef: (el: HTMLButtonElement | null) => void
}

const SUPPORTS_BLOB_URL =
  typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'

function useHtmlBlobUrl(html: string): string | null {
  const [entry, setEntry] = useState<{ html: string; url: string } | null>(null)

  useEffect(() => {
    if (html === '' || !SUPPORTS_BLOB_URL) {
      setEntry(null)
      return
    }
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' })
    const nextUrl = URL.createObjectURL(blob)
    setEntry({ html, url: nextUrl })
    return () => {
      URL.revokeObjectURL(nextUrl)
    }
  }, [html])

  return entry !== null && entry.html === html ? entry.url : null
}

function ThumbTile({
  index,
  locale,
  isActive,
  thumbDoc,
  bg,
  canvasW,
  canvasH,
  thumbW,
  thumbH,
  shouldEagerMount,
  scrollRootRef,
  onSelect,
  buttonRef,
}: ThumbTileProps) {
  const localRef = useRef<HTMLButtonElement | null>(null)
  const [visible, setVisible] = useState(shouldEagerMount)

  useEffect(() => {
    if (shouldEagerMount) {
      setVisible(true)
      return
    }
    const el = localRef.current
    if (el === null || typeof IntersectionObserver === 'undefined') {
      setVisible(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const isInView = entries.some(e => e.isIntersecting)
        setVisible(isInView)
      },
      {
        root: scrollRootRef.current,
        rootMargin: '96px',
      },
    )
    observer.observe(el)
    return () =>{  observer.disconnect() }
  }, [shouldEagerMount, scrollRootRef])

  const thumbBlobUrl = useHtmlBlobUrl(visible && thumbDoc !== undefined ? thumbDoc : '')
  const thumbScale = thumbW / canvasW

  return (
    <button
      ref={(el) => {
        localRef.current = el
        buttonRef(el)
      }}
      type="button"
      className="os-thumb-btn"
      data-active={isActive ? 'true' : 'false'}
      data-testid={`slide-pager-dot-${index}`}
      aria-current={isActive ? 'page' : undefined}
      aria-label={tUi(locale, 'slideLabel', { page: index + 1 })}
      onClick={onSelect}
    >
      <div
        className="os-thumb-viewport"
        style={{
          width: `${thumbW}px`,
          height: `${thumbH}px`,
          backgroundColor: bg,
        }}
      >
        {visible && thumbDoc !== undefined && (!SUPPORTS_BLOB_URL || thumbBlobUrl !== null) ? (
          <iframe
            sandbox="allow-same-origin"
            aria-hidden="true"
            tabIndex={-1}
            title={tUi(locale, 'slideThumbAlt', { page: index + 1 })}
            {...(SUPPORTS_BLOB_URL && thumbBlobUrl !== null
              ? { src: thumbBlobUrl }
              : { srcDoc: thumbDoc })}
            className="os-thumb-iframe"
            style={{
              width: `${canvasW}px`,
              height: `${canvasH}px`,
              transform: `scale(${thumbScale})`,
            }}
          />
        ) : (
          <div className="os-thumb-placeholder">
            {String(index + 1).padStart(2, '0')}
          </div>
        )}
      </div>
    </button>
  )
}

interface CanvasPreviewProps {
  face: SlideClientFace
  locale: UiLocale
  deck: DeckSummary
  workspaceRoot: string | undefined
  refreshNonce: number
  isActive?: boolean
  compareDraft?: boolean
  onCompareDraftChange?: (next: boolean) => void
  isFullscreen?: boolean
  onExitFullscreen?: () => void
  onSlideCountChange?: (count: number) => void
  onEditSlidePrompt: (slideNum: number) => void
}

/**
 * Studio-matched HtmlCanvasEditor stage + SlideThumbStrip + light Draft Compare + fullscreen theater.
 */
export function CanvasPreview({
  face,
  locale,
  deck,
  workspaceRoot,
  refreshNonce,
  isActive = true,
  compareDraft = false,
  onCompareDraftChange,
  isFullscreen = false,
  onExitFullscreen,
  onSlideCountChange,
  onEditSlidePrompt,
}: CanvasPreviewProps) {
  const stageRef = useRef<HTMLDivElement | null>(null)
  const frameRef = useRef<HTMLDivElement | null>(null)
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const nativeFsEnteredRef = useRef(false)
  const stripScrollRef = useRef<HTMLDivElement | null>(null)
  const thumbBtnRefs = useRef<Array<HTMLButtonElement | null>>([])
  const fetchedRefKeys = useRef<Set<string>>(new Set())

  const [stageSize, setStageSize] = useState({ width: 640, height: 480 })
  const [canvasDim, setCanvasDim] = useState({
    width: DEFAULT_CANVAS_W,
    height: DEFAULT_CANVAS_H,
  })
  const [htmlDoc, setHtmlDoc] = useState<string>('')
  const [loading, setLoading] = useState<boolean>(true)
  const [iframeReady, setIframeReady] = useState<boolean>(false)
  const [slideCount, setSlideCount] = useState<number>(0)
  const [activeIdx, setActiveIdx] = useState<number>(0)
  const [slideBg, setSlideBg] = useState<string>('#F7F8FA')
  const [thumbDocs, setThumbDocs] = useState<string[]>([])
  const [thumbBgs, setThumbBgs] = useState<string[]>([])
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [compareMode, setCompareMode] = useState<'split' | 'full'>('split')
  const [splitPct, setSplitPct] = useState<number>(50)
  const [isDraggingSplit, setIsDraggingSplit] = useState<boolean>(false)
  const [refImageMap, setRefImageMap] = useState<Record<string, string>>({})
  const stageBlobUrl = useHtmlBlobUrl(htmlDoc)

  useEffect(() => {
    onSlideCountChange?.(slideCount)
  }, [slideCount, onSlideCountChange])

  // Measure available stage container for exact canvas scaling (re-measures whenever tab becomes visible)
  useEffect(() => {
    if (!isActive) return
    const el = stageRef.current
    if (el === null) return
    const measure = () => {
      const rect = el.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        setStageSize(prev =>
          prev.width === rect.width && prev.height === rect.height
            ? prev
            : { width: rect.width, height: rect.height },
        )
      }
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () =>{  ro.disconnect() }
  }, [isActive])

  // Reset slide selection & cached reference images only when switching to a different deck/workspace
  useEffect(() => {
    setActiveIdx(0)
    setCanvasDim({ width: DEFAULT_CANVAS_W, height: DEFAULT_CANVAS_H })
    setRefImageMap({})
    fetchedRefKeys.current.clear()
  }, [deck.relPath, workspaceRoot])

  const matchedRefSlide = useMemo(
    () => matchRefSlideForPage(deck.slides, activeIdx + 1),
    [deck.slides, activeIdx],
  )

  // Lazily load current slide's Stage-1 design draft image when Draft Compare is active
  useEffect(() => {
    if (!isActive || !compareDraft || matchedRefSlide === null) return
    const fullKey = buildImageCacheKey(
      workspaceRoot,
      matchedRefSlide.relPath,
      matchedRefSlide.mtimeMs,
      'full',
    )
    if (fetchedRefKeys.current.has(fullKey)) return
    const cachedFull = getCachedImageDataUrl(fullKey)
    if (cachedFull !== undefined) {
      fetchedRefKeys.current.add(fullKey)
      setRefImageMap(prev => ({ ...prev, [matchedRefSlide.relPath]: cachedFull }))
      return
    }
    // Paint cached 720w gallery thumbnail immediately while full-res WebP (~60 KB) loads
    const cachedThumb = getCachedImageDataUrl(
      buildImageCacheKey(workspaceRoot, matchedRefSlide.relPath, matchedRefSlide.mtimeMs, 'thumb'),
    )
    if (cachedThumb !== undefined) {
      setRefImageMap(prev =>
        prev[matchedRefSlide.relPath] !== undefined
          ? prev
          : { ...prev, [matchedRefSlide.relPath]: cachedThumb },
      )
    }
    let cancelled = false
    void face
      .getWorkspaceImageDataUrl(matchedRefSlide.relPath, workspaceRoot, { quality: 86 })
      .then((res) => {
        if (!cancelled && res.found && res.dataUrl !== '') {
          setCachedImageDataUrl(fullKey, res.dataUrl)
          fetchedRefKeys.current.add(fullKey)
          setRefImageMap(prev => ({ ...prev, [matchedRefSlide.relPath]: res.dataUrl }))
        }
      })
      .catch(() => {
        // Non-fatal: user can retry by toggling or switching slides.
      })
    return () => {
      cancelled = true
    }
  }, [isActive, compareDraft, matchedRefSlide, face, workspaceRoot])

  // Allow Esc to exit Draft Compare mode cleanly outside fullscreen
  useEffect(() => {
    if (!isActive || !compareDraft || isFullscreen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onCompareDraftChange?.(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () =>{  window.removeEventListener('keydown', onKey) }
  }, [compareDraft, isFullscreen, onCompareDraftChange])

  const updateSplitFromClientX = useCallback((clientX: number) => {
    const rect = frameRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0) return
    const pct = ((clientX - rect.left) / rect.width) * 100
    setSplitPct(Math.max(0, Math.min(100, Math.round(pct * 10) / 10)))
  }, [])

  // Load self-contained inlined HTML from Host RPC
  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setIframeReady(false)
    setErrorMsg(null)
    setThumbDocs([])
    setThumbBgs([])

    async function loadHtml() {
      try {
        const res = await face.getDeckHtmlPreview(deck.relPath, workspaceRoot)
        if (cancelled) return
        if (!res.found || res.html === '') {
          setErrorMsg(res.error ?? tUi(locale, 'htmlMissing'))
          setHtmlDoc('')
          setSlideCount(0)
          setActiveIdx(0)
        } else {
          setHtmlDoc(res.html)
          setSlideCount(res.slideCount)
          setActiveIdx(prev => Math.min(Math.max(prev, 0), Math.max(0, res.slideCount - 1)))
        }
      } catch (err) {
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : tUi(locale, 'htmlLoadFailed'))
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    void loadHtml()
    return () => {
      cancelled = true
    }
  }, [face, deck.relPath, deck.htmlUpdatedAt, workspaceRoot, refreshNonce, locale])

  const applyActiveSlideToDoc = useCallback((doc: Document, targetIdx: number) => {
    const slides = Array.from(doc.querySelectorAll<HTMLElement>('.slide'))
    if (slides.length === 0) return
    const safeIdx = Math.min(Math.max(targetIdx, 0), slides.length - 1)
    slides.forEach((el, i) => {
      const isCurrent = i === safeIdx
      el.classList.toggle('is-active', isCurrent)
      el.classList.toggle('active', isCurrent)
      el.style.display = isCurrent ? 'block' : 'none'
    })
    const activeSlide = slides[safeIdx]
    if (activeSlide !== undefined) {
      setSlideBg(resolveSlideBg(doc, activeSlide))
      const bgMode = activeSlide.getAttribute('data-bg')
      doc.body.classList.toggle('slide-bg-gradient', bgMode === 'gradient')
    }
  }, [])

  const thumbBuildTimerRef = useRef<number | null>(null)
  useEffect(() => {
    return () => {
      if (thumbBuildTimerRef.current !== null) {
        window.clearTimeout(thumbBuildTimerRef.current)
      }
    }
  }, [])

  const handleIframeLoad = () => {
    const doc = iframeRef.current?.contentDocument
    if (doc === null || doc === undefined) return

    const dims = parseCanvasSize(doc)
    setCanvasDim(dims)

    // Hide the standalone deck navigation inside the embedded preview.
    doc.body.classList.add('capture-mode')

    if (doc.querySelector('style[data-oil-preview-override]') === null) {
      const style = doc.createElement('style')
      style.setAttribute('data-oil-preview-override', '1')
      style.textContent = buildStageOverrideCss(dims.width, dims.height)
      doc.head.appendChild(style)
    }

    const slides = Array.from(doc.querySelectorAll<HTMLElement>('.slide'))
    setSlideCount(slides.length)
    applyActiveSlideToDoc(doc, activeIdx)
    // Reveal the active stage slide immediately before cloning thumbnail iframe snapshots
    setIframeReady(true)

    if (thumbBuildTimerRef.current !== null) {
      window.clearTimeout(thumbBuildTimerRef.current)
    }
    const targetIframe = iframeRef.current
    thumbBuildTimerRef.current = window.setTimeout(() => {
      thumbBuildTimerRef.current = null
      if (iframeRef.current !== targetIframe) return
      const liveDoc = iframeRef.current?.contentDocument
      if (liveDoc === null || liveDoc === undefined) return
      const snapshot = buildThumbSnapshot(liveDoc, dims.width, dims.height)
      setThumbDocs(snapshot.docs)
      setThumbBgs(snapshot.bgs)
    }, 0)
  }

  useEffect(() => {
    const doc = iframeRef.current?.contentDocument
    if (doc === null || doc === undefined || !iframeReady) return
    applyActiveSlideToDoc(doc, activeIdx)
  }, [activeIdx, iframeReady, applyActiveSlideToDoc])

  // Keep active thumbnail centered in horizontal strip
  useEffect(() => {
    const btn = thumbBtnRefs.current[activeIdx]
    if (btn === null || btn === undefined) return
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    btn.scrollIntoView({
      behavior: reduced ? 'auto' : 'smooth',
      block: 'nearest',
      inline: 'center',
    })
  }, [activeIdx, slideCount])

  const selectSlide = useCallback(
    (next: number) => {
      if (slideCount <= 0) return
      setActiveIdx(Math.min(Math.max(next, 0), slideCount - 1))
    },
    [slideCount],
  )

  // Native Fullscreen API sync & keyboard navigation while fullscreen
  useEffect(() => {
    if (!isFullscreen) {
      if (typeof document !== 'undefined' && document.fullscreenElement) {
        void document.exitFullscreen().catch(() => {})
      }
      return
    }

    const el = stageRef.current
    if (el && typeof el.requestFullscreen === 'function' && !document.fullscreenElement) {
      void el.requestFullscreen().catch(() => {})
    }

    const onFsChange = () => {
      if (!document.fullscreenElement) {
        if (nativeFsEnteredRef.current) {
          nativeFsEnteredRef.current = false
          onExitFullscreen?.()
        }
      } else if (document.fullscreenElement === el) {
        nativeFsEnteredRef.current = true
      }
    }

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onExitFullscreen?.()
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault()
        selectSlide(activeIdx - 1)
      } else if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') {
        e.preventDefault()
        selectSlide(activeIdx + 1)
      }
    }
    document.addEventListener('fullscreenchange', onFsChange)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange)
      window.removeEventListener('keydown', onKey)
      nativeFsEnteredRef.current = false
    }
  }, [isFullscreen, activeIdx, selectSlide, onExitFullscreen])

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault()
      selectSlide(activeIdx - 1)
    } else if (e.key === 'ArrowRight') {
      e.preventDefault()
      selectSlide(activeIdx + 1)
    }
  }

  const handleStripWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const el = stripScrollRef.current
    if (el === null || el.scrollWidth <= el.clientWidth) return
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      el.scrollLeft += e.deltaY
    }
  }

  // Compute crisp frame dimensions matching Studio spacing
  const padX = isFullscreen ? 32 : 24
  const padTop = isFullscreen ? 20 : 12
  const padBottom = isFullscreen ? 72 : slideCount > 0 ? 104 : 24
  const availW = Math.max(200, stageSize.width - padX * 2)
  const availH = Math.max(120, stageSize.height - padTop - padBottom)
  const scale = Math.min(availW / canvasDim.width, availH / canvasDim.height)
  const scaledW = canvasDim.width * scale
  const scaledH = canvasDim.height * scale
  const iframeLeft = (stageSize.width - scaledW) / 2
  const iframeTop = padTop + (availH - scaledH) / 2

  const isStandard16x9 =
    canvasDim.width === DEFAULT_CANVAS_W && canvasDim.height === DEFAULT_CANVAS_H
  const thumbH = STUDIO_THUMB_H
  const thumbW = isStandard16x9
    ? STUDIO_THUMB_W
    : Math.max(40, Math.round((canvasDim.width / canvasDim.height) * thumbH))

  return (
    <div
      ref={stageRef}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      className={isFullscreen ? 'os-canvas-root os-canvas-fullscreen' : 'os-canvas-root'}
      data-testid={isFullscreen ? 'slide-fullscreen-overlay' : 'slide-canvas-view'}
    >
      {errorMsg !== null ? (
        <div className="os-stage-loading">
          <span>{errorMsg}</span>
        </div>
      ) : (
        <div
          ref={frameRef}
          data-testid="slide-stage-frame"
          className="os-stage-frame"
          style={{
            left: `${iframeLeft}px`,
            top: `${iframeTop}px`,
            width: `${scaledW}px`,
            height: `${scaledH}px`,
            backgroundColor: slideBg,
          }}
        >
          {(loading || !iframeReady) && (
            <div className="os-stage-loading">
              <span className="os-spinner" />
            </div>
          )}
          {htmlDoc !== '' && (!SUPPORTS_BLOB_URL || stageBlobUrl !== null) && (
            <iframe
              ref={iframeRef}
              key={`${deck.id}-${deck.htmlUpdatedAt ?? ''}-${refreshNonce}`}
              sandbox="allow-same-origin"
              {...(SUPPORTS_BLOB_URL && stageBlobUrl !== null
                ? { src: stageBlobUrl }
                : { srcDoc: htmlDoc })}
              onLoad={handleIframeLoad}
              title={tUi(locale, 'canvasIframeTitle')}
              className="os-stage-iframe"
              style={{
                width: `${canvasDim.width}px`,
                height: `${canvasDim.height}px`,
                transform: `translate(-50%, -50%) scale(${scale})`,
                opacity: iframeReady ? 1 : 0,
                pointerEvents: compareDraft ? 'none' : 'auto',
              }}
            />
          )}

          {/* Interactive Draft vs HTML Slide Comparison — matched 1:1 with Studio light UI */}
          {compareDraft && (() => {
            const pageNum = activeIdx + 1
            const draftSrc =
              matchedRefSlide !== null ? refImageMap[matchedRefSlide.relPath] : undefined
            return (
              <div className="os-compare-overlay" data-testid="draft-compare-overlay">
                {matchedRefSlide !== null ? (
                  draftSrc !== undefined ? (
                    <>
                      <img
                        src={draftSrc}
                        alt={tUi(locale, 'slideAlt', { page: pageNum })}
                        draggable={false}
                        className="os-compare-img"
                        style={{
                          clipPath:
                            compareMode === 'full'
                              ? 'inset(0 0 0 0)'
                              : `inset(0 ${100 - splitPct}% 0 0)`,
                          transition: isDraggingSplit ? 'none' : 'clip-path 140ms ease-out',
                        }}
                      />

                      {compareMode === 'split' && (
                        <div
                          data-testid="draft-compare-scrubber"
                          className="os-compare-scrubber"
                          onPointerDown={(e) => {
                            e.preventDefault()
                            e.currentTarget.setPointerCapture(e.pointerId)
                            setIsDraggingSplit(true)
                            updateSplitFromClientX(e.clientX)
                          }}
                          onPointerMove={(e) => {
                            if (!isDraggingSplit) return
                            updateSplitFromClientX(e.clientX)
                          }}
                          onPointerUp={(e) => {
                            if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                              e.currentTarget.releasePointerCapture(e.pointerId)
                            }
                            setIsDraggingSplit(false)
                          }}
                          onPointerCancel={() =>{  setIsDraggingSplit(false) }}
                        >
                          <div
                            className="os-compare-divider"
                            style={{ left: `${splitPct}%` }}
                          >
                            <div className="os-compare-line" />
                            <div className="os-compare-handle">
                              <MoveHorizontalIcon size={15} />
                            </div>
                          </div>
                        </div>
                      )}

                      {(compareMode === 'full' || splitPct > 14) && (
                        <div className="os-compare-badge os-compare-badge-left">
                          {tUi(locale, 'draftBadge', { page: pageNum })}
                        </div>
                      )}
                      {compareMode === 'split' && splitPct < 86 && (
                        <div className="os-compare-badge os-compare-badge-right">
                          {tUi(locale, 'htmlBadge', { page: pageNum })}
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="os-compare-empty">
                      <span className="os-spinner" />
                    </div>
                  )
                ) : (
                  <div className="os-compare-empty">{tUi(locale, 'compareEmpty')}</div>
                )}

                <div
                  data-testid="draft-compare-controls"
                  className="os-compare-controls"
                  onPointerDown={(e) =>{  e.stopPropagation() }}
                >
                  <div
                    className="os-segmented os-compare-segmented"
                    role="group"
                    aria-label={tUi(locale, 'compareModeAria')}
                  >
                    <button
                      type="button"
                      data-testid="compare-mode-split"
                      aria-pressed={compareMode === 'split'}
                      data-active={compareMode === 'split' ? 'true' : 'false'}
                      className="os-seg-btn"
                      onClick={() =>{  setCompareMode('split') }}
                    >
                      <ColumnsIcon size={13} />
                      <span>{tUi(locale, 'compareSplit')}</span>
                    </button>
                    <button
                      type="button"
                      data-testid="compare-mode-full"
                      aria-pressed={compareMode === 'full'}
                      data-active={compareMode === 'full' ? 'true' : 'false'}
                      className="os-seg-btn"
                      onClick={() =>{  setCompareMode('full') }}
                    >
                      <EyeIcon size={13} />
                      <span>{tUi(locale, 'compareFull')}</span>
                    </button>
                  </div>
                  {onCompareDraftChange !== undefined && (
                    <button
                      type="button"
                      data-testid="compare-mode-close"
                      className="os-btn-surface os-compare-close"
                      aria-label={tUi(locale, 'exitCompare')}
                      title={tUi(locale, 'exitCompareTitle')}
                      onClick={() =>{  onCompareDraftChange(false) }}
                    >
                      <CloseIcon size={14} />
                    </button>
                  )}
                </div>
              </div>
            )
          })()}
        </div>
      )}

      {/* Fullscreen Theater Controls OR Studio-matched Bottom Horizontal SlideThumbStrip */}
      {isFullscreen ? (
        <>
          <button
            type="button"
            className="os-fs-close"
            aria-label={tUi(locale, 'exitFullscreen')}
            title={tUi(locale, 'exitFullscreenTitle')}
            onClick={() => onExitFullscreen?.()}
          >
            <CloseIcon size={16} />
          </button>

          <div className="os-fs-controls" data-testid="slide-fullscreen-controls">
            <button
              type="button"
              className="os-fs-btn"
              disabled={activeIdx <= 0}
              aria-label={tUi(locale, 'prevSlide')}
              onClick={() =>{  selectSlide(activeIdx - 1) }}
            >
              <ChevronLeftIcon size={15} />
            </button>
            <span className="os-fs-counter">
              {String(activeIdx + 1).padStart(2, '0')} /{' '}
              {String(Math.max(1, slideCount)).padStart(2, '0')}
            </span>
            <button
              type="button"
              className="os-fs-btn"
              disabled={activeIdx >= slideCount - 1}
              aria-label={tUi(locale, 'nextSlide')}
              onClick={() =>{  selectSlide(activeIdx + 1) }}
            >
              <ChevronRightIcon size={15} />
            </button>
            {deck.slides.length > 0 && onCompareDraftChange !== undefined && (
              <>
                <span className="os-fs-divider" aria-hidden="true" />
                <button
                  type="button"
                  className="os-fs-exit"
                  data-active={compareDraft ? 'true' : 'false'}
                  onClick={() =>{  onCompareDraftChange(!compareDraft) }}
                >
                  <ColumnsIcon size={13} />
                  <span>
                    {compareDraft
                      ? tUi(locale, 'exitCompare')
                      : tUi(locale, 'compareDraft')}
                  </span>
                </button>
              </>
            )}
            <span className="os-fs-divider" aria-hidden="true" />
            <button
              type="button"
              className="os-fs-exit"
              data-testid="slide-exit-fullscreen-btn"
              onClick={() => onExitFullscreen?.()}
            >
              <MinimizeIcon size={13} />
              <span>{tUi(locale, 'exitFullscreen')}</span>
            </button>
          </div>
        </>
      ) : (
        slideCount > 0 && (
          <div className="os-thumbstrip-anchor" data-testid="slide-pager-bar">
            <div className="os-thumbstrip-bar">
              <button
                type="button"
                className="os-btn-ghost os-btn-sm os-strip-action"
                data-testid="canvas-edit-slide-btn"
                title={tUi(locale, 'editSlideTooltip')}
                onClick={() =>{  onEditSlidePrompt(activeIdx + 1) }}
              >
                <PencilIcon size={12} />
                <span>{tUi(locale, 'editSlide')}</span>
              </button>

              <span className="os-strip-divider" aria-hidden="true" />

              <button
                type="button"
                className="os-icon-btn os-btn-ghost"
                disabled={activeIdx <= 0}
                aria-label={tUi(locale, 'prevSlide')}
                onClick={() =>{  selectSlide(activeIdx - 1) }}
              >
                <ChevronLeftIcon size={15} />
              </button>

              <div
                ref={stripScrollRef}
                onWheel={handleStripWheel}
                className="os-strip-scroll"
              >
                {Array.from({ length: slideCount }, (_, i) => (
                  <ThumbTile
                    key={i}
                    index={i}
                    locale={locale}
                    isActive={i === activeIdx}
                    thumbDoc={thumbDocs[i]}
                    bg={thumbBgs[i] || '#F7F8FA'}
                    canvasW={canvasDim.width}
                    canvasH={canvasDim.height}
                    thumbW={thumbW}
                    thumbH={thumbH}
                    shouldEagerMount={Math.abs(i - activeIdx) <= 2}
                    scrollRootRef={stripScrollRef}
                    onSelect={() =>{  selectSlide(i) }}
                    buttonRef={(el) => {
                      thumbBtnRefs.current[i] = el
                    }}
                  />
                ))}
              </div>

              <button
                type="button"
                className="os-icon-btn os-btn-ghost"
                disabled={activeIdx >= slideCount - 1}
                aria-label={tUi(locale, 'nextSlide')}
                onClick={() =>{  selectSlide(activeIdx + 1) }}
              >
                <ChevronRightIcon size={15} />
              </button>
            </div>
          </div>
        )
      )}
    </div>
  )
}
