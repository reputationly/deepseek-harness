/**
 * Catalog-driven visual parameter controls for Image & Video generation:
 * - AspectRatioGrid: proportional rectangle frame icon above pure ratio text (`16:9`, `3:4`, …)
 * - ResolutionDropdown: compact dropdown select driven by the model's catalog resolutions
 * - DurationControl: range slider + `-` / `+` stepper stepping through the model's allowed durations
 * - ParamSummaryCapsule: compact summary pill (`▯ 16:9 · 768P · 10s`)
 */

import { useCallback, type ChangeEvent, type MouseEvent } from 'react'
import { Select } from './Select.tsx'
import css from './visual-param-picker.module.css'

/**
 * Compute proportional CSS width/height (px) for a ratio frame icon inside a 22x20 box.
 */
export function frameBoxForRatio(ratio: string, maxSide = 18): { width: number; height: number; adaptive: boolean } {
  const lower = ratio.trim().toLowerCase()
  if (lower === 'auto' || lower === 'adaptive') {
    const side = Math.round(maxSide * 0.78)
    return { width: side, height: side, adaptive: true }
  }
  const match = /^(\d+(?:\.\d+)?)\s*[:x×/]\s*(\d+(?:\.\d+)?)$/i.exec(lower)
  if (match === null) {
    const side = Math.round(maxSide * 0.78)
    return { width: side, height: side, adaptive: false }
  }
  const rw = Number(match[1])
  const rh = Number(match[2])
  if (!Number.isFinite(rw) || !Number.isFinite(rh) || rw <= 0 || rh <= 0) {
    const side = Math.round(maxSide * 0.78)
    return { width: side, height: side, adaptive: false }
  }
  const scale = maxSide / Math.max(rw, rh)
  return {
    width: Math.max(6, Math.round(rw * scale)),
    height: Math.max(6, Math.round(rh * scale)),
    adaptive: false,
  }
}

/**
 * Pure ratio label: never appends descriptive words ("横屏"/"竖屏").
 * Only non-numeric tokens (`adaptive`, `auto`) are localized.
 */
export function pureRatioLabel(ratio: string, autoLabel = '自动'): string {
  const trimmed = ratio.trim()
  const lower = trimmed.toLowerCase()
  if (lower === 'adaptive') return '自适应'
  if (lower === 'auto') return autoLabel
  return trimmed
}

export interface AspectRatioGridProps {
  readonly options: readonly string[]
  readonly value: string
  readonly onChange: (ratio: string) => void
  readonly autoLabel?: string
}

export function AspectRatioGrid({ options, value, onChange, autoLabel }: AspectRatioGridProps) {
  const handleClick = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    const next = event.currentTarget.dataset['ratio']
    if (next !== undefined) onChange(next)
  }, [onChange])

  return (
    <div className={css.ratioGrid} role="radiogroup">
      {options.map((ratio) => {
        const box = frameBoxForRatio(ratio, 18)
        const active = value === ratio
        const label = pureRatioLabel(ratio, autoLabel)
        return (
          <button
            key={ratio}
            type="button"
            role="radio"
            aria-checked={active}
            data-ratio={ratio}
            data-active={active ? '' : undefined}
            className={css.ratioCard}
            onClick={handleClick}
          >
            <span className={css.ratioIconBox} aria-hidden="true">
              <span
                className={css.ratioFrame}
                data-adaptive={box.adaptive ? '' : undefined}
                style={{ width: `${box.width}px`, height: `${box.height}px` }}
              />
            </span>
            <span className={css.ratioLabel}>{label}</span>
          </button>
        )
      })}
    </div>
  )
}

export interface ResolutionDropdownProps {
  readonly options: readonly string[]
  readonly value: string
  readonly onChange: (resolution: string) => void
  readonly labelFor?: (resolution: string) => string
  readonly ariaLabel?: string
}

export function ResolutionDropdown({ options, value, onChange, labelFor, ariaLabel }: ResolutionDropdownProps) {
  return (
    <Select
      value={value}
      onChange={onChange}
      {...ariaLabel === undefined ? {} : { 'aria-label': ariaLabel }}
    >
      {options.map((tier) => (
        <option key={tier} value={tier}>
          {labelFor ? labelFor(tier) : tier}
        </option>
      ))}
    </Select>
  )
}

export interface DurationControlProps {
  readonly label: string
  readonly options: readonly number[]
  readonly value: number
  readonly onChange: (seconds: number) => void
}

export function DurationControl({ label, options, value, onChange }: DurationControlProps) {
  const sorted = options.length > 0 ? options : [5]
  const currentIndex = Math.max(0, sorted.indexOf(value))

  const handleSliderChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const idx = Number(event.target.value)
    const next = sorted[idx]
    if (next !== undefined) onChange(next)
  }, [onChange, sorted])

  const handleDecrement = useCallback(() => {
    const next = sorted[Math.max(0, currentIndex - 1)]
    if (next !== undefined) onChange(next)
  }, [currentIndex, onChange, sorted])

  const handleIncrement = useCallback(() => {
    const next = sorted[Math.min(sorted.length - 1, currentIndex + 1)]
    if (next !== undefined) onChange(next)
  }, [currentIndex, onChange, sorted])

  return (
    <div className={css.durationWrap}>
      <div className={css.durationHeader}>
        <span className={css.durationLabel}>{label}</span>
        <div className={css.stepper}>
          <button
            type="button"
            className={css.stepBtn}
            aria-label="-"
            disabled={currentIndex <= 0}
            onClick={handleDecrement}
          >
            −
          </button>
          <span className={css.stepValue}>{value}s</span>
          <button
            type="button"
            className={css.stepBtn}
            aria-label="+"
            disabled={currentIndex >= sorted.length - 1}
            onClick={handleIncrement}
          >
            +
          </button>
        </div>
      </div>
      {sorted.length > 1 ? (
        <input
          type="range"
          className={css.slider}
          min={0}
          max={sorted.length - 1}
          step={1}
          value={currentIndex}
          aria-label={label}
          onChange={handleSliderChange}
        />
      ) : null}
    </div>
  )
}

export interface ParamSummaryCapsuleProps {
  readonly ratio: string
  readonly ratioLabel: string
  readonly resolution?: string
  readonly seconds?: number
}

export function ParamSummaryCapsule({ ratio, ratioLabel, resolution, seconds }: ParamSummaryCapsuleProps) {
  const mini = frameBoxForRatio(ratio, 12)
  return (
    <div className={css.summaryCapsule}>
      <span
        className={css.summaryMiniFrame}
        style={{ width: `${mini.width}px`, height: `${mini.height}px` }}
        aria-hidden="true"
      />
      <span>{ratioLabel}</span>
      {resolution !== undefined && resolution !== '' ? (
        <>
          <span className={css.summaryDot}>·</span>
          <span>{resolution}</span>
        </>
      ) : null}
      {seconds !== undefined ? (
        <>
          <span className={css.summaryDot}>·</span>
          <span>{seconds}s</span>
        </>
      ) : null}
    </div>
  )
}
