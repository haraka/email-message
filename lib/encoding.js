import { isUtf8 } from 'node:buffer'
import { createRequire } from 'node:module'

import iconv from 'iconv-lite'

import logger from './logger.js'

const require = createRequire(import.meta.url)

// Optional native iconv for encodings iconv-lite doesn't cover
/** @type {any} */
let Iconv
try {
  Iconv = require('iconv').Iconv
} catch {
  logger.lognotice(
    'Using iconv-lite only. To support rare encodings: npm install iconv',
  )
}

/**
 * iconv-lite takes these for charsets, though they are not: decoding text with
 * one returns its bytes as code, in which no scanner finds anything
 * @param {string} name
 * @returns {boolean}
 */
function is_transfer_codec(name) {
  // iconv-lite ignores the same characters
  const codec = name.toLowerCase().replace(/:\d{4}$|[^0-9a-z]/g, '')
  return codec === 'hex' || codec === 'base64'
}

/**
 * @param {string} name
 * @returns {boolean} whether it is UTF-16 or UTF-32, in which ASCII has NULs
 */
function has_wide_units(name) {
  if (is_transfer_codec(name) || !iconv.encodingExists(name)) return false
  return iconv.encode('<', name).includes(0)
}

/**
 * @param {Buffer} data
 * @param {string} encoding
 * @returns {string} data as text, in which its ASCII is always readable
 */
function decode_filename(data, encoding) {
  if (isUtf8(data) || is_transfer_codec(encoding)) return data.toString()
  // in any other charset, an extension that some client sees would be lost
  const keepsAscii =
    iconv.encodingExists(encoding) &&
    iconv.encode('.exe', encoding).equals(Buffer.from('.exe'))
  return keepsAscii ? iconv.decode(data, encoding) : data.toString()
}

const has_byte_order_mark = (data) =>
  data.length > 1 && [0xfeff, 0xfffe].includes(data.readUInt16BE(0))

/**
 * Read by its label, such text is garbage in which no scanner finds anything
 * @param {Buffer} data
 * @param {string} encoding
 * @returns {boolean} whether data, labelled UTF-16 or UTF-32, is 8-bit text
 */
function is_mislabelled_8bit(data, encoding) {
  // so little may be Chinese: many of its characters are two ASCII bytes
  if (data.length < 8 || !has_wide_units(encoding)) return false
  // UTF-16 has NULs in its spaces, line breaks and markup
  if (has_byte_order_mark(data) || data.includes(0)) return false
  if (isUtf8(data)) return true
  // one invalid byte must not hide the rest
  let ascii = 0
  for (const byte of data) if (byte < 128) ascii++
  return ascii > data.length * 0.9
}

// iconv-lite 1.x reads every `utf-16` as little-endian, whatever its byte order
// mark says. Without a mark that is how browsers read it, too. A guess from the
// content would let a sender choose what scanners see
function is_big_endian_utf16(data, encoding) {
  return (
    /^utf-?16$/i.test(encoding) && has_byte_order_mark(data) && data[0] === 0xfe
  )
}

/**
 * @param {Buffer} data
 * @param {string} encoding
 * @returns {string}
 * @throws {Error} for an encoding that iconv-lite does not know
 */
function decode_text(data, encoding) {
  return iconv.decode(
    data,
    is_big_endian_utf16(data, encoding) ? 'utf-16be' : encoding,
  )
}

/**
 * @param {Buffer} data
 * @param {string} encoding
 * @returns {string} data as text; undecodable input is read as UTF-8
 */
function try_convert(data, encoding) {
  if (is_transfer_codec(encoding) || is_mislabelled_8bit(data, encoding)) {
    return data.toString()
  }
  try {
    return decode_text(data, encoding)
  } catch {
    if (Iconv) {
      try {
        const converter = new Iconv(encoding, 'UTF-8//TRANSLIT//IGNORE')
        return converter.convert(data).toString()
      } catch (iconvErr) {
        logger.logwarn(
          `iconv conversion from ${encoding} to UTF-8 failed: ${iconvErr.message}`,
        )
      }
    } else {
      logger.logwarn(
        `iconv-lite doesn't support encoding '${encoding}'. Install iconv for rare encoding support: npm install iconv`,
      )
    }
    return data.toString()
  }
}

export {
  iconv,
  Iconv,
  decode_filename,
  decode_text,
  has_byte_order_mark,
  has_wide_units,
  is_mislabelled_8bit,
  is_transfer_codec,
  try_convert,
}
