import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import yaml from 'js-yaml'
import { describe, expect, it } from 'vitest'
import { obsAuthorization, obsStringToSign, obsUrl, resolveObsConfig } from './obs.mjs'

const OBS_PUBLIC_ORIGIN = 'https://download.obs.cn-central-221.ovaijisuan.com'

describe('OBS request signing', () => {
  it('signs the method, resource, and canonical x-obs headers in order', () => {
    const input = {
      method: 'PUT',
      bucket: 'download',
      key: 'suanli-assistant/win32-x64/versions/1.0.0/test.exe',
      contentType: 'application/vnd.microsoft.portable-executable',
      date: 'Sun, 27 Dec 2026 09:29:01 GMT',
      headers: { 'X-OBS-ACL': 'public-read', 'x-obs-meta-test': 'value' },
    }
    expect(obsStringToSign(input)).toBe([
      'PUT',
      '',
      'application/vnd.microsoft.portable-executable',
      'Sun, 27 Dec 2026 09:29:01 GMT',
      'x-obs-acl:public-read',
      'x-obs-meta-test:value',
      '/download/suanli-assistant/win32-x64/versions/1.0.0/test.exe',
    ].join('\n'))
    expect(obsAuthorization({ accessKeyId: 'AKTEST', secretAccessKey: 'SKTEST', ...input }))
      .toBe('OBS AKTEST:Nb4sSJuT4PRE268cpG4oxzr7j14=')
  })

  it('uses the bucket virtual host for objects and bucket listings', () => {
    const config = { endpoint: 'https://obs.cn-central-221.ovaijisuan.com', bucket: 'download' }
    expect(obsUrl(config, 'suanli-assistant/win32-x64/latest.json'))
      .toBe('https://download.obs.cn-central-221.ovaijisuan.com/suanli-assistant/win32-x64/latest.json')
    expect(obsUrl(config, '', '?prefix=suanli-assistant%2F&max-keys=1000'))
      .toBe('https://download.obs.cn-central-221.ovaijisuan.com/?prefix=suanli-assistant%2F&max-keys=1000')
  })
})

describe('OBS mirror configuration', () => {
  it('is disabled when neither credential is set', () => {
    expect(resolveObsConfig({})).toBeUndefined()
  })

  it('fills in the production endpoint, bucket, public origin, and public ACL', () => {
    const config = resolveObsConfig({ OBS_ACCESS_KEY_ID: 'test-ak', OBS_SECRET_ACCESS_KEY: 'test-sk' })
    expect(config).toMatchObject({
      endpoint: 'https://obs.cn-central-221.ovaijisuan.com',
      bucket: 'download',
      publicBase: 'https://download.obs.cn-central-221.ovaijisuan.com',
      acl: 'public-read',
    })
  })

  it('accepts overrides and removes trailing slashes', () => {
    const config = resolveObsConfig({
      OBS_ACCESS_KEY_ID: 'test-ak',
      OBS_SECRET_ACCESS_KEY: 'test-sk',
      OBS_ENDPOINT: 'https://obs.example.test/',
      OBS_BUCKET: 'mirror',
      OBS_PUBLIC_BASE: 'https://download.example.test/',
      OBS_OBJECT_ACL: 'private',
    })
    expect(config).toMatchObject({
      endpoint: 'https://obs.example.test',
      bucket: 'mirror',
      publicBase: 'https://download.example.test',
      acl: 'private',
    })
  })

  it('derives the public origin from the bucket and endpoint when omitted', () => {
    const config = resolveObsConfig({
      OBS_ACCESS_KEY_ID: 'test-ak',
      OBS_SECRET_ACCESS_KEY: 'test-sk',
      OBS_BUCKET: 'mirror',
    })
    expect(config?.publicBase).toBe('https://mirror.obs.cn-central-221.ovaijisuan.com')
  })

  it('omits the ACL header when configured as none', () => {
    const config = resolveObsConfig({
      OBS_ACCESS_KEY_ID: 'test-ak',
      OBS_SECRET_ACCESS_KEY: 'test-sk',
      OBS_OBJECT_ACL: 'none',
    })
    expect(config?.acl).toBeUndefined()
  })

  it.each([
    [{ OBS_ACCESS_KEY_ID: 'test-ak' }, 'OBS_SECRET_ACCESS_KEY is required'],
    [{ OBS_SECRET_ACCESS_KEY: 'test-sk' }, 'OBS_ACCESS_KEY_ID is required'],
    [{ OBS_ACCESS_KEY_ID: 'test-ak', OBS_SECRET_ACCESS_KEY: 'test-sk', OBS_OBJECT_ACL: 'public-read-write' }, 'OBS_OBJECT_ACL'],
    [{ OBS_ACCESS_KEY_ID: 'test-ak', OBS_SECRET_ACCESS_KEY: 'test-sk', OBS_ENDPOINT: 'http://obs.example.test' }, 'must use https'],
  ])('rejects an incomplete or unsafe configuration', (env, message) => {
    expect(() => resolveObsConfig(env)).toThrow(message)
  })
})

describe('client update origin', () => {
  it('embeds the OBS public origin in builds from the release workflow', () => {
    const workflow = yaml.load(readFileSync(resolve(import.meta.dirname, '../../.github/workflows/suanli-assistant-release.yml'), 'utf8')) as {
      jobs: { build: { steps: Array<{ name?: string; env?: Record<string, string> }> } }
    }
    const step = workflow.jobs.build.steps.find(step => step.name === 'Build the installer')
    expect(step?.env?.DSH_BRAND_UPDATE_BASE).toBe(OBS_PUBLIC_ORIGIN)
  })
})
