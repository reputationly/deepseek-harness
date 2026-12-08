import type { TypertContribution } from '@deepseek-ai/dsh-typert-registry'

import { SLIDE_INVOCATIONS, PACKAGE_NAME } from '../shared/remote-contract.ts'

/**
 * Host-side Typert contribution. The invocations are authored here from the
 * wire schemas instead of being generated from `@Remote` decorators, so the
 * plugin registers this manifest itself rather than exporting `./typert` (the
 * workspace generator owns that artifact and would overwrite it).
 */
export const TYPERT: TypertContribution = {
  package: PACKAGE_NAME,
  face: 'host',
  schemas: [],
  model: {
    services: [],
    events: [],
    objects: [],
  },
  invocations: SLIDE_INVOCATIONS,
}
