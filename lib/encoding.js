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
 * @param {Buffer} data
 * @param {string} encoding
 * @returns {string} data as text; undecodable input is read as UTF-8
 */
function try_convert(data, encoding) {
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

export { iconv, Iconv, try_convert }
