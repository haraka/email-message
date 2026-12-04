import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { describe, it } from 'node:test'

import MessageStream from '@haraka/message-stream'

const require = createRequire(import.meta.url)

describe('package entry', () => {
  it('import() exposes the API', async () => {
    const em = await import('@haraka/email-message')
    assert.equal(typeof em.Header, 'function')
    assert.equal(typeof em.Body, 'function')
    assert.equal(em.stream, MessageStream)
    assert.equal(
      typeof em.createAttachmentStream(new em.Header()).pipe,
      'function',
    )
  })

  it('require() returns the same module', async () => {
    const em = require('@haraka/email-message')
    const esm = await import('@haraka/email-message')
    assert.equal(em.Header, esm.Header)
    assert.equal(em.stream, esm.stream)
  })

  it('rejects deep imports', async () => {
    await assert.rejects(import('@haraka/email-message/lib/header.js'), {
      code: 'ERR_PACKAGE_PATH_NOT_EXPORTED',
    })
    assert.throws(() => require('@haraka/email-message/lib/header.js'), {
      code: 'ERR_PACKAGE_PATH_NOT_EXPORTED',
    })
  })
})
