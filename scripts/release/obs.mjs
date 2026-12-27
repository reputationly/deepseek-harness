/**
 * Huawei OBS storage support for the release publisher.
 *
 * OBS uses its own request signature rather than AWS SigV4:
 * `Authorization: OBS <access key>:<signature>` over the method, Content-MD5, Content-Type,
 * Date, canonicalized `x-obs-*` headers, and the bucket resource. Requests use the bucket's
 * virtual-host domain, which is also the public download host.
 */

import { execFileSync } from 'node:child_process'
import { createHmac } from 'node:crypto'

/** OBS deployment used by 蒜狸小助手 when no environment override is set. */
const DEFAULTS = {
  endpoint: 'https://obs.cn-central-221.ovaijisuan.com',
  bucket: 'download',
  acl: 'public-read',
}

/** Object ACL values the publisher accepts; `none` omits the header. */
const ALLOWED_ACLS = new Set(['public-read', 'private', 'none'])

/**
 * Resolve the optional OBS mirror configuration.
 *
 * Missing credentials disable the mirror. Supplying only one credential, or an invalid
 * endpoint or ACL, fails because a partial configuration would publish to an unintended place.
 *
 * @param env - process environment with OBS_* variables.
 * @returns the resolved configuration, or undefined when both credentials are absent.
 */
export function resolveObsConfig(env = process.env) {
  const accessKeyId = env.OBS_ACCESS_KEY_ID?.trim() ?? ''
  const secretAccessKey = env.OBS_SECRET_ACCESS_KEY?.trim() ?? ''
  if (accessKeyId === '' && secretAccessKey === '') return undefined
  if (accessKeyId === '') throw new Error('obs publish: OBS_ACCESS_KEY_ID is required when OBS_SECRET_ACCESS_KEY is set')
  if (secretAccessKey === '') throw new Error('obs publish: OBS_SECRET_ACCESS_KEY is required when OBS_ACCESS_KEY_ID is set')

  const endpoint = (env.OBS_ENDPOINT?.trim() || DEFAULTS.endpoint).replace(/\/+$/u, '')
  const endpointUrl = new URL(endpoint)
  if (endpointUrl.protocol !== 'https:') throw new Error('obs publish: OBS_ENDPOINT must use https')
  if (endpointUrl.pathname !== '/' || endpointUrl.search !== '' || endpointUrl.hash !== '') {
    throw new Error('obs publish: OBS_ENDPOINT must be an origin without a path, query, or fragment')
  }

  const bucket = env.OBS_BUCKET?.trim() || DEFAULTS.bucket
  const publicBase = (env.OBS_PUBLIC_BASE?.trim() || `https://${bucket}.${endpointUrl.host}`).replace(/\/+$/u, '')
  const publicUrl = new URL(publicBase)
  if (publicUrl.protocol !== 'https:') throw new Error('obs publish: OBS_PUBLIC_BASE must use https')
  if (publicUrl.pathname !== '/' || publicUrl.search !== '' || publicUrl.hash !== '') {
    throw new Error('obs publish: OBS_PUBLIC_BASE must be an origin without a path, query, or fragment')
  }

  const aclValue = env.OBS_OBJECT_ACL?.trim() || DEFAULTS.acl
  if (!ALLOWED_ACLS.has(aclValue)) {
    throw new Error('obs publish: OBS_OBJECT_ACL must be public-read, private, or none')
  }

  return {
    accessKeyId,
    secretAccessKey,
    endpoint,
    bucket,
    publicBase,
    acl: aclValue === 'none' ? undefined : aclValue,
  }
}

/**
 * Compare two canonical header entries by their lowercase names.
 * @param left - first `[name, value]` entry.
 * @param right - second `[name, value]` entry.
 * @returns a negative, zero, or positive ordering result.
 */
function compareHeaderNames(left, right) {
  if (left[0] < right[0]) return -1
  if (left[0] > right[0]) return 1
  return 0
}

/**
 * Build the OBS StringToSign.
 * @param options - method, resource, and signing inputs.
 * @returns the UTF-8 string signed with HMAC-SHA1.
 */
export function obsStringToSign({ method, bucket, key = '', contentType = '', contentMd5 = '', date, headers = {} }) {
  const canonicalHeaders = Object.entries(headers)
    .filter(([name, value]) => name.toLowerCase().startsWith('x-obs-') && value !== undefined)
    .map(([name, value]) => [name.toLowerCase(), String(value).trim()])
    .sort(compareHeaderNames)
    .map(([name, value]) => `${name}:${value}\n`)
    .join('')
  const resource = key === '' ? `/${bucket}/` : `/${bucket}/${key}`
  return `${method.toUpperCase()}\n${contentMd5}\n${contentType}\n${date}\n${canonicalHeaders}${resource}`
}

/**
 * Sign one OBS request.
 * @param options - credentials and StringToSign inputs.
 * @returns the Authorization header value.
 */
export function obsAuthorization({ accessKeyId, secretAccessKey, ...request }) {
  const signature = createHmac('sha1', secretAccessKey)
    .update(obsStringToSign(request), 'utf8')
    .digest('base64')
  return `OBS ${accessKeyId}:${signature}`
}

/**
 * Build the virtual-host URL of one object or bucket request.
 * @param config - endpoint and bucket.
 * @param key - object key without a leading slash; empty addresses the bucket.
 * @param query - already encoded query string including its leading question mark.
 * @returns the request URL.
 */
export function obsUrl(config, key = '', query = '') {
  const endpoint = new URL(config.endpoint)
  const encodedKey = key.split('/').map(encodeURIComponent).join('/')
  return `${endpoint.protocol}//${config.bucket}.${endpoint.host}/${encodedKey}${query}`
}

/**
 * Send one signed OBS request through curl.
 * @param config - credentials and destination.
 * @param method - HTTP method.
 * @param key - object key without a leading slash; empty addresses the bucket.
 * @param options - optional query, content type, uploads, headers, and timeout.
 * @returns the response body.
 */
export function obsRequest(config, method, key, options = {}) {
  const url = obsUrl(config, key, options.query ?? '')
  const date = new Date().toUTCString()
  const acl = method.toUpperCase() === 'PUT' && config.acl !== undefined ? config.acl : undefined
  const authorization = obsAuthorization({
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    method,
    bucket: config.bucket,
    key,
    contentType: options.contentType ?? '',
    date,
    headers: acl === undefined ? {} : { 'x-obs-acl': acl },
  })
  const args = [
    '--silent', '--show-error', '--fail-with-body', '--max-time', String(options.timeoutMs ?? 900),
    '--request', method,
    '--header', `Authorization: ${authorization}`,
    '--header', `Date: ${date}`,
    '--header', 'Expect:',
    ...(options.contentType === undefined ? [] : ['--header', `content-type: ${options.contentType}`]),
    ...(acl === undefined ? [] : ['--header', `x-obs-acl: ${acl}`]),
    ...(options.headers ?? []).flatMap(header => ['--header', header]),
    ...(options.upload === undefined ? [] : ['--upload-file', options.upload]),
    '--retry', '3', '--retry-delay', '2', '--retry-all-errors',
    url,
  ]
  try {
    return execFileSync('curl', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (error) {
    if (error instanceof Error) {
      const stderr = 'stderr' in error ? String(error.stderr).trim() : ''
      const stdout = 'stdout' in error ? String(error.stdout).trim() : ''
      const detail = [stderr, stdout].filter(line => line !== '').join('\n')
      throw new Error(`obs publish: ${method} ${key === '' ? '/' : key} failed${detail === '' ? '' : `: ${detail}`}`, { cause: error })
    }
    throw error
  }
}

/**
 * Build the OBS backend used by the release publisher.
 * @param config - resolved OBS configuration.
 * @returns upload, delete, and list operations for one bucket.
 */
export function createObsBackend(config) {
  return {
    name: 'OBS',
    publicBase: config.publicBase,
    /**
     * Upload one object.
     * @param key - object key.
     * @param upload - local file path.
     * @param contentType - response content type.
     * @param headers - additional HTTP headers, including cache metadata.
     */
    put(key, upload, contentType, headers = []) {
      obsRequest(config, 'PUT', key, { upload, contentType, headers, timeoutMs: 1800 })
    },
    /**
     * Delete one object.
     * @param key - object key.
     */
    delete(key) {
      obsRequest(config, 'DELETE', key)
    },
    /**
     * List every object below one prefix.
     * @param prefix - object key prefix.
     * @returns the ListBucketResult XML.
     */
    list(prefix) {
      return obsRequest(config, 'GET', '', {
        query: `?prefix=${encodeURIComponent(prefix)}&max-keys=1000`,
      })
    },
  }
}
