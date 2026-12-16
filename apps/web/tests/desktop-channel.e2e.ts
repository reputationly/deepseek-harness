/** Desktop settings show the installed release version and hide the update-channel selector. */
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { launchWebScaffold, watchConsole } from './scaffold.ts'
import { openSettings } from './support.ts'

it('hides the Desktop update channel row and shows the installed application version', async () => {
  const scaffold = await launchWebScaffold({})
  try {
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'en-US' })
      const tripwire = watchConsole(page)
      await page.addInitScript(() => {
        const state = { channel: 'stable', unlocked: false, changing: false }
        Object.assign(globalThis, { dshDesktop: {
          protocolVersion: 1,
          applicationVersion: '0.3.0-rc.3.ov.202612160919',
          updates: {
            status: async () => ({ phase: 'idle' }),
            open: async () => {},
            subscribe: () => () => {},
            channels: {
              get: async () => state,
              set: async () => ({ kind: 'unchanged', state }),
              unlockNightly: async () => ({ kind: 'unchanged', state }),
              subscribe: () => () => {},
            },
          },
        } })
      })
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await openSettings(page, 'en')
      const version = page.getByText('Current version: 0.3.0-rc.3.ov.202612160919', { exact: true })
      await version.waitFor()
      expect(await page.getByRole('group', { name: 'Update channel', exact: true }).count()).toBe(0)
      expect(await page.getByRole('button', { name: 'Update channel', exact: true }).count()).toBe(0)
      for (let i = 0; i < 4; i++) await version.click()
      expect(await page.getByRole('dialog', { name: 'Switch to nightly updates?', exact: true }).count()).toBe(0)
      await version.click()
      await page.getByRole('dialog', { name: 'Switch to nightly updates?', exact: true }).waitFor()
      expect(await page.getByRole('group', { name: 'Update channel', exact: true }).count()).toBe(0)
      expect(tripwire.pageErrors).toEqual([])
      expect(tripwire.warnings).toEqual([])
    } finally { await browser.close() }
  } finally { await scaffold.close() }
})
