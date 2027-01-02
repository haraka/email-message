import { Stream } from 'node:stream'

import config from '@haraka/config'

import console_logger from './logger.js'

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
  #pausedStreams
  #logger
  /** @type {Error | null} */
  #abortError = null
  /** piped destinations, closed unfinished on abort, each with the 'error' listeners pipe() added to it */
  #destinations = []

  /**
   * @param {import('./header.js').default} header the attachment's MIME headers
   * @param {object} [options]
   * @param {import('./logger.js').Logger} [options.logger] default: the console
   * @param {number} [options.maxPauseBuffered] bytes to hold while paused before aborting
   * @param {Set<AttachmentStream>} [options.pausedStreams] shared by streams that arrive on one
   *   connection, which resumes when none of them is paused
   */
  constructor(header, options) {
    super()
    this.header = header
    this.#logger = options?.logger ?? console_logger
    /** @type {{ pause(): void, resume(): void } | null} paused along with this stream */
    this.connection = null
    this.#maxPauseBuffered =
      options?.maxPauseBuffered ?? DEFAULT_MAX_PAUSE_BUFFERED
    this.#pausedStreams = options?.pausedStreams ?? new Set()
  }

  /** @param {Buffer} data */
  emit_data(data) {
    if (this.#abortError !== null || this.#ended) return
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
    if (this.#abortError !== null || this.#ended) return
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
    if (this.#ended) return
    this.#ended = true
    this.#endPending = false
    this.#pausedStreams.delete(this)
    this.emit('end')
  }

  /**
   * @template {NodeJS.WritableStream} T
   * @param {T} dest
   * @param {{ end?: boolean }} [options]
   * @returns {T}
   */
  pipe(dest, options) {
    const errorListeners = (d) => d.listeners?.('error') ?? []
    const before = new Set(errorListeners(dest))
    const pipe = Stream.prototype.pipe.call(this, dest, options)
    const destination = {
      dest,
      pipeListeners: new Set(
        errorListeners(dest).filter((l) => !before.has(l)),
      ),
    }
    // A consumer may pipe from an async callback, after the abort. Decided a
    // tick later: an 'error' listener is often added just after pipe()
    if (this.#abortError) {
      process.nextTick(() => this.#fail(destination))
      return pipe
    }
    if (options?.end !== false) this.#destinations.push(destination)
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
    if (this.#abortError) return
    this.#paused = true
    if (!this.connection) return
    // consumers pause a stream that has ended, and may never resume it
    if (!this.#ended) this.#pausedStreams.add(this)
    this.connection.pause()
  }

  #resumeConnection() {
    this.#pausedStreams.delete(this)
    if (!this.#pausedStreams.size) this.connection?.resume()
  }

  resume() {
    if (this.#abortError) return
    this.#resumeConnection()
    this.#paused = false
    while (!this.#paused && this.#buffer.length > 0) {
      this.#emitData(this.#shift())
    }
    if (!this.#paused && this.#endPending) this.#end()
  }

  #abort(err) {
    this.#abortError = err
    this.#buffer = []
    this.#bufferBytes = 0
    try {
      this.#resumeConnection()
    } catch {
      // best-effort: we're already in failure mode
    }
    // emit_data runs inside Body.parse_more; an unhandled 'error' would throw
    // out of the SMTP data handler and take the process down
    try {
      this.emit('error', err)
    } catch (thrown) {
      this.#logger.logerror(`attachment stream aborted: ${thrown.message}`)
    }
    // No 'end': a scanner would take the truncated data for the whole
    // attachment
    for (const destination of this.#destinations) this.#fail(destination)
  }

  // With the error, so a consumer that only checks for one on 'close' (as an
  // fs.WriteStream reports it) sees the failure. Without one when only
  // pipe()'s own listener would hear it: it rethrows when it's the last, and
  // that would crash the process; closed unfinished, the destination still
  // fails its pipeline() or finished()
  #fail({ dest, pipeListeners }) {
    const listeners = dest.listeners?.('error') ?? []
    if (listeners.some((l) => !pipeListeners.has(l))) {
      dest.destroy?.(this.#abortError)
    } else {
      dest.destroy?.()
    }
  }

  /** true once the stream has dropped data; it will not emit 'end' */
  get aborted() {
    return this.#abortError !== null
  }

  destroy() {}
}

export default AttachmentStream
