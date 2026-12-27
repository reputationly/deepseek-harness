/** Resolved OBS destination and credentials. */
export interface ObsConfig {
  readonly accessKeyId: string
  readonly secretAccessKey: string
  readonly endpoint: string
  readonly bucket: string
  readonly publicBase: string
  readonly acl: 'public-read' | 'private' | undefined
}

/** Inputs of one OBS request signature. */
export interface ObsSignatureInput {
  readonly method: string
  readonly bucket: string
  readonly key?: string
  readonly contentType?: string
  readonly contentMd5?: string
  readonly date: string
  readonly headers?: Readonly<Record<string, string | undefined>>
}

/** Inputs of one signed OBS request. */
export interface ObsRequestOptions {
  readonly query?: string
  readonly contentType?: string
  readonly upload?: string
  readonly headers?: readonly string[]
  readonly timeoutMs?: number
}

/** Upload, delete, and list operations of the OBS mirror. */
export interface ObsBackend {
  readonly name: 'OBS'
  readonly publicBase: string
  put(key: string, upload: string, contentType: string, headers?: readonly string[]): void
  delete(key: string): void
  list(prefix: string): string
}

/**
 * Resolve the optional OBS mirror configuration.
 * @param env - process environment with OBS_* variables.
 * @returns the resolved configuration, or undefined when both credentials are absent.
 */
export declare function resolveObsConfig(env?: Readonly<Record<string, string | undefined>>): ObsConfig | undefined

/**
 * Build the OBS StringToSign.
 * @param options - method, resource, and signing inputs.
 * @returns the UTF-8 string signed with HMAC-SHA1.
 */
export declare function obsStringToSign(options: ObsSignatureInput): string

/**
 * Sign one OBS request.
 * @param options - credentials and StringToSign inputs.
 * @returns the Authorization header value.
 */
export declare function obsAuthorization(options: ObsSignatureInput & {
  readonly accessKeyId: string
  readonly secretAccessKey: string
}): string

/**
 * Build the virtual-host URL of one object or bucket request.
 * @param config - endpoint and bucket.
 * @param key - object key without a leading slash; empty addresses the bucket.
 * @param query - already encoded query string including its leading question mark.
 * @returns the request URL.
 */
export declare function obsUrl(config: Pick<ObsConfig, 'endpoint' | 'bucket'>, key?: string, query?: string): string

/**
 * Send one signed OBS request through curl.
 * @param config - credentials and destination.
 * @param method - HTTP method.
 * @param key - object key without a leading slash; empty addresses the bucket.
 * @param options - optional query, content type, uploads, headers, and timeout.
 * @returns the response body.
 */
export declare function obsRequest(config: ObsConfig, method: string, key: string, options?: ObsRequestOptions): string

/**
 * Build the OBS backend used by the release publisher.
 * @param config - resolved OBS configuration.
 * @returns upload, delete, and list operations for one bucket.
 */
export declare function createObsBackend(config: ObsConfig): ObsBackend
