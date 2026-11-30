/**
 * Limits on what the application page and the pet window may send to the shell: known asset routes, bounded
 * state, and commands that match a live notification. Adapted from MichengAI/dsh-codex-desktop (Apache-2.0).
 */

/** IPC channel names shared by the shell, the application preload, and the pet window preload. */
export const PET_IPC = {
  sync: 'dsh-pet:sync',
  command: 'dsh-pet:command',
  commandResult: 'dsh-pet:command-result',
  state: 'dsh-pet:state',
  cursor: 'dsh-pet:cursor',
  ready: 'dsh-pet:ready',
  pointer: 'dsh-pet:pointer',
  move: 'dsh-pet:move',
  layout: 'dsh-pet:layout',
  action: 'dsh-pet:action',
} as const

import { PET_SPRITE_BOTTOM, PET_SPRITE_RIGHT } from './pet-gaze.ts'

export const PET_WINDOW_WIDTH = 320
export const PET_WINDOW_HEIGHT = 560

/**
 * Window options that differ by platform. On macOS only a panel joins another application's full-screen Space, and
 * leaving the process type alone keeps the Dock icon while the window shows on every Space.
 */
export function petWindowPlatformOptions(platform: NodeJS.Platform): {
  window: { type?: 'panel'; enableLargerThanScreen: true }
  workspaces: { visibleOnFullScreen: true; skipTransformProcessType?: true }
} {
  // enableLargerThanScreen lifts the macOS frame constraint that otherwise pins a visible window's top
  // to the menu bar: without it setPosition above the work area reads back clamped (measured on macOS
  // 15, Electron 44), and the pet's transparent padding could never leave the screen. It is a no-op on
  // the other platforms, which never constrained the frame in the first place.
  return platform === 'darwin'
    ? { window: { type: 'panel', enableLargerThanScreen: true }, workspaces: { visibleOnFullScreen: true, skipTransformProcessType: true } }
    : { window: { enableLargerThanScreen: true }, workspaces: { visibleOnFullScreen: true } }
}

export interface PetNotifications {
  items: Array<{
    id: string
    token: string
    pose: string
    title: string
    text: string
    sessionId?: string | undefined
    updatedAt: number
    request?: {
      key: string
      kind: string
      toolName?: string
      reason?: string
      questions?: Array<{
        id: string
        question: string
        detail?: string
        multiSelect?: boolean
        options?: Array<{ label: string; description?: string }>
      }>
    }
  }>
  hidden: number
  activity: PetWindowState['activity']
}
export interface PetWindowState {
  sprite?: string | undefined
  language?: string
  notifications?: PetNotifications | undefined
  pet: {
    id: string
    name: string
    description: string
    url: string
    version: 1 | 2
    source: 'builtin' | 'custom'
  }
  config: {
    selected: string
    visible: boolean
    size: number
    position: { x: number; y: number } | null
  }
  activity: { pose: string; title: string; text: string; sessionId?: string | undefined }
}
export function parsePetWindowState(value: unknown): PetWindowState | null {
  if (!value || typeof value !== 'object') return null
  const { pet, config, activity, notifications, language, sprite } =
    value as Partial<PetWindowState>
  if (
    sprite !== undefined &&
    (typeof sprite !== 'string' ||
      sprite.length > 23 * 1024 * 1024 ||
      !/^data:image\/(png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(sprite))
  )
    return null
  if (!pet || !config || !activity) return null
  if (
    language !== undefined &&
    (typeof language !== 'string' ||
      !/^[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{1,8})*$/.test(language))
  )
    return null
  if (typeof pet.id !== 'string' || !/^(custom:)?[\w-]+$/.test(pet.id))
    return null
  if (
    pet.url !== `/dsh-codex-pet/asset/${encodeURIComponent(pet.id)}` ||
    ![1, 2].includes(pet.version)
  )
    return null
  if (
    typeof pet.name !== 'string' ||
    pet.name.length > 100 ||
    typeof pet.description !== 'string' ||
    pet.description.length > 300
  )
    return null
  if (!(['builtin', 'custom'] as string[]).includes(pet.source)) return null
  if (
    !Number.isFinite(config.size) ||
    config.size < 48 ||
    config.size > 224 ||
    typeof config.visible !== 'boolean'
  )
    return null
  if (
    ![
      'idle',
      'running',
      'waiting',
      'review',
      'failed',
      'waving',
      'jumping',
      'running-left',
      'running-right',
    ].includes(activity.pose)
  )
    return null
  if (typeof activity.title !== 'string' || typeof activity.text !== 'string')
    return null
  if (
    activity.sessionId !== undefined &&
    (typeof activity.sessionId !== 'string' || activity.sessionId.length > 512)
  )
    return null
  if (notifications !== undefined && !validNotifications(notifications))
    return null
  return {
    sprite,
    language: language ?? 'zh',
    notifications,
    pet: { ...pet },
    config: {
      selected: pet.id,
      visible: config.visible,
      size: config.size,
      position: null,
    },
    activity: {
      pose: activity.pose,
      title: activity.title.slice(0, 200),
      text: activity.text.slice(0, 300),
      sessionId: activity.sessionId,
    },
  }
}
/** The rectangle of the window that carries visible pixels, in window CSS pixels. */
export interface PetContentRect {
  x: number
  y: number
  width: number
  height: number
}

/**
 * The sprite's own rect before the renderer reports a measured one: it sits at the bottom-right of the
 * window, `PET_SPRITE_RIGHT`/`PET_SPRITE_BOTTOM` away from the edges, `size` wide and `size * 208 / 192` tall.
 */
export function petSpriteContentRect(size: number): PetContentRect {
  const height = size * 208 / 192
  return {
    x: PET_WINDOW_WIDTH - PET_SPRITE_RIGHT - size,
    y: PET_WINDOW_HEIGHT - PET_SPRITE_BOTTOM - height,
    width: size,
    height,
  }
}

/** Whether a layout report from the renderer is believable: finite, positive, and inside the window. */
export function validPetContentRect(value: unknown): value is PetContentRect {
  if (!value || typeof value !== 'object') return false
  const { x, y, width, height } = value as Partial<PetContentRect>
  if (typeof x !== 'number' || typeof y !== 'number' || typeof width !== 'number' || typeof height !== 'number') return false
  if (![x, y, width, height].every(Number.isFinite)) return false
  if (width <= 0 || height <= 0) return false
  if (width > PET_WINDOW_WIDTH || height > PET_WINDOW_HEIGHT) return false
  return x >= 0 && y >= 0 && x + width <= PET_WINDOW_WIDTH && y + height <= PET_WINDOW_HEIGHT
}

/**
 * Window position such that the visible content rect lies inside the work area. The window is larger
 * than the pet because the transparent padding around the sprite is where the panel grows into, so the
 * window itself may extend past the screen edges — only the content must stay reachable. Content larger
 * than the area aligns its top-left with the area's.
 */
export function constrainPetContent(
  position: { x: number; y: number },
  content: PetContentRect,
  area: { x: number; y: number; width: number; height: number },
): { x: number; y: number } {
  const axis = (contentStart: number, contentSize: number, areaStart: number, areaSize: number, wanted: number): number => {
    if (contentSize >= areaSize) return Math.round(areaStart - contentStart)
    return Math.round(Math.max(areaStart - contentStart, Math.min(areaStart + areaSize - contentStart - contentSize, wanted)))
  }
  return {
    x: axis(content.x, content.width, area.x, area.width, position.x),
    y: axis(content.y, content.height, area.y, area.height, position.y),
  }
}

/** Center of the visible content in screen coordinates, for picking the display the pet is really on. */
export function petContentCenter(
  position: { x: number; y: number },
  content: PetContentRect,
): { x: number; y: number } {
  return { x: position.x + content.x + content.width / 2, y: position.y + content.y + content.height / 2 }
}

/** Whether a value that arrived over IPC is there at all, whatever its declared type says. */
function present(value: unknown): boolean {
  return value !== null && value !== undefined
}

/** Bound the size and renderable structure of notifications; the source still checks each action against the live request. */
function validNotifications(value: PetNotifications): boolean {
  const text = (v: unknown, max = 10000): v is string =>
    typeof v === 'string' && v.length <= max
  if (
    !present(value) ||
    !Array.isArray(value.items) ||
    value.items.length > 500 ||
    !Number.isInteger(value.hidden) ||
    value.hidden < 0
  )
    return false
  if (JSON.stringify(value).length > 1000000) return false
  return value.items.every(
    item =>
      present(item) &&
      text(item.id, 512) &&
      text(item.token, 1024) &&
      text(item.title) &&
      text(item.text) &&
      ['waiting', 'failed', 'review', 'running'].includes(item.pose) &&
      Number.isFinite(item.updatedAt) &&
      (!item.request ||
        (text(item.request.key, 1024) &&
          text(item.request.kind, 100) &&
          (item.request.toolName === undefined ||
            text(item.request.toolName)) &&
          (item.request.reason === undefined ||
            text(item.request.reason, 100000)) &&
          (item.request.questions === undefined ||
            (Array.isArray(item.request.questions) &&
              item.request.questions.length <= 100 &&
              item.request.questions.every(
                q =>
                  present(q) &&
                  text(q.id, 512) &&
                  text(q.question) &&
                  (q.detail === undefined || text(q.detail, 100000)) &&
                  (q.multiSelect === undefined ||
                    typeof q.multiSelect === 'boolean') &&
                  (q.options === undefined ||
                    (Array.isArray(q.options) &&
                      q.options.length <= 100 &&
                      q.options.every(
                        o =>
                          present(o) &&
                          text(o.label) &&
                          (o.description === undefined || text(o.description)),
                      ))),
              ))))),
  )
}
export function validPetCommand(
  value: unknown,
  state: PetWindowState | null,
): boolean {
  if (!value || typeof value !== 'object' || !state?.notifications)
    return false
  if (JSON.stringify(value).length > 100000) return false
  const v = value as Record<string, unknown>
  if (v.type === 'restore') return true
  if (v.type === 'sort') return typeof v.latest === 'boolean'
  const item = state.notifications.items.find(
    n => n.id === v.id && n.token === v.token,
  )
  if (!item) return false
  if (v.type === 'stop') return item.pose === 'running'
  if (v.type === 'open' || v.type === 'dismiss') return true
  const request = item.request
  if (!request || request.key !== v.requestKey) return false
  if (v.type === 'approve' || v.type === 'reject')
    return request.kind === 'approval'
  if (
    v.type !== 'answer' ||
    !['question', 'plan-review'].includes(request.kind)
  )
    return false
  return validAnswers(request.questions ?? [], v.answers)
}

/** Answers follow the plugin's public answer protocol; the plugin checks them again against the latest request. */
function validAnswers(
  questions: NonNullable<
    NonNullable<PetNotifications['items'][number]['request']>['questions']
  >,
  value: unknown,
): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const answers = (value as Record<string, unknown>).answers
  if (!Array.isArray(answers) || answers.length !== questions.length)
    return false
  const list: unknown[] = answers
  const ids = new Set<string>()
  for (const answer of list) {
    if (typeof answer !== 'object' || answer === null || Array.isArray(answer))
      return false
    const entry = answer as { id?: unknown; selected?: unknown; custom?: unknown }
    const question = questions.find(question => question.id === entry.id)
    if (!question || ids.has(question.id) || !Array.isArray(entry.selected))
      return false
    ids.add(question.id)
    const selected: unknown[] = entry.selected
    if (new Set(selected).size !== selected.length) return false
    if (
      selected.some(
        label =>
          typeof label !== 'string' ||
          !question.options?.some(option => option.label === label),
      )
    )
      return false
    if (
      entry.custom !== undefined &&
      (typeof entry.custom !== 'string' || entry.custom.length > 10000)
    )
      return false
    const hasCustom =
      typeof entry.custom === 'string' && entry.custom.trim().length > 0
    if (selected.length === 0 && !hasCustom) return false
    if (
      !question.multiSelect &&
      (selected.length > 1 || (selected.length > 0 && hasCustom))
    )
      return false
  }
  return true
}
