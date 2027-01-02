import { isUtf8 } from 'node:buffer'

import { parseHeader } from '@haraka/email-address'
import libmime from 'libmime'
import libqp from 'libqp'

import console_logger from './logger.js'
import { has_wide_units, try_convert } from './encoding.js'
import { decode as decode2047 } from './rfc2047.js'
import { contentTypeCharset } from './mime-fields.js'

const UNSAFE_HEADER_NAMES = new Set([
  '.',
  '..',
  '__proto__',
  'constructor',
  'prototype',
])

// one header, with its folds, per entry
function splitHeaders(line) {
  let s = String(line)
  if (s.includes('\r')) s = s.replace(/\r(?!\n)/g, '\r\n ')
  if (!s.includes('\n')) return s ? [s] : []
  // Not at a fold: a string for each of many bare CRs would exhaust memory
  return s.split(/(?<=\n)(?![ \t]|$)/)
}

function normalizedHeaderName(entry) {
  const [first] = String(entry).split('\n', 1)
  const [name] = first.replace(/\r$/, '').split(':', 1)
  return name.trim().toLowerCase()
}

// A header value must not smuggle a new physical line (e.g. a bare "." SMTP
// end-of-DATA terminator). Turn any line break that is not already a fold into
// a fold so it can only ever continue the current header
function foldContinuations(value) {
  if (!value.includes('\n') && !value.includes('\r')) return value
  return (
    value
      .replace(/\r\n(?![ \t])|\r(?![\n \t])|\n(?![ \t])/g, '\r\n ')
      // a whitespace-only line reads as the end of the headers to some parsers
      .replace(/(?:\r\n|\r(?!\n)|\n)[ \t]*(?=\r|\n|$)/g, '')
  )
}

// RFC 5322 §3.6.8 ftext: printable US-ASCII except ":". Anything else, such
// as leading whitespace, would make the line continue or rename another header
const FIELD_NAME = /^[\x21-\x39\x3b-\x7e]+$/

// RFC 2047 §2
const MAX_ENCODED_WORD = 75

const ADDRESS_HEADERS = new Set([
  'from',
  'sender',
  'reply-to',
  'to',
  'cc',
  'bcc',
  'resent-from',
  'resent-sender',
  'resent-to',
  'resent-cc',
  'resent-bcc',
])

const NON_ASCII = /[^\x00-\x7f]/

const encodeWords = (text) => libmime.encodeWords(text, 'Q', MAX_ENCODED_WORD)

// an <address> that ends an entry of an address list, with its separator
const LISTED_ADDRESS = /(<[^<>\s]*>[ \t\r\n]*(?:,[ \t\r\n]*|$))/

const encodeWord = (text, logger) => {
  if (!NON_ASCII.test(text) && !text.includes('=?')) return text
  const decoded = _decode_words(text, logger, true) // or its words are encoded twice
  return libmime.encodeWord(decoded, 'Q', MAX_ENCODED_WORD)
}

function formatEncoded(addr, separator, logger) {
  if (addr.phrase) addr.phrase = encodeWord(addr.phrase, logger)
  if (addr.comment) addr.comment = encodeWord(addr.comment, logger)
  if (!addr.addresses) return addr.format()
  const members = addr.addresses.map((a) => formatEncoded(a, separator, logger))
  addr.addresses = []
  return `${addr.format().slice(0, -1)} ${members.join(separator)};`
}

function sameAddresses(list, value) {
  const addresses = (entries) =>
    JSON.stringify(
      entries.flatMap((a) => a.addresses ?? a).map((a) => a.address),
    )
  try {
    return addresses(parseHeader(value)) === addresses(list)
  } catch {
    return false
  }
}

// libmime encodes from the first non-ASCII word to the last as one, with any
// addresses between them, which are then lost
function encodeAddressNames(value, logger) {
  let list
  try {
    list = parseHeader(value)
  } catch {
    // may lose an address, but a guess at where one is could invent a sender
    return encodeWords(value)
  }
  // Formatting the list would change its names and folds, so only when a
  // name or comment has what looks like an address, or is next to a bare one
  const encoded = value
    .split(LISTED_ADDRESS)
    .map((piece, i) => (i % 2 ? piece : encodeWords(piece)))
    .join('')
  if (sameAddresses(list, encoded)) return encoded
  const separator = value.includes('\n') ? ',\r\n ' : ', '
  return list
    .map((addr) => formatEncoded(addr, separator, logger))
    .join(separator)
}

/**
 * @returns {[string, string] | undefined} the name and value to add, or
 *   undefined for a name that cannot be added
 */
function prepareAdd(key, value, logger) {
  const name =
    String(key ?? '')
      .replace(/[\r\n]+/g, '')
      .trim() || 'X-Haraka-Blank'
  if (!FIELD_NAME.test(name) || UNSAFE_HEADER_NAMES.has(name.toLowerCase())) {
    logger.lognotice(`Refusing to add header name: ${JSON.stringify(key)}`)
    return
  }
  value = trimNewlines(value == null ? '' : String(value))
  if (NON_ASCII.test(value)) {
    const encoded = ADDRESS_HEADERS.has(name.toLowerCase())
      ? encodeAddressNames(value, logger)
      : encodeWords(value)
    value = encoded.replaceAll('?= =?', '?=\r\n =?')
  }
  return [name, foldContinuations(value)]
}

/* eslint no-control-regex: 0 */

function _wordBytes({ encoding, text }) {
  if (encoding.toUpperCase() !== 'Q') return Buffer.from(text, 'base64')
  // libqp drops white space from the end
  return libqp.decode(text.replace(/[_ ]/g, '=20').replace(/\t/g, '=09'))
}

function _convert(data, charset, logger) {
  return /UTF-?8/i.test(charset)
    ? data.toString()
    : try_convert(data, charset, logger)
}

// Characters that RFC 2047 does not allow in a word, but which some mailers
// put there. They are text already, in whatever charset the word claims
function _decode_raw_words(charset, words, logger) {
  let decoded = ''
  let pending = []
  const flush = (label = charset) => {
    if (pending.length)
      decoded += _convert(Buffer.concat(pending), label, logger)
    pending = []
  }
  for (const word of words) {
    if (word.encoding.toUpperCase() !== 'Q' || !NON_ASCII.test(word.text)) {
      pending.push(_wordBytes(word))
      continue
    }
    // a word with raw text in it is not UTF-16
    const label = has_wide_units(charset) ? 'utf-8' : charset
    if (label !== charset) flush()
    word.text.split(/([^\x00-\x7f]+)/).forEach((text, i) => {
      if (i % 2) {
        flush(label)
        decoded += text
      } else if (text) pending.push(_wordBytes({ ...word, text }))
    })
    if (label !== charset) flush(label)
  }
  flush()
  return decoded
}

// Decode adjacent same-charset words' bytes together: a multi-byte character
// can be split across two of them
function _decode_run(charset, words, isText, logger) {
  const raw = words.map(({ text }) => text).join('')
  let decoded
  if (NON_ASCII.test(raw) && (isText || /[^\x00-\xff]/.test(raw))) {
    decoded = _decode_raw_words(charset, words, logger)
  } else {
    // any raw characters are the bytes of a header read as latin1
    const data = Buffer.concat(words.map(_wordBytes))
    const isMisread =
      NON_ASCII.test(raw) && /UTF-?8/i.test(charset) && !isUtf8(data)
    decoded = isMisread
      ? _decode_raw_words(charset, words, logger)
      : _convert(data, charset, logger)
  }
  // RFC 2047 forbids CR and LF in an encoded word. Decode after unfold
  return decoded.replace(/[\r\n]/g, '')
}

// Header lines arrive decoded as UTF-8 (Haraka's default, and Body) or as
// latin1 (Haraka after HELO). A character above U+00FF means UTF-8 decoding
// already happened. Otherwise they may be raw bytes: UTF-8 if they form valid
// UTF-8, else text in the Content-Type charset.
function decodeRawText(val, getCharset, logger) {
  if (/[^\x00-\xff]/.test(val)) return val
  const bytes = Buffer.from(val, 'latin1')
  if (isUtf8(bytes)) return bytes.toString()
  const charset = getCharset()
  // a header line cannot be UTF-16
  if (!charset || /UTF-?8/i.test(charset) || has_wide_units(charset)) return val
  return try_convert(bytes, charset, logger)
}

/**
 * @param {string} str
 * @param {import('./logger.js').Logger} logger
 * @param {boolean} [isText] whether raw non-ASCII characters are known to be
 *   text, and not the bytes of a header read as latin1
 */
function _decode_words(str, logger, isText = false) {
  if (!/=\?/.test(str)) return str
  return decode2047(str, (charset, words) =>
    _decode_run(charset, words, isText, logger),
  )
}

function _decode_address_words(addr, logger) {
  if (addr.phrase) addr.phrase = _decode_words(addr.phrase, logger)
  if (addr.comment) addr.comment = _decode_words(addr.comment, logger)
  if (Array.isArray(addr.addresses)) {
    for (const a of addr.addresses) _decode_address_words(a, logger)
  }
  return addr
}

// RFC 2231 extends MIME parameters; in any other header `name*=` is just text
const PARAMETER_HEADERS = new Set(['content-type', 'content-disposition'])

// RFC 2045 §5.1 token, and type "/" subtype
const MIME_TOKEN = /^[\w!#$%&'*+.^`{|}~-]+$/
const MIME_VALUE = /^[\w!#$%&'*+.^`{|}~-]+(?:\/[\w!#$%&'*+.^`{|}~-]+)?$/

// Strip CR/LF and escape, so a decoded value cannot fold a new header line or
// close its quotes to forge another parameter
function quotedString(value) {
  return `"${value.replace(/[\r\n]/g, '').replace(/[\\"]/g, '\\$&')}"`
}

/**
 * @param {string} val an unfolded MIME parameter header value
 * @param {import('./logger.js').Logger} logger
 * @returns {string | undefined} val rebuilt with each parameter decoded in
 *   place, or undefined when it has no RFC 2231 parameter
 */
function _decode_rfc2231(val, logger) {
  if (!val.includes('*')) return
  const { value, params, decodedParams } = libmime.parseHeaderValue(val, {
    stripComments: true,
  })
  if (!decodedParams.length) return
  // libmime unquotes the leading value and accepts any name; written back
  // unquoted, a `;` or `"` in either would forge parameters
  if (!MIME_VALUE.test(value)) return
  if (!Object.keys(params).every((key) => MIME_TOKEN.test(key))) return
  const alreadyDecoded = new Set(decodedParams)
  let rebuilt = value
  for (const [key, raw] of Object.entries(params)) {
    // libmime has already decoded RFC 2231 values; decoding again would turn a
    // literal `=?utf-8?Q?=2Eexe?=` into `.exe`
    const decoded = alreadyDecoded.has(key) ? raw : _decode_words(raw, logger)
    rebuilt += `; ${key}=${quotedString(decoded)}`
  }
  return rebuilt
}

/** An RFC 2822 email header parser */
class Header {
  // Decoded on first read and dropped on any change: decoding raw 8-bit text
  // depends on Content-Type, which can arrive or change after the header
  /** @type {Map<string, string[]>} */
  #decoded = new Map()
  /** @type {string | undefined} */
  #charset
  #logger

  /**
   * @param {object} [options]
   * @param {import('./logger.js').Logger} [options.logger] default: the console
   */
  constructor(options) {
    this.#logger = options?.logger ?? console_logger
    /** @type {Record<string, string[]>} values by lower-cased name, as received */
    this.headers = Object.create(null)
    /** @type {string[]} raw header lines, in order */
    this.header_list = []
    // an own, enumerable property, as it was when decoded eagerly
    Object.defineProperty(this, 'headers_decoded', {
      enumerable: true,
      get: () => {
        const all = Object.create(null)
        for (const key of Object.keys(this.headers)) {
          all[key] = this.#decodedValues(key)
        }
        return all
      },
      set: (values) => {
        this.#decoded = new Map(Object.entries(values ?? {}))
      },
    })
  }

  #changed() {
    this.#decoded.clear()
    this.#charset = undefined
  }

  #decodedValues(key) {
    let values = this.#decoded.get(key)
    if (!values) {
      values = (this.headers[key] ?? []).map((v) => this.decode_header(v, key))
      this.#decoded.set(key, values)
    }
    return values
  }

  /** @param {Iterable<string | Buffer>} lines raw header lines, folded or not */
  parse(lines) {
    const start = this.header_list.length
    for (const rawLine of lines) {
      for (const line of splitHeaders(rawLine)) {
        if (!/^[ \t]/.test(line)) {
          this.header_list.push(line)
        } else if (this.header_list.length > start) {
          this.header_list[this.header_list.length - 1] += line
        } else {
          // Nothing in this call for it to continue. Kept, it would fold into
          // whatever header precedes it, such as one add() inserts later
          ;(this.invalid_headers ??= []).push(line)
          this.#logger.lognotice(
            `Dropping orphan continuation: ${JSON.stringify(line)}`,
          )
        }
      }
    }

    let write = start
    for (let read = start; read < this.header_list.length; read++) {
      const header = this.header_list[read]
      const match = header.match(/^([^\s:]*)[ \t]*:\s*([\s\S]*)$/)
      const name = match ? match[1].toLowerCase() : normalizedHeaderName(header)
      if (UNSAFE_HEADER_NAMES.has(name)) {
        ;(this.invalid_headers ??= []).push(header)
        this.#logger.lognotice(
          `Dropping unsafe header: ${JSON.stringify(header.split(/\r?\n/, 1)[0])}`,
        )
        continue
      }
      if (match) {
        this._add_header(name, match[2], 'push')
      } else {
        this.#logger.lognotice(
          `Header did not look right: ${JSON.stringify(header)}`,
        )
      }
      this.header_list[write++] = header
    }
    this.header_list.length = write
  }

  /**
   * @param {string} val
   * @param {string} [key] lower-cased header name; RFC 2231 parameters are
   *   decoded only in Content-Type and Content-Disposition
   * @returns {string} val with RFC 2231 parameters and RFC 2047 encoded-words decoded
   */
  decode_header(val, key = '') {
    val = val.replace(/\r?\n/g, '')

    let isText = false
    if (NON_ASCII.test(val)) {
      const text = decodeRawText(
        val,
        () => (this.#charset ??= contentTypeCharset(this)),
        this.#logger,
      )
      isText = text !== val
      val = text
    }

    if (PARAMETER_HEADERS.has(key)) {
      const rebuilt = _decode_rfc2231(val, this.#logger)
      if (rebuilt !== undefined) return rebuilt
    }

    return _decode_words(val, this.#logger, isText)
  }

  /**
   * @param {string} key
   * @returns {string} every value of key, joined by newlines; '' if absent
   */
  get(key) {
    return (this.headers[key.toLowerCase()] ?? []).join('\n')
  }

  /**
   * @param {string} key
   * @returns {readonly string[]}
   */
  get_all(key) {
    return Object.freeze([...(this.headers[key.toLowerCase()] ?? [])])
  }

  /**
   * @param {string} key
   * @returns {string} as get(), with encoded-words decoded
   */
  get_decoded(key) {
    return this.#decodedValues(key.toLowerCase()).join('\n')
  }

  // Convenience accessor for address-valued headers (From, To, Cc, Reply-To,
  // etc.). Returns the parsed `(Address | Group)[]` from @haraka/email-address;
  // empty array if the header is missing. Throws on malformed input — call
  // with try/catch when you can't trust the source.
  //
  // Parses the raw header, then decodes encoded-words in the phrases. RFC 2047
  // exists so a display-name can carry specials (`,`, `<`) without breaking the
  // structured grammar; decoding first re-introduces them unquoted, and a phrase
  // like `Mozipremierek, filmes hírek` then fails to parse as an address list.
  /**
   * @param {string} key
   * @returns {ReturnType<typeof parseHeader>}
   */
  get_addresses(key) {
    const val = this.get(key)
    if (!val) return []
    return parseHeader(val).map((addr) =>
      _decode_address_words(addr, this.#logger),
    )
  }

  /** @param {string} key */
  remove(key) {
    key = key.toLowerCase()
    delete this.headers[key]
    this.#changed()

    // Compact in place: Haraka's message stream holds a reference to header_list
    let write = 0
    for (const header of this.header_list) {
      if (normalizedHeaderName(header) !== key) {
        this.header_list[write++] = header
      }
    }
    this.header_list.length = write
  }

  /**
   * Prepend a header.
   * @param {string} key
   * @param {string} value
   */
  add(key, value) {
    const header = prepareAdd(key, value, this.#logger)
    if (!header) return
    const [name, folded] = header
    this._add_header(name.toLowerCase(), folded, 'unshift')
    this.header_list.unshift(`${name}: ${folded}\n`)
  }

  /**
   * Append a header.
   * @param {string} key
   * @param {string} value
   */
  add_end(key, value) {
    const header = prepareAdd(key, value, this.#logger)
    if (!header) return
    const [name, folded] = header
    this._add_header(name.toLowerCase(), folded, 'push')
    this.header_list.push(`${name}: ${folded}\n`)
  }

  _add_header(key, value, method) {
    if (UNSAFE_HEADER_NAMES.has(key)) return
    this.headers[key] ??= []
    this.headers[key][method](value)
    this.#changed()
  }

  /** @returns {readonly string[]} */
  lines() {
    return Object.freeze([...this.header_list])
  }

  toString() {
    return this.header_list
      .map((h) => (h.endsWith('\n') ? h : `${h}\n`))
      .join('')
  }
}

function trimNewlines(value) {
  // 4B ops/sec vs regex at 1.4M ops/sec
  while (value.length > 0) {
    if (value.endsWith('\n')) {
      if (value.endsWith('\r\n')) {
        value = value.slice(0, -2)
      } else {
        value = value.slice(0, -1)
      }
    } else {
      break // Stop at a stray \r or any other character
    }
  }
  return value
}

export { contentTypeCharset }

export default Header
