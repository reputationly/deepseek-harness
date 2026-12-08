/**
 * 交给 Client `ctx.remote.$mount` 的贡献：只含描述符，不含实现。
 * 客户端挂载它之后才出现 `remote.slide`，卸载时命名空间一并撤回。
 */

import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'

import { SLIDE_INVOCATIONS, PACKAGE_NAME } from './remote-contract.ts'

/** 本包的 Typert Remote 贡献，也是该模块的默认导出。 */
export const TYPERT_REMOTE: TypertRemoteContribution = {
  package: PACKAGE_NAME,
  descriptors: SLIDE_INVOCATIONS,
}

export default TYPERT_REMOTE
