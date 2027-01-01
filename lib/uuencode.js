import { ByteList } from './byte-list.js'
import { cleanFilename } from './mime-fields.js'

const LF = 10
const BEGIN = Buffer.from('begin')
const BEGIN_LINE = /^begin[ \t]+[0-7]{3,4}[ \t]+(\S.*)/s
const END_LINE = /^end\s*$/

function startsWith(data, start, word) {
  return data.subarray(start, start + word.length).equals(word)
}

/** @returns {string | undefined} the filename, if this is a `begin` line */
function beginName(data, start, end) {
  if (!startsWith(data, start, BEGIN)) return
  const match = BEGIN_LINE.exec(data.toString('utf8', start, end))
  return match ? cleanFilename(match[1]).trimEnd() : undefined
}

function isEnd(data, start, end) {
  // 'e' cannot start a line of data
  return (
    data[start] === 101 && END_LINE.test(data.toString('latin1', start, end))
  )
}

function trimmedEnd(data, start, end) {
  while (end > start && (data[end - 1] === 13 || data[end - 1] === LF)) end--
  return end
}

/**
 * How many zeros a message's lines may leave out: a two-byte line can stand
 * for 63 of them, which would exhaust memory
 */
export class ZeroBudget {
  #left = 16 * 1024 * 1024
  exceeded = false

  /** @returns {boolean} whether count more may be left out */
  take(count) {
    if (count > this.#left) this.exceeded = true
    else this.#left -= count
    return !this.exceeded
  }
}

/** @returns {Buffer | null} null if this is not a line of uuencoded data */
function decodeLine(data, start, end, zeros) {
  if (data[start] < 0x20 || data[start] > 0x60) return null
  let length = (data[start] - 32) & 63
  // other decoders ignore what follows
  end = Math.min(end, start + 1 + Math.ceil(length / 3) * 4)
  for (let i = start + 1; i < end; i++) {
    if (data[i] < 0x20 || data[i] > 0x60) return null
  }
  // the spaces that end a line, which are zeros, may have been removed
  const present = Math.ceil(((end - start - 1) * 3) / 4)
  if (present < length && !zeros.take(length - present)) length = present
  const out = Buffer.allocUnsafe(length)
  const sextet = (i) => (i < end ? (data[i] - 32) & 63 : 0)
  for (let i = start + 1, o = 0; o < out.length; i += 4) {
    const bits =
      (sextet(i) << 18) |
      (sextet(i + 1) << 12) |
      (sextet(i + 2) << 6) |
      sextet(i + 3)
    out[o++] = bits >> 16
    if (o < out.length) out[o++] = bits >> 8
    if (o < out.length) out[o++] = bits
  }
  return out
}

function lineEnd(data, start) {
  const lf = data.indexOf(LF, start)
  return lf === -1 ? data.length : lf + 1
}

/**
 * The files in a text, as mail from before MIME has them
 * @param {Buffer} text
 * @param {ZeroBudget} zeros
 * @returns {Generator<{ name: string, content: Buffer }>}
 */
export function* uuencodedFiles(text, zeros) {
  let start = 0
  while ((start = text.indexOf(BEGIN, start)) !== -1) {
    const isLineStart = start === 0 || text[start - 1] === LF
    let next = isLineStart ? lineEnd(text, start) : start
    const name = isLineStart ? beginName(text, start, next) : undefined
    if (name === undefined) {
      start += BEGIN.length
      continue
    }
    const content = new ByteList()
    let isFile = false
    for (start = next; start < text.length; start = next) {
      next = lineEnd(text, start)
      const end = trimmedEnd(text, start, next)
      if (end === start) continue
      if (isEnd(text, start, end)) break
      if (beginName(text, start, end) !== undefined) break
      const decoded = decodeLine(text, start, end, zeros)
      if (!decoded) continue
      isFile = true
      content.push(decoded)
    }
    if (isFile) yield { name, content: content.take() }
  }
}
