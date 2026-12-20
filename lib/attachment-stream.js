import { Stream } from 'node:stream'

import config from '@haraka/config'

import logger from './logger.js'

// Cap on bytes held in the pause buffer before we give up. When a consumer
// pauses, .pause() also calls connection?.pause() — so the buffer only grows
// if pause isn't propagating end-to-end. At that point we can't do real
// backpressure (emit_data is fire-and-forget) so we abort and surface the
// failure rather than grow without bound.
const DEFAULT_MAX_PAUSE_BUFFERED =
  config.get('mailparser.attachment_max_buffered') || 64 * 1024 * 1024

/** One attachment's content, emitted as 'data' and 'end'. */
class AttachmentStream extends Stream {
  #paused = false
  #buffer = []
  #bufferBytes = 0
  #endPending = false
  #ended = false
  #encoding = null
  #maxPauseBuffered
  #aborted = false
  /** piped destinations, closed unfinished on abort */
  #destinations = []

  /**
   * @param {import('./header.js').default} header the attachment's MIME headers
   * @param {{ maxPauseBuffered?: number }} [options] bytes to hold while paused before aborting
   */
  constructor(header, options) {
    super()
    this.header = header
    /** @type {{ pause(): void, resume(): void } | null} paused along with this stream */
    this.connection = null
    this.#maxPauseBuffered =
      options?.maxPauseBuffered ?? DEFAULT_MAX_PAUSE_BUFFERED
  }

  /** @param {Buffer} data */
  emit_data(data) {
    if (this.#aborted || this.#ended) return
    if (this.#paused) {
      if (this.#bufferBytes + data.length > this.#maxPauseBuffered) {
        this.#abort(
          new Error(
            `paused attachment buffer would exceed ${this.#maxPauseBuffered} bytes ` +
              `(set via options.maxPauseBuffered or mailparser.attachment_max_buffered)`,
          ),
        )
        return
      }
      this.#buffer.push(data)
      this.#bufferBytes += data.length
      return
    }
    this.#emitData(data)
  }

  /** @param {boolean} [force] emit 'end' even while paused */
  emit_end(force) {
    if (this.#aborted || this.#ended) return
    if (this.#paused && !force) {
      this.#endPending = true
      return
    }
    while (this.#buffer.length > 0) this.#emitData(this.#shift())
    this.#end()
  }

  #emitData(data) {
    this.emit('data', this.#encoding ? data.toString(this.#encoding) : data)
  }

  #shift() {
    const data = this.#buffer.shift()
    this.#bufferBytes -= data.length
    return data
  }

  #end() {
    this.#ended = true
    this.#endPending = false
    this.emit('end')
  }

  /**
   * @template {NodeJS.WritableStream} T
   * @param {T} dest
   * @param {{ end?: boolean }} [options]
   * @returns {T}
   */
  pipe(dest, options) {
    const pipe = Stream.prototype.pipe.call(this, dest, options)
    if (options?.end !== false) this.#destinations.push(dest)
    // flush what was buffered while paused before anything newer is emitted
    if (this.#paused) this.resume()
    dest.on('drain', () => {
      if (this.#paused) this.resume()
    })
    dest.on('end', () => {
      if (this.#paused) this.resume()
    })
    dest.on('close', () => {
      if (this.#paused) this.resume()
    })
    return pipe
  }

  /** @param {'binary'} enc */
  setEncoding(enc) {
    if (enc !== 'binary')
      throw new Error('Unable to set encoding to anything other than binary')
    this.#encoding = enc
  }

  pause() {
    this.#paused = true
    this.connection?.pause()
  }

  resume() {
    if (this.#aborted) return
    this.connection?.resume()
    this.#paused = false
    while (!this.#paused && this.#buffer.length > 0) {
      this.#emitData(this.#shift())
    }
    if (!this.#paused && this.#endPending) this.#end()
  }

  #abort(err) {
    this.#aborted = true
    this.#buffer = []
    this.#bufferBytes = 0
    try {
      this.connection?.resume()
    } catch {
      // best-effort: we're already in failure mode
    }
    // emit_data runs inside Body.parse_more; an unhandled 'error' would throw
    // out of the SMTP data handler and take the process down
    try {
      this.emit('error', err)
    } catch (thrown) {
      logger.logerror(`attachment stream aborted: ${thrown.message}`)
    }
    // No 'end': a scanner would take the truncated data for the whole
    // attachment. Closed without finishing, a destination fails its
    // pipeline() or finished(); destroy(err) could throw an unhandled 'error'
    for (const dest of this.#destinations) dest.destroy?.()
  }

  /** true once the stream has dropped data; it will not emit 'end' */
  get aborted() {
    return this.#aborted
  }

  destroy() {}
}

export default AttachmentStream
