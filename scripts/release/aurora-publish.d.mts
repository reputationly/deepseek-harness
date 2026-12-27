/** Bucket key layout of one published Aurora build. */

/**
 * Object key for one artifact.
 * @param namespace - product namespace.
 * @param target - target directory.
 * @param version - publish version.
 * @param file - artifact file name.
 * @returns the bucket key.
 */
export declare function objectKey(namespace: string, target: string, version: string, file: string): string

/** Artifacts of one platform target and the feed filename its clients request. */
export interface AuroraTargetArtifacts {
  readonly feed: string
  readonly files: string[]
  readonly uploaded: Set<string>
}

/**
 * Group artifacts by target.
 * @param directory - electron-builder output directory.
 * @returns one entry per target with its files and feed.
 */
export declare function collect(directory: string): Map<string, AuroraTargetArtifacts>

/** Inputs of one synthesized update feed. */
export interface AuroraFeedOptions {
  readonly artifacts: string
  readonly target: string
  readonly version: string
  readonly files: string[]
}

/**
 * Build the feed electron-updater reads when the build produced none.
 * @param options - artifact directory, target, version, and the installers already collected.
 * @returns the feed text, with the ZIP appended to the caller's file list.
 */
export declare function synthesizeFeed(options: AuroraFeedOptions): string

/**
 * Rewrite one electron-builder feed so its URLs point at the versioned directory.
 * @param source - original feed text.
 * @param publicBase - public origin serving the bucket, without a trailing slash or namespace.
 * @param namespace - product namespace.
 * @param target - target directory.
 * @param version - publish version.
 * @returns the rewritten feed.
 */
export declare function rewriteFeed(source: string, publicBase: string, namespace: string, target: string, version: string): string

/** One file inside a retained version directory. */
export interface AuroraVersionFile {
  readonly name: string
  readonly size: number
}

/** One retained version directory and its files. */
export interface AuroraVersion {
  readonly version: string
  readonly files: readonly AuroraVersionFile[]
}

/**
 * Parse retained version directories from a bucket listing.
 * @param xml - ListBucketResult XML.
 * @param namespace - product namespace.
 * @param target - target directory.
 * @returns versions and their files, sorted by name.
 */
export declare function parseVersionListing(xml: string, namespace: string, target: string): AuroraVersion[]

/**
 * Build the public manifest describing the version directories retained in one bucket.
 * @param options - target and retained versions.
 * @returns the JSON manifest text.
 */
export declare function buildVersionManifest(options: {
  target: string
  versions: readonly AuroraVersion[]
}): string

/**
 * Stable file name of one installer inside the floating directory.
 * @param namespace - product namespace.
 * @param target - target directory.
 * @param file - versioned artifact file name.
 * @returns the name the floating copy is published under.
 */
export declare function latestName(namespace: string, target: string, file: string): string

/** One file the current build of a target publishes. */
export interface AuroraIndexFile {
  readonly name: string
  readonly url: string
  readonly stableUrl: string
  readonly size: number
  readonly sha256: string
}

/** `latest.json` body: which build a target currently serves. */
export interface AuroraIndex {
  readonly product: string
  readonly target: string
  readonly version: string
  readonly publishedAt: string
  readonly feed: string
  readonly files: readonly AuroraIndexFile[]
}

/**
 * Build the `latest.json` body for one target.
 * @param options - publish inputs.
 * @returns the JSON text to upload.
 */
export declare function buildIndex(options: {
  namespace: string
  publicBase: string
  target: string
  version: string
  feed: string
  files: string[]
  artifacts: string
}): string
