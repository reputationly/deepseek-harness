/** Durable memory of the generation parameters a user last chose. */

import type { Context } from '@deepseek-ai/cordis'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'

/** Stored form of one parameter choice. */
const preferenceSchema = z.object({ value: z.string() })

/** Domain declaration of parameter choices; durable so a later chat or restart can reuse them. */
export const parameterPreferencesDomain = defineDomain({
  name: 'suanli_media_parameter_preferences',
  version: 1,
  invalidRecords: 'backup-and-skip',
  tables: { values: domainTable(preferenceSchema) },
})

/** Operations the preference store needs from its opened table. */
interface PreferenceTable {
  get(key: string): z.infer<typeof preferenceSchema> | undefined
  put(key: string, value: z.infer<typeof preferenceSchema>): Promise<void>
}

/** Last parameter choices, scoped by generation operation so image and video ratios never mix. */
export interface ParameterPreferences {
  /**
   * Read the last supported choice.
   * @param scope - generation operation, such as `generate_image`.
   * @param key - catalog parameter key.
   * @returns the catalog value, or `undefined` when none was chosen.
   */
  read(scope: string, key: string): Promise<string | undefined>
  /**
   * Remember one chosen value. Preference writes are best-effort and never fail the generation.
   * @param scope - generation operation, such as `generate_image`.
   * @param key - catalog parameter key.
   * @param value - catalog value.
   */
  remember(scope: string, key: string, value: string): Promise<void>
}

function preferenceKey(scope: string, key: string): string {
  return `${scope}:${key}`
}

/**
 * Open the parameter-preference store on first use: the storage domain when the Host mounts one,
 * process memory otherwise. The process-memory mirror also makes a just-written choice visible
 * before the durable write settles.
 * @param ctx - plugin context.
 * @returns the store.
 */
export function parameterPreferences(ctx: Context): ParameterPreferences {
  const memory = new Map<string, string>()
  let opened: Promise<{ values: PreferenceTable } | undefined> | undefined
  const open = async (): Promise<{ values: PreferenceTable } | undefined> => await (opened ??= (async () => {
    const facility = ctx.get('storageDomain')
    if (facility === undefined) return undefined
    try {
      const domain = await facility.open(parameterPreferencesDomain)
      try {
        ctx.effect(() => () => domain.close(), 'suanliMediaTools.parameterPreferencesClose')
      } catch (error) {
        await domain.close()
        throw error
      }
      return { values: domain.table('values') }
    } catch (error) {
      ctx.logger.warn('suanli media tools: parameter preferences are unavailable (%s); keeping them in memory', String(error))
      return undefined
    }
  })())
  return {
    async read(scope, key) {
      const id = preferenceKey(scope, key)
      const cached = memory.get(id)
      if (cached !== undefined) return cached
      const table = await open()
      const value = table?.values.get(id)?.value
      if (value !== undefined && value !== '') memory.set(id, value)
      return value === '' ? undefined : value
    },
    async remember(scope, key, value) {
      const id = preferenceKey(scope, key)
      memory.set(id, value)
      const table = await open()
      if (table === undefined) return
      try {
        await table.values.put(id, { value })
      } catch (error) {
        ctx.logger.warn('suanli media tools: parameter preference %s was not saved: %s', id, String(error))
      }
    },
  }
}
