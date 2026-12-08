import { describe, expect, it } from 'vitest'

import { PACKAGE_NAME, REMOTE_NAMESPACE, SLIDE_INVOCATIONS } from '../src/shared/remote-contract.ts'
import TYPERT_REMOTE, { TYPERT_REMOTE as namedRemote } from '../src/shared/remote.ts'

const EXPECTED_METHODS = [
  'getBrandAssets',
  'scanDecks',
  'getDeckHtmlPreview',
  'getStandaloneDeckHtml',
  'getWorkspaceImageDataUrl',
  'compileDeckPptx',
  'runDoctor',
  'waitForPreviewSignal',
]

describe('Remote descriptor contract', () => {
  it('publishes one descriptor per Client-facing method under the slide namespace', () => {
    expect(SLIDE_INVOCATIONS.map(descriptor => descriptor.method)).toEqual(EXPECTED_METHODS)
    for (const descriptor of SLIDE_INVOCATIONS) {
      expect(descriptor.id).toBe(`${PACKAGE_NAME}#${REMOTE_NAMESPACE}/${descriptor.method}`)
      expect(descriptor.service).toBe(REMOTE_NAMESPACE)
      expect(descriptor.namespace).toBe(REMOTE_NAMESPACE)
      expect(descriptor.parameters.map(parameter => parameter.name)).toEqual(['request'])
      expect(descriptor.parameters[0]?.source).toBe('json')
      expect(descriptor.cancellation?.parameter).toBe('signal')
    }
  })

  it('materializes each declared codec and validates against its schema', () => {
    for (const descriptor of SLIDE_INVOCATIONS) {
      const requestCodec = descriptor.parameters[0]?.codec
      const resultCodec = descriptor.result
      if (requestCodec?.mode !== 'strict' || resultCodec.mode !== 'strict') {
        throw new Error(`descriptor ${descriptor.method} must declare strict codecs`)
      }
      // The codec factory is lazy: the schema only exists once a caller materializes it.
      expect(requestCodec.create()).toBe(requestCodec.create())
      expect(typeof requestCodec.create().parse).toBe('function')
      expect(typeof resultCodec.create().parse).toBe('function')
    }
  })

  it('rejects a request payload the schema does not describe', () => {
    const scanDecks = SLIDE_INVOCATIONS.find(descriptor => descriptor.method === 'scanDecks')
    const codec = scanDecks?.parameters[0]?.codec
    if (codec?.mode !== 'strict') throw new Error('scanDecks must declare a strict request codec')

    const schema = codec.create()
    // The wire schema keeps the documented field and rejects a differently typed one.
    expect(schema.parse({ workspaceRoot: '/tmp/decks' })).toEqual({ workspaceRoot: '/tmp/decks' })
    expect(() => schema.parse({ workspaceRoot: 42 })).toThrow()
  })
})

describe('Client Remote contribution', () => {
  it('hands the same descriptor set to ctx.remote.$mount through both exports', () => {
    expect(TYPERT_REMOTE).toBe(namedRemote)
    expect(TYPERT_REMOTE.package).toBe(PACKAGE_NAME)
    expect(TYPERT_REMOTE.descriptors).toBe(SLIDE_INVOCATIONS)
  })
})
