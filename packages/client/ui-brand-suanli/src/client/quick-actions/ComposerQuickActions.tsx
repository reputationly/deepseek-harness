/**
 * Creation shortcuts under the blank-home composer.
 *
 * The row fills the composer card's width and splits it into equal columns, so
 * every entry stays readable without floating against the column edge. Each
 * entry opens two starter requests; choosing one writes it into the draft.
 */
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { QuickActionKey } from './locales.ts'
import css from './ComposerQuickActions.module.css'

type QuickActionId = 'slides' | 'word' | 'image' | 'video' | 'music' | 'dialogue'

interface IconProps {
  className?: string | undefined
}

function SlidesIcon({ className }: IconProps): ReactNode {
  return (
    <svg className={className} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2.5" y="3.5" width="15" height="10.5" rx="2" />
      <path d="M7.5 16.5h5M10 14v2.5" />
    </svg>
  )
}

function WordIcon({ className }: IconProps): ReactNode {
  return (
    <svg className={className} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 2.5h6.5L15.5 6.5v11H5z" />
      <path d="M11.5 2.5v4h4M7.5 10h5M7.5 13h3.5" />
    </svg>
  )
}

function ImageIcon({ className }: IconProps): ReactNode {
  return (
    <svg className={className} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2.5" y="3.5" width="15" height="13" rx="2.5" />
      <circle cx="7" cy="8" r="1.25" />
      <path d="m3.5 14 4.2-4 3.2 3 2.3-2 3.3 3" />
    </svg>
  )
}

function VideoIcon({ className }: IconProps): ReactNode {
  return (
    <svg className={className} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2.5" y="4.5" width="15" height="11" rx="2.5" />
      <path d="m8.4 7.6 4.2 2.4-4.2 2.4z" fill="currentColor" stroke="none" />
    </svg>
  )
}

function MusicIcon({ className }: IconProps): ReactNode {
  return (
    <svg className={className} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 14.5V5l7-1.5v9.5" />
      <circle cx="6" cy="14.5" r="1.8" />
      <circle cx="13" cy="13" r="1.8" />
    </svg>
  )
}

function DialogueIcon({ className }: IconProps): ReactNode {
  return (
    <svg className={className} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.5 4.5h9.5v6H6.5l-2.5 2v-2h-1.5z" />
      <path d="M8 10.5h9.5v6h-1.5v2l-2.5-2H8z" />
    </svg>
  )
}

interface QuickAction {
  id: QuickActionId
  label: QuickActionKey
  examples: readonly [QuickActionKey, QuickActionKey]
  icon: (props: IconProps) => ReactNode
}

const QUICK_ACTIONS: readonly QuickAction[] = [
  { id: 'slides', label: 'action.slides', examples: ['example.slides.launch', 'example.slides.course'], icon: SlidesIcon },
  { id: 'word', label: 'action.word', examples: ['example.word.monthly', 'example.word.research'], icon: WordIcon },
  { id: 'image', label: 'action.image', examples: ['example.image.poster', 'example.image.illustration'], icon: ImageIcon },
  { id: 'video', label: 'action.video', examples: ['example.video.product', 'example.video.city'], icon: VideoIcon },
  { id: 'music', label: 'action.music', examples: ['example.music.promo', 'example.music.song'], icon: MusicIcon },
  { id: 'dialogue', label: 'action.dialogue', examples: ['example.dialogue.podcast', 'example.dialogue.service'], icon: DialogueIcon },
]

/** The parts of the Session dock's standard seats this row reads. */
export interface ComposerQuickActionsProps {
  useSession: (select: (snapshot: { readonly blank: boolean }) => boolean) => boolean
  inputActions: { setDraft: (text: string) => void }
  t: TranslateNS<'quickActions'>
}

/**
 * The creation-shortcut row under the composer card.
 * @param props - Slot standard session props and this plugin's copy.
 * @returns The six entries and, while one is open, its starter requests; null outside a blank Session.
 */
export function ComposerQuickActions({
  useSession,
  inputActions,
  t,
}: ComposerQuickActionsProps): ReactNode {
  const blank = useSession(snapshot => snapshot.blank)
  const [openId, setOpenId] = useState<QuickActionId | null>(null)
  const panelId = useId()
  const triggers = useRef(new Map<QuickActionId, HTMLButtonElement>())
  if (!blank) return null
  const open = QUICK_ACTIONS.find(action => action.id === openId)
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape' || openId === null) return
    event.stopPropagation()
    setOpenId(null)
    triggers.current.get(openId)?.focus()
  }
  return (
    <div className={css.entry} onKeyDown={onKeyDown}>
      <div className={css.grid} role="group" aria-label={t('aria.label')}>
        {QUICK_ACTIONS.map((action) => {
          const active = action.id === openId
          const Icon = action.icon
          return (
            <button
              key={action.id}
              type="button"
              className={css.action}
              data-active={active ? 'true' : 'false'}
              aria-expanded={active}
              aria-controls={active ? panelId : undefined}
              ref={(element) => {
                if (element === null) triggers.current.delete(action.id)
                else triggers.current.set(action.id, element)
              }}
              onClick={() => { setOpenId(active ? null : action.id) }}
            >
              <Icon className={css.icon} />
              <span className={css.label}>{t(action.label)}</span>
            </button>
          )
        })}
      </div>
      {open !== undefined && (
        <div
          id={panelId}
          className={css.panel}
          role="group"
          aria-label={t('aria.examples', { action: t(open.label) })}
        >
          {open.examples.map((key) => {
            const text = t(key)
            return (
              <button
                key={key}
                type="button"
                className={css.example}
                onClick={() => { inputActions.setDraft(text) }}
              >
                <span className={css.exampleText}>{text}</span>
                <svg className={css.exampleArrow} viewBox="0 0 16 16" aria-hidden="true">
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
}
