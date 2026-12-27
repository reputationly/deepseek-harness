import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { desktopCiVersion } from '../scripts/desktop-ci-version.mjs'
import { desktopBuildVersionPrefix } from '../scripts/desktop-build-version.mjs'
import { createElectronBuilderConfig } from '../scripts/electron-builder-config.mjs'
import { PACKAGE_NAME } from '../scripts/desktop-brand.mjs'

it.each(['nightly', 'stable', 'develop'] as const)('resolves every CI version mode independently of %s', (channel) => {
  const now = new Date('2026-11-03T00:00:00Z')
  for (const version of ['1.2.3', '1.2.3-alpha.1', '1.2.3-rc.1']) {
    const env = { DSH_DESKTOP_UPDATE_CHANNEL: channel, GITHUB_RUN_NUMBER: '7', GITHUB_RUN_ATTEMPT: '2' }
    const generated = `${desktopBuildVersionPrefix(version)}20261103.7.2`
    expect(desktopCiVersion({ ...env, PACKAGE_VERSION_MODE: 'follow-dsh' }, version, now)).toBe(version)
    for (const preset of ['test', 'production']) {
      expect(desktopCiVersion({ ...env, DSH_PACKAGING_PRESET: preset, PACKAGE_VERSION_MODE: 'build-number' }, version, now)).toBe(generated)
    }
    expect(desktopCiVersion({ ...env, PACKAGE_VERSION_MODE: 'product' }, version, now)).toBe(version)
    expect(desktopCiVersion({ ...env, PACKAGE_VERSION_MODE: 'auto' }, version, now)).toBe(generated)
    expect(desktopCiVersion({ ...env, PACKAGE_VERSION_MODE: 'manual', PACKAGE_BUILD_VERSION: generated }, version, now)).toBe(generated)
    expect(desktopCiVersion({ ...env, PACKAGE_VERSION_MODE: 'default', DSH_PACKAGING_PRESET: 'production' }, version, now)).toBe(version)
    expect(desktopCiVersion({ ...env, PACKAGE_VERSION_MODE: 'default', DSH_PACKAGING_PRESET: 'test' }, version, now)).toBe(generated)
    expect(() => desktopCiVersion({ ...env, PACKAGE_VERSION_MODE: 'manual', PACKAGE_BUILD_VERSION: 'invalid' }, version, now)).toThrow('Invalid build version')
  }
})

it.each([['stable', 'arm64'], ['stable', 'x64'], ['develop', 'arm64'], ['develop', 'x64'], ['nightly', 'arm64'], ['nightly', 'x64']] as const)('embeds %s in a prerelease macOS %s package and provider', (channel, arch) => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
  const version = `${desktopBuildVersionPrefix(manifest.version)}20261103.1`
  const config = createElectronBuilderConfig({
    DSH_DESKTOP_APP_ID: 'com.example.channel-test',
    DSH_DESKTOP_AUTO_UPDATE_ENV: 'production',
    DSH_DESKTOP_UPDATE_CHANNEL: channel,
    DSH_DESKTOP_BUILD_VERSION: version,
    DSH_DESKTOP_MANDATORY_UPDATE_PROD_ORIGIN: 'https://policy.example.com',
    DSH_DESKTOP_MACOS_SIGNING_IDENTITY: 'Example Company (TEAMID1234)',
    DSH_DESKTOP_MACOS_TEAM_ID: 'TEAMID1234',
    APPLE_KEYCHAIN_PROFILE: 'channel-test',
  }, 'darwin', arch)
  expect(config.extraMetadata).toMatchObject({ name: PACKAGE_NAME, version, dshDesktopUpdateChannel: channel })
  expect(config.publish).toEqual([{ provider: 'generic', url: `https://download.deepseek.com/dsh-desk/feeds/mac-${arch}/`, channel }])
})

it.each(['stable', 'develop', 'nightly'] as const)('accepts a %s prerelease in an unsigned Windows x64 configuration', (channel) => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
  const version = `${desktopBuildVersionPrefix(manifest.version)}20261103.1`
  const run = mkdtempSync(join(tmpdir(), 'dsh-desktop-channel-'))
  onTestFinished(() => { rmSync(run, { recursive: true, force: true }) })
  const config = createElectronBuilderConfig({
    DSH_DESKTOP_APP_ID: 'com.example.channel-test',
    DSH_DESKTOP_AUTO_UPDATE_ENV: 'production',
    DSH_DESKTOP_UPDATE_CHANNEL: channel,
    DSH_DESKTOP_BUILD_VERSION: version,
    DSH_DESKTOP_MANDATORY_UPDATE_PROD_ORIGIN: 'https://policy.example.com',
    DSH_DESKTOP_UNSIGNED: '1',
    DSH_DESKTOP_PACKAGING_RUN_DIR: run,
    DSH_BRAND_UPDATE_BASE: 'https://updates.example.com',
  }, 'win32', 'x64')
  expect(config.extraMetadata).toMatchObject({ name: PACKAGE_NAME, version })
  expect(config.publish).toBeNull()
  expect(readFileSync(join(run, 'brand-update', 'app-update-win32-x64.yml'), 'utf8'))
    .toBe('provider: generic\nurl: https://updates.example.com/suanli-assistant/win32-x64\nchannel: nightly\n')
})

it.each([
  ['win32', 'arm64', 'win32-arm64', true],
  ['linux', 'x64', 'linux-x64', false],
] as const)('writes the unsigned %s %s generic feed using %s and its handoff mode', (platform, arch, target, manual) => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
  const version = `${desktopBuildVersionPrefix(manifest.version)}20261103.1`
  const run = mkdtempSync(join(tmpdir(), 'dsh-desktop-channel-'))
  onTestFinished(() => { rmSync(run, { recursive: true, force: true }) })
  const config = createElectronBuilderConfig({
    DSH_DESKTOP_APP_ID: 'com.example.channel-test',
    DSH_DESKTOP_AUTO_UPDATE_ENV: 'production',
    DSH_DESKTOP_UPDATE_CHANNEL: 'stable',
    DSH_DESKTOP_BUILD_VERSION: version,
    DSH_DESKTOP_MANDATORY_UPDATE_PROD_ORIGIN: 'https://policy.example.com',
    DSH_DESKTOP_UNSIGNED: '1',
    DSH_DESKTOP_PACKAGING_RUN_DIR: run,
    DSH_BRAND_UPDATE_BASE: 'https://updates.example.com',
  }, platform, arch)
  expect(config.extraMetadata).toMatchObject({ name: PACKAGE_NAME, dshDesktopManualUpdate: manual })
  expect(config.publish).toBeNull()
  expect(readFileSync(join(run, 'brand-update', `app-update-${target}.yml`), 'utf8'))
    .toBe(`provider: generic\nurl: https://updates.example.com/suanli-assistant/${target}\nchannel: nightly\n`)
})

it.each([
  [undefined, 'arm64'], ['x64', 'x64'],
] as const)('with target override %s, uses %s for Electron, native files and Office', (override, expected) => {
  const config = createElectronBuilderConfig({
    DSH_DESKTOP_APP_ID: 'com.example.channel-test', DSH_DESKTOP_UNSIGNED: '1',
    DSH_DESKTOP_AUTO_UPDATE_ENV: 'production', DSH_DESKTOP_MANDATORY_UPDATE_PROD_ORIGIN: 'https://policy.example.com',
    npm_config_arch: 'arm64', DSH_DESKTOP_TARGET_ARCH: override,
  }, 'win32', 'x64')
  expect(config).toHaveProperty('electronDist', join(import.meta.dirname, '..', '.desktop-build', 'targets', 'win-' + expected, 'electron'))
  expect(config.files).toContain(`lib/native/win32-${expected}/shared-texture-hop.node`)
  expect(config.asarUnpack).toContain(`**/node_modules/@deepseek-ai/libreoffice-kit-win32-${expected}/**/*`)
})
