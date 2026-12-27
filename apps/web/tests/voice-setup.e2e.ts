/** With empty local caches, enabling voice input guides the user to local setup without starting installation. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { captureStableAria, compareOrRefreshGolden, launchWebScaffold, watchConsole, webSnapshotMode, type WebScaffold } from './scaffold.ts'
import { newEnglishPage } from './support.ts'

const bundle = fileURLToPath(new URL('../../../packages/experimental/voice-input-bundle', import.meta.url))
const expected = fileURLToPath(new URL('./expected/voice-setup.expected.md', import.meta.url))

it('guides a newly enabled voice plugin to local setup and lets the user postpone it', async () => {
  const resources: { scaffold?: WebScaffold; browser?: Browser } = {}
  onTestFinished(async () => {
    try { await resources.browser?.close() } finally { await resources.scaffold?.close() }
  })
  // This fork starts background model preparation by default. Disable it here so
  // the guided first-use dialog and its explicit navigation remain covered.
  const root = await mkdtemp(join(tmpdir(), 'dsh-voice-setup-'))
  onTestFinished(async () => { await rm(root, { recursive: true, force: true }) })
  const overlay = join(root, 'voice.patch.yml')
  await writeFile(overlay, `- id: speech-to-text-sensevoice\n  config:\n    dataRoot: ${JSON.stringify(join(root, 'models'))}\n    prepareOnStart: false\n`)
  const scaffold = await launchWebScaffold({ profile: { packages: [{ dir: bundle, enabled: false }] }, extraOverlayPath: overlay })
  resources.scaffold = scaffold
  const browser = await chromium.launch()
  resources.browser = browser
  const page = await newEnglishPage(browser), tripwire = watchConsole(page)
  await page.goto(scaffold.authenticatedUrl)
  await page.getByRole('button', { name: 'Plugins', exact: true }).click()
  await page.getByRole('button', { name: 'Voice input', exact: true }).click()
  const detail = page.locator('[data-plugin-detail="@deepseek-ai/dsh-experimental-voice-input-bundle"]')
  const toggle = detail.getByRole('switch', { name: 'Enable Voice input', exact: true })
  await toggle.waitFor()
  expect(await toggle.getAttribute('aria-checked')).toBe('false')
  const dialog = page.getByRole('dialog', { name: 'Set up voice input before recording', exact: true })
  expect(await dialog.count()).toBe(0)
  await toggle.click()
  await dialog.waitFor()
  await compareOrRefreshGolden(expected, await captureStableAria(page, '[role="dialog"]', scaffold.workspaceCwd), webSnapshotMode())
  await dialog.getByRole('button', { name: 'Later', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  expect(await toggle.getAttribute('aria-checked')).toBe('true')
  const card = page.locator('[data-plugin-package="@deepseek-ai/dsh-experimental-voice-input-bundle"]')
  expect(await card.getAttribute('data-enabled')).toBe('true')
  await toggle.click()
  await detail.getByRole('switch', { name: 'Enable Voice input', exact: true, checked: false }).click()
  await dialog.getByRole('button', { name: 'Go to setup', exact: true }).click()
  await page.getByRole('button', { name: 'Download and prepare', exact: true }).waitFor()
  expect(await dialog.count()).toBe(0)
  expect(await page.getByText('Local models will be downloaded to the machine running DSH. No Python or compiler is required.', { exact: true }).count()).toBe(1)
  expect(await page.getByText('Audio is recognized on the machine running DSH. If models need downloading, that machine must be able to reach the selected source and its file services. Configure a proxy on that machine if needed.', { exact: true }).count()).toBe(1)
  const source = page.getByLabel('Model download source', { exact: true })
  expect(await source.inputValue()).toBe('')
  expect(await source.getByRole('option').allTextContents()).toEqual(['Automatic (recommended)', 'Hugging Face', 'HF-Mirror (China mirror)'])
  await compareOrRefreshGolden(fileURLToPath(new URL('./expected/voice-source-auto.expected.md', import.meta.url)),
    await captureStableAria(page, '[data-speech-provider="sensevoice-local"]', scaffold.workspaceCwd), webSnapshotMode())
  await source.selectOption('https://hf-mirror.com')
  await compareOrRefreshGolden(fileURLToPath(new URL('./expected/voice-source-manual.expected.md', import.meta.url)),
    await captureStableAria(page, '[data-speech-provider="sensevoice-local"]', scaffold.workspaceCwd), webSnapshotMode())
  expect(tripwire.pageErrors).toEqual([])
})
