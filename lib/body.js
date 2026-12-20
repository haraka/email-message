import { EventEmitter } from 'node:events'

import config from '@haraka/config'
import libmime from 'libmime'
import libqp from 'libqp'

import logger from './logger.js'
import { iconv, Iconv } from './encoding.js'
import Header, { contentTypeCharset } from './header.js'
import AttachmentStream from './attachment-stream.js'

const buf_siz = config.get('mailparser.bufsize') || 65536
const max_mime_depth = config.get('mailparser.max_mime_depth') || 100
const max_mime_parts = config.get('mailparser.max_mime_parts') || 1000

const KNOWN_CTE = /^(?:base64|quoted-printable|[78]bit)$/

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

function multipartBoundary(header) {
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

function attachmentFilename(header) {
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
      const name = decoded.replace(UNSAFE_FILENAME_CHARS, '')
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

// RFC 2046 §5.1.1:
//   delimiter        = "--" boundary [transport-padding] CRLF
//   close-delimiter  = "--" boundary "--" [transport-padding] CRLF
// `--${boundary}` must be followed only by whitespace/CRLF, or by `--`
// (close) followed by whitespace/CRLF. A line like `--abcXYZ` is *not* a
// delimiter even though it shares the prefix `--abc`.
function matchMimeBoundary(line, boundary) {
  if (!boundary) return null
  const prefix = `--${boundary}`
  if (!line.startsWith(prefix)) return null
  const tail = line.slice(prefix.length)
  if (tail.startsWith('--')) {
    return /^[ \t]*\r?\n?$/.test(tail.slice(2)) ? 'close' : null
  }
  return /^[ \t]*\r?\n?$/.test(tail) ? 'open' : null
}

// ── Banner helpers ────────────────────────────────────────────────────────────

function _get_html_insert_position(buf) {
  if (buf.length === 0) return 0

  for (let i = 0, l = buf.length; i < l; i++) {
    if (buf[i] === 60 && buf[i + 1] === 47) {
      // "</"
      if (
        (buf[i + 2] === 98 || buf[i + 2] === 66) && // b B
        (buf[i + 3] === 111 || buf[i + 3] === 79) && // o O
        (buf[i + 4] === 100 || buf[i + 4] === 68) && // d D
        (buf[i + 5] === 121 || buf[i + 5] === 89) && // y Y
        buf[i + 6] === 62
      ) {
        return i // </body>
      }
      if (
        (buf[i + 2] === 104 || buf[i + 2] === 72) && // h H
        (buf[i + 3] === 116 || buf[i + 3] === 84) && // t T
        (buf[i + 4] === 109 || buf[i + 4] === 77) && // m M
        (buf[i + 5] === 108 || buf[i + 5] === 76) && // l L
        buf[i + 6] === 62
      ) {
        return i // </html>
      }
    }
  }
  // no closing tag: append, keeping a trailing line break last
  let end = buf.length
  if (buf[end - 1] === 10) end--
  if (buf[end - 1] === 13) end--
  return end
}

function insert_banner(ct, enc, buf, cd, banners) {
  if (!banners || !/^text\//i.test(ct) || /^attachment/i.test(cd)) return

  const is_html = /text\/html/i.test(ct)
  const banner_str = banners[is_html ? 1 : 0]
  let banner_buf = null

  try {
    banner_buf = iconv.encode(banner_str, enc)
  } catch {
    if (Iconv) {
      try {
        banner_buf = new Iconv('UTF-8', `${enc}//IGNORE`).convert(banner_str)
      } catch (iconvErr) {
        logger.logerror(
          `iconv conversion of banner to ${enc} failed: ${iconvErr}`,
        )
      }
    } else {
      logger.logerror(
        `iconv-lite doesn't support encoding '${enc}' for banner conversion`,
      )
    }
  }

  if (!banner_buf) banner_buf = Buffer.from(banner_str)

  const new_buf = Buffer.alloc(
    buf.length + banner_buf.length + (is_html ? 7 : 2),
  )

  if (is_html) {
    let insert_pos = _get_html_insert_position(buf)
    buf.copy(new_buf, 0, 0, insert_pos)
    new_buf[insert_pos++] = 60 // <
    new_buf[insert_pos++] = 80 // P
    new_buf[insert_pos++] = 62 // >
    banner_buf.copy(new_buf, insert_pos)
    new_buf[banner_buf.length + insert_pos++] = 60 // <
    new_buf[banner_buf.length + insert_pos++] = 47 // /
    new_buf[banner_buf.length + insert_pos++] = 80 // P
    new_buf[banner_buf.length + insert_pos++] = 62 // >
    if (buf.length > insert_pos - 7) {
      buf.copy(new_buf, insert_pos + banner_buf.length, insert_pos - 7)
    }
  } else {
    buf.copy(new_buf)
    new_buf[buf.length] = 10 // \n
    banner_buf.copy(new_buf, buf.length + 1)
    new_buf[buf.length + banner_buf.length + 1] = 10 // \n
  }

  return new_buf
}

// ── Body ─────────────────────────────────────────────────────────────────────

/**
 * A banner-inserting filter, or any filter added with add_filter().
 * @typedef {(ct: string, enc: string, buf: Buffer, cd: string) => Buffer | void} BodyFilter
 */

/**
 * A streaming MIME body parser. Emits 'attachment_start' (content type,
 * filename, Body, AttachmentStream) for each attachment, and 'mime_defect'
 * (`repeated(<header>)`, `ambiguous_params(<header>)`, `no_boundary`, `malformed_header` or `too_many_parts`)
 * for each ambiguous part.
 */
class Body extends EventEmitter {
  // Private internal state
  #boundary = null
  #attachmentStream = null
  // allocated on use: a message can have thousands of empty parts
  #buf = null
  #bufFill = 0
  #bodyTextEncoded = Buffer.alloc(0)
  #bodyTextEncodedPos = 0
  #decodeAccumulator = ''
  #depth = 0
  #parts

  /**
   * @param {Header} [header] the part's headers; default: empty
   * @param {Record<string, any>} [options] passed to child parts
   * @param {number} [depth] MIME nesting depth of this part
   * @param {{ count: number }} [parts] parts in the message so far, shared by all of its parts
   */
  constructor(header, options, depth = 0, parts = { count: 0 }) {
    super()
    this.#parts = parts
    this.header = header ?? new Header()
    /** @type {string[]} */
    this.header_lines = []
    this.options = options ?? {}
    /** @type {BodyFilter[]} */
    this.filters = []
    this.bodytext = ''
    /** @type {string | null} */
    this.body_encoding = null
    /** @type {string | null} */
    this.ct = null
    /** @type {Body[]} */
    this.children = []
    this.state = 'start'
    this.#depth = depth
    // decode_function and decode_qp/decode_7bit are kept non-private to allow
    // the dynamic dispatch pattern `this[`decode_${enc}`]` in parse_start,
    // and reference-equality checks in parse_end.
    this.decode_qp = (line) => libqp.decode(line.toString())
    this.decode_7bit = this.decode_8bit
    this.decode_function = null
  }

  /** @param {BodyFilter} filter returns the replacement buffer, or nothing to keep it */
  add_filter(filter) {
    this.filters.push(filter)
  }

  /** @param {[string, string]} banners [text banner, html banner] */
  set_banner(banners) {
    this.add_filter((ct, enc, buf, cd) =>
      insert_banner(ct, enc, buf, cd, banners),
    )
  }

  /**
   * @param {Buffer | string} line one line of the body
   * @returns {Buffer | ''} the line to pass on; '' while filters hold the body back
   */
  parse_more(line) {
    if (!Buffer.isBuffer(line)) line = Buffer.from(line)
    return this[`parse_${this.state}`](line)
  }

  parse_child(line) {
    const line_string = line.toString()
    const boundaryKind = matchMimeBoundary(line_string, this.#boundary)

    if (boundaryKind) {
      line = this.children[this.children.length - 1].parse_end(line)

      if (boundaryKind === 'close') {
        this.state = 'end'
      } else {
        this.emit('mime_boundary', line_string)
        if (this.#tooManyParts()) return line
        const bod = new Body(
          new Header(),
          this.options,
          this.#depth + 1,
          this.#parts,
        )
        for (const ln of [
          'attachment_start',
          'attachment_data',
          'attachment_end',
          'mime_boundary',
          'mime_defect',
        ]) {
          for (const cb of this.listeners(ln)) bod.on(ln, cb)
        }
        for (const f of this.filters) bod.add_filter(f)
        this.children.push(bod)
        bod.state = 'headers'
      }
      return line
    }

    return this.children[this.children.length - 1].parse_more(line)
  }

  parse_headers(line) {
    const line_string = line.toString()

    // An empty line ends the headers. A whitespace-only line is a fold to
    // Header.parse and most clients, so ending there would hide what follows
    if (/^\r?\n?$/.test(line_string)) {
      this.#endHeaders()
      return line
    }
    // A line that is neither a header nor a fold starts the body, as clients
    // read a part without the empty separator line
    if (!/^[ \t]/.test(line_string) && !/^[^\s:]+[ \t]*:/.test(line_string)) {
      // other parsers may keep reading headers, or drop the line
      this.emit('mime_defect', 'malformed_header')
      this.#endHeaders()
      return this.parse_start(line)
    }
    this.header_lines.push(line_string)
    return line
  }

  // Each part costs memory however small its input, so cap them per message.
  // What follows the cap goes unparsed, hidden from scanners: a defect.
  #tooManyParts() {
    const cap = this.options?.maxMimeParts ?? max_mime_parts
    if (++this.#parts.count <= cap) return false
    logger.logerror(`Max MIME parts exceeded: ${cap}`)
    this.emit('mime_defect', 'too_many_parts')
    this.state = 'end'
    return true
  }

  #endHeaders() {
    this.header.parse(this.header_lines)
    delete this.header_lines
    this.state = 'start'
  }

  parse_start(line) {
    const ct = this.header.get_decoded('content-type') || 'text/plain'
    const cd = this.header.get_decoded('content-disposition') || ''

    // The first recognised instance: a blank or bogus first one must not
    // leave a base64 body undecoded for scanners
    const encodings = this.header
      .get_decoded('content-transfer-encoding')
      .split('\n')
      .map((e) => e.trim().toLowerCase())
    let enc = encodings.find((e) => KNOWN_CTE.test(e))
    if (!enc) {
      if (encodings.some(Boolean)) {
        logger.logwarn(`Invalid CTE on email: ${encodings}, using 8bit`)
      }
      enc = '8bit'
    }
    enc = enc.replace(/^quoted-printable$/, 'qp')

    this.decode_function = this[`decode_${enc}`]
    if (!this.decode_function) {
      logger.logerror(`No decode function found for: ${enc}`)
      this.decode_function = this.decode_8bit
    }
    this.ct = ct

    for (const name of ['content-type', 'content-disposition']) {
      const values = this.header.get_all(name)
      // Parsers disagree on which of several instances wins
      if (values.length > 1) this.emit('mime_defect', `repeated(${name})`)
      const isContentType = name === 'content-type'
      if (values.some((v) => hasAmbiguousParams(v, isContentType))) {
        this.emit('mime_defect', `ambiguous_params(${name})`)
      }
    }

    if (/^(?:text|message)\//i.test(ct) && !/^attachment/i.test(cd)) {
      this.state = 'body'
    } else if (/^multipart\//i.test(ct)) {
      this.#boundary = multipartBoundary(this.header)
      if (!this.#boundary) {
        logger.logwarn(`Multipart message without boundary: ${ct}`)
        this.emit('mime_defect', 'no_boundary')
        this.state = 'body'
      } else {
        this.state = 'multipart_preamble'
      }
    } else {
      const filename = attachmentFilename(this.header)
      this.#buf ??= Buffer.alloc(buf_siz)
      this.#attachmentStream = new AttachmentStream(this.header)
      this.emit('attachment_start', ct, filename, this, this.#attachmentStream)
      this.#bufFill = 0
      this.state = 'attachment'
    }

    return this[`parse_${this.state}`](line)
  }

  _empty_filter(ct, enc, cd) {
    let new_buf = Buffer.from('')
    for (const filter of this.filters) {
      new_buf = filter(ct, enc, new_buf, cd) ?? new_buf
    }
    return new_buf
  }

  _emit_buf_fill() {
    if (this.#bufFill > 0) {
      const to_emit = Buffer.alloc(this.#bufFill)
      this.#buf.copy(to_emit, 0, 0, this.#bufFill)
      this.#attachmentStream.emit_data(to_emit)
      this.#bufFill = 0
    }
    const tail = this.#base64Tail()
    if (tail.length) this.#attachmentStream.emit_data(tail)
  }

  /** End an open attachment stream, even while it's paused. */
  force_end() {
    if (this.state === 'child') this.children.at(-1).force_end()
    if (this.state === 'attachment') {
      this._emit_buf_fill()
      this.#attachmentStream.emit_end(true)
    }
  }

  /**
   * @param {Buffer | string} [line] the last line, if any
   * @returns {Buffer} the remaining body bytes, filtered
   */
  parse_end(line) {
    if (!Buffer.isBuffer(line)) line = Buffer.from(line ?? '')

    // a message truncated before the closing boundary leaves its last part open
    if (this.state === 'child') line = this.children.at(-1).parse_end(line)
    if (this.state === 'headers') this.#endHeaders()

    if (this.state === 'attachment') {
      this._emit_buf_fill()
      this.#attachmentStream.emit_end()
    }

    const ct = this.header.get_decoded('content-type') || 'text/plain'
    const enc = contentTypeCharset(this.header) || 'UTF-8'
    this.body_encoding = enc

    const cd = this.header.get_decoded('content-disposition') || ''
    if (!this.#bodyTextEncodedPos) {
      return Buffer.concat([
        this._empty_filter(ct, enc, cd) ?? Buffer.from(''),
        line,
      ])
    }
    if (this.bodytext.length !== 0) return line

    let buf = Buffer.concat([
      this.decode_function(
        this.#bodyTextEncoded.slice(0, this.#bodyTextEncodedPos),
      ),
      this.#base64Tail(),
    ])

    if (this.filters.length) {
      let new_buf = buf
      for (const filter of this.filters) {
        new_buf = filter(ct, enc, new_buf, cd) ?? new_buf
      }

      if (this.decode_function === this.decode_qp) {
        line = Buffer.from(`${libqp.wrap(libqp.encode(new_buf))}\n${line}`)
      } else if (this.decode_function === this.decode_base64) {
        line = Buffer.from(
          new_buf.toString('base64').replace(/(.{1,76})/g, '$1\n') + line,
        )
      } else {
        line = Buffer.concat([new_buf, line])
      }

      buf = new_buf
    }

    this.#try_iconv(buf, enc)
    return line
  }

  #try_iconv(buf, enc) {
    if (/UTF-?8/i.test(enc)) {
      this.bodytext = buf.toString()
      return
    }
    try {
      this.bodytext = iconv.decode(buf, enc)
    } catch {
      if (Iconv) {
        try {
          this.bodytext = new Iconv(enc, 'UTF-8//TRANSLIT//IGNORE')
            .convert(buf)
            .toString()
          return
        } catch (iconvErr) {
          logger.logwarn(
            `iconv conversion from ${enc} to UTF-8 failed: ${iconvErr.message}`,
          )
        }
      } else {
        logger.logwarn(
          `iconv-lite doesn't support encoding '${enc}'. Install iconv for rare encoding support: npm install iconv`,
        )
      }
      this.body_encoding = `broken//${enc}`
      this.bodytext = buf.toString()
    }
  }

  parse_body(line) {
    if (!Buffer.isBuffer(line)) line = Buffer.from(line)

    if (this.#bodyTextEncodedPos + line.length > this.#bodyTextEncoded.length) {
      let new_size = Math.max(this.#bodyTextEncoded.length * 2, 4096)
      while (this.#bodyTextEncodedPos + line.length > new_size) new_size *= 2
      const new_buf = Buffer.alloc(new_size)
      this.#bodyTextEncoded.copy(new_buf, 0, 0, this.#bodyTextEncodedPos)
      this.#bodyTextEncoded = new_buf
    }

    line.copy(this.#bodyTextEncoded, this.#bodyTextEncodedPos)
    this.#bodyTextEncodedPos += line.length

    if (this.filters.length) return ''
    return line
  }

  parse_multipart_preamble(line) {
    if (!this.#boundary) return line
    const line_string = line.toString()

    if (matchMimeBoundary(line_string, this.#boundary) === 'open') {
      this.emit('mime_boundary', line_string)
      const depthCap = this.options?.maxMimeDepth ?? max_mime_depth
      if (this.#depth >= depthCap) {
        logger.logerror(`Max MIME depth exceeded: ${this.#depth}`)
        this.state = 'end'
        return line
      }
      if (this.#tooManyParts()) return line
      const bod = new Body(
        new Header(),
        this.options,
        this.#depth + 1,
        this.#parts,
      )
      for (const ln of ['attachment_start', 'mime_boundary', 'mime_defect']) {
        for (const cb of this.listeners(ln)) bod.on(ln, cb)
      }
      for (const f of this.filters) bod.add_filter(f)
      this.children.push(bod)
      bod.state = 'headers'
      this.state = 'child'
    }

    return line
  }

  parse_attachment(line) {
    const line_string = line.toString()

    const boundaryKind = matchMimeBoundary(line_string, this.#boundary)
    if (boundaryKind) {
      if (boundaryKind === 'open') this.state = 'headers'
      return line
    }

    const buf = this.decode_function(line)
    if (buf.length + this.#bufFill > buf_siz) {
      const to_emit = Buffer.alloc(this.#bufFill)
      this.#buf.copy(to_emit, 0, 0, this.#bufFill)
      this.#attachmentStream.emit_data(to_emit)
      if (buf.length > buf_siz) {
        this.#attachmentStream.emit_data(buf)
        this.#bufFill = 0
      } else {
        buf.copy(this.#buf)
        this.#bufFill = buf.length
      }
    } else {
      buf.copy(this.#buf, this.#bufFill)
      this.#bufFill += buf.length
    }
    return line
  }

  // Decodes whole 4-char groups; the rest waits for the next line, or for
  // #base64Tail() at the end of the part
  decode_base64(line) {
    // Node skips characters outside the alphabet only after the groups are
    // counted here; left in, one would shift every later group
    const chars =
      this.#decodeAccumulator + line.toString().replace(/[^A-Za-z0-9+/=]+/g, '')
    const whole = chars.length - (chars.length % 4)
    this.#decodeAccumulator = chars.slice(whole)
    return Buffer.from(chars.slice(0, whole), 'base64')
  }

  // the final group of unpadded base64
  #base64Tail() {
    const tail = this.#decodeAccumulator
    this.#decodeAccumulator = ''
    return Buffer.from(tail, 'base64')
  }

  decode_8bit(line) {
    return Buffer.from(line, 'binary')
  }
}

export default Body
