/**
 * 面板内的 data URL 缓存（按 LRU 淘汰，最多 64 条）。键包含修改时间，
 * 画稿里的图片换了之后旧条目自然失效，不需要手动清理。
 */

const MAX_IMAGE_CACHE_ENTRIES = 64
const imageDataUrlCache = new Map<string, string>()

/** 缓存的是缩略图还是原图；同一张图两种尺寸各自成键。 */
export type ImageCacheVariant = 'thumb' | 'full'

/**
 * 拼一条缓存键：工作区根、相对路径、修改时间与尺寸种类。
 * @param workspaceRoot - 画稿所在工作区；未确定工作区时传 undefined。
 * @param relPath - 图片相对工作区根的路径。
 * @param mtimeMs - 图片修改时间；变化即视为新图。
 * @param variant - 缩略图或原图。
 * @returns 可直接用作 Map 键的字符串。
 */
export function buildImageCacheKey(
  workspaceRoot: string | undefined,
  relPath: string,
  mtimeMs: number,
  variant: ImageCacheVariant = 'full',
): string {
  return `${workspaceRoot ?? ''}:${relPath}:${mtimeMs}:${variant}`
}

/**
 * 读缓存并刷新 LRU 顺序。
 * @param key - `buildImageCacheKey` 生成的键。
 * @returns 命中的 data URL，未命中为 undefined。
 */
export function getCachedImageDataUrl(key: string): string | undefined {
  const hit = imageDataUrlCache.get(key)
  if (hit !== undefined) {
    // Refresh LRU recency
    imageDataUrlCache.delete(key)
    imageDataUrlCache.set(key, hit)
  }
  return hit
}

/**
 * 写入缓存，超出容量时按 LRU 淘汰最旧的一条。
 * @param key - `buildImageCacheKey` 生成的键。
 * @param dataUrl - 图片的 data URL。
 */
export function setCachedImageDataUrl(key: string, dataUrl: string): void {
  imageDataUrlCache.delete(key)
  imageDataUrlCache.set(key, dataUrl)
  while (imageDataUrlCache.size > MAX_IMAGE_CACHE_ENTRIES) {
    const oldest = imageDataUrlCache.keys().next().value
    if (oldest === undefined) break
    imageDataUrlCache.delete(oldest)
  }
}
