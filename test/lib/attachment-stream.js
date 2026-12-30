import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert'
import { Writable } from 'node:stream'
import AttachmentStream from '../../lib/attachment-stream.js'
import Header from '../../lib/header.js'

describe('AttachmentStream', () => {
  let stream

  beforeEach(() => {
    stream = new AttachmentStream(new Header())
  })

  describe('data emission', () => {
    it('emits data immediately when not paused', () =>
      new Promise((resolve, reject) => {
        const chunk = Buffer.from('hello')
        stream.on('data', (data) => {
          try {
            assert.deepEqual(data, chunk)
            resolve()
          } catch (err) {
            reject(err)
          }
        })
        stream.emit_data(chunk)
      }))

    it('buffers data while paused', () => {
      const received = []
      stream.on('data', (data) => received.push(data))

      stream.pause()
      stream.emit_data(Buffer.from('a'))
      stream.emit_data(Buffer.from('b'))

      assert.equal(received.length, 0)
    })

    it('flushes buffer on resume', () =>
      new Promise((resolve, reject) => {
        const received = []
        stream.on('data', (data) => received.push(data.toString()))
        stream.on('end', () => {
          try {
            assert.deepEqual(received, ['a', 'b'])
            resolve()
          } catch (err) {
            reject(err)
          }
        })

        stream.pause()
        stream.emit_data(Buffer.from('a'))
        stream.emit_data(Buffer.from('b'))
        stream.emit_end(false) // deferred — paused

        stream.resume()
      }))

    it('connection pause/resume', () => {
      let paused = false
      let resumed = false
      stream.connection = {
        pause: () => {
          paused = true
        },
        resume: () => {
          resumed = true
        },
      }
      stream.pause()
      assert.ok(paused)
      stream.resume()
      assert.ok(resumed)
    })

    it('emits error and stops buffering when paused buffer exceeds the cap', () =>
      new Promise((resolve, reject) => {
        const s = new AttachmentStream(new Header(), { maxPauseBuffered: 10 })
        const errors = []
        const received = []
        s.on('error', (e) => errors.push(e))
        s.on('data', (d) => received.push(d))

        s.pause()
        s.emit_data(Buffer.alloc(8)) // ok
        s.emit_data(Buffer.alloc(8)) // 8 + 8 > 10 — abort

        // After abort, further emits and resume should be no-ops
        s.emit_data(Buffer.alloc(8))
        s.resume()

        setImmediate(() => {
          try {
            assert.equal(errors.length, 1)
            assert.match(errors[0].message, /exceed/i)
            assert.equal(received.length, 0)
            resolve()
          } catch (e) {
            reject(e)
          }
        })
      }))

    it('pipe events trigger resume', () =>
      new Promise((resolve) => {
        const dest = new Writable({
          write(chunk, enc, cb) {
            cb()
          },
        })

        stream.pipe(dest)
        stream.pause()

        // Mock resume to check if called
        let resumed = false
        const origResume = stream.resume
        stream.resume = function () {
          resumed = true
          origResume.call(this)
        }

        dest.emit('drain')
        assert.ok(resumed)

        resumed = false
        stream.pause()
        dest.emit('end')
        assert.ok(resumed)

        resumed = false
        stream.pause()
        dest.emit('close')
        assert.ok(resumed)

        resolve()
      }))
  })

  describe('end emission', () => {
    it('emits end immediately when not paused', () =>
      new Promise((resolve) => {
        stream.on('end', resolve)
        stream.emit_end()
      }))

    it('defers end when paused', () =>
      new Promise((resolve, reject) => {
        let endFired = false
        stream.on('end', () => {
          endFired = true
          resolve()
        })

        stream.pause()
        stream.emit_end()
        try {
          assert.ok(!endFired)
        } catch (err) {
          reject(err)
          return
        }

        stream.resume()
      }))

    it('force_end emits even while paused', () =>
      new Promise((resolve) => {
        stream.on('end', resolve)
        stream.pause()
        stream.emit_end(true)
      }))

    for (const [label, setup] of [
      ['no error listener', () => {}],
      [
        'piped, with no error listener',
        (s) => s.pipe(new Writable({ write: (c, e, cb) => cb() })),
      ],
    ]) {
      it(`an overflowing pause buffer does not throw with ${label}`, () => {
        const s = new AttachmentStream(new Header(), { maxPauseBuffered: 4 })
        setup(s)
        s.pause()
        assert.doesNotThrow(() => s.emit_data(Buffer.from('too long')))
      })
    }

    const overflow = (s) => {
      s.pause()
      s.emit_data(Buffer.from('too long'))
      s.emit_end(true)
    }
    for (const [name, prepare] of [
      ['without a connection', (s) => (s.connection = null)],
      ['that has ended', (s) => s.emit_end()],
    ]) {
      it(`a paused stream ${name} does not keep the connection paused`, () => {
        const pausedStreams = new Set()
        const calls = []
        const connection = {
          pause: () => calls.push('pause'),
          resume: () => calls.push('resume'),
        }
        const [other, s] = [1, 2].map(() => {
          const stream = new AttachmentStream(new Header(), { pausedStreams })
          stream.connection = connection
          return stream
        })
        prepare(other)
        other.pause()
        s.pause()
        s.resume()
        assert.equal(calls.at(-1), 'resume')
      })
    }

    it('emits end once when a listener resumes it during a forced end', () => {
      const s = new AttachmentStream(new Header())
      let ends = 0
      s.on('data', () => s.resume())
      s.on('end', () => ends++)
      s.pause()
      s.emit_data(Buffer.from('a'))
      s.emit_data(Buffer.from('b'))
      s.emit_end()
      s.emit_end(true)
      assert.equal(ends, 1)
    })

    it('pausing after an abort leaves the connection running', () => {
      const s = new AttachmentStream(new Header(), { maxPauseBuffered: 4 })
      let paused = false
      s.connection = {
        pause: () => (paused = true),
        resume: () => (paused = false),
      }
      overflow(s)
      assert.equal(paused, false)
      s.pause()
      assert.equal(paused, false)
    })

    const settle = () => new Promise((resolve) => setImmediate(resolve))
    const watched = (dest, events, withErrorListener) => {
      dest.on('finish', () => events.push('finish'))
      dest.on('close', () => events.push('close'))
      if (withErrorListener) dest.on('error', () => events.push('error'))
      return dest
    }

    it('an unhandled abort closes piped destinations unfinished', async () => {
      const s = new AttachmentStream(new Header(), { maxPauseBuffered: 4 })
      const events = []
      s.on('end', () => events.push('end'))
      s.pipe(watched(new Writable({ write: (c, e, cb) => cb() }), events))
      overflow(s)
      await settle()
      assert.ok(s.aborted)
      assert.deepEqual(events, ['close'])
    })

    it('an abort errors a destination that listens for errors', async () => {
      const s = new AttachmentStream(new Header(), { maxPauseBuffered: 4 })
      const events = []
      s.pipe(watched(new Writable({ write: (c, e, cb) => cb() }), events, true))
      overflow(s)
      await settle()
      assert.deepEqual(events, ['error', 'close'])
    })

    for (const withErrorListener of [false, true]) {
      it(`piping after an abort closes the destination (error listener: ${withErrorListener})`, async () => {
        const s = new AttachmentStream(new Header(), { maxPauseBuffered: 4 })
        overflow(s)
        const events = []
        s.pipe(
          watched(
            new Writable({ write: (c, e, cb) => cb() }),
            events,
            withErrorListener,
          ),
        )
        await settle()
        assert.deepEqual(
          events,
          withErrorListener ? ['error', 'close'] : ['close'],
        )
      })
    }

    it('piping after an abort errors a destination whose error listener follows pipe()', async () => {
      const s = new AttachmentStream(new Header(), { maxPauseBuffered: 4 })
      overflow(s)
      const events = []
      const ws = new Writable({ write: (c, e, cb) => cb() })
      s.pipe(ws)
      watched(ws, events, true)
      await settle()
      assert.deepEqual(events, ['error', 'close'])
    })

    it('an abort errors a destination whose error listener follows pipe()', async () => {
      const s = new AttachmentStream(new Header(), { maxPauseBuffered: 4 })
      const events = []
      const ws = new Writable({ write: (c, e, cb) => cb() })
      s.pipe(ws)
      watched(ws, events, true)
      overflow(s)
      await settle()
      assert.deepEqual(events, ['error', 'close'])
    })

    it('a handled abort emits error, not end', () => {
      const s = new AttachmentStream(new Header(), { maxPauseBuffered: 4 })
      const events = []
      s.on('error', () => events.push('error'))
      s.on('end', () => events.push('end'))
      s.pause()
      s.emit_data(Buffer.from('too long'))
      assert.deepEqual(events, ['error'])
    })

    it('emits end once, however often it resumes', () => {
      let ends = 0
      stream.on('end', () => ends++)
      stream.pause()
      stream.emit_end()
      stream.resume()
      stream.resume()
      stream.emit_end()
      stream.emit_end(true)
      assert.equal(ends, 1)
    })

    it('pipe emits data buffered while paused before newer data', () => {
      const chunks = []
      const dest = new Writable({
        write(chunk, enc, cb) {
          chunks.push(chunk.toString())
          cb()
        },
      })
      stream.pause()
      stream.emit_data(Buffer.from('a'))
      stream.pipe(dest)
      stream.emit_data(Buffer.from('b'))
      stream.emit_end()
      assert.deepEqual(chunks, ['a', 'b'])
    })

    it('destroy', () => {
      assert.doesNotThrow(() => stream.destroy())
    })
  })

  describe('setEncoding', () => {
    it('binary encoding emits strings', () =>
      new Promise((resolve, reject) => {
        stream.setEncoding('binary')
        stream.on('data', (data) => {
          try {
            assert.equal(typeof data, 'string')
            resolve()
          } catch (err) {
            reject(err)
          }
        })
        stream.emit_data(Buffer.from('hello'))
      }))

    it('rejects non-binary encodings', () => {
      assert.throws(() => stream.setEncoding('utf8'), /binary/)
    })
  })

  describe('header', () => {
    it('exposes header publicly', () => {
      const header = new Header()
      header.parse(['X-Foo: bar'])
      const stream2 = new AttachmentStream(header)
      assert.equal(stream2.header.get('x-foo'), 'bar')
    })
  })
})
