
import type { BrandAssetsResult } from '../shared/types.ts'
import { tUi, type UiLocale } from './locale.ts'
import { SlideIcon } from './icons.tsx'

interface EmptyEaselProps {
  brand: BrandAssetsResult
  locale: UiLocale
}

/**
 * 16:9 Modern Luminous Cobalt Silk Studio Easel — matched 1:1 with Studio WorkspaceView.
 */
export function EmptyEasel({ brand, locale }: EmptyEaselProps) {
  const steps = [
    { num: '01', title: tUi(locale, 'step1Title'), desc: tUi(locale, 'step1Desc') },
    { num: '02', title: tUi(locale, 'step2Title'), desc: tUi(locale, 'step2Desc') },
    { num: '03', title: tUi(locale, 'step3Title'), desc: tUi(locale, 'step3Desc') },
  ] as const

  const hasSilkBg = brand.emptyDeckDataUrl !== ''

  return (
    <div className="os-empty-stage" data-testid="empty-canvas-stage">
      <div className="os-empty-inner">
        <div className="os-easel">
          {hasSilkBg ? (
            <img
              src={brand.emptyDeckDataUrl}
              alt=""
              aria-hidden="true"
              draggable={false}
              className="os-easel-bg"
            />
          ) : (
            <div className="os-easel-fallback-bg" aria-hidden="true" />
          )}
          <div className="os-easel-veil" aria-hidden="true" />

          <div className="os-easel-chrome">
            <div className="os-easel-top">
              <div className="os-easel-brand">
                {brand.markDataUrl !== '' ? (
                  <img src={brand.markDataUrl} alt={tUi(locale, 'brandName')} draggable={false} />
                ) : (
                  <SlideIcon size={22} />
                )}
                <span className="os-easel-brand-name">{tUi(locale, 'brandName')}</span>
              </div>
              <span className="os-easel-ratio">16 : 9</span>
            </div>

            <div className="os-easel-copy">
              <h2 className="os-easel-heading">{tUi(locale, 'emptyHeading')}</h2>
              <p className="os-easel-desc">{tUi(locale, 'emptyDesc')}</p>
            </div>

            <div className="os-easel-status">
              <span className="os-easel-dot" />
              <span>{tUi(locale, 'statusIdle')}</span>
            </div>
          </div>
        </div>

        <div className="os-empty-steps">
          {steps.map(step => (
            <div key={step.num}>
              <div className="os-empty-step-head">
                <span className="os-empty-step-num">{step.num}</span>
                <span className="os-empty-step-title">{step.title}</span>
              </div>
              <p className="os-empty-step-desc">{step.desc}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
