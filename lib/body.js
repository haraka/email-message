import { isUtf8 } from 'node:buffer'
import { EventEmitter } from 'node:events'

import config from '@haraka/config'
import libbase64 from 'libbase64'
import libqp from 'libqp'

import logger from './logger.js'
import {
  iconv,
  Iconv,
  decode_filename,
  decode_text,
  has_byte_order_mark,
  has_wide_units,
  is_mislabelled_8bit,
} from './encoding.js'
import Header from './header.js'
import { cleanFilename, mimeFields } from './mime-fields.js'
import AttachmentStream from './attachment-stream.js'
import { ByteList } from './byte-list.js'
import { ZeroBudget, uuencodedFiles } from './uuencode.js'

const buf_siz = config.get('mailparser.bufsize') || 65536
const max_mime_depth = config.get('mailparser.max_mime_depth') || 100
const max_message_depth = config.get('mailparser.max_message_depth') || 20
const max_header_lines = config.get('mailparser.max_header_lines') || 50000
const max_mime_parts = config.get('mailparser.max_mime_parts') || 1000

// RFC 2046 §5.1.1:
//   delimiter        = "--" boundary [transport-padding] CRLF
//   close-delimiter  = "--" boundary "--" [transport-padding] CRLF
// `--${boundary}` must be followed only by whitespace/CRLF, or by `--`
// (close) followed by whitespace/CRLF. A line like `--abcXYZ` is *not* a
// delimiter even though it shares the prefix `--abc`.
function matchDelimiter(line, delimiter) {
  if (!line.startsWith(delimiter)) return null
  const tail = line.slice(delimiter.length)
  if (tail.startsWith('--')) {
    return /^[ \t]*\r?\n?$/.test(tail.slice(2)) ? 'close' : null
  }
  return /^[ \t]*\r?\n?$/.test(tail) ? 'open' : null
}

// RFC 2046 §5.2.1, RFC 6532 §3.7
const MESSAGE_SUBTYPES = new Set(['rfc822', 'global'])

// ── Banner helpers ────────────────────────────────────────────────────────────

// Only tags that end the text: an earlier one may be in a script or a comment,
// where the banner would not show. Clients show what follows </html>
const HTML_END = /<\/body\s*>\s*(?:<\/html\s*>\s*)?$|<\/html\s*>\s*$/i

function html_insert_position(text) {
  // without a closing tag, keep a trailing line break last
  return (HTML_END.exec(text) ?? /(?:\r?\n)?$/.exec(text)).index
}

const BANNER_TYPES = /^\s*text\/(?:plain|html)\s*(?:[;(]|$)/i

/** @type {WeakSet<BodyFilter>} */
const banner_filters = new WeakSet()

function insert_banner_text(is_html, enc, buf, banner) {
  const text = decode_text(buf, enc)
  if (!is_html) return iconv.encode(`${text}\n${banner}\n`, enc)
  const position = html_insert_position(text)
  const before = text.slice(0, position)
  const after = text.slice(position)
  return iconv.encode(`${before}<P>${banner}</P>${after}`, enc)
}

function insert_banner(ct, enc, buf, cd, banners) {
  if (!banners || !BANNER_TYPES.test(ct) || /^attachment/i.test(cd)) return

  const is_html = /text\/html/i.test(ct)
  const banner_str = banners[is_html ? 1 : 0]
  if (has_wide_units(enc)) {
    // Without either of these it is likely some 8-bit text
    if (!buf.length || buf.includes(0) || has_byte_order_mark(buf)) {
      return insert_banner_text(is_html, enc, buf, banner_str)
    }
    if (!isUtf8(buf)) return // in what charset is unknown: leave it intact
    enc = 'UTF-8'
  }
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
    let insert_pos = html_insert_position(buf.toString('latin1'))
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

// Emitted by any part and re-emitted by its parent, so a listener on the top
// Body hears every part, including one added after parsing began
const BUBBLED = [
  'attachment_start',
  'attachment_data',
  'attachment_end',
  'mime_boundary',
  'mime_defect',
]

/**
 * A streaming MIME body parser. Emits 'attachment_start' (content type,
 * filename, Body, AttachmentStream) for each attachment, and 'mime_defect'
 * (`repeated(<header>)`, `ambiguous_params(<header>)`, `no_boundary`,
 * `malformed_header`, `boundary_not_found`, `too_many_headers`, `too_many_zeros`, `too_deep` or `too_many_parts`) for each ambiguous part.
 */
class Body extends EventEmitter {
  /** `--` and the boundary of a multipart */
  #delimiter = ''
  #attachmentStream = null
  /** @type {import('./mime-fields.js').MimeFields | null} */
  #fields = null
  /** decoded attachment bytes not yet emitted */
  #pending = new ByteList()
  /** encoded body text, decoded at the end of the part */
  #text = new ByteList()
  /** whether filters hold this part's text back: decided at its first line */
  #holdBack = null
  #decodeAccumulator = ''
  #depth = 0
  #parts
  /** @type {Body | null} */
  #parent = null
  /** @type {Body | null} the message that this part contains */
  #message = null
  /** the start of a line of #message */
  #partialLine = new ByteList()
  #messageEnded = false
  /** @type {ByteList | null} the lines of a uuencoded #message */
  #uuencodedMessage = null
  /** whether the files in this part's lines are decoded by a part it is in */
  #inUuencodedMessage = false
  #hasPreamble = false
  #ended = false
  /** how many contained messages this part is in */
  #messageDepth = 0

  /**
   * @param {Header} [header] the part's headers; default: empty
   * @param {Record<string, any>} [options] passed to child parts
   * @param {number} [depth] MIME nesting depth of this part
   * @param {{ count: number, headerLines: number, paused: Set<AttachmentStream>, zeros: ZeroBudget, zerosReported: boolean }} [parts] parts in the message so far,
   *   its paused attachments, and the zeros its uuencoded lines left out, shared by all of its parts
   */
  constructor(
    header,
    options,
    depth = 0,
    parts = {
      count: 0,
      headerLines: 0,
      paused: new Set(),
      zeros: new ZeroBudget(),
      zerosReported: false,
    },
  ) {
    super()
    this.#parts = parts
    this.header = header ?? new Header()
    /** @type {string[]} */
    this.header_lines = []
    this.options = options ?? {}
    /** @type {BodyFilter[]} this part's own; it also applies its parents' */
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
    this.decode_qp = (line) => libqp.decode(line.toString('latin1'))
    this.decode_7bit = this.decode_8bit
    // the files in it are announced apart, as text may surround them
    this.decode_uuencode = this.decode_8bit
    this.decode_function = null
  }

  /** @param {BodyFilter} filter returns the replacement buffer, or nothing to keep it */
  add_filter(filter) {
    this.filters.push(filter)
  }

  /** @param {[string, string]} banners [text banner, html banner] */
  set_banner(banners) {
    const filter = (ct, enc, buf, cd) =>
      insert_banner(ct, enc, buf, cd, banners)
    banner_filters.add(filter)
    this.add_filter(filter)
  }

  /**
   * @param {Buffer | string} line one line of the body
   * @returns {Buffer | ''} the line to pass on; '' while filters hold the body back
   */
  parse_more(line) {
    if (!Buffer.isBuffer(line)) line = Buffer.from(line)
    return this[`parse_${this.state}`](line)
  }

  // The part's MIME fields, read once; their defects are emitted then
  #mime() {
    if (!this.#fields) {
      this.#fields = mimeFields(
        this.header,
        this.#parent !== null && this.#parent.#mime().subtype === 'digest',
      )
      for (const defect of this.#fields.defects) {
        this.emit('mime_defect', defect)
      }
    }
    return this.#fields
  }

  // A loop, as a call for each of many nested parts is slow for short lines
  parse_child(line) {
    const maybeDelimiter = line[0] === 45 && line[1] === 45 // --
    const line_string = maybeDelimiter ? line.toString() : ''
    /** @type {Body} */
    let part = this
    while (part.state === 'child') {
      const kind =
        maybeDelimiter && matchDelimiter(line_string, part.#delimiter)
      if (kind) return part.#endChild(line, line_string, kind)
      part = part.children[part.children.length - 1]
    }
    return part.parse_more(line)
  }

  #endChild(line, line_string, kind) {
    line = this.children.at(-1).parse_end(line)
    if (kind === 'close') {
      this.state = 'epilogue'
    } else {
      this.emit('mime_boundary', line_string)
      this.#startChild()
    }
    return line
  }

  parse_multipart_preamble(line) {
    const line_string = line.toString()
    if (matchDelimiter(line_string, this.#delimiter) === 'open') {
      this.emit('mime_boundary', line_string)
      this.#startChild()
    } else if (!this.#hasPreamble) this.#hasPreamble = /\S/.test(line_string)
    return line
  }

  // After the close delimiter, or past a cap: passed through unparsed
  parse_epilogue(line) {
    return line
  }

  #startChild() {
    const child = this.#addChild()
    if (child) child.#parent = this
    this.state = child ? 'child' : 'epilogue'
  }

  /** @returns {Body | null} null past a cap */
  #addChild() {
    const depthCap = this.options?.maxMimeDepth ?? max_mime_depth
    if (this.#depth >= depthCap) {
      logger.logerror(`Max MIME depth exceeded: ${this.#depth}`)
      this.emit('mime_defect', 'too_deep')
      return null
    }
    if (!this.#countPart()) return null
    const child = new Body(
      new Header(),
      this.options,
      this.#depth + 1,
      this.#parts,
    )
    for (const event of BUBBLED) {
      child.on(event, (...args) => this.emit(event, ...args))
    }
    child.#messageDepth = this.#messageDepth
    child.#inUuencodedMessage = this.#inUuencodedMessage
    child.state = 'headers'
    this.children.push(child)
    return child
  }

  // Each part costs memory however small its input, so cap them per message.
  // What follows the cap goes unparsed, hidden from scanners
  #countPart() {
    const cap = this.options?.maxMimeParts ?? max_mime_parts
    if (++this.#parts.count <= cap) return true
    logger.logerror(`Max MIME parts exceeded: ${cap}`)
    this.emit('mime_defect', 'too_many_parts')
    return false
  }

  #reportZeros() {
    if (this.#parts.zerosReported) return
    this.#parts.zerosReported = true
    logger.logerror('Too many zeros left out of uuencoded lines')
    this.emit('mime_defect', 'too_many_zeros')
  }

  // Without a #parent, so filters don't apply: this part passes on the
  // original bytes of the message
  #startMessage() {
    // Every level decodes, and may hold, all of the levels inside it
    const cap = this.options?.maxMessageDepth ?? max_message_depth
    if (this.#messageDepth >= cap) {
      logger.logerror(`Max message depth exceeded: ${cap}`)
      this.emit('mime_defect', 'too_deep')
      return
    }
    this.#message = this.#addChild()
    if (!this.#message) return
    this.#message.#messageDepth++
    const { encoding } = this.#mime()
    if (encoding === 'base64' || encoding === 'quoted-printable') {
      this.#message.#inUuencodedMessage = false
    }
    if (encoding !== 'uuencode') return
    if (this.#inUuencodedMessage || this.#messageEnded) return
    this.#uuencodedMessage = new ByteList()
    this.#message.#inUuencodedMessage = true
  }

  #parseMessage(buf) {
    if (!this.#message) return
    let start = 0
    for (let lf = buf.indexOf(10); lf !== -1; lf = buf.indexOf(10, start)) {
      this.#partialLine.push(buf.subarray(start, lf + 1))
      this.#endMessageLine()
      start = lf + 1
    }
    if (start < buf.length) this.#partialLine.push(buf.subarray(start))
  }

  #endMessageLine() {
    if (!this.#partialLine.length) return
    this.#parseMessageLine(this.#partialLine.take())
  }

  #parseMessageLine(line) {
    this.#uuencodedMessage?.push(Buffer.from(line))
    const first =
      this.#message.state === 'headers' && !this.#message.header_lines.length
    // the separator line of an mbox, which clients skip
    if (first && /^>?From (?![ \t]*:)/.test(line.toString('latin1'))) return
    this.#message.parse_more(line)
  }

  #endMessage() {
    if (!this.#message) return
    this.#messageEnded = true
    this.#parseMessage(this.#base64Tail())
    this.#endMessageLine()
    this.#message.parse_end()
    this.#parseUuencodedMessages()
  }

  // Besides the lines as received, as not every client knows uuencode
  #parseUuencodedMessages() {
    const raw = this.#uuencodedMessage?.take()
    this.#uuencodedMessage = null
    if (!raw) return
    const { filename } = this.#mime()
    for (const file of this.#uuencodedFiles(raw)) {
      const { name, content, isFirst, isWhole } = file
      if (isFirst && this.#attachmentStream && filename && filename !== name) {
        this.#announce(this.ct, filename, Buffer.from(content))
      }
      // the lines as received may be of a type that isn't searched for files
      this.#announce('application/octet-stream', name, Buffer.from(content))
      // twice at each level would double the work with every one
      if (!isWhole && this.#messageDepth) continue
      this.#startMessage()
      if (!this.#message) return
      this.#parseMessage(content)
      this.#endMessageLine()
      this.#message.parse_end()
    }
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
    // Each line costs far more memory than its bytes
    const cap = this.options?.maxHeaderLines ?? max_header_lines
    if (++this.#parts.headerLines <= cap) this.header_lines.push(line_string)
    else if (this.#parts.headerLines === cap + 1) {
      logger.logerror(`Max MIME header lines exceeded: ${cap}`)
      this.emit('mime_defect', 'too_many_headers')
    }
    return line
  }

  #endHeaders() {
    this.header.parse(this.header_lines)
    delete this.header_lines
    this.state = 'start'
    this.#mime()
  }

  #isAttachment() {
    const { type, disposition } = this.#mime()
    if (type === 'multipart') return false
    if (type !== 'text' && type !== 'message') return true
    // RFC 2183 §2.8: an unrecognised disposition means attachment
    return disposition !== '' && disposition !== 'inline'
  }

  parse_start(line) {
    this.#start()
    return this[`parse_${this.state}`](line)
  }

  #start() {
    const fields = this.#mime()
    this.ct = fields.contentType

    if (!fields.encoding && this.header.get('content-transfer-encoding')) {
      logger.logwarn(
        `Invalid CTE on email: ${JSON.stringify(this.header.get('content-transfer-encoding'))}, using 8bit`,
      )
    }
    const enc = (fields.encoding || '8bit').replace(/^quoted-printable$/, 'qp')
    this.decode_function = this[`decode_${enc}`]

    if (fields.type === 'multipart') {
      if (fields.boundary) {
        this.#delimiter = `--${fields.boundary}`
        this.state = 'multipart_preamble'
      } else {
        logger.logwarn(
          `Multipart message without boundary: ${JSON.stringify(this.ct)}`,
        )
        this.emit('mime_defect', 'no_boundary')
        this.state = 'body'
      }
    } else if (!this.#isAttachment()) {
      this.state = 'body'
    } else if (this.#isUuencodedAttachment()) {
      this.state = this.#isShown() ? 'body' : 'uuencoded'
    } else {
      this.#attachmentStream = new AttachmentStream(this.header, {
        pausedStreams: this.#parts.paused,
      })
      this.emit(
        'attachment_start',
        this.ct,
        fields.filename,
        this,
        this.#attachmentStream,
      )
      this.state = this.#isShown() ? 'body' : 'attachment'
    }
    if (this.#isMessage()) this.#startMessage()
  }

  // Announced at its end: only then are the names and content of its files known
  #isUuencodedAttachment() {
    const isUuencoded = this.#mime().encoding === 'uuencode'
    return isUuencoded && this.#isAttachment() && !this.#isMessage()
  }

  #isMessage() {
    const { type, subtype } = this.#mime()
    return type === 'message' && MESSAGE_SUBTYPES.has(subtype)
  }

  // Some clients show text in spite of an unknown disposition: filter it,
  // banners included, and keep it for scanners
  #isShown() {
    const { type, disposition } = this.#mime()
    if (disposition === 'attachment' || this.#isMessage()) return false
    return type === 'text' || type === 'message'
  }

  // A parent's filters, including ones added after this part began, then its own
  #allFilters() {
    const inherited = this.#parent ? this.#parent.#allFilters() : []
    return [...inherited, ...this.filters]
  }

  // RFC 1847 §2.1: changing any of it invalidates the signature
  #isSigned() {
    const { type, subtype } = this.#mime()
    if (type === 'multipart' && subtype === 'signed') return true
    return this.#parent ? this.#parent.#isSigned() : false
  }

  #filtered(buf) {
    const { contentType, contentDisposition } = this.#mime()
    const isSigned = this.#isSigned()
    for (const filter of this.#allFilters()) {
      if (isSigned && banner_filters.has(filter)) continue
      buf =
        filter(contentType, this.body_encoding, buf, contentDisposition) ?? buf
    }
    return buf
  }

  /**
   * @param {Buffer} raw the part's body as received
   * @param {Buffer} buf the same, decoded
   * @param {Buffer} line what follows it
   * @returns {[Buffer, Buffer]} the filtered body, and the bytes to pass on
   */
  #applyFilters(raw, buf, line) {
    const original = Buffer.from(buf) // a filter may change buf in place
    const filtered = Buffer.from(this.#filtered(buf))
    // encoding it again could break a signature
    if (filtered.equals(original)) return [buf, Buffer.concat([raw, line])]

    const encoded = this.#encode(filtered)
    // else a boundary in `line` would not start a line
    const needsBreak = encoded.length > 0 && encoded.at(-1) !== 10
    const lineBreak = Buffer.from(needsBreak ? '\n' : '')
    return [filtered, Buffer.concat([encoded, lineBreak, line])]
  }

  #encode(buf) {
    // a multipart's own content is never encoded, whatever its header says
    const isLeaf = this.state === 'start' || this.state === 'body'
    const encoding = isLeaf ? this.#mime().encoding : ''
    if (encoding === 'quoted-printable') {
      let text = libqp.encode(buf)
      if (has_wide_units(this.body_encoding)) {
        // these bytes are parts of characters
        text = text.replaceAll('\r', '=0D').replaceAll('\n', '=0A')
      }
      return Buffer.from(libqp.wrap(text))
    }
    if (encoding === 'base64') {
      return Buffer.from(buf.toString('base64').replace(/(.{1,76})/g, '$1\n'))
    }
    return buf
  }

  #flushAttachment() {
    const tail = this.#base64Tail()
    this.#pending.push(tail)
    this.#parseMessage(tail)
    this.#flushPending()
  }

  #decodeText(raw) {
    return Buffer.concat([this.decode_function(raw), this.#base64Tail()])
  }

  /** End an open attachment stream, even while it's paused. */
  force_end() {
    if (this.state === 'child') this.children.at(-1).force_end()
    if (this.state === 'attachment') {
      this.#flushAttachment()
      this.#attachmentStream.emit_end(true)
    } else if (this.#attachmentStream && !this.#ended) {
      const raw = this.#text.take()
      if (raw.length) this.#attachmentStream.emit_data(this.#decodeText(raw))
      this.#text.push(raw) // for parse_end
      this.#attachmentStream.emit_end(true)
    }
    // once ended, its paused attachments are only waiting for their consumers
    if (!this.#message || this.#messageEnded) return
    this.#parseMessage(this.#base64Tail())
    this.#endMessageLine()
    this.#message.force_end()
  }

  /**
   * @param {Buffer | string} [line] the last line, if any
   * @returns {Buffer} the remaining body bytes, filtered
   */
  parse_end(line) {
    if (!Buffer.isBuffer(line)) line = Buffer.from(line ?? '')
    if (this.#ended) return line
    this.#ended = true

    // a message truncated before the closing boundary leaves its last part open
    if (this.state === 'child') line = this.children.at(-1).parse_end(line)
    const hasBody = this.state !== 'headers'
    if (!hasBody) this.#endHeaders()
    // an empty one has had no line to start it
    else if (this.state === 'start' && this.#isAttachment()) this.#start()
    // The content went unparsed. A client may show it, or, though RFC 2045 §6.4
    // forbids encoding a multipart, decode it. Without content, as in the
    // headers that a bounce returns, nothing did
    if (this.state === 'multipart_preamble' && this.#hasPreamble) {
      this.emit('mime_defect', 'boundary_not_found')
    }

    this.body_encoding = this.#mime().charset || 'UTF-8'

    if (this.state === 'uuencoded') {
      this.#announceUuencoded(this.#text.take())
      return line
    }
    // Filter output would land unencoded among an attachment's encoded data
    if (this.state === 'attachment') {
      this.#flushAttachment()
      this.#attachmentStream.emit_end()
      this.#endMessage()
      return line
    }
    this.#endMessage()

    const raw = this.#text.take()
    const isUuencodedAttachment = hasBody && this.#isUuencodedAttachment()
    // a filter may change raw
    if (isUuencodedAttachment) this.#announceUuencoded(Buffer.from(raw))
    if (!raw.length) {
      this.#attachmentStream?.emit_end()
      // without an empty line, a banner would end up in the headers
      return hasBody ? this.#applyFilters(raw, raw, line)[1] : line
    }

    let buf = this.#decodeText(raw)
    this.#attachmentStream?.emit_data(Buffer.from(buf)) // a filter may change buf
    this.#attachmentStream?.emit_end()
    if (is_mislabelled_8bit(buf, this.body_encoding))
      this.body_encoding = 'UTF-8'
    if (!isUuencodedAttachment) this.#announceTextFiles(buf)
    // A filter added after this part's first line was passed on is too late
    // for it: re-emitting the part would repeat what already went out
    if (this.#holdBack) [buf, line] = this.#applyFilters(raw, buf, line)

    this.#try_iconv(buf, this.body_encoding)
    return line
  }

  #announce(contentType, filename, content) {
    const stream = new AttachmentStream(this.header, {
      pausedStreams: this.#parts.paused,
    })
    this.emit('attachment_start', contentType, filename, this, stream)
    if (content.length) stream.emit_data(content)
    stream.emit_end()
  }

  *#uuencodedFiles(text, found) {
    const { zeros } = this.#parts
    let isFirst = true
    for (const { name, contents } of uuencodedFiles(text, zeros, found)) {
      if (zeros.exceeded) this.#reportZeros()
      const filename = decode_filename(name, this.body_encoding)
      const cleaned = cleanFilename(filename).trimEnd()
      for (const content of contents) {
        const isWhole = content === contents.at(-1)
        yield { name: cleaned, content, isFirst, isWhole }
      }
      isFirst = false
    }
    if (zeros.exceeded) this.#reportZeros()
  }

  // Some clients show a file that is uuencoded in a text as an attachment
  #announceTextFiles(buf) {
    const { type, subtype, encoding } = this.#mime()
    if (this.#message) return // its own parts are searched
    const isUuencoded = encoding === 'uuencode'
    if (!isUuencoded && (type === 'message' || subtype === 'html')) return
    const isWide = !isUuencoded && has_wide_units(this.body_encoding)
    const text = isWide
      ? Buffer.from(decode_text(buf, this.body_encoding))
      : buf
    for (const { name, content } of this.#uuencodedFiles(text)) {
      if (!this.#countPart()) return
      this.#announce('application/octet-stream', name, content)
    }
  }

  // A client may name the first file by either the headers or its `begin` line
  #announceUuencoded(raw) {
    const { filename } = this.#mime()
    const found = { hasOtherContent: false }
    let hasFile = false
    for (const file of this.#uuencodedFiles(raw, found)) {
      const { name, content, isFirst } = file
      if (!isFirst && !this.#countPart()) {
        found.hasOtherContent = true
        break
      }
      const ct =
        isFirst && !this.#isShown() ? this.ct : 'application/octet-stream'
      if (isFirst && filename && filename !== name)
        this.#announce(ct, filename, Buffer.from(content))
      this.#announce(ct, name, content)
      hasFile = true
    }
    // a client that doesn't know uuencode saves the part as received
    if (found.hasOtherContent || !hasFile) {
      this.#announce(this.ct, filename, raw)
    }
  }

  #try_iconv(buf, enc) {
    if (/UTF-?8/i.test(enc)) {
      this.bodytext = buf.toString()
      return
    }
    try {
      this.bodytext = decode_text(buf, enc)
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
    if (this.#message) {
      // unencoded, it is already a line; decoding would copy it at every level
      if (this.decode_function === this.decode_8bit)
        this.#parseMessageLine(line)
      else this.#parseMessage(this.decode_function(line))
      // each level of nested messages would hold another copy of the rest
      if (this.#messageDepth) return line
    }
    this.#text.push(Buffer.from(line))
    this.#holdBack ??= this.#allFilters().length > 0
    if (this.#holdBack) return ''
    return line
  }

  parse_uuencoded(line) {
    this.#text.push(Buffer.from(line))
    return line
  }

  parse_attachment(line) {
    const buf = this.decode_function(line)
    this.#parseMessage(buf)
    if (this.#pending.length + buf.length > buf_siz) this.#flushPending()
    this.#pending.push(buf)
    if (this.#pending.length > buf_siz) this.#flushPending()
    return line
  }

  #flushPending() {
    if (!this.#pending.length) return
    this.#attachmentStream.emit_data(this.#pending.take())
  }

  // Decodes whole 4-char groups; the rest waits for the next line, or for
  // #base64Tail() at the end of the part
  decode_base64(line) {
    // Node skips characters outside the alphabet only after the groups are
    // counted here; left in, one would shift every later group
    const chars =
      this.#decodeAccumulator + line.toString().replace(/[^A-Za-z0-9+/=]+/g, '')
    // padding ends a chunk, and another may follow it
    const lastChunk = chars.lastIndexOf('=') + 1
    const whole = chars.length - ((chars.length - lastChunk) % 4)
    this.#decodeAccumulator = chars.slice(whole)
    return libbase64.decode(chars.slice(0, whole))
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
