/** Helpers for the host settings seam used by the creative workbench. */

import type { Context } from '@deepseek-ai/cordis'
import type { SettingsNamespace } from '@deepseek-ai/dsh-settings'
import type z from '@deepseek-ai/schemastery'

/** The callbacks the settings card and the panel share. */
type SettingsSectionHooks<T> = { setSource: (source: () => T) => void; onChange: () => void }

interface SettingsProviderCompat {
  configure?: (
    presentation: { auto?: boolean },
    owner?: unknown,
  ) => (() => void) | void
}

/** The loader entry id of the plugin instance owning `ctx`, when available. */
function entryNamespaceOf(ctx: Context): SettingsNamespace | undefined {
  const compat = ctx as unknown as {
    fiber?: { entry?: { id?: unknown; options?: { id?: unknown } } }
    loader?: { locate?: (fiber?: unknown) => unknown }
  }
  const entry = compat.fiber?.entry
  const candidates = [
    entry?.options?.id,
    entry?.id,
    compat.loader?.locate?.(compat.fiber),
  ]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate !== '') return candidate as SettingsNamespace
  }
  return undefined
}

/** A namespace on the host settings seam; the fallback is already branded by its declaration. */
export function settingsNamespaceCompat(value: string): SettingsNamespace {
  return value as SettingsNamespace
}

/**
 * The managed-forms provider derives a plugin's namespace from its profile
 * entry id rather than the legacy display id. The bridge keeps the old public
 * wire name and translates to this internal namespace.
 */
export function resolveSettingsNamespaceCompat(
  ctx: Context,
  provider: unknown,
  fallback: SettingsNamespace,
): SettingsNamespace {
  const candidate = provider as SettingsProviderCompat | undefined
  if (candidate?.configure !== undefined) return entryNamespaceOf(ctx) ?? fallback
  return fallback
}

/**
 * Let the host's settings provider render this plugin's own settings surface
 * instead of auto-generating a page from its Config schema.
 *
 * The current host exposes only `configure`; the schema/entry arguments remain
 * on this signature because the caller and the published bridge share it.
 */
export function installSettingsSectionCompat<T>(
  ctx: Context,
  _ns: SettingsNamespace,
  _schema: z<T>,
  _entry: T,
  hooks: SettingsSectionHooks<T>,
): void {
  ctx.inject(['settings'], (sctx) => {
    const provider = sctx.get('settings') as unknown as SettingsProviderCompat | undefined
    if (provider?.configure === undefined) {
      throw new TypeError('dsh-settings does not expose configure')
    }
    sctx.effect(() => {
      const dispose = provider.configure?.({ auto: false }, ctx.fiber)
      return typeof dispose === 'function' ? dispose : () => {}
    })
    const namespace = entryNamespaceOf(ctx)
    if (namespace !== undefined) {
      const settingsEvents = sctx as unknown as {
        on(event: 'settings/document-updated', listener: (updated: unknown) => void): () => void
      }
      sctx.effect(() => settingsEvents.on('settings/document-updated', (updated) => {
        if (String(updated) === namespace) hooks.onChange()
      }))
    }
  })
}
