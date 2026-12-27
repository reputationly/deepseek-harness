import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import {
  buildIndex,
  buildVersionManifest,
  collect,
  latestName,
  parseVersionListing,
  rewriteFeed,
  synthesizeFeed,
  type AuroraIndex,
  type AuroraVersion,
} from './aurora-publish.mjs'

describe('aurora publish artifact grouping', () => {
  it('names the channel feeds packaged clients request', () => {
    const directory = mkdtempSync(join(tmpdir(), 'aurora-publish-'))
    onTestFinished(() => { rmSync(directory, { recursive: true, force: true }) })
    for (const name of [
      'suanli-assistant-1.0.0-mac-arm64-unsigned.dmg',
      'suanli-assistant-1.0.0-mac-x64-unsigned.dmg',
      'suanli-assistant-1.0.0-win-x64-unsigned.exe',
      'suanli-assistant-1.0.0-win-arm64-unsigned.exe',
      'suanli-assistant-1.0.0-linux-x86_64-unsigned.AppImage',
      'unrelated.txt',
    ]) writeFileSync(join(directory, name), 'x')
    const grouped = collect(directory)
    expect(grouped.get('darwin-arm64')?.feed).toBe('nightly-mac.yml')
    expect(grouped.get('darwin-x64')?.feed).toBe('nightly-mac.yml')
    expect(grouped.get('win32-x64')?.feed).toBe('nightly.yml')
    expect(grouped.get('win32-arm64')?.feed).toBe('nightly.yml')
    expect(grouped.get('linux-x64')?.feed).toBe('nightly-linux.yml')
  })
})

describe('floating download names', () => {
  it('drops the version so a page can link to a URL that never changes', () => {
    expect(latestName('suanli-assistant', 'win32-x64', 'suanli-assistant-0.2.2-rc.1.ov.202611091348-win-x64-unsigned.exe'))
      .toBe('suanli-assistant-win32-x64-unsigned.exe')
    expect(latestName('suanli-assistant', 'darwin-arm64', 'suanli-assistant-0.2.2-rc.1.ov.202611091348-mac-arm64-unsigned.dmg'))
      .toBe('suanli-assistant-darwin-arm64-unsigned.dmg')
    expect(latestName('suanli-assistant', 'win32-arm64', 'suanli-assistant-0.2.2-rc.1.ov.202611091348-win-arm64-unsigned.exe'))
      .toBe('suanli-assistant-win32-arm64-unsigned.exe')
    expect(latestName('suanli-assistant', 'linux-x64', 'suanli-assistant-0.2.2-rc.1.ov.202611091348-linux-x86_64-unsigned.AppImage'))
      .toBe('suanli-assistant-linux-x64-unsigned.AppImage')
  })
})

describe('latest index', () => {
  it('points at the immutable directory and describes the bytes it names', () => {
    const directory = mkdtempSync(join(tmpdir(), 'aurora-index-'))
    onTestFinished(() => { rmSync(directory, { recursive: true, force: true }) })
    const installer = 'suanli-assistant-1.0.0-win-x64-unsigned.exe'
    writeFileSync(join(directory, installer), 'hello installer')
    writeFileSync(join(directory, `${installer}.blockmap`), 'blockmap')
    const index = JSON.parse(buildIndex({
      namespace: 'suanli-assistant',
      publicBase: 'https://download.example.test',
      target: 'win32-x64',
      version: '1.0.0',
      feed: 'nightly.yml',
      files: [installer, `${installer}.blockmap`],
      artifacts: directory,
    })) as AuroraIndex
    expect(index.version).toBe('1.0.0')
    expect(index.feed).toBe('https://download.example.test/suanli-assistant/win32-x64/nightly.yml')
    expect(index.files).toHaveLength(1)
    expect(index.files[0]).toMatchObject({
      url: `https://download.example.test/suanli-assistant/win32-x64/versions/1.0.0/${installer}`,
      stableUrl: 'https://download.example.test/suanli-assistant/win32-x64/latest/suanli-assistant-win32-x64-unsigned.exe',
      size: 15,
      sha256: createHash('sha256').update('hello installer').digest('hex'),
    })
  })
})

describe('synthesized macOS feed', () => {
  it('keeps the ZIP as the in-place payload and lists the disk image for installer handoff', () => {
    const directory = mkdtempSync(join(tmpdir(), 'aurora-feed-'))
    onTestFinished(() => { rmSync(directory, { recursive: true, force: true }) })
    const diskImage = 'suanli-assistant-1.0.0-mac-arm64-unsigned.dmg'
    const zip = 'suanli-assistant-1.0.0-mac-arm64-unsigned.zip'
    writeFileSync(join(directory, diskImage), 'disk image')
    writeFileSync(join(directory, zip), 'zip payload')
    const files = [diskImage]
    const feed = rewriteFeed(
      synthesizeFeed({ artifacts: directory, target: 'darwin-arm64', version: '1.0.0', files }),
      'https://download.example.test', 'suanli-assistant', 'darwin-arm64', '1.0.0',
    )
    const base = 'https://download.example.test/suanli-assistant/darwin-arm64/versions/1.0.0'
    const sha512 = (text: string): string => createHash('sha512').update(text).digest('base64')
    expect(files).toEqual([diskImage, zip])
    expect(feed).toContain([
      'files:',
      `  - url: ${base}/${zip}`,
      `    sha512: ${sha512('zip payload')}`,
      '    size: 11',
      `  - url: ${base}/${diskImage}`,
      `    sha512: ${sha512('disk image')}`,
      '    size: 10',
      `path: ${base}/${zip}`,
      `sha512: ${sha512('zip payload')}`,
    ].join('\n'))
  })
})

describe('synthesized Windows ARM64 and Linux feeds', () => {
  it.each([
    ['win32-arm64', 'suanli-assistant-1.0.0-win-arm64-unsigned.exe'],
    ['linux-x64', 'suanli-assistant-1.0.0-linux-x86_64-unsigned.AppImage'],
  ])('builds the %s feed from its single installer', (target, installer) => {
    const directory = mkdtempSync(join(tmpdir(), 'aurora-feed-'))
    onTestFinished(() => { rmSync(directory, { recursive: true, force: true }) })
    writeFileSync(join(directory, installer), 'installer bytes')
    const files = [installer]
    const feed = rewriteFeed(
      synthesizeFeed({ artifacts: directory, target, version: '1.0.0', files }),
      'https://download.example.test', 'suanli-assistant', target, '1.0.0',
    )
    const base = `https://download.example.test/suanli-assistant/${target}/versions/1.0.0`
    const sha512 = createHash('sha512').update('installer bytes').digest('base64')
    expect(feed).toContain([
      'version: 1.0.0',
      'files:',
      `  - url: ${base}/${installer}`,
      `    sha512: ${sha512}`,
      '    size: 15',
      `path: ${base}/${installer}`,
      `sha512: ${sha512}`,
    ].join('\n'))
  })
})

describe('retained version manifest', () => {
  it('groups retained version files in sorted order', () => {
    const xml = [
      '<ListBucketResult>',
      '<IsTruncated>false</IsTruncated>',
      '<Contents><Key>suanli-assistant/win32-x64/versions/2.0.0/b.exe</Key><Size>200</Size></Contents>',
      '<Contents><Key>suanli-assistant/win32-x64/versions/1.0.0/a.exe</Key><Size>100</Size></Contents>',
      '<Contents><Key>suanli-assistant/win32-x64/versions/2.0.0/b.exe.blockmap</Key><Size>5</Size></Contents>',
      '<Contents><Key>suanli-assistant/win32-x64/latest.json</Key><Size>700</Size></Contents>',
      '</ListBucketResult>',
    ].join('')
    expect(parseVersionListing(xml, 'suanli-assistant', 'win32-x64')).toEqual([
      { version: '1.0.0', files: [{ name: 'a.exe', size: 100 }] },
      {
        version: '2.0.0',
        files: [
          { name: 'b.exe', size: 200 },
          { name: 'b.exe.blockmap', size: 5 },
        ],
      },
    ])
  })

  it('refuses a truncated version listing', () => {
    expect(() => parseVersionListing(
      '<ListBucketResult><IsTruncated>true</IsTruncated></ListBucketResult>',
      'suanli-assistant',
      'win32-x64',
    )).toThrow('truncated')
  })

  it('builds the public manifest', () => {
    const versions: AuroraVersion[] = [{ version: '1.0.0', files: [{ name: 'a.exe', size: 100 }] }]
    const manifest = JSON.parse(buildVersionManifest({ target: 'win32-x64', versions })) as {
      schema: number
      target: string
      generatedAt: string
      versions: AuroraVersion[]
    }
    expect(manifest).toMatchObject({ schema: 1, target: 'win32-x64', versions })
    expect(Number.isNaN(Date.parse(manifest.generatedAt))).toBe(false)
  })
})
