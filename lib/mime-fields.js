// One reading of a part's MIME fields (Content-Type, Content-Disposition,
// Content-Transfer-Encoding), from the raw header through one parser. Every
// decision about a part reads it from here, so no two of them can disagree
// about what the part is.

import libmime from 'libmime'

import { is_transfer_codec } from './encoding.js'

const KNOWN_CTE = /^(?:base64|quoted-printable|[78]bit)$/
const UUENCODE_CTE = /^(?:x-)?uue(?:ncode)?$/

// Read parameters from the raw header: RFC 2047 decoding first could change a
// boundary or forge `;`/`=` delimiters, and a substring match for `boundary=`
// would also hit `x-boundary=` or text inside another quoted parameter.
// Each repeated header is kept apart so a blank value on one instance cannot
// mask a usable value on another.
function parsePerInstance(header, name) {
  return header.get_all(name).map((raw) =>
    libmime.parseHeaderValue(raw.replace(/\r?\n/g, ''), {
      stripComments: true,
    }),
  )
}

export function multipartBoundary(header) {
  for (const { params } of parsePerInstance(header, 'content-type')) {
    // RFC 2046 §5.1.1 bchars allow a leading space; only the last char cannot be one
    const boundary = params.boundary?.trimEnd()
    if (boundary) return boundary
  }
  return ''
}

// Line breaks could split a logged or displayed name; bidi controls can
// disguise its extension (`invoice\u202Efdp.exe` renders as `invoiceexe.pdf`)
const UNSAFE_FILENAME_CHARS = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu

export const cleanFilename = (name) => name.replace(UNSAFE_FILENAME_CHARS, '')

export function attachmentFilename(header) {
  const cd = parsePerInstance(header, 'content-disposition')
  const ct = parsePerInstance(header, 'content-type')
  const candidates = [
    [cd, 'filename'],
    [cd, 'name'],
    [ct, 'name'],
    [ct, 'filename'],
  ]
  for (const [instances, key] of candidates) {
    for (const { params, decodedParams } of instances) {
      if (!params[key]) continue
      // libmime has already decoded RFC 2231 values; decoding again would
      // turn a literal `=?utf-8?Q?=2Eexe?=` into `.exe`
      const decoded = decodedParams.includes(key)
        ? params[key]
        : libmime.decodeWords(params[key])
      const name = cleanFilename(decoded)
      if (name.trim()) return name
    }
  }
  return ''
}

// RFC 2045 §5.1 tspecials; a token is 1*<US-ASCII CHAR except SPACE, CTLs, tspecials>
const TSPECIALS = new Set('()<>@,;:\\"/[]?=')

function isTokenChar(c) {
  const cc = c.charCodeAt(0)
  return cc > 32 && cc < 127 && !TSPECIALS.has(c)
}

function skipWsp(s, i) {
  while (s[i] === ' ' || s[i] === '\t') i++
  return i
}

function tokenEnd(s, i) {
  while (i < s.length && isTokenChar(s[i])) i++
  return i
}

// RFC 822 quoted-string; UTF-8 qtext per RFC 6532. Returns the index after
// the closing quote, or -1.
function quotedEnd(s, i) {
  for (i++; i < s.length; i++) {
    const cc = s.charCodeAt(i)
    if (s[i] === '"') return i + 1
    if (s[i] === '\\') i++
    else if ((cc < 32 && s[i] !== '\t') || cc === 127) return -1
  }
  return -1
}

// Parameter names, lower-cased, when the value is strictly
// `type[/subtype] *(";" token "=" (token / quoted-string)) [";"]`; else null.
// Parsers disagree on everything outside that grammar: comments, escapes
// outside quoted-strings, quotes in names, unclosed quotes, valueless names.
function strictParamNames(value, isContentType) {
  const s = value.replace(/\r?\n/g, '')
  let i = skipWsp(s, 0)
  let end = tokenEnd(s, i)
  if (end === i) return null
  if (isContentType) {
    if (s[end] !== '/') return null
    i = end + 1
    end = tokenEnd(s, i)
    if (end === i) return null
  }
  const names = []
  for (i = skipWsp(s, end); i < s.length; i = skipWsp(s, i)) {
    if (s[i] !== ';') return null
    i = skipWsp(s, i + 1)
    if (i === s.length) break
    end = tokenEnd(s, i)
    if (end === i) return null
    names.push(s.slice(i, end).toLowerCase())
    i = skipWsp(s, end)
    if (s[i] !== '=') return null
    i = skipWsp(s, i + 1)
    end = s[i] === '"' ? quotedEnd(s, i) : tokenEnd(s, i)
    if (end <= i) return null
    i = end
  }
  return names
}

// RFC 6266 §4.3: a plain filename may accompany its extended form as a fallback
const FALLBACK_PAIRS = new Set(['filename', 'name'])

// RFC 2231: one plain value, and either one extended `name*` or sections
// numbered 0..n-1 without leading zeros. Parsers pick different winners
// among anything else.
function hasRepeatedParams(names) {
  const forms = new Map()
  for (const name of names) {
    const m = /^([^*]+)(?:\*(0|[1-9]\d*))?(\*)?$/.exec(name)
    if (!m) return true
    const [, base, section, extended] = m
    const f = forms.get(base) ?? { plain: 0, single: 0, sections: new Set() }
    forms.set(base, f)
    if (section !== undefined) {
      if (f.sections.has(section)) return true
      f.sections.add(section)
    } else if (extended) f.single++
    else f.plain++
  }
  for (const [base, f] of forms) {
    const n = f.sections.size
    if (f.plain > 1 || f.single > 1 || (f.single && n)) return true
    for (let k = 0; k < n; k++) if (!f.sections.has(String(k))) return true
    if (f.plain && (f.single || n) && !FALLBACK_PAIRS.has(base)) return true
  }
  return false
}

function hasAmbiguousParams(value, isContentType) {
  const names = strictParamNames(value, isContentType)
  return names === null || hasRepeatedParams(names)
}

const CHARSET_NAME = /^[A-Za-z0-9][\w.:+-]*$/

/**
 * The charset parameter of the first Content-Type that has one, read with a
 * quote-aware parser: a substring match for `charset=` would also hit
 * `x-charset=` or text inside another quoted parameter.
 * @param {Header} header
 * @returns {string} '' if none
 */
export function contentTypeCharset(header) {
  for (const { params } of parsePerInstance(header, 'content-type')) {
    // mailers that QP-encode the header leave `charset=3D"utf-8"`
    const charset = params.charset?.replace(/^3D/, '').trim()
    // an RFC 2231 value can percent-encode anything, CR/LF included, and the
    // charset reaches logs and iconv
    if (charset && CHARSET_NAME.test(charset) && !is_transfer_codec(charset)) {
      return charset
    }
  }
  return ''
}

function firstValue(header, name) {
  const [first] = parsePerInstance(header, name)
  return first?.value.trim().toLowerCase() ?? ''
}

/**
 * The media type of the first Content-Type, lower-cased. RFC 2045 §5.2: an
 * absent one is text/plain. One that is present but not `type/subtype` is
 * treated as an attachment, so a sloppy or hostile type still reaches
 * attachment scanners. If it is empty or starts with `text`, clients show it,
 * so it must reach text scanners, too. Read raw: an encoded-word, which
 * RFC 2047 §5 does not allow here, is not a type.
 * @returns {[string, string, 'absent' | 'invalid' | 'valid']} type, subtype, and what the header was
 */
function mediaType(header, inDigest) {
  if (!header.get_all('content-type').length) {
    // RFC 2046 §5.1.5
    return inDigest
      ? ['message', 'rfc822', 'absent']
      : ['text', 'plain', 'absent']
  }
  const value = firstValue(header, 'content-type')
  const [type, subtype, extra] = value.split('/')
  const token = (s) => s && [...s].every(isTokenChar)
  if (extra !== undefined || !token(type) || !token(subtype)) {
    return /^(?:text(?![\w.+-])|$)/.test(value)
      ? ['text', 'plain', 'invalid']
      : ['application', 'octet-stream', 'invalid']
  }
  return [type, subtype, 'valid']
}

// The first recognised instance: a blank or bogus first one must not leave a
// base64 body undecoded for scanners
function transferEncoding(header) {
  const encodings = parsePerInstance(header, 'content-transfer-encoding').map(
    ({ value }) => value.trim().toLowerCase(),
  )
  // not every client knows uuencode
  return (
    encodings.find((enc) => KNOWN_CTE.test(enc)) ??
    (encodings.some((enc) => UUENCODE_CTE.test(enc)) ? 'uuencode' : '')
  )
}

function defects(header) {
  const found = []
  // Parsers disagree on which of several instances wins
  for (const name of [
    'content-type',
    'content-disposition',
    'content-transfer-encoding',
  ]) {
    if (header.get_all(name).length > 1) found.push(`repeated(${name})`)
  }
  for (const name of ['content-type', 'content-disposition']) {
    const values = header.get_all(name)
    const isContentType = name === 'content-type'
    if (values.some((v) => hasAmbiguousParams(v, isContentType))) {
      found.push(`ambiguous_params(${name})`)
    }
  }
  return found
}

/**
 * @typedef {object} MimeFields
 * @property {string} type lower-cased; text when absent, application when invalid, unless it is empty or starts with text
 * @property {string} subtype lower-cased; plain when absent, octet-stream or plain when invalid
 * @property {boolean} hasInvalidType whether there is a Content-Type that is not `type/subtype`
 * @property {string} disposition the first Content-Disposition's type, lower-cased; '' if none
 * @property {string} encoding base64, quoted-printable, uuencode, 7bit or 8bit; '' if none is recognised
 * @property {string} charset '' if none
 * @property {string} boundary for a multipart; '' if none
 * @property {string} filename '' if none
 * @property {string} contentType for filters and listeners: the first Content-Type as received,
 *   the type and subtype this part is handled as when that is absent, or
 *   application/octet-stream when it is invalid
 * @property {string} contentDisposition the first Content-Disposition as received
 * @property {string[]} defects
 */

/**
 * @param {import('./header.js').default} header
 * @param {boolean} [inDigest] whether this is a part of a multipart/digest
 * @returns {MimeFields}
 */
export function mimeFields(header, inDigest = false) {
  const [type, subtype, source] = mediaType(header, inDigest)
  const asReceived = (name) =>
    (header.get_all(name)[0] ?? '').replace(/\r?\n/g, '').trim()
  const contentTypes = {
    absent: `${type}/${subtype}`,
    invalid: 'application/octet-stream',
    valid: asReceived('content-type'),
  }
  return {
    type,
    subtype,
    hasInvalidType: source === 'invalid',
    disposition: firstValue(header, 'content-disposition'),
    encoding: transferEncoding(header),
    charset: contentTypeCharset(header),
    boundary: type === 'multipart' ? multipartBoundary(header) : '',
    filename: attachmentFilename(header),
    contentType: contentTypes[source],
    contentDisposition: asReceived('content-disposition'),
    defects: defects(header),
  }
}
