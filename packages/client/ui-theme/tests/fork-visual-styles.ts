/** Fork-owned visual packages keep their own design systems, reviewed inside their packages. */

/** Repo-relative package roots whose imported visual systems keep their own stylesheets. */
export const FORK_VISUAL_PACKAGES = [
  'packages/creative/imagegen-video/',
  'packages/document/slide/',
  'packages/client/ui-brand-suanli/',
  'packages/companion/codex-pet/',
] as const

/**
 * Whether a repository path belongs to a fork-owned visual package.
 * @param file - repository-relative or absolute path with host separators.
 * @returns true for a stylesheet or component owned by a fork visual package.
 */
export function isForkVisualStyleFile(file: string): boolean {
  const normalized = file.replaceAll('\\', '/')
  return FORK_VISUAL_PACKAGES.some(prefix => normalized.includes(`/${prefix}`) || normalized.startsWith(prefix))
}
