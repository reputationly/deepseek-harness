/** Desktop update channel identifier shared across local settings, coordinator, and IPC. */
import type { DesktopUpdatePreferences } from './settings-file.ts'

/** Update channel identifier (`stable`, `develop` or `nightly`). */
export type DesktopUpdateChannel = DesktopUpdatePreferences['channel']

/**
 * Read whether this build can only hand an installer to the user instead of replacing itself.
 *
 * Unsigned builds land here: macOS rejects an adhoc signature while applying an in-place update,
 * and the Windows verifier rejects an unsigned updater, so those builds download the published
 * installer and open it.
 * @param manifest Parsed application manifest.
 * @returns `true` when the build ships the manual handoff.
 */
export function desktopManualUpdate(manifest: unknown): boolean {
  if (typeof manifest !== 'object' || manifest === null) throw new Error('desktop update: invalid application manifest')
  return 'dshDesktopManualUpdate' in manifest && (manifest as { dshDesktopManualUpdate?: unknown }).dshDesktopManualUpdate === true
}
