/**
 * Publish one completed Aurora build to the installer bucket and its OBS mirror.
 *
 * Layout: every target keeps mutable pointers beside immutable version directories.
 *
 *   suanli-assistant/darwin-arm64/nightly-mac.yml                          <- update pointer, rewritten per release
 *   suanli-assistant/darwin-arm64/latest.json                             <- version/size/hash of the current build
 *   suanli-assistant/darwin-arm64/versions.json                           <- retained version directories and file sizes
 *   suanli-assistant/darwin-arm64/latest/<stable name>                    <- stable download URL, bytes float
 *   suanli-assistant/darwin-arm64/versions/<version>/<installer>          <- immutable, one directory per build
 *   suanli-assistant/darwin-x64/...                                       <- Intel Macs, same layout as darwin-arm64
 *   suanli-assistant/win32-x64/nightly.yml
 *   suanli-assistant/win32-x64/latest.json
 *   suanli-assistant/win32-x64/versions/<version>/<installer>
 *   suanli-assistant/win32-arm64/nightly.yml
 *   suanli-assistant/win32-arm64/latest.json
 *   suanli-assistant/win32-arm64/versions/<version>/<installer>
 *   suanli-assistant/linux-x64/nightly-linux.yml
 *   suanli-assistant/linux-x64/latest.json
 *   suanli-assistant/linux-x64/versions/<version>/<installer>
 *
 * Every object carries its own `Cache-Control`, because the bucket is served through a CDN in front
 * of R2 and R2 itself sends none: without it the CDN falls back to a `(now - Last-Modified) * 10%`
 * heuristic, which gives a freshly published installer a lifetime of seconds. Immutable version
 * directories get a year; the floating entry points get minutes, so a new build appears without
 * anyone purging a cache by hand.
 *
 * The pointer is rewritten only after every package of that target has uploaded, so a client never
 * reads a feed whose file is not there yet. Version directories are never overwritten: a release
 * that reuses a version fails instead of replacing bytes another client may already be installing.
 *
 * Retention keeps the newest `--keep` version directories per target and never deletes the version
 * being published. Rollback is republishing an older pointer, which only works while that directory
 * still exists — that is what the retention budget buys.
 *
 * R2 is the primary destination. `--storage obs` writes the same layout to Huawei OBS,
 * with feed and index URLs rewritten to the OBS public origin; `--storage both` publishes to
 * both in that order. Each target also publishes a public `versions.json` manifest listing the
 * version directories retained after cleanup. The domestic origin sync task reads that manifest to
 * mirror R2's version set without needing R2 credentials.
 *
 *     R2_ACCOUNT_ID=… R2_BUCKET=… R2_PUBLIC_BASE=… \
 *     R2_ACCESS_KEY_ID=… R2_SECRET_ACCESS_KEY=… \
 *     node scripts/release/aurora-publish.mjs --artifacts <dir> --version <version> [--keep 2]
 *     OBS_ACCESS_KEY_ID=… OBS_SECRET_ACCESS_KEY=… \
 *     node scripts/release/aurora-publish.mjs --artifacts <dir> --version <version> --storage obs
 *     node scripts/release/aurora-publish.mjs --artifacts <dir> --version <v> --dry-run
 *     node scripts/release/aurora-publish.mjs --write-manifests
 */

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, existsSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { createObsBackend, resolveObsConfig } from './obs.mjs'

/**
 * Cloudflare R2 connection read from the environment.
 *
 * R2 speaks the S3 API and nothing else, so the upload below runs the S3 client against R2's
 * endpoint. The credentials are R2 API tokens; the `AWS_*` names only exist inside the child
 * process, because that is what the S3 client reads.
 */
const CONNECTION = {
  account: 'R2_ACCOUNT_ID',
  endpoint: 'R2_ENDPOINT',
  bucket: 'R2_BUCKET',
  publicBase: 'R2_PUBLIC_BASE',
  keyId: 'R2_ACCESS_KEY_ID',
  secret: 'R2_SECRET_ACCESS_KEY',
}

/** Product namespace inside the bucket; every key lives under it. */
const DEFAULT_NAMESPACE = 'suanli-assistant'

/** Directory holding the floating copy of each installer, overwritten by every release. */
const LATEST_DIRECTORY = 'latest'

/** Version directories kept per target, including the one being published. */
const DEFAULT_KEEP = 2

/** Index object naming the current build of one target; what a download page reads. */
const INDEX_FILE = 'latest.json'

/**
 * Cache lifetimes written onto every uploaded object.
 *
 * R2 sends no `Cache-Control` of its own, so a CDN in front of the bucket falls back to a
 * `(now - Last-Modified) * 10%` heuristic — for an installer published minutes ago that is a
 * lifetime measured in seconds, which turns every early download into an origin pull. Declaring the
 * lifetime on the object removes the guesswork, and keeps the two kinds of key honest:
 *
 *  - `versions/<version>/…` never changes, so it can be cached for a year;
 *  - `latest/…` and the pointers change per release, so they expire in minutes and a new build shows
 *    up without anyone purging a cache by hand.
 */
const CACHE_CONTROL = {
  immutable: 'public, max-age=31536000, immutable',
  floating: 'public, max-age=300',
  pointer: 'no-cache, max-age=60',
}

/** Artifact suffix to target directory. */
const TARGETS = [
  { match: /-mac-arm64-unsigned\.(?:dmg|zip)(?:\.blockmap)?$/u, target: 'darwin-arm64', feed: 'nightly-mac.yml' },
  { match: /-mac-x64-unsigned\.(?:dmg|zip)(?:\.blockmap)?$/u, target: 'darwin-x64', feed: 'nightly-mac.yml' },
  { match: /-win-x64-unsigned\.exe(?:\.blockmap)?$/u, target: 'win32-x64', feed: 'nightly.yml' },
  { match: /-win-arm64-unsigned\.exe(?:\.blockmap)?$/u, target: 'win32-arm64', feed: 'nightly.yml' },
  { match: /-linux-x86_64-unsigned\.AppImage(?:\.blockmap)?$/u, target: 'linux-x64', feed: 'nightly-linux.yml' },
]

/**
 * Stable file name of one installer inside the floating directory.
 *
 * The versioned name tells a download what it installs, but it changes every release, so a page, a
 * support reply, or a partner's link cannot point at it. This name drops everything version specific
 * and keeps the extension, which lets the bytes float underneath a URL that never changes.
 *
 * @param namespace - product namespace.
 * @param target - target directory.
 * @param file - versioned artifact file name.
 * @returns the name the floating copy is published under.
 */
export function latestName(namespace, target, file) {
  return `${namespace}-${target}-unsigned${file.slice(file.lastIndexOf('.'))}`
}

/**
 * Hash one file without holding it in memory; installers routinely run to hundreds of megabytes.
 * @param file - path to read.
 * @returns the lowercase hex SHA-256 digest.
 */
function digest(file) {
  const hash = createHash('sha256')
  const descriptor = openSync(file, 'r')
  const buffer = Buffer.allocUnsafe(1024 * 1024)
  try {
    for (;;) {
      const read = readSync(descriptor, buffer, 0, buffer.length, null)
      if (read === 0) break
      hash.update(buffer.subarray(0, read))
    }
  } finally {
    closeSync(descriptor)
  }
  return hash.digest('hex')
}

/**
 * Metadata headers for one installer object.
 * @param cacheControl - the lifetime a CDN should honour, taken from {@link CACHE_CONTROL}.
 * @param filename - name a browser should save the object as.
 * @returns curl header arguments.
 */
function installerHeaders(cacheControl, filename) {
  return [
    `cache-control: ${cacheControl}`,
    `content-disposition: attachment; filename="${filename.replaceAll('"', '')}"`,
  ]
}

/**
 * Build the `latest.json` body for one target.
 *
 * A download page asks for this instead of guessing a file name: every URL inside points into the
 * immutable version directory, so the bytes a page links to can never be replaced by a later release
 * while the page itself stays cacheable only for minutes.
 *
 * @param options - publish inputs.
 * @returns the JSON text to upload.
 */
export function buildIndex({ namespace, publicBase, target, version, feed, files, artifacts }) {
  const entries = files
    .filter(file => !file.endsWith('.blockmap'))
    .map(file => {
      const path = join(artifacts, file)
      return {
        name: file,
        url: `${publicBase}/${objectKey(namespace, target, version, file)}`,
        stableUrl: `${publicBase}/${namespace}/${target}/${LATEST_DIRECTORY}/${latestName(namespace, target, file)}`,
        size: statSync(path).size,
        sha256: digest(path),
      }
    })
  return `${JSON.stringify({
    product: namespace,
    target,
    version,
    publishedAt: new Date().toISOString(),
    feed: `${publicBase}/${namespace}/${target}/${feed}`,
    files: entries,
  }, null, 2)}\n`
}

/**
 * Read one connection value.
 * @param name - environment variable name.
 * @returns the trimmed value.
 */
function required(name) {
  const value = process.env[name]
  if (value === undefined || value.trim() === '') throw new Error(`aurora publish: ${name} is required`)
  return value.trim()
}

/**
 * Resolve the R2 endpoint from an explicit URL or the account id.
 * @returns the S3-compatible endpoint.
 */
function endpoint() {
  const explicit = process.env[CONNECTION.endpoint]?.trim()
  if (explicit !== undefined && explicit !== '') return explicit
  return `https://${required(CONNECTION.account)}.r2.cloudflarestorage.com`
}

/**
 * Sign and run one R2 request through curl's built-in SigV4 support.
 *
 * R2 speaks only the S3 API, but that does not require the AWS CLI: curl signs the request itself,
 * so publishing has no client dependency beyond what the build machine already has.
 *
 * @param method - HTTP method.
 * @param path - object path below the endpoint, already URL-encoded.
 * @param options - extra headers, upload file, or query string.
 * @returns the response body.
 */
function s3(method, path, options = {}) {
  const args = [
    '--silent', '--show-error', '--fail-with-body', '--max-time', String(options.timeoutMs ?? 600),
    '--request', method,
    '--aws-sigv4', 'aws:amz:auto:s3',
    '--user', `${required(CONNECTION.keyId)}:${required(CONNECTION.secret)}`,
    '--header', 'x-amz-content-sha256: UNSIGNED-PAYLOAD',
    // R2 closes the connection on the client's `Expect: 100-continue` probe; drop it.
    '--header', 'Expect:',
    '--retry', '3', '--retry-delay', '2', '--retry-all-errors',
    ...(options.contentType === undefined ? [] : ['--header', `content-type: ${options.contentType}`]),
    ...(options.headers ?? []).flatMap(header => ['--header', header]),
    ...(options.upload === undefined ? [] : ['--upload-file', options.upload]),
    `${options.endpoint}/${options.bucket}${path}${options.query ?? ''}`,
  ]
  try {
    return execFileSync('curl', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (error) {
    if (error instanceof Error) {
      const stderr = 'stderr' in error ? String(error.stderr).trim() : ''
      const stdout = 'stdout' in error ? String(error.stdout).trim() : ''
      const detail = [stderr, stdout].filter(line => line !== '').join('\n')
      throw new Error(`aurora publish: ${method} ${path} failed${detail === '' ? '' : `: ${detail}`}`, { cause: error })
    }
    throw error
  }
}

/** Content type for one artifact, so a browser or CDN does not guess. */
function contentTypeOf(file) {
  if (file.endsWith('.dmg')) return 'application/x-apple-diskimage'
  if (file.endsWith('.zip')) return 'application/zip'
  if (file.endsWith('.exe')) return 'application/vnd.microsoft.portable-executable'
  if (file.endsWith('.blockmap')) return 'application/octet-stream'
  return 'application/octet-stream'
}

/**
 * Object key for one artifact.
 * @param namespace - product namespace.
 * @param target - target directory.
 * @param version - publish version.
 * @param file - artifact file name.
 * @returns the bucket key.
 */
export function objectKey(namespace, target, version, file) {
  return `${namespace}/${target}/versions/${version}/${file}`
}

/**
 * Group artifacts by target.
 * @param directory - electron-builder output directory.
 * @returns one entry per target with its files and feed.
 */
export function collect(directory) {
  const entries = readdirSync(directory)
  const grouped = new Map()
  for (const name of entries) {
    const path = join(directory, name)
    if (!statSync(path).isFile()) continue
    const target = TARGETS.find(entry => entry.match.test(name))
    if (target === undefined) continue
    const files = grouped.get(target.target) ?? { feed: target.feed, files: [], uploaded: new Set() }
    files.files.push(name)
    grouped.set(target.target, files)
  }
  return grouped
}

/**
 * Zip the packaged application so electron-updater has a differential-update payload.
 *
 * Unsigned local builds emit only the disk image; the updater downloads a ZIP and applies a block
 * map against it, so a feed without one would advertise an update no client can install.
 *
 * @param artifacts - electron-builder output directory.
 * @param targetDirectory - per-target directory holding the application bundle.
 * @param zipName - artifact file name to write.
 * @returns the written ZIP path.
 */
function zipApplication(artifacts, targetDirectory, zipName) {
  const directory = join(artifacts, targetDirectory)
  const bundle = readdirSync(directory).find(name => name.endsWith('.app'))
  if (bundle === undefined) throw new Error(`aurora publish: ${directory} holds no .app bundle to zip`)
  const destination = join(artifacts, zipName)
  // ditto preserves the bundle metadata and resource forks that a plain zip loses.
  execFileSync('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', join(directory, bundle), destination])
  return destination
}

/**
 * Build the feed electron-updater reads when the build produced none.
 *
 * On macOS the ZIP stays the in-place payload; the disk image is listed after it because builds
 * that hand the installer to the user pick their download from the feed's file list.
 * @param options - artifact directory, target, version, and the installers already collected.
 * @returns the feed text, with the ZIP appended to the caller's file list.
 */
export function synthesizeFeed({ artifacts, target, version, files }) {
  let entries
  if (target.startsWith('darwin')) {
    const diskImage = files.find(name => name.endsWith('.dmg'))
    if (diskImage === undefined) throw new Error(`aurora publish: ${target} produced no disk image to pair with a ZIP`)
    const zipName = `${diskImage.replace(/\.dmg$/u, '')}.zip`
    const zipPath = join(artifacts, zipName)
    if (!existsSync(zipPath)) zipApplication(artifacts, target === 'darwin-arm64' ? 'mac-arm64' : 'mac', zipName)
    if (!files.includes(zipName)) files.push(zipName)
    entries = [zipName, diskImage]
  } else {
    const installer = files.find(name => name.endsWith('.exe') || name.endsWith('.AppImage'))
    if (installer === undefined) throw new Error(`aurora publish: ${target} produced no installer`)
    entries = [installer]
  }
  const described = entries.map((name) => {
    const bytes = readFileSync(join(artifacts, name))
    return { name, sha512: createHash('sha512').update(bytes).digest('base64'), size: bytes.length }
  })
  const [payload] = described
  return [
    `version: ${version}`,
    'files:',
    ...described.flatMap(file => [`  - url: ${file.name}`, `    sha512: ${file.sha512}`, `    size: ${String(file.size)}`]),
    `path: ${payload.name}`,
    `sha512: ${payload.sha512}`,
    `releaseDate: '${new Date().toISOString()}'`,
    '',
  ].join('\n')
}

/**
 * Rewrite one electron-builder feed so its URLs point at the versioned directory.
 * @param source - original feed text.
 * @param publicBase - public origin serving the bucket, without a trailing slash or namespace.
 * @param namespace - product namespace.
 * @param target - target directory.
 * @param version - publish version.
 * @returns the rewritten feed.
 */
export function rewriteFeed(source, publicBase, namespace, target, version) {
  return source.replace(
    /^(\s*(?:-\s+)?(?:url|path):\s*)(.+)$/gmu,
    (_line, prefix, value) => {
      const file = value.includes('/') ? value.slice(value.lastIndexOf('/') + 1) : value
      return `${prefix}${publicBase}/${objectKey(namespace, target, version, file)}`
    },
  )
}

/**
 * Compare two retained version files by name.
 * @param left - first file.
 * @param right - second file.
 * @returns a negative, zero, or positive ordering result.
 */
function compareVersionFiles(left, right) {
  if (left.name < right.name) return -1
  if (left.name > right.name) return 1
  return 0
}

/**
 * Parse retained version directories from a bucket listing.
 * @param xml - ListBucketResult XML.
 * @param namespace - product namespace.
 * @param target - target directory.
 * @returns versions and their files, sorted by name.
 */
export function parseVersionListing(xml, namespace, target) {
  if (/<IsTruncated>true<\/IsTruncated>/u.test(xml)) {
    throw new Error(`aurora publish: version listing for ${target} is truncated`)
  }
  const prefix = `${namespace}/${target}/versions/`
  const versions = new Map()
  for (const match of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/gu)) {
    const key = /<Key>([^<]+)<\/Key>/u.exec(match[1])?.[1]
    const sizeText = /<Size>(\d+)<\/Size>/u.exec(match[1])?.[1]
    if (key === undefined || sizeText === undefined) {
      throw new Error(`aurora publish: incomplete version listing entry for ${target}`)
    }
    if (!key.startsWith(prefix)) continue
    const rest = key.slice(prefix.length)
    const slash = rest.indexOf('/')
    if (slash <= 0) continue
    const version = rest.slice(0, slash)
    const name = rest.slice(slash + 1)
    if (name === '') continue
    const files = versions.get(version) ?? []
    files.push({ name, size: Number(sizeText) })
    versions.set(version, files)
  }
  return [...versions.keys()].sort().map(version => ({
    version,
    files: [...versions.get(version)].sort(compareVersionFiles),
  }))
}

/**
 * Build the public manifest describing the version directories retained in one bucket.
 * @param options - target and retained versions.
 * @returns the JSON manifest text.
 */
export function buildVersionManifest({ target, versions }) {
  return `${JSON.stringify({
    schema: 1,
    target,
    generatedAt: new Date().toISOString(),
    versions,
  }, null, 2)}\n`
}

/**
 * Write one backend's public retained-version manifest after its cleanup has finished.
 * @param options - backend, target, output directory, and dry-run flag.
 */
function writeVersionManifest({ backend, namespace, target, directory, dryRun }) {
  const prefix = `${namespace}/${target}/versions/`
  const versions = parseVersionListing(backend.list(prefix), namespace, target)
  if (versions.length === 0) {
    console.log(`  ${backend.name} ${target}: no retained versions; skipping manifest`)
    return
  }
  const key = `${namespace}/${target}/versions.json`
  if (dryRun) {
    console.log(`  ${backend.name} would upload ${key}`)
    return
  }
  const path = join(directory, `${target}-versions.json`)
  writeFileSync(path, buildVersionManifest({ target, versions }))
  backend.put(key, path, 'application/json; charset=utf-8', [`cache-control: ${CACHE_CONTROL.pointer}`])
  console.log(`  ${backend.name} uploaded ${key}`)
}

/**
 * Build the Cloudflare R2 backend.
 * @returns upload, delete, and list operations for the primary bucket.
 */
function r2Backend() {
  const endpointUrl = endpoint()
  const bucket = required(CONNECTION.bucket)
  const publicBase = required(CONNECTION.publicBase).replace(/\/+$/u, '')
  return {
    name: 'R2',
    publicBase,
    /**
     * Upload one object.
     * @param key - object key.
     * @param upload - local file path.
     * @param contentType - response content type.
     * @param headers - additional HTTP headers, including cache metadata.
     */
    put(key, upload, contentType, headers = []) {
      s3('PUT', `/${key}`, { endpoint: endpointUrl, bucket, upload, contentType, headers })
    },
    /**
     * Delete one object.
     * @param key - object key.
     */
    delete(key) {
      s3('DELETE', `/${key}`, { endpoint: endpointUrl, bucket })
    },
    /**
     * List every object below one prefix.
     * @param prefix - object key prefix.
     * @returns the ListBucketResult XML.
     */
    list(prefix) {
      return s3('GET', '', { endpoint: endpointUrl, bucket, query: `?list-type=2&prefix=${encodeURIComponent(prefix)}` })
    },
  }
}

/**
 * Select the storage destinations requested by the command line.
 * @param storage - `r2`, `obs`, or `both`.
 * @returns storage backends in publication order.
 */
function selectedBackends(storage) {
  if (storage === 'r2') return [r2Backend()]
  const obsConfig = resolveObsConfig()
  if (obsConfig === undefined) {
    throw new Error(`aurora publish: --storage ${storage} requires OBS_ACCESS_KEY_ID and OBS_SECRET_ACCESS_KEY`)
  }
  const obs = createObsBackend(obsConfig)
  return storage === 'obs' ? [obs] : [r2Backend(), obs]
}

/**
 * Publish one build to the selected storage destinations.
 * @param options - parsed command line.
 */
function publish(options) {
  for (const backend of selectedBackends(options.storage)) publishToBackend(backend, options)
}

/**
 * Write retained-version manifests for every known target without publishing artifacts.
 * @param options - namespace, storage selection, and dry-run flag.
 */
function publishManifests(options) {
  const directory = mkdtempSync(join(tmpdir(), 'aurora-manifests-'))
  try {
    for (const backend of selectedBackends(options.storage)) {
      for (const target of [...new Set(TARGETS.map(entry => entry.target))]) {
        writeVersionManifest({
          backend,
          namespace: options.namespace,
          target,
          directory,
          dryRun: options.dryRun,
        })
      }
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

/**
 * Publish one build to one storage backend.
 * @param backend - upload, delete, and list operations for the destination.
 * @param options - parsed command line.
 */
function publishToBackend(backend, options) {
  const publicBase = backend.publicBase
  const { artifacts, version, namespace, keep, dryRun } = options
  const grouped = collect(artifacts)
  if (grouped.size === 0) throw new Error(`aurora publish: no installers in ${artifacts}`)
  const upload = (key, path, contentType, headers = []) => {
    if (dryRun) {
      console.log(`  ${backend.name} would upload ${key}${headers.length === 0 ? '' : ` [${headers[0]}]`}`)
      return
    }
    backend.put(key, path, contentType, headers)
    console.log(`  ${backend.name} uploaded ${key}`)
  }
  for (const [target, entry] of grouped) {
    const { feed, files } = entry
    console.log(`aurora publish: ${backend.name} ${target}`)
    const uploaded = new Set()
    for (const file of files) {
      const path = join(artifacts, file)
      upload(objectKey(namespace, target, version, file), path, contentTypeOf(file), installerHeaders(CACHE_CONTROL.immutable, file))
      uploaded.add(file)
      // One stable name per installer, so a download page never has to know the current version.
      // Only the stable name is published: a second copy under the versioned name would double the
      // bytes, the CDN cache and the pre-warm quota for a URL nothing links to.
      if (!file.endsWith('.blockmap')) {
        const stable = latestName(namespace, target, file)
        upload(`${namespace}/${target}/${LATEST_DIRECTORY}/${stable}`, path, contentTypeOf(file), installerHeaders(CACHE_CONTROL.floating, stable))
      }
    }
    const feedPath = join(artifacts, feed)
    if (!existsSync(feedPath)) {
      // Unsigned builds stop at the installer; the updater still needs a feed (and a ZIP on macOS).
      writeFileSync(feedPath, synthesizeFeed({ artifacts, target, version, files }))
      for (const file of files) {
        if (!uploaded.has(file)) {
          upload(objectKey(namespace, target, version, file), join(artifacts, file), contentTypeOf(file), installerHeaders(CACHE_CONTROL.immutable, file))
        }
      }
    }
    if (!existsSync(feedPath)) throw new Error(`aurora publish: ${target} has no ${feed}`)
    const rewritten = rewriteFeed(readFileSync(feedPath, 'utf8'), publicBase, namespace, target, version)
    const staged = join(artifacts, `${target}-${feed}`)
    writeFileSync(staged, rewritten)
    // The floating directory holds nothing but the stable names, and those repeat across releases,
    // so everything currently listed there under another name is stale.
    const floatingKeep = new Set(
      files.filter(file => !file.endsWith('.blockmap')).map(file => latestName(namespace, target, file)),
    )
    pruneFloating({ backend, namespace, target, keep: floatingKeep, dryRun })
    upload(`${namespace}/${target}/${feed}`, staged, 'text/yaml; charset=utf-8', [`cache-control: ${CACHE_CONTROL.pointer}`])
    // Last, so the index never names a build whose bytes are still on their way up.
    const stagedIndex = join(artifacts, `${target}-${INDEX_FILE}`)
    writeFileSync(stagedIndex, buildIndex({ namespace, publicBase, target, version, feed, files, artifacts }))
    upload(`${namespace}/${target}/${INDEX_FILE}`, stagedIndex, 'application/json; charset=utf-8', [`cache-control: ${CACHE_CONTROL.pointer}`])
    prune({ backend, namespace, target, keep, current: version, dryRun })
    writeVersionManifest({ backend, namespace, target, directory: artifacts, dryRun })
  }
}

/**
 * Remove floating copies left by earlier releases.
 *
 * The floating directory holds one stable name per installer. Those names never change, so anything
 * listed there that is not part of the current release is left over from an older layout and is
 * removed here.
 *
 * @param options - storage backend, target, the current release's file names, and the dry-run flag.
 */
function pruneFloating({ backend, namespace, target, keep, dryRun }) {
  const prefix = `${namespace}/${target}/${LATEST_DIRECTORY}/`
  let listing
  try {
    listing = backend.list(prefix)
  } catch (error) {
    console.log(`  (could not list ${prefix}: ${error instanceof Error ? error.message.split('\n')[0] : String(error)})`)
    return
  }
  const stale = [...listing.matchAll(/<Key>([^<]+)<\/Key>/gu)]
    .map(match => match[1])
    .filter(key => !keep.has(key.slice(prefix.length)))
  for (const key of stale) {
    if (dryRun) {
      console.log(`  ${backend.name} would delete ${key}`)
      continue
    }
    backend.delete(key)
    console.log(`  ${backend.name} deleted ${key}`)
  }
}

/**
 * Delete version directories beyond the retention budget.
 * @param options - storage backend and retention inputs.
 */
function prune({ backend, namespace, target, keep, current, dryRun }) {
  const prefix = `${namespace}/${target}/versions/`
  let listing
  try {
    listing = backend.list(prefix)
  } catch (error) {
    // An unreadable listing must not fail the release, but it must not look like "no old versions".
    console.log(`  (could not list ${prefix}: ${error instanceof Error ? error.message.split('\n')[0] : String(error)})`)
    return
  }
  const keys = [...listing.matchAll(/<Key>([^<]+)<\/Key>/gu)].map(match => match[1])
  const versions = [...new Set(keys
    .map(key => key.slice(prefix.length).split('/')[0])
    .filter(value => value !== undefined && value !== ''))]
  const sorted = versions.sort()
  const doomed = sorted.slice(0, Math.max(0, sorted.length - keep)).filter(value => value !== current)
  for (const version of doomed) {
    const stale = keys.filter(key => key.startsWith(`${prefix}${version}/`))
    if (dryRun) {
      console.log(`  ${backend.name} would delete ${String(stale.length)} object(s) under ${prefix}${version}/`)
      continue
    }
    for (const key of stale) backend.delete(key)
    console.log(`  ${backend.name} deleted ${prefix}${version}/ (${String(stale.length)} object(s))`)
  }
}

function main() {
  const { values } = parseArgs({
    options: {
      artifacts: { type: 'string' },
      version: { type: 'string' },
      namespace: { type: 'string', default: DEFAULT_NAMESPACE },
      keep: { type: 'string', default: String(DEFAULT_KEEP) },
      storage: { type: 'string', default: 'r2' },
      'dry-run': { type: 'boolean', default: false },
      'feed-only': { type: 'boolean', default: false },
      'write-manifests': { type: 'boolean', default: false },
    },
    allowPositionals: false,
  })
  const keep = Number(values.keep)
  if (!Number.isInteger(keep) || keep < 1) throw new Error('aurora publish: --keep must be a positive integer')
  if (!['r2', 'obs', 'both'].includes(values.storage)) {
    throw new Error('aurora publish: --storage must be r2, obs, or both')
  }
  if (values['write-manifests']) {
    publishManifests({
      namespace: values.namespace,
      storage: values.storage,
      dryRun: values['dry-run'],
    })
    return
  }
  if (values.artifacts === undefined || values.version === undefined) {
    throw new Error('aurora publish: --artifacts and --version are required unless --write-manifests is set')
  }
  if (values['feed-only']) {
    // Runs on the build machine: only macOS can zip an application bundle faithfully, while the
    // publish step may run anywhere once the ZIP and feed exist.
    const grouped = collect(values.artifacts)
    for (const [target, entry] of grouped) {
      const feedPath = join(values.artifacts, entry.feed)
      if (existsSync(feedPath)) continue
      writeFileSync(feedPath, synthesizeFeed({ artifacts: values.artifacts, target, version: values.version, files: entry.files }))
      console.log(`prepared ${entry.feed} with ${entry.files.length} file(s)`)
    }
    return
  }
  publish({
    artifacts: values.artifacts,
    version: values.version,
    namespace: values.namespace,
    keep,
    storage: values.storage,
    dryRun: values['dry-run'],
  })
}

if (process.argv[1] !== undefined && import.meta.url === `file://${process.argv[1]}`) main()
