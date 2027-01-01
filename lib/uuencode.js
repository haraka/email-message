import { ByteList } from './byte-list.js'

const LF = 10
const BEGIN = Buffer.from('begin')
const BEGIN_LINE = /^begin[ \t]+[0-7]{3,4}[ \t]+([^ \t\r\n].*)/s
const END_LINE = /^end\s*$/

function startsWith(data, start, word) {
  return data.subarray(start, start + word.length).equals(word)
}

/** @returns {Buffer | undefined} the filename, if this is a `begin` line */
function beginName(data, start, end) {
  if (!startsWith(data, start, BEGIN)) return
  const match = BEGIN_LINE.exec(data.toString('latin1', start, end))
  return match ? Buffer.from(match[1], 'latin1') : undefined
}

function isEnd(data, start, end) {
  // 'e' cannot start a line of data
  return (
    data[start] === 101 && END_LINE.test(data.toString('latin1', start, end))
  )
}

const isBreak = (byte) => byte === 13 || byte === LF

function trimmedEnd(data, start, end) {
  while (end > start && isBreak(data[end - 1])) end--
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

// some encoders end a line with a checksum
const MAX_SUFFIX = 2
const MAX_NAME = 255

function hasText(data, start, end) {
  while (start < end && (data[start] === 32 || isBreak(data[start]))) start++
  return start < end
}

function dataEnd(data, start, end) {
  const length = (data[start] - 32) & 63
  return Math.min(end, start + 1 + Math.ceil(length / 3) * 4)
}

/** @returns {Buffer | null} null if this is not a line of uuencoded data */
function decodeLine(data, start, end, zeros) {
  if (data[start] < 0x20 || data[start] > 0x60) return null
  let length = (data[start] - 32) & 63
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
 * @param {{ hasOtherContent?: boolean }} [found] hasOtherContent is set if
 *   the text has anything besides its files, once all of them are read
 * @returns {Generator<{ name: Buffer, contents: Buffer[] }>} names in the
 *   text's charset, and each way in which decoders read the file
 */
export function* uuencodedFiles(text, zeros, found = {}) {
  let start = 0
  let filesEnd = 0
  while ((start = text.indexOf(BEGIN, start)) !== -1) {
    const isLineStart = start === 0 || text[start - 1] === LF
    let next = isLineStart ? lineEnd(text, start) : start
    const name = isLineStart ? beginName(text, start, next) : undefined
    if (name === undefined) {
      start += BEGIN.length
      continue
    }
    const beginStart = start
    const content = new ByteList()
    let isFile = false
    let firstEnd = 0
    let hasOther = name.length > MAX_NAME
    for (start = next; start < text.length; start = next) {
      next = lineEnd(text, start)
      const end = trimmedEnd(text, start, next)
      if (end === start) continue
      if (isEnd(text, start, end)) {
        start = next
        break
      }
      if (beginName(text, start, end) !== undefined) break
      const lineDataEnd = dataEnd(text, start, end)
      const decoded = decodeLine(text, start, lineDataEnd, zeros)
      if (!decoded || end - lineDataEnd > MAX_SUFFIX) {
        hasOther ||= hasText(text, decoded ? lineDataEnd : start, end)
      }
      if (!decoded) continue
      isFile = true
      // GNU uudecode stops at a line without data, others only at `end`
      if (!decoded.length) firstEnd ||= content.length
      content.push(decoded)
    }
    if (!isFile) continue
    if (hasOther || hasText(text, filesEnd, beginStart)) {
      found.hasOtherContent = true
    }
    filesEnd = start
    const whole = content.take()
    const contents = [whole]
    if (firstEnd && firstEnd < whole.length) {
      contents.unshift(Buffer.from(whole.subarray(0, firstEnd)))
    }
    yield { name, contents }
  }
  if (hasText(text, filesEnd, text.length)) found.hasOtherContent = true
}
