import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'

it('keeps the desktop welcome actions below a tall key guide and scrolls them into view', async () => {
  const executablePath = process.env.DSH_PLAYWRIGHT_EXECUTABLE_PATH
  const browser = await chromium.launch(executablePath === undefined ? {} : { executablePath })
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 600, height: 1000 } })
  const css = await readFile(new URL('../../desktop/renderer/welcome.css', import.meta.url), 'utf8')
  await page.setContent(`<style>${css}</style>
    <div id="root">
      <div class="titlebar"></div>
      <main class="welcome">
        <div class="brand"></div>
        <form id="key-form" class="key-form">
          <header class="key-heading"><h1>Welcome</h1></header>
          <div class="key-guide" style="height: 460px"></div>
          <div class="key-field">
            <input aria-label="API key" type="password">
            <p class="key-error">Check your API key and try again. The key must be active in your account.</p>
          </div>
        </form>
        <div class="actions">
          <button type="submit" form="key-form">Save and continue</button>
          <button type="button">Quit</button>
        </div>
      </main>
    </div>`)
  const main = page.locator('main')
  const geometry = () => main.evaluate((node) => {
    const box = (selector: string) => node.querySelector(selector)!.getBoundingClientRect()
    return {
      headingGap: box('h1').top - box('.brand').bottom,
      actionGap: box('.actions').top - box('.key-error').bottom,
      heightOverflow: node.scrollHeight - node.clientHeight,
      widthOverflow: node.scrollWidth - node.clientWidth,
      scrollTop: node.scrollTop,
    }
  })
  expect(await geometry()).toMatchObject({ heightOverflow: 0, widthOverflow: 0, scrollTop: 0 })

  await page.setViewportSize({ width: 320, height: 480 })
  const short = await geometry()
  expect(short.headingGap).toBeGreaterThanOrEqual(0)
  expect(short.actionGap).toBeGreaterThanOrEqual(0)
  expect(short.widthOverflow).toBe(0)
  expect(short.heightOverflow).toBeGreaterThan(0)
  const quit = page.getByRole('button', { name: 'Quit' })
  await quit.scrollIntoViewIfNeeded()
  expect((await geometry()).scrollTop).toBeGreaterThan(0)
  expect(await quit.evaluate(node => node.getBoundingClientRect().bottom)).toBeLessThanOrEqual(480)
})
