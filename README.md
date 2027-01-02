[![CI Status][ci-img]][ci-url] [![Code Qlty][qlty-img]][qlty-url] [![Coverage][cov-img]][cov-url]

# @haraka/email-message

RFC 2822 header parser and MIME body parser used in [Haraka](https://haraka.github.io). Can be used standalone.

## Installation

```sh
npm install @haraka/email-message
```

## Quick start

```js
import { Header, Body } from '@haraka/email-message'

const header = new Header()
header.parse([
  'From: Alice <alice@example.com>\r\n',
  'To: Bob <bob@example.com>\r\n',
  'Subject: Hello\r\n',
])

const body = new Body(header)
body.parse_more('This is the message body.\n')
body.parse_end()

console.log(header.get('from')) // 'Alice <alice@example.com>'
console.log(body.bodytext) // 'This is the message body.\n'
```

---

## `Header`

An RFC 2822 header block parser. Each MIME part in a `Body` also carries its own `Header` instance.

### Construction

```js
const header = new Header(options)
```

`options.logger` (optional) is an object with `lognotice`, `logwarn` and
`logerror` methods, which gets this header's messages. Default: the console.

### `header.parse(lines)`

Parses an array of raw header lines. Handles folded (multi-line) headers and
decodes RFC 2047 encoded-words and RFC 2231 parameter continuations.

```js
header.parse([
  'Subject: =?UTF-8?Q?Hello_World?=\r\n',
  'Content-Type: multipart/alternative;\r\n',
  '\tboundary="----=_Part_1"\r\n',
])
```

### `header.get(key)` → `string`

Returns the raw value(s) for `key` (case-insensitive). Multiple values are
joined with `\n`. Returns `''` if absent.

```js
header.get('content-type')
// 'multipart/alternative;\r\n\tboundary="----=_Part_1"'
```

### `header.get_all(key)` → `string[]` (frozen)

Returns all values for `key` as a frozen array. Useful for headers that
legitimately repeat (e.g. `Received`).

```js
header.get_all('received') // ['from mx1 ...', 'from mx2 ...']
```

### `header.get_decoded(key)` → `string`

Like `get()`, but with RFC 2047 encoded-words decoded. A Content-Type or
Content-Disposition with RFC 2231 parameters is rebuilt with every parameter
decoded and quoted, names lower-cased. Use this for display or further parsing.

```js
header.get_decoded('subject') // 'Hello World'
// Content-Disposition: attachment; filename*=iso-8859-1''caf%E9.txt
header.get_decoded('content-disposition') // 'attachment; filename="café.txt"'
```

### `header.get_addresses(key)` → `(Address | Group)[]`

Parses an address-valued header (`From`, `To`, `Cc`, `Bcc`, `Reply-To`,
`Sender`, …) into structured `Address` / `Group` instances via
[`@haraka/email-address`][hea]. Parsing runs on the raw header, then RFC 2047
encoded-words in each phrase and comment are decoded — including inside a
`Group`.

```js
const [from] = header.get_addresses('from')
from.address // 'alice@example.com'
from.phrase // 'Alice'

// From: =?utf-8?Q?Doe=2C_Alice?= <alice@example.com>
from.phrase // 'Doe, Alice'

const recipients = header.get_addresses('to')
for (const r of recipients) {
  if (r instanceof Group) {
    /* r.phrase, r.addresses */
  } else {
    /* r is an Address */
  }
}
```

Returns `[]` when the header is absent; **throws** on malformed input — wrap
in `try/catch` when the source is untrusted.

[hea]: https://github.com/haraka/email-address

### `header.add(key, value)`

Prepends a header. Non-ASCII values are automatically Q-encoded.

```js
header.add('X-Spam-Score', '3.2')
header.add('X-Résumé', 'présent') // encoded automatically
```

> **Note (Haraka users):** use `transaction.add_header()` instead — that also
> updates the message stream so the change is reflected in the DATA.

### `header.add_end(key, value)`

Same as `add()` but appends instead of prepends.

### `header.remove(key)`

Removes all headers with the given name.

> **Note (Haraka users):** use `transaction.remove_header()` instead.

### `header.lines()` → `string[]` (frozen)

Returns the raw header block as an array of lines (one per logical header,
continuations merged).

### `header.toString()` → `string`

Returns the entire header block as a single string.

### `header.header_list`

The internal array of raw header lines. Readable but treat as read-only;
mutations bypass the decoded caches.

---

## `Body`

A streaming MIME body parser. Feed it lines one at a time with `parse_more()`,
then call `parse_end()` to finalise.

### Construction

```js
const body = new Body(header, options)
```

`header` is a `Header` instance (or omit for a headerless body that defaults
to `text/plain`).

`options` (optional):

| Key               | Type     | Default                                        | Effect                                                                                                                              |
| ----------------- | -------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `logger`          | `object` | the console                                    | Gets the messages of the body, its parts and its attachments, as in `Header`. Pass it to `header` as well.                          |
| `maxMimeDepth`    | `number` | `mailparser.max_mime_depth` config, or 100     | Cap on nested MIME depth. Past it the rest is left unparsed and `mime_defect` emits `too_deep`.                                     |
| `maxMessageDepth` | `number` | `mailparser.max_message_depth` config, or 20   | Cap on messages contained in messages. Past it the rest is left unparsed and `mime_defect` emits `too_deep`.                        |
| `maxHeaderLines`  | `number` | `mailparser.max_header_lines` config, or 50000 | Cap on header lines in all of the message's parts. Lines past it are dropped and `mime_defect` emits `too_many_headers`.            |
| `maxMimeParts`    | `number` | `mailparser.max_mime_parts` config, or 1000    | Cap on MIME parts in the message, nested ones included. Past it the rest is left unparsed and `mime_defect` emits `too_many_parts`. |

### `body.parse_more(line)` → `Buffer | ''`

Feeds one line into the parser. `line` may be a `Buffer` or `string`.
Returns the (possibly transformed) line, or `''` when a filter has consumed
the output.

### `body.parse_end([line])` → `Buffer`

Signals end of the part. Decodes the accumulated body, runs any filters, and
sets `body.bodytext`. Call once after all lines have been fed.

```js
for (const line of rawLines) body.parse_more(line)
const lastLine = body.parse_end()
```

### `body.bodytext` → `string`

The decoded, UTF-8 body text of this MIME part. HTML parts retain their tags.

### `body.ct` → `string | null`

The `Content-Type` of this part, set during `parse_start` (first non-header
line). `null` before parsing begins.

### `body.children` → `Body[]`

Child MIME parts. For a `multipart/*` message:

```
body                   ← multipart/alternative
  body.children[0]     ← text/plain
  body.children[1]     ← text/html
```

A `message/rfc822` or `message/global` part, or a part of a `multipart/digest`
without a `Content-Type`, has one child: the message it contains. Its
attachments, boundaries and defects are emitted like any other's. Filters and
banners don't apply to it. The part's own `bodytext`, or attachment stream, has
the whole message as text; the `bodytext` of a message inside that one is empty.

### `body.header` → `Header`

The `Header` of this MIME part.

### Event: `attachment_start`

```js
body.on('attachment_start', (contentType, filename, part, stream) => {
  stream.on('data', (chunk) => {
    /* Buffer */
  })
  stream.on('end', () => {
    /* done */
  })
})
```

Emitted for each part that has a non-text content type, or a disposition other
than `inline`, even when it is empty. The text of a text part with an unknown
disposition is in its `bodytext`, too. So is that of a part whose
`Content-Type` is empty, or is an invalid `text`, alone or followed by anything
but more of the word, as in `text/` or `text; x`, unless its disposition is
`attachment`. The `contentType` of a part with an empty or invalid one is
`application/octet-stream`.

Also emitted, at the end of the part, for each uuencoded file in a text that
isn't HTML. `contentType` is then `application/octet-stream`, `filename` is the
one in the file's `begin` line and `part` is the text part, whose `bodytext`
still has the encoded file. Each file counts towards `maxMimeParts`. A file with
data after a line of length zero, where some decoders stop, is emitted twice:
up to that line, and whole.

An attachment with a `Content-Transfer-Encoding` of `uuencode`, `uue`,
`x-uuencode` or `x-uue` is emitted as received, and then once more for each
uuencoded file in it. The first file is emitted twice if its `begin` line and
the headers have different filenames. A `message/rfc822` or `message/global`
with such an encoding is parsed as received, and then each file in it is parsed
as a message.

`stream` is an `AttachmentStream`. The event propagates to child
parts automatically.

### Event: `mime_boundary`

```js
body.on('mime_boundary', (line) => {
  /* raw boundary line */
})
```

Emitted at each MIME boundary line.

### Event: `mime_defect`

Emitted, with a code, for MIME structure that parsers read differently or that
this one did not parse, so a caller can reject the message:

- `repeated(content-type)`, `repeated(content-disposition)`, `repeated(content-transfer-encoding)`: more than one instance
- `ambiguous_params(content-type)`, `ambiguous_params(content-disposition)`: parameters that aren't strict RFC 2045 syntax, or a repeated parameter
- `no_boundary`: a multipart without a boundary
- `boundary_not_found`: a multipart with content but without its boundary; the content is in the part's `bodytext`, decoded but not split into parts
- `ambiguous_uuencode`: a uuencoded file, within another message, that decoders end at different lines; only its longest form was parsed as a message
- `malformed_header`: a part header line that is neither a header nor a fold; the part's body starts there
- `too_many_headers`: more header lines in all parts than `maxHeaderLines`; the rest were dropped
- `too_many_zeros`: uuencoded lines shorter than their length claims by more than 16 MiB in all; the rest got only the bytes they have
- `too_many_parts`: more parts than `maxMimeParts`; the rest went unparsed
- `too_deep`: parts nested deeper than `maxMimeDepth`, or messages than `maxMessageDepth`; the rest went unparsed

### `body.add_filter(fn)`

Registers a filter function invoked at `parse_end()` with the decoded body
buffer. Receives `(contentType, encoding, buf, contentDisposition)` and should
return a `Buffer` (or `undefined` to leave unchanged).

```js
body.add_filter((ct, enc, buf) => {
  if (/text\/plain/i.test(ct)) {
    return Buffer.from(buf.toString().toUpperCase())
  }
})
```

### `body.set_banner([textBanner, htmlBanner])`

Convenience method that adds a filter inserting banners at the end of
`text/plain` and `text/html` parts, except in a `multipart/signed`. HTML banners are wrapped in `<P>...</P>`
and inserted just before the `</body>` or `</html>` that ends the text, or else at its end.

```js
body.set_banner([
  'This message was scanned by AcmeSecurity.',
  '<em>This message was scanned by AcmeSecurity.</em>',
])
```

### `body.force_end()`

Forces attachment streams to emit `end` even if the parser is still in
`attachment` state. Used during connection teardown.

---

## `AttachmentStream`

A `Stream` subclass that buffers attachment data and supports backpressure via
`pause()` / `resume()`. Received from the `attachment_start` event.

```js
body.on('attachment_start', (ct, filename, part, stream) => {
  const chunks = []
  stream.on('data', (chunk) => chunks.push(chunk))
  stream.on('end', () => {
    const data = Buffer.concat(chunks)
    console.log(`${filename}: ${data.length} bytes`)
  })
  stream.pipe(fs.createWriteStream(`/tmp/${filename}`))
})
```

### `stream.pause()` / `stream.resume()`

Pauses and resumes data emission. Buffered chunks are held in memory until
resumed, up to `mailparser.attachment_max_buffered` bytes (default 64 MiB).
Exceeding the cap aborts the stream — it emits a single `error`, drops the
buffer, and ignores any further `emit_data` / `resume`. Tune per stream by
passing `{ maxPauseBuffered: bytes }` to the constructor.

### `stream.setEncoding('binary')`

Makes `data` events emit strings rather than Buffers. Only `'binary'` is
supported.

### `stream.connection`

Optional back-reference to the network socket. When set, `pause()` /
`resume()` also pause / resume the connection to provide true backpressure.

---

## `stream` export

Re-exports [`@haraka/message-stream`](https://github.com/haraka/message-stream),
a dual-mode write-then-read buffer for the raw RFC 2822 wire bytes.

```js
import { stream as MessageStream } from '@haraka/email-message'

const ms = new MessageStream(cfg, uuid)
ms.add_line('From: alice@example.com\r\n')
ms.add_line('\r\n')
ms.add_line('Body text\r\n')
await ms.add_line_end()
ms.pipe(socket, { dot_stuffed: true, ending_dot: true })
```

---

## `createAttachmentStream(header, options)` → `AttachmentStream`

Returns a new `AttachmentStream` for `header`. `options.logger` is as in `Header`.

```js
import { Header, createAttachmentStream } from '@haraka/email-message'

const s = createAttachmentStream(new Header())
s.on('end', () => console.log('attachment done'))
```

---

## Encoding support

`iconv-lite` handles most encodings. For rare legacy encodings not covered by
`iconv-lite` (e.g. `x-mac-cyrillic`, `koi8-r`), install the optional native
`iconv` binding:

```sh
npm install iconv
```

When the native binding is absent a `lognotice`-level message is emitted at
startup. Unrecognised encodings fall back to `Buffer.toString()` and
`body.body_encoding` is set to `broken//<enc>`.

---

<!-- leave these buried at the bottom of the document -->

[ci-img]: https://github.com/haraka/email-message/actions/workflows/ci.yml/badge.svg
[ci-url]: https://github.com/haraka/email-message/actions/workflows/ci.yml
[qlty-img]: https://qlty.sh/gh/haraka/projects/email-message/maintainability.svg
[qlty-url]: https://qlty.sh/gh/haraka/projects/email-message
[cov-img]: https://coveralls.io/repos/github/haraka/email-message/badge.svg
[cov-url]: https://coveralls.io/github/haraka/email-message
