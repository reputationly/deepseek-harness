import { describe, expect, it, vi } from 'vitest'
import { gazeDelta, gazePayload, lookCell, spritePixel } from '../src/pet/pet-gaze.ts'
import { createPetHostBridge } from '../src/pet/pet-host-bridge.ts'
import {
  PET_IPC,
  constrainPetContent,
  petContentCenter,
  petSpriteContentRect,
  validPetContentRect,
  parsePetWindowState,
  petWindowPlatformOptions,
  validPetCommand,
  type PetWindowState,
} from '../src/pet/pet-window-policy.ts'

const sprite = 'data:image/webp;base64,AAAA'

function snapshot(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sprite,
    language: 'zh-CN',
    pet: { id: 'suanli', name: 'Suanli', description: 'Garlic cat', url: '/dsh-codex-pet/asset/suanli', version: 2, source: 'builtin' },
    config: { selected: 'suanli', visible: true, size: 120, position: null },
    activity: { pose: 'idle', title: '', text: '' },
    notifications: { items: [], hidden: 0, activity: { pose: 'idle', title: '', text: '' } },
    ...overrides,
  }
}

function stateWith(items: unknown[]): PetWindowState {
  const state = parsePetWindowState(snapshot({ notifications: { items, hidden: 0, activity: { pose: 'idle', title: '', text: '' } } }))
  if (state === null) throw new Error('fixture state did not parse')
  return state
}

describe('parsePetWindowState', () => {
  it('accepts the snapshot the pet plugin publishes and drops the stored position', () => {
    const state = parsePetWindowState(snapshot({ config: { selected: 'suanli', visible: true, size: 120, position: { x: 3, y: 4 } } }))
    expect(state?.pet.id).toBe('suanli')
    expect(state?.config).toEqual({ selected: 'suanli', visible: true, size: 120, position: null })
    expect(state?.sprite).toBe(sprite)
  })

  it.each([
    ['a sprite that is not an image data URL', { sprite: 'https://example.com/pet.webp' }],
    ['an asset route outside the plugin', { pet: { id: 'suanli', name: 'S', description: '', url: '/other/asset/suanli', version: 2, source: 'builtin' } }],
    ['an identifier with path characters', { pet: { id: '../x', name: 'S', description: '', url: '/dsh-codex-pet/asset/..%2Fx', version: 2, source: 'builtin' } }],
    ['an unknown spritesheet version', { pet: { id: 'suanli', name: 'S', description: '', url: '/dsh-codex-pet/asset/suanli', version: 3, source: 'builtin' } }],
    ['an unknown source', { pet: { id: 'suanli', name: 'S', description: '', url: '/dsh-codex-pet/asset/suanli', version: 2, source: 'remote' } }],
    ['a size outside the supported range', { config: { selected: 'suanli', visible: true, size: 400, position: null } }],
    ['an unknown pose', { activity: { pose: 'dancing', title: '', text: '' } }],
    ['a malformed language tag', { language: 'zh CN' }],
    ['a notification without a token', { notifications: { items: [{ id: 'a', pose: 'running', title: 't', text: 'x', updatedAt: 1 }], hidden: 0 } }],
  ])('rejects %s', (_name, overrides) => {
    expect(parsePetWindowState(snapshot(overrides))).toBeNull()
  })

  it('rejects values that are not snapshots', () => {
    expect(parsePetWindowState(null)).toBeNull()
    expect(parsePetWindowState('pet')).toBeNull()
    expect(parsePetWindowState({})).toBeNull()
  })
})

describe('validPetCommand', () => {
  const running = { id: 'a', token: 't1', pose: 'running', title: 'Task', text: 'Working', updatedAt: 1 }
  const approval = { id: 'b', token: 't2', pose: 'waiting', title: 'Task', text: 'Waiting', updatedAt: 2, request: { key: 'k', kind: 'approval' } }
  const question = {
    id: 'c', token: 't3', pose: 'waiting', title: 'Task', text: 'Waiting', updatedAt: 3,
    request: { key: 'q', kind: 'question', questions: [{ id: 'q1', question: 'Pick', options: [{ label: 'A' }, { label: 'B' }] }] },
  }
  const state = stateWith([running, approval, question])

  it('allows actions that match a live notification', () => {
    expect(validPetCommand({ type: 'stop', id: 'a', token: 't1' }, state)).toBe(true)
    expect(validPetCommand({ type: 'open', id: 'b', token: 't2' }, state)).toBe(true)
    expect(validPetCommand({ type: 'approve', id: 'b', token: 't2', requestKey: 'k' }, state)).toBe(true)
    expect(validPetCommand({ type: 'answer', id: 'c', token: 't3', requestKey: 'q', answers: { answers: [{ id: 'q1', selected: ['A'] }] } }, state)).toBe(true)
    expect(validPetCommand({ type: 'restore' }, state)).toBe(true)
    expect(validPetCommand({ type: 'sort', latest: true }, state)).toBe(true)
  })

  it('refuses actions for a stale token, another request, or the wrong kind', () => {
    expect(validPetCommand({ type: 'stop', id: 'a', token: 'old' }, state)).toBe(false)
    expect(validPetCommand({ type: 'stop', id: 'b', token: 't2' }, state)).toBe(false)
    expect(validPetCommand({ type: 'approve', id: 'b', token: 't2', requestKey: 'other' }, state)).toBe(false)
    expect(validPetCommand({ type: 'approve', id: 'c', token: 't3', requestKey: 'q' }, state)).toBe(false)
    expect(validPetCommand({ type: 'sort', latest: 'yes' }, state)).toBe(false)
    expect(validPetCommand({ type: 'open', id: 'a', token: 't1' }, null)).toBe(false)
  })

  it('refuses answers that do not fit the question', () => {
    const answer = (answers: unknown): unknown => ({ type: 'answer', id: 'c', token: 't3', requestKey: 'q', answers: { answers } })
    expect(validPetCommand(answer([{ id: 'q1', selected: ['C'] }]), state)).toBe(false)
    expect(validPetCommand(answer([{ id: 'q1', selected: ['A', 'B'] }]), state)).toBe(false)
    expect(validPetCommand(answer([{ id: 'q1', selected: [] }]), state)).toBe(false)
    expect(validPetCommand(answer([{ id: 'q1', selected: [], custom: 'something else' }]), state)).toBe(true)
    expect(validPetCommand(answer([]), state)).toBe(false)
    expect(validPetCommand(answer([null]), state)).toBe(false)
  })
})

describe('constrainPetContent', () => {
  const area = { x: 0, y: 25, width: 1920, height: 1040 }
  // Sprite-only content of the default size 120: 120 wide, 130 tall, anchored at the window's bottom-right.
  const spriteContent = petSpriteContentRect(120)

  it('keeps a position whose content is inside the work area', () => {
    expect(constrainPetContent({ x: 100, y: 200 }, spriteContent, area)).toEqual({ x: 100, y: 200 })
  })

  it('lets the transparent top of the window leave the work area while the sprite stays in', () => {
    // The window is 560 tall; the sprite box starts 400px down. A window top 300px above the area top
    // still has the sprite fully inside, so nothing pulls it back down.
    const result = constrainPetContent({ x: 100, y: area.y - 300 }, spriteContent, area)
    expect(result.y).toBe(area.y - 300)
  })

  it('pulls the window down only when the sprite itself crosses the top edge', () => {
    const tooHigh = area.y - spriteContent.y - 1
    const result = constrainPetContent({ x: 100, y: tooHigh - 10 }, spriteContent, area)
    expect(result.y).toBe(Math.round(area.y - spriteContent.y))
  })

  it('keeps the content inside the left, right, and bottom edges', () => {
    const left = constrainPetContent({ x: -5000, y: 200 }, spriteContent, area)
    expect(left.x + spriteContent.x).toBeGreaterThanOrEqual(area.x)
    const right = constrainPetContent({ x: 5000, y: 200 }, spriteContent, area)
    expect(right.x + spriteContent.x + spriteContent.width).toBeLessThanOrEqual(area.x + area.width)
    const bottom = constrainPetContent({ x: 100, y: 5000 }, spriteContent, area)
    expect(bottom.y + spriteContent.y + spriteContent.height).toBeLessThanOrEqual(area.y + area.height)
  })

  it('constrains the union of the sprite and an open panel, which reaches the window top', () => {
    const union = { x: 84, y: 8, width: 224, height: 522 }
    // The panel top is 8px into the window, so the window may rise at most 8px above the area top.
    const result = constrainPetContent({ x: 100, y: area.y - 100 }, union, area)
    expect(result.y).toBe(Math.round(area.y - union.y))
  })

  it('aligns the top-left of content larger than the area', () => {
    const huge = { x: 10, y: 10, width: 300, height: 5000 }
    expect(constrainPetContent({ x: 100, y: 100 }, huge, area).y).toBe(area.y - 10)
    const wide = { x: 10, y: 10, width: 5000, height: 100 }
    expect(constrainPetContent({ x: 100, y: 100 }, wide, area).x).toBe(area.x - 10)
  })

  it('uses the negative origin of a display left of or above the primary one', () => {
    const leftDisplay = { x: -1280, y: -500, width: 1280, height: 720 }
    const result = constrainPetContent({ x: -3000, y: -900 }, spriteContent, leftDisplay)
    expect(result.x + spriteContent.x).toBeGreaterThanOrEqual(-1280)
    expect(result.y + spriteContent.y).toBeGreaterThanOrEqual(-500)
    // A valid position inside that display stays untouched.
    const inside = constrainPetContent({ x: -1000, y: -400 }, spriteContent, leftDisplay)
    expect(inside).toEqual({ x: -1000, y: -400 })
  })
})

describe('petSpriteContentRect', () => {
  it('anchors the sprite at the bottom-right padding the renderer stylesheet uses', () => {
    const rect = petSpriteContentRect(120)
    expect(rect.width).toBe(120)
    expect(rect.height).toBeCloseTo(120 * 208 / 192)
    expect(rect.x + rect.width).toBe(320 - 12)
    expect(rect.y + rect.height).toBe(560 - 30)
  })
})

describe('validPetContentRect', () => {
  const good = { x: 84, y: 8, width: 224, height: 522 }
  it.each([
    ['a measured union rect', good, true],
    ['the sprite-only fallback rect', petSpriteContentRect(96), true],
    ['a non-object', 'x', false],
    ['a zero-width rect', { ...good, width: 0 }, false],
    ['a negative origin', { ...good, x: -1 }, false],
    ['a rect wider than the window', { ...good, width: 321 }, false],
    ['a rect escaping the window', { x: 200, y: 8, width: 121, height: 100 }, false],
    ['a non-finite edge', { ...good, y: Number.NaN }, false],
  ])('%s', (_label, value, expected) => {
    expect(validPetContentRect(value)).toBe(expected)
  })
})

describe('petContentCenter', () => {
  it('translates the content rect into screen coordinates', () => {
    const center = petContentCenter({ x: 100, y: 200 }, { x: 10, y: 20, width: 100, height: 100 })
    expect(center).toEqual({ x: 160, y: 270 })
  })
})

describe('gaze', () => {
  it('reports no direction inside the dead zone', () => {
    expect(lookCell(5, 5)).toBeNull()
  })

  it('maps the cursor to 16 clockwise frames starting straight up', () => {
    expect(lookCell(0, -100)).toEqual({ row: 9, col: 0 })
    expect(lookCell(100, 0)).toEqual({ row: 9, col: 4 })
    expect(lookCell(0, 100)).toEqual({ row: 10, col: 0 })
    expect(lookCell(-100, 0)).toEqual({ row: 10, col: 4 })
  })

  it('measures the offset from the sprite center', () => {
    expect(gazeDelta({ x: 248, y: 465 }, { x: 0, y: 0, width: 320, height: 560 }, 120)).toEqual({ dx: 0, dy: 0 })
  })

  it('follows the cursor only for an idle version 2 pet', () => {
    const bounds = { x: 0, y: 0, width: 320, height: 560 }
    const idle = { pet: { version: 2 }, activity: { pose: 'idle' }, config: { size: 120 } }
    expect(gazePayload(idle, { x: 0, y: 0 }, bounds)).toEqual({ dx: -248, dy: -465 })
    expect(gazePayload({ ...idle, pet: { version: 1 } }, { x: 0, y: 0 }, bounds)).toBeNull()
    expect(gazePayload({ ...idle, activity: { pose: 'running' } }, { x: 0, y: 0 }, bounds)).toBeNull()
    expect(gazePayload(null, { x: 0, y: 0 }, bounds)).toBeNull()
  })
})

describe('createPetHostBridge', () => {
  function fakeIpc() {
    const listeners = new Map<string, (...values: unknown[]) => void>()
    return {
      listeners,
      invoke: vi.fn(() => Promise.resolve()),
      send: vi.fn(),
      on: vi.fn((channel: string, listener: (...values: unknown[]) => void) => { listeners.set(channel, listener) }),
      removeListener: vi.fn((channel: string) => { listeners.delete(channel) }),
    }
  }

  it('forwards pet state to the shell', async () => {
    const ipc = fakeIpc()
    await createPetHostBridge(ipc as never).sync({ pet: null })
    expect(ipc.invoke).toHaveBeenCalledWith(PET_IPC.sync, { pet: null })
  })

  it('reports the outcome of each relayed command by its identifier', async () => {
    const ipc = fakeIpc()
    const handler = vi.fn((command: unknown) => (command as { type: string }).type === 'stop' ? Promise.resolve() : Promise.reject(new Error('gone')))
    const stop = createPetHostBridge(ipc as never).onCommand(handler)
    ipc.listeners.get(PET_IPC.command)?.({}, 'one', { type: 'stop' })
    ipc.listeners.get(PET_IPC.command)?.({}, 'two', { type: 'open' })
    await vi.waitFor(() => { expect(ipc.send).toHaveBeenCalledTimes(2) })
    expect(ipc.send).toHaveBeenCalledWith(PET_IPC.commandResult, 'one')
    expect(ipc.send).toHaveBeenCalledWith(PET_IPC.commandResult, 'two', 'gone')
    stop()
    expect(ipc.listeners.has(PET_IPC.command)).toBe(false)
  })

  it('relays shell actions until the listener is removed', () => {
    const ipc = fakeIpc()
    const actions: string[] = []
    const stop = createPetHostBridge(ipc as never).onAction((action) => { actions.push(action) })
    ipc.listeners.get(PET_IPC.action)?.({}, 'settings')
    stop()
    expect(actions).toEqual(['settings'])
    expect(ipc.listeners.has(PET_IPC.action)).toBe(false)
  })
})

describe('sprite pixel', () => {
  it('maps a point of the displayed sprite to the cell of the current frame', () => {
    expect(spritePixel(0, 0, 192, { row: 0, col: 0 })).toEqual({ x: 0, y: 0 })
    expect(spritePixel(191, 207, 192, { row: 3, col: 2 })).toEqual({ x: 2 * 192 + 191, y: 3 * 208 + 207 })
  })

  it('scales a sprite displayed at another size back to source pixels', () => {
    expect(spritePixel(48, 52, 96, { row: 9, col: 7 })).toEqual({ x: 7 * 192 + 96, y: 9 * 208 + 104 })
  })

  it('reports nothing outside the cell', () => {
    expect(spritePixel(-1, 10, 192, { row: 0, col: 0 })).toBeNull()
    expect(spritePixel(192, 10, 192, { row: 0, col: 0 })).toBeNull()
    expect(spritePixel(10, 208, 192, { row: 0, col: 0 })).toBeNull()
    expect(spritePixel(Number.NaN, 10, 192, { row: 0, col: 0 })).toBeNull()
  })
})

describe('pet window platform options', () => {
  it('opens a panel that keeps the process type on macOS, so the pet joins full-screen Spaces', () => {
    expect(petWindowPlatformOptions('darwin')).toEqual({
      window: { type: 'panel', enableLargerThanScreen: true },
      workspaces: { visibleOnFullScreen: true, skipTransformProcessType: true },
    })
  })

  it('keeps an ordinary window elsewhere', () => {
    expect(petWindowPlatformOptions('win32')).toEqual({ window: { enableLargerThanScreen: true }, workspaces: { visibleOnFullScreen: true } })
    expect(petWindowPlatformOptions('linux')).toEqual({ window: { enableLargerThanScreen: true }, workspaces: { visibleOnFullScreen: true } })
  })

  it('accepts the smallest and rejects a smaller pet size', () => {
    const sized = (size: number): Record<string, unknown> => snapshot({ config: { selected: 'suanli', visible: true, size, position: null } })
    expect(parsePetWindowState(sized(48))?.config.size).toBe(48)
    expect(parsePetWindowState(sized(47))).toBeNull()
  })
})
