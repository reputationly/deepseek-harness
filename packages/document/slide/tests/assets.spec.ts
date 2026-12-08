import { existsSync } from 'node:fs'
import { cp, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { pathToFileURL } from 'node:url'

import { findPluginRoot, loadBrandAssets, resolvePluginAssets } from '../src/host/assets.ts'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

describe('bundled asset resolution', () => {
  it('resolves the skill, its scripts, and the preview artwork from the package root', async () => {
    const assets = resolvePluginAssets()
    expect(existsSync(assets.skillFile)).toBe(true)
    expect(existsSync(join(assets.scriptsDir, 'html_to_pptx.py'))).toBe(true)
    expect(existsSync(join(assets.brandDir, 'slide-mark-512.png'))).toBe(true)
    expect(existsSync(join(assets.brandDir, 'empty-deck.webp'))).toBe(true)

    const brand = await loadBrandAssets(assets.brandDir)
    expect(brand.markDataUrl.startsWith('data:image/png;base64,')).toBe(true)
    expect(brand.emptyDeckDataUrl.startsWith('data:image/webp;base64,')).toBe(true)
  })

  it('refuses a package root without a bundled skill', async () => {
    const emptyRoot = await mkdtemp(join(tmpdir(), 'dsh-slide-empty-'))
    tempDirs.push(emptyRoot)
    expect(() => resolvePluginAssets({ pluginRoot: emptyRoot })).toThrow(/assets not found/u)
  })

  it('walks up from an installed module to the package root that carries a manifest', () => {
    // `lib/index.js` sits one level below the package root, which is what a real install looks
    // like; the walk must stop at the first directory holding a package.json.
    const bundledEntry = join(resolvePluginAssets().pluginRoot, 'lib', 'index.js')
    expect(findPluginRoot(pathToFileURL(bundledEntry).href)).toBe(resolvePluginAssets().pluginRoot)
  })

  it('stops at the filesystem root when no ancestor carries a manifest', () => {
    // Nothing above a bare root-level path holds a package.json, so the walk ends at `/`.
    const missing = join('/nonexistent-slide-root', 'deep', 'entry.js')
    expect(findPluginRoot(pathToFileURL(missing).href)).toBe('/nonexistent-slide-root')
  })

  it('returns empty data URLs when the artwork files are absent', async () => {
    const emptyRoot = await mkdtemp(join(tmpdir(), 'dsh-slide-noart-'))
    tempDirs.push(emptyRoot)
    expect(await loadBrandAssets(emptyRoot)).toEqual({ markDataUrl: '', emptyDeckDataUrl: '' })
  })

  it('reuses the decoded artwork for the same brand directory', async () => {
    const brandDir = resolvePluginAssets().brandDir
    const first = await loadBrandAssets(brandDir)
    const second = await loadBrandAssets(brandDir)
    expect(second).toBe(first)
  })

  it('follows a relocated package root', async () => {
    const moved = await mkdtemp(join(tmpdir(), 'dsh-slide-moved-'))
    tempDirs.push(moved)
    const source = resolvePluginAssets()
    await cp(source.skillDir, join(moved, 'skill'), { recursive: true })
    await cp(source.brandDir, join(moved, 'assets'), { recursive: true })

    const relocated = resolvePluginAssets({ pluginRoot: moved })
    expect(relocated.skillFile).toBe(join(moved, 'skill', 'SKILL.md'))
    expect(relocated.scriptsDir).toBe(join(moved, 'skill', 'scripts'))
    expect(relocated.brandDir).toBe(join(moved, 'assets'))
  })
})
