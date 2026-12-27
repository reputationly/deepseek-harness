/** Startup policy for optional Electron shell preferences, independent of the Host. */
import { DesktopSettingsFile, type DesktopPowerPreferences, type DesktopUpdatePreferences } from './settings-file.ts'

/** Resolved shell preferences; the Linux tray, popup authorization and keep-awake failures are independent. */
export interface DesktopSettings {
  readonly linuxTrayEnabled: boolean
  readonly updates: Pick<DesktopUpdatePreferences, 'allowTestAuthPopupWindow'>
  readonly power: DesktopPowerPreferences
}

/**
 * Initialize the shared document explicitly at startup, then resolve shell preferences independently.
 * @param userData - Electron userData, independent of DSH_HOME.
 * @param defaultChannel - Package default for installations without a saved channel.
 * @returns Validated preferences. The Linux tray defaults on and popup authorization and keep-awake default off.
 */
export async function readDesktopSettings(userData: string, defaultChannel: 'stable' | 'develop' = 'stable'): Promise<DesktopSettings> {
  const file = new DesktopSettingsFile(userData)
  const initialized = await file.initialize(defaultChannel)
  const writeError = initialized.kind === 'error' && initialized.error.problem.kind === 'write' ? initialized.error : undefined
  const result = writeError ? await file.read() : initialized
  if (writeError) {
    try { console.warn(`desktop settings: initialization failed for ${file.path}, will recheck on next startup`, writeError) } catch (_error) {
      // Logging must not block updates.
    }
  }
  const preference = result.kind === 'ready' ? result.fields.allowTestAuthPopupWindow : undefined
  const tray = result.kind === 'ready' ? result.fields.linuxTrayEnabled : undefined
  if (tray?.kind === 'invalid') {
    try { console.warn(`desktop settings: ${file.path}: linuxTrayEnabled must be a boolean`) } catch (_logError) {
      // An unavailable diagnostic stream must not block startup or discard other preferences.
    }
  }
  const linuxTrayEnabled = tray?.kind === 'valid' ? tray.value : true
  const error = result.kind === 'error' ? result.error : preference?.kind === 'invalid' ? preference.error : undefined
  if (error) {
    try { console.warn(`desktop settings: ${file.path}: using defaults because settings could not be loaded`, error) } catch (_logError) {
      // Optional popup settings remain disabled even when diagnostic output is unavailable.
    }
  }
  const preventSleep = result.kind === 'ready' && result.fields.preventSleep.kind === 'valid'
    ? result.fields.preventSleep.value : false
  const powerError = result.kind === 'error' ? result.error
    : result.kind === 'ready' && result.fields.preventSleep.kind === 'invalid' ? result.fields.preventSleep.error : undefined
  if (powerError) {
    try { console.warn(`desktop settings: ${file.path}: using default power preferences`) } catch (_logError) {
      // Keep-awake remains disabled even when diagnostic output is unavailable.
    }
  }
  return {
    linuxTrayEnabled,
    updates: { allowTestAuthPopupWindow: preference?.kind === 'valid' ? preference.value : false },
    power: { preventSleep },
  }
}
