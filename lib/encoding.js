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
 * @param {Buffer} data
 * @param {string} encoding
 * @returns {string} data as text; undecodable input is read as UTF-8
 */
function try_convert(data, encoding) {
  if (is_transfer_codec(encoding)) return data.toString()
  try {
    return iconv.decode(data, encoding)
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

export { iconv, Iconv, is_transfer_codec, try_convert }
