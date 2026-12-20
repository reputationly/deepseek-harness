/** Upgrade the profile selection of the creative workbench to its in-repo bundle name. */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ProfileManifest } from './profile.ts'

const LEGACY_BUNDLE = '@q253595422/dsh-imagegen-video'
const BUNDLE = '@deepseek-ai/dsh-imagegen-video'

/**
 * Replace the retired external bundle name in an existing profile while keeping
 * the user's selected bundles and order. A profile that already selects the
 * in-repo bundle is left alone (including a list containing both names).
 * @param dir Profile directory.
 * @param manifest Current profile manifest.
 * @returns Manifest after any required migration.
 */
export function migrateCreativeBundle(dir: string, manifest: ProfileManifest): ProfileManifest {
  const bundles = manifest.dsh?.profile?.bundles
  if (bundles === undefined || !bundles.includes(LEGACY_BUNDLE)) return manifest
  const nextBundles = [...new Set(bundles.map(name => name === LEGACY_BUNDLE ? BUNDLE : name))]
  const next: ProfileManifest = {
    ...manifest,
    dsh: {
      ...manifest.dsh,
      profile: {
        ...manifest.dsh?.profile,
        bundles: nextBundles,
      },
    },
  }
  writeFileSync(join(dir, 'package.json'), JSON.stringify(next, undefined, 2) + '\n')
  return next
}
