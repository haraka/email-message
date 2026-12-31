import {
  Body,
  Header,
  createAttachmentStream,
  set_logger,
  stream as MessageStream,
} from '@haraka/email-message'

set_logger({ lognotice() {}, logerror() {}, logwarn() {} })

const header = new Header()
header.parse([
  'From: Alice <alice@example.com>\r\n',
  Buffer.from('Subject: Hi\r\n'),
])
header.add('X-Test', 'yes')
header.add_end('X-Last', 'end')
header.remove('X-Test')
const from: string = header.get('from')
const all: readonly string[] = header.get_all('received')
const decoded: string = header.get_decoded('subject')
const addrs = header.get_addresses('from')
const lines: readonly string[] = header.lines()
// @ts-expect-error frozen
lines.push('X: y')
const raw: string = header.toString()

const body = new Body(header)
body.add_filter((ct, enc, buf) =>
  ct === 'text/plain' ? Buffer.concat([buf, Buffer.from('--\n')]) : undefined,
)
body.set_banner(['text banner', '<p>html banner</p>'])
body.on(
  'attachment_start',
  (
    _ct: string,
    _filename: string,
    _part: Body,
    att: ReturnType<typeof createAttachmentStream>,
  ) => {
    att.setEncoding('binary')
    att.pipe(process.stdout)
  },
)
const out: Buffer | '' = body.parse_more('Hello\n')
// @ts-expect-error not a number
const bad: number = body.parse_more('Hello\n')
const rest: Buffer = body.parse_end()
const text: string = body.bodytext
const children: Body[] = body.children

const att = createAttachmentStream(header)
att.emit_data(Buffer.from('x'))
att.emit_end(true)
// @ts-expect-error only 'binary'
att.setEncoding('utf8')

const ms = new MessageStream({ main: {} }, 'id')
const done: Promise<void> = ms.add_line_end()

export {
  out,
  bad,
  from,
  all,
  decoded,
  addrs,
  lines,
  raw,
  rest,
  text,
  children,
  done,
}
