import { describe, expect, it } from 'vitest'
import { desktopManualUpdate } from '../src/update-channel.ts'

describe('desktop manual installer flag', () => {
  it('reads the sealed handoff flag and defaults to in-place updates', () => {
    expect(desktopManualUpdate({ dshDesktopManualUpdate: true })).toBe(true)
    expect(desktopManualUpdate({ dshDesktopManualUpdate: false })).toBe(false)
    expect(desktopManualUpdate({ dshDesktopUpdateChannel: 'nightly' })).toBe(false)
    expect(() => desktopManualUpdate(null)).toThrow(/invalid application manifest/u)
  })
})
