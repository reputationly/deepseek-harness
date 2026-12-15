/** Product artifact name for the fork, read from the shared brand declaration. */

import { readFileSync } from 'node:fs'

const brand = JSON.parse(readFileSync(new URL('../../../brand.json', import.meta.url), 'utf8'))

if (typeof brand.packageName !== 'string' || !/^[a-z0-9][a-z0-9-]*$/u.test(brand.packageName)) {
  throw new Error(`desktop brand: packageName must be a lowercase package name, got ${JSON.stringify(brand.packageName)}`)
}

/** ASCII name shared by packaged filenames, update-feed objects, and the version listing. */
export const ARTIFACT_BASENAME = brand.packageName
