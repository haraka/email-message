const MAX_CHUNKS = 1024

/**
 * Bytes that arrive in small pieces. A Buffer costs around 100 bytes besides
 * its content, so keeping one for each short line would cost far more than the
 * message itself.
 */
export class ByteList {
  /** @type {Buffer[]} */
  #blocks = []
  /** @type {Buffer[]} */
  #chunks = []
  length = 0

  /** @param {Buffer} chunk */
  push(chunk) {
    if (!chunk.length) return
    this.length += chunk.length
    this.#chunks.push(chunk)
    if (this.#chunks.length < MAX_CHUNKS) return
    this.#blocks.push(Buffer.concat(this.#chunks))
    this.#chunks = []
  }

  /** @returns {Buffer} all of the bytes; the list is empty afterwards */
  take() {
    const bytes = Buffer.concat([...this.#blocks, ...this.#chunks])
    this.#blocks = []
    this.#chunks = []
    this.length = 0
    return bytes
  }
}
