import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import v8 from 'node:v8'
import vm from 'node:vm'

import { ByteList } from '../../lib/byte-list.js'

describe('byte-list', () => {
  it('returns the bytes in order, once', () => {
    const list = new ByteList()
    const expected = Array.from({ length: 2500 }, (_, i) => `${i},`)
    for (const chunk of expected) list.push(Buffer.from(chunk))
    assert.equal(list.length, expected.join('').length)
    assert.equal(list.take().toString(), expected.join(''))
    assert.equal(list.length, 0)
    assert.equal(list.take().length, 0)
  })

  it('holds little more than the bytes of small chunks', () => {
    v8.setFlagsFromString('--expose_gc')
    const gc = vm.runInNewContext('gc')
    const used = () => {
      gc()
      const { heapUsed, external } = process.memoryUsage()
      return heapUsed + external
    }
    const list = new ByteList()
    const before = used()
    for (let i = 0; i < 400_000; i++) list.push(Buffer.from('abc'))
    const held = used() - before
    assert.equal(list.length, 1_200_000)
    assert.ok(held < 6e6, `${held} bytes`)
  })
})
