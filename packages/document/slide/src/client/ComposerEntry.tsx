/**
 * Staged deck request above the composer card.
 *
 * Rendered in `conversation.input.dock`, which sits inside the composer stack, so the
 * chip and its examples share the card's width axis instead of floating against the
 * column edge or colliding with the stats row below the card.
 *
 * Only a blank Session shows it: once the conversation has a turn, the entry is gone
 * and the composer keeps its normal height.
 */
import { memo, useSyncExternalStore } from 'react'

import { tUi, type UiLocale } from './locale.ts'

interface LocaleStoreLike {
  subscribe: (listener: () => void) => () => void
  getSnapshot: () => UiLocale
}

/** Toggle state for the staged deck request. */
export interface SlideModeStore {
  subscribe: (listener: () => void) => () => void
  getSnapshot: () => boolean
  set: (next: boolean) => void
  toggle: () => void
}

/**
 * Create the toggle store.
 * @returns Store whose snapshot is whether the deck entry is expanded.
 */
export function createSlideModeStore(): SlideModeStore {
  let active = false
  const listeners = new Set<() => void>()
  const emit = () => {
    for (const listener of listeners) listener()
  }
  return {
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getSnapshot: () => active,
    set: (next) => {
      if (active === next) return
      active = next
      emit()
    },
    toggle: () => {
      active = !active
      emit()
    },
  }
}

interface SlideComposerProps {
  localeStore?: LocaleStoreLike
  slideModeStore?: SlideModeStore
  session?: { blank?: boolean }
  inputActions?: { setDraft: (text: string) => void }
}

/** Example requests, short enough to read as one line in a chip. */
const SUGGESTION_KEYS = ['pptExampleLaunch', 'pptExampleCourse'] as const

function useLocale(store: LocaleStoreLike | undefined): UiLocale {
  const read = () => store?.getSnapshot() ?? ('zh')
  return useSyncExternalStore(store?.subscribe ?? (() => () => {}), read, read)
}

function useActive(store: SlideModeStore | undefined): boolean {
  const read = () => store?.getSnapshot() ?? false
  return useSyncExternalStore(store?.subscribe ?? (() => () => {}), read, read)
}

/**
 * The deck entry above the composer card.
 * @param props - Slot standard session props plus the injected stores.
 * @returns The chip and, while expanded, the example requests; null outside a blank Session.
 */
export const SlideComposerEntry = memo(function SlideComposerEntry(props: SlideComposerProps) {
  const { localeStore, slideModeStore, session, inputActions } = props
  const locale = useLocale(localeStore)
  const active = useActive(slideModeStore)
  if (localeStore === undefined || slideModeStore === undefined) return null
  if (session?.blank !== true) return null
  return (
    <div className="os-ppt-entry">
      <div className="os-ppt-chiprow">
        <button
          type="button"
          className="os-ppt-chip"
          data-active={active ? 'true' : 'false'}
          aria-pressed={active}
          onClick={() =>{  slideModeStore.toggle() }}
        >
          {tUi(locale, 'pptChip')}
        </button>
      </div>
      {active && inputActions !== undefined && (
        <div className="os-ppt-list" role="group" aria-label={tUi(locale, 'pptExamplesAria')}>
          {SUGGESTION_KEYS.map((key) => {
            const text = tUi(locale, key)
            return (
              <button
                key={key}
                type="button"
                className="os-ppt-example"
                onClick={() =>{  inputActions.setDraft(text) }}
              >
                <span className="os-ppt-example-text">{text}</span>
                <svg className="os-ppt-example-arrow" viewBox="0 0 16 16" aria-hidden="true">
                  <path
                    d="M6 3.5 10.5 8 6 12.5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
})
