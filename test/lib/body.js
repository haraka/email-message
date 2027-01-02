import { describe, it } from 'node:test'
import assert from 'node:assert'
import iconv from 'iconv-lite'
import libqp from 'libqp'
import Body from '../../lib/body.js'
import logger from '../../lib/logger.js'

const _fill_body = (body, quote = '') => {
  // Body.bodytext retains the original received text before filters are
  // applied so the filtered text isn't tested against URIBLs, etc. Since we
  // want to test filter output, we pull out the parsed body parts that are
  // passed to the transaction.

  body.state = 'headers'
  body.parse_more(
    `Content-Type: multipart/alternative; boundary=${quote}abcdef${quote}\n`,
  )
  body.parse_more('From: =?US-ASCII*EN?Q?Keith_Moore?= <moore@cs.utk.edu>\n')
  body.parse_more('\n')
  body.parse_more('--abcdef\n')
  body.parse_more('Content-Type: text/plain; charset=UTF-8; format=flowed;\n')
  body.parse_more(' URL*0="ftp://";\n')
  body.parse_more(
    ' URL*1="cs.utk.edu/pub/moore/bulk-mailer/bulk-mailer.tar";\n',
  )
  body.parse_more(" title*=us-ascii'en-us'This%20is%20%2A%2A%2Afun%2A%2A%2A\n")
  body.parse_more('Content-Transfer-Encoding: quoted-printable\n')
  body.parse_more('\n')
  body.parse_more('Some text for your =\n')
  body.parse_more('testing pleasure.   \n')
  body.parse_more('Yup that was some text all right.\n')
  body.parse_more('\n')
  let text = body.parse_more('--abcdef\n')
  body.parse_more('Content-Type: text/html; charset=UTF-8;\n')
  body.parse_more(" title*0*=us-ascii'en'This%20is%20even%20more%20;\n")
  body.parse_more(' title*1*=%2A%2A%2Afun%2A%2A%2A%20;\n')
  body.parse_more(' title*2="isn\'t it!"\n')
  body.parse_more('Content-Disposition: inline; \n')
  body.parse_more(
    '  filename*0="marketron_lbasubmission_FTA Cricket Brentwood 3006445\n',
  )
  body.parse_more(' Jackso"; filename*1="n TN_08282017.xlsx"\n')
  body.parse_more('\n')
  body.parse_more('<p>This is some HTML, yo.<br>\n')
  body.parse_more("It's pretty rad.</p>\n")
  body.parse_more('\n')
  let html = body.parse_more('--abcdef--\n')
  body.parse_end()

  text = text
    .toString()
    .replace(/--abcdef\n$/, '')
    .trim()
  html = html
    .toString()
    .replace(/--abcdef--\n$/, '')
    .trim()

  return [text, html]
}

const _fill_empty_body = (body) => {
  body.state = 'headers'
  body.parse_more('Content-Type: multipart/alternative; boundary=abcdef\n')
  body.parse_more('\n')
  body.parse_more('--abcdef\n')
  body.parse_more('Content-Type: text/plain; charset=UTF-8; format=flowed;\n')
  body.parse_more('\n')
  let text = body.parse_more('--abcdef\n')
  body.parse_more('Content-Type: text/html; charset=UTF-8;\n')
  body.parse_more('\n')
  let html = body.parse_more('--abcdef--\n')
  body.parse_end()

  text = text
    .toString()
    .replace(/--abcdef\n$/, '')
    .trim()
  html = html
    .toString()
    .replace(/--abcdef--\n$/, '')
    .trim()

  return [text, html]
}

describe('body', () => {
  describe('parse_end', () => {
    it('takes a string last line on an empty body', () => {
      const end = new Body().parse_end('last\n')
      assert.ok(Buffer.isBuffer(end))
      assert.equal(end.toString(), 'last\n')
    })

    it('takes a string last line after body text', () => {
      const body = new Body()
      body.state = 'headers'
      body.parse_more('Content-Type: text/plain\n')
      body.parse_more('\n')
      body.parse_more('hello\n')
      const end = body.parse_end('last\n')
      assert.ok(Buffer.isBuffer(end))
      assert.equal(body.bodytext, 'hello\n')
    })
  })

  describe('basic', () => {
    it('children', () => {
      const body = new Body()
      _fill_body(body)

      assert.equal(body.children.length, 2)
    })

    it('correct mime parsing (#2548)', () => {
      const tests = [
        [
          'utf-8',
          '8-bit',
          Buffer.from('Grüße, Buß\n'),
          Buffer.from('Grüße, Buß\n'),
        ],
        [
          'utf-8',
          'quoted-printable',
          Buffer.from('Gr=C3=BC=C3=9Fe, Bu=C3=9F\n'),
          Buffer.from('Grüße, Buß\n'),
        ],
        [
          'utf-8',
          'base64',
          Buffer.from('R3LDvMOfZSwgQnXDnw==\n'),
          Buffer.from('Grüße, Buß'),
        ],
        [
          'iso-8859-2',
          '8-bit',
          Buffer.from([
            0x50, 0xf8, 0x69, 0x68, 0x6c, 0x61, 0xb9, 0x6f, 0x76, 0x61, 0x63,
            0xed, 0x20, 0xfa, 0x64, 0x61, 0x6a, 0x65, 0x0a,
          ]),
          Buffer.from('Přihlašovací údaje\n'),
        ],
        [
          'iso-8859-2',
          'quoted-printable',
          Buffer.from('P=F8ihla=B9ovac=ED =FAdaje\n'),
          Buffer.from('Přihlašovací údaje\n'),
        ],
        [
          'iso-8859-2',
          'base64',
          Buffer.from('UPhpaGxhuW92YWPtIPpkYWplCgo=\n'),
          Buffer.from('Přihlašovací údaje\n\n'),
        ],
        [
          'utf-8',
          '8-bit',
          Buffer.from('どうぞ宜しくお願い申し上げます'),
          Buffer.from('どうぞ宜しくお願い申し上げます'),
        ],
      ]

      for (const data of tests) {
        const body = new Body()
        body.add_filter(() => {})

        const lines = [
          'Content-type: multipart/alternative;\n',
          ' boundary=------------D0A00162984CC178E2583417\n',
          '\n',
          'This is a multi-part message in MIME format.\n',
          '--------------D0A00162984CC178E2583417\n',
          `Content-Type: text/plain; charset=${data[0]}; format=flowed\n`,
          `Content-Transfer-Encoding: ${data[1]}\n`,
          '\n',
          data[2],
          '--------------D0A00162984CC178E2583417--',
        ]
        body.state = 'headers' // HACK
        for (const line of lines) {
          body.parse_more(line)
        }
        body.parse_end()

        assert.equal(
          data[3],
          body.children[0].bodytext,
          `charset: ${data[0]}, encoding: ${data[1]}`,
        )
      }
    })

    for (const [label, contentType, expected] of [
      [
        'x-charset decoy',
        'text/plain; x-charset=koi8-r; charset=iso-8859-1',
        'iso-8859-1',
      ],
      [
        'decoy inside a quoted parameter',
        'text/plain; name="charset=koi8-r"',
        'UTF-8',
      ],
      ['QP-encoded value', 'text/plain; charset=3D"iso-8859-1"', 'iso-8859-1'],
      [
        'RFC 2231 value',
        "text/plain; charset*=us-ascii''iso-8859-1",
        'iso-8859-1',
      ],
      [
        'CR/LF in an RFC 2231 value',
        "text/plain; charset*=utf-8''x%0D%0Aforged",
        'UTF-8',
      ],
    ]) {
      it(`body charset: ${label}`, () => {
        const body = new Body()
        body.state = 'headers' // HACK
        for (const line of [
          `Content-Type: ${contentType}\n`,
          '\n',
          'caf\xe9\n',
        ]) {
          body.parse_more(Buffer.from(line, 'binary'))
        }
        body.parse_end()
        assert.equal(body.body_encoding, expected)
      })
    }

    it('parse_start with invalid CTE', () => {
      const body = new Body()
      body.header.add('Content-Transfer-Encoding', 'invalid-cte')
      body.parse_more('\n') // Transition to body
      assert.equal(body.state, 'body')
    })

    it('parse_attachment large data', () => {
      const body = new Body()
      body.header.add('Content-Type', 'application/octet-stream')
      body.parse_more('\n')

      // buf_siz is 65536
      const large = Buffer.alloc(70000, 'a')
      body.on('attachment_start', (ct, fn, part, stream) => {
        stream.on('data', (chunk) => {
          assert.equal(chunk.length, 70000)
        })
      })
      body.parse_more(large)
    })

    it('decode_base64 with small chunks', () => {
      const body = new Body()
      const data = body.decode_base64(Buffer.from('YQ==')) // 'a'
      assert.equal(data.toString(), 'a')
    })
  })

  describe('banners', () => {
    it('banner', () => {
      const body = new Body()
      body.set_banner(['A text banner', 'An HTML banner'])
      const parts = _fill_body(body)

      assert.ok(/A text banner$/.test(parts[0]))
      assert.ok(/<P>An HTML banner<\/P>$/.test(parts[1]))
    })

    it('insert_banner', () => {
      let content_type
      let buf
      let new_buf
      const enc = 'UTF-8'

      const body = new Body()
      const banners = ['textbanner', 'htmlbanner']

      body.set_banner(banners)
      const insert_banners_fn = body.filters[0]

      content_type = 'text/html'
      buf = Buffer.from('winter </html>')
      new_buf = insert_banners_fn(content_type, enc, buf)
      assert.equal(
        new_buf.toString(),
        'winter <P>htmlbanner</P></html>',
        'html banner looks ok',
      )

      content_type = 'text/plain'
      buf = Buffer.from('winter')
      new_buf = insert_banners_fn(content_type, enc, buf)
      assert.equal(
        new_buf.toString(),
        'winter\ntextbanner\n',
        'text banner looks ok',
      )
    })

    for (const [label, html, expected] of [
      ['ends in a multi-byte character', 'café', 'café<P>B</P>'],
      ['ends in CRLF', 'hello\r\n', 'hello<P>B</P>\r\n'],
      ['is empty', '', '<P>B</P>'],
    ]) {
      it(`insert_banner without a closing tag appends when the html ${label}`, () => {
        const body = new Body()
        body.set_banner(['T', 'B'])
        const out = body.filters[0]('text/html', 'UTF-8', Buffer.from(html))
        assert.equal(out.toString(), expected)
      })
    }

    for (const charset of ['utf-8', 'utf-16le']) {
      for (const [html, expected] of [
        ['<body>x</body></html>\r\n', '<body>x<P>B</P></body></html>\r\n'],
        ['x</BODY >\n</HTML>', 'x<P>B</P></BODY >\n</HTML>'],
        [
          '<script>"</body>"</script>x</body></html>',
          '<script>"</body>"</script>x<P>B</P></body></html>',
        ],
        ['<!--</body>-->x', '<!--</body>-->x<P>B</P>'],
        ['x</body></html><p>y</p>', 'x</body></html><p>y</p><P>B</P>'],
      ]) {
        it(`puts the banner at the end of ${charset} ${JSON.stringify(html)}`, () => {
          const body = new Body()
          body.set_banner(['T', 'B'])
          const encoding = charset === 'utf-8' ? 'utf8' : 'utf16le'
          const out = body.filters[0](
            'text/html',
            charset,
            Buffer.from(html, encoding),
          )
          assert.equal(out.toString(encoding), expected)
        })
      }
    }

    const parse_utf16 = (text, setup) => {
      const body = new Body()
      setup?.(body)
      body.state = 'headers'
      const out = ['Content-Type: text/html; charset=utf-16\n', '\n', text].map(
        (line) => body.parse_more(Buffer.from(line)),
      )
      out.push(body.parse_end())
      return { body, out: Buffer.concat(out.map((o) => Buffer.from(o))) }
    }
    const set_banner = (body) => body.set_banner(['T', 'B'])

    for (const html of ['http://a.com\n', 'http://a.com café\n', 'hi\n']) {
      it(`reads UTF-8 labelled UTF-16: ${JSON.stringify(html)}`, () => {
        if (html.length > 8) {
          assert.equal(parse_utf16(html).body.bodytext, html)
        }
        const { out } = parse_utf16(html, set_banner)
        assert.ok(out.toString().endsWith(`${html.trim()}<P>B</P>\n`))
      })
    }

    it('one odd byte does not hide ASCII labelled UTF-16', () => {
      const html = Buffer.from('http://evil.example/ \xff\x01\n', 'latin1')
      assert.match(parse_utf16(html).body.bodytext, /^http:\/\/evil\.example\//)
    })

    it('adds a banner to UTF-16 without a NUL, but with a mark', () => {
      const body = new Body()
      body.set_banner(['T', 'B'])
      const text = Buffer.from('\ufeff中文', 'utf16le')
      const out = body.filters[0]('text/plain', 'utf-16', text)
      assert.equal(out.toString('utf16le'), '\ufeff中文\nT\n')
    })

    it('leaves 8-bit text that is labelled UTF-16 as received', () => {
      const html = Buffer.from('\xe9\xe8\xea\xeb\xe9\n', 'latin1')
      const { out } = parse_utf16(html, set_banner)
      assert.ok(out.subarray(-html.length).equals(html))
    })

    it('reads UTF-16 in the byte order of its mark, or little-endian', () => {
      const text = `http://a.com/ ${'\u4e00'.repeat(50)}\n`
      const littleEndian = Buffer.from(text, 'utf16le')
      const bigEndian = Buffer.from(`\ufeff${text}`, 'utf16le').swap16()
      for (const bytes of [littleEndian, bigEndian]) {
        assert.equal(parse_utf16(bytes).body.bodytext, text)
      }
    })

    it('reads real UTF-16 by its label', () => {
      for (const html of ['<p>中文</p>\n', '\ufeff中文中文']) {
        const { body } = parse_utf16(Buffer.from(html, 'utf16le'))
        assert.equal(body.bodytext, html.replace('\ufeff', ''))
      }
    })

    it('insert_banner: html insertion', () => {
      const body = new Body()
      body.header.add('Content-Type', 'text/html')
      body.set_banner(['TEXT', 'HTML'])
      body.parse_more(Buffer.from('<html><body>old</body></html>'))
      // The filter is applied in parse_end or when parse_body is called if filters present
      // Actually parse_body returns '' if filters are present.
      body.parse_end()
      assert.ok(body.bodytext.includes('<P>HTML</P>'))
    })

    it('_get_html_insert_position', () => {
      const body = new Body()
      // private helper used by insert_banner
      body.header.add('Content-Type', 'text/html')
      body.set_banner(['TEXT', 'HTML'])

      // Case: empty buf
      body.parse_end()

      // Case: buf without </body>
      const body2 = new Body()
      body2.header.add('Content-Type', 'text/html')
      body2.set_banner(['TEXT', 'HTML'])
      body2.parse_more(Buffer.from('<html>no body tag</html>'))
      body2.parse_end()
      assert.ok(body2.bodytext.includes('<P>HTML</P>'))
    })

    it('insert_banner: invalid encoding', () => {
      const body = new Body()
      body.header.add('Content-Type', 'text/plain')
      body.set_banner(['BANNER', 'BANNER'])
      // This will trigger the catch block in insert_banner because iconv-lite
      // doesn't support 'invalid-enc'
      const buf = Buffer.from('hello')
      body.parse_more(buf)
      // We can't easily check the log here without mocking logger,
      // but we trigger the code.
      body.parse_end()
    })

    it('insert_banner: empty buffer', () => {
      let content_type
      let new_buf
      const enc = 'UTF-8'

      const body = new Body()
      const banners = ['textbanner', 'htmlbanner']

      body.set_banner(banners)
      const insert_banners_fn = body.filters[0]

      content_type = 'text/html'
      const empty_buf = Buffer.from('')
      new_buf = insert_banners_fn(content_type, enc, empty_buf)
      assert.equal(
        new_buf.toString(),
        '<P>htmlbanner</P>',
        'empty html part gets a banner',
      )

      content_type = 'text/plain'
      new_buf = insert_banners_fn(content_type, enc, empty_buf)
      assert.equal(
        new_buf.toString(),
        '\ntextbanner\n',
        'empty text part gets a banner',
      )
    })

    it('insert_banner: empty body', () => {
      const body = new Body()
      const banners = ['textbanner', 'htmlbanner']

      body.set_banner(banners)
      const results = _fill_empty_body(body)

      assert.equal(results[0], banners[0])
      assert.equal(results[1], `<P>${banners[1]}</P>`)
    })
  })

  describe('filters', () => {
    it('empty', () => {
      const body = new Body()
      body.add_filter(() => {})
      const parts = _fill_body(body)

      assert.ok(/Some text/.test(parts[0]))
      assert.ok(/This is some HTML/.test(parts[1]))
    })

    it('empty filter', () => {
      const body = new Body()
      body.header.add('Content-Type', 'text/plain')
      body.add_filter((ct, enc, buf) => {
        return Buffer.concat([buf, Buffer.from('filtered')])
      })
      // No parse_more called, so #bodyTextEncodedPos is 0
      const result = body.parse_end()
      assert.ok(result.toString().includes('filtered'))
    })

    it('search/replace', () => {
      const body = new Body()
      body.add_filter((ct) => {
        if (/^text\/plain/.test(ct)) {
          return Buffer.from('TEXT FILTERED')
        } else if (/text\/html/.test(ct)) {
          return Buffer.from('<p>HTML FILTERED</p>')
        }
      })
      const parts = _fill_body(body)

      assert.equal(parts[0], 'TEXT FILTERED')
      assert.equal(parts[1], '<p>HTML FILTERED</p>')
    })

    it('passes contentDisposition as 4th arg to filters on non-empty bodies', () => {
      const seen = []
      const body = new Body()
      body.header.add('Content-Type', 'text/plain')
      // `inline` keeps the part in the body path (not attachment), so the
      // non-empty filter loop in parse_end runs.
      body.header.add('Content-Disposition', 'inline')
      body.add_filter((ct, enc, buf, cd) => {
        seen.push({ ct, cd })
        return buf
      })
      body.parse_more('hello world\n')
      body.parse_end()

      assert.equal(seen.length, 1)
      assert.match(seen[0].ct, /text\/plain/)
      assert.equal(seen[0].cd, 'inline')
    })

    it('regression: duplicate multi-part preamble when filters added', () => {
      const body = new Body()
      body.add_filter(() => {})

      let lines = []

      body.state = 'headers' // HACK
      ;[
        'Content-Type: multipart/mixed; boundary=abcd\n',
        '\n',
        'This is a multi-part message in MIME format.\n',
        '--abcd\n',
        'Content-Type: text/plain\n',
        '\n',
        'Testing, 1, 2, 3.\n',
        '--abcd--\n',
      ].forEach((line) => {
        lines.push(body.parse_more(line))
      })
      lines.push(body.parse_end())

      // Ignore blank lines.
      lines = lines.filter((l) => l.toString().trim())

      let dupe = false
      let line
      while ((line = lines.pop())) {
        lines.forEach((l) => {
          dupe = dupe || line === l
        })
      }

      assert.ok(!dupe, 'no duplicate lines found')
    })
  })

  describe('rfc2231', () => {
    it('multi-value', () => {
      const body = new Body()
      _fill_body(body)

      assert.ok(
        body.children[0].header
          .get_decoded('content-type')
          .indexOf(
            'url="ftp://cs.utk.edu/pub/moore/bulk-mailer/bulk-mailer.tar"',
          ) > 0,
      )
      assert.ok(
        body.children[1].header
          .get_decoded('content-disposition')
          .indexOf(
            'filename="marketron_lbasubmission_FTA Cricket Brentwood 3006445 Jackson TN_08282017.xlsx"',
          ) > 0,
      )
    })

    it('enc-and-lang', () => {
      const body = new Body()
      _fill_body(body)

      assert.ok(
        body.children[0].header
          .get_decoded('content-type')
          .indexOf('title="This is ***fun***"') > 0,
      )
    })

    it('multi-value-enc-and-lang', () => {
      const body = new Body()
      _fill_body(body)

      assert.ok(
        body.children[1].header
          .get_decoded('content-type')
          .indexOf('title="This is even more ***fun*** isn\'t it!"') > 0,
      )
    })
  })

  describe('boundaries', () => {
    it('with-quotes', () => {
      const body = new Body()
      _fill_body(body, '"')

      assert.equal(body.children.length, 2)
    })

    it('without-quotes', () => {
      const body = new Body()
      _fill_body(body, '')

      assert.equal(body.children.length, 2)
    })

    it('with-bad-quotes', () => {
      const body = new Body()
      _fill_body(body, "'")

      assert.equal(body.children.length, 0)
    })

    it('propagates depth to sibling Bodies (S2: max_mime_depth not reset per sibling)', () => {
      // With maxMimeDepth=1, the first sibling inside `outer` is at depth 1
      // and so its own nested multipart should hit the cap. With the
      // depth-reset bug, the *second* sibling came back at depth 0 and
      // could re-nest one level deeper, defeating the guard.
      const body = new Body(undefined, { maxMimeDepth: 1 })
      body.state = 'headers'
      body.parse_more('Content-Type: multipart/mixed; boundary=outer\n')
      body.parse_more('\n')
      for (const tag of ['', 'b']) {
        body.parse_more('--outer\n')
        body.parse_more(`Content-Type: multipart/mixed; boundary=L1${tag}\n`)
        body.parse_more('\n')
        body.parse_more(`--L1${tag}\n`)
        body.parse_more('Content-Type: text/plain\n')
        body.parse_more('\n')
        body.parse_more('leaf\n')
        body.parse_more(`--L1${tag}--\n`)
      }
      body.parse_more('--outer--\n')
      body.parse_end()

      assert.equal(body.children.length, 2, 'two siblings inside outer')
      assert.equal(body.children[0].children.length, 0, 'first sibling capped')
      assert.equal(
        body.children[1].children.length,
        0,
        'second sibling also capped',
      )
    })

    it('does not split on a boundary-lookalike prefix line', () => {
      const body = new Body()
      body.state = 'headers'
      body.parse_more('Content-Type: multipart/alternative; boundary=abc\n')
      body.parse_more('\n')
      body.parse_more('--abc\n')
      body.parse_more('Content-Type: text/plain\n')
      body.parse_more('\n')
      body.parse_more('first line\n')
      body.parse_more('--abcXYZ\n') // boundary lookalike — must NOT split
      body.parse_more('second line\n')
      body.parse_more('--abc--\n')
      body.parse_end()

      assert.equal(body.children.length, 1)
      assert.match(body.children[0].bodytext, /first line/)
      assert.match(body.children[0].bodytext, /second line/)
    })
  })

  describe('contained messages', () => {
    const run = (lines, { setup, options, eol = '\n' } = {}) => {
      const body = new Body(undefined, options)
      const events = []
      const files = {}
      body.on('mime_defect', (d) => events.push(d))
      body.on('attachment_start', (ct, name, part, stream) => {
        const chunks = []
        stream.on('data', (d) => chunks.push(d))
        stream.on('end', () => (files[name] = Buffer.concat(chunks).toString()))
      })
      setup?.(body)
      body.state = 'headers'
      const input = lines.map((l) => `${l}${eol}`).join('')
      let output = ''
      for (const line of input.match(/[^\n]*\n/g))
        output += body.parse_more(line)
      output += body.parse_end()
      return { body, events, files, input, output }
    }

    const message = [
      'From: a@example.com',
      'Subject: inner',
      'Content-Type: multipart/mixed; boundary=in',
      '',
      '--in',
      'Content-Type: text/plain',
      '',
      'hello',
      '--in',
      'Content-Type: application/octet-stream',
      'Content-Disposition: attachment; filename=evil.exe',
      'Content-Transfer-Encoding: base64',
      '',
      'TVo=',
      '--in--',
    ]
    const base64 = Buffer.from(message.join('\r\n')).toString('base64')
    const wrapped = base64.match(/.{1,75}/g)
    const rfc822 = 'Content-Type: message/rfc822'
    const cte = (enc) => `Content-Transfer-Encoding: ${enc}`
    const forward = (headers, content) => [
      'Content-Type: multipart/mixed; boundary=out',
      '',
      '--out',
      'Content-Type: text/plain',
      '',
      'see below',
      '--out',
      ...headers,
      '',
      ...content,
      '--out--',
    ]

    for (const [name, headers, content] of [
      ['inline', [rfc822], message],
      ['message/global', ['Content-Type: message/global'], message],
      ['in base64', [rfc822, cte('base64')], wrapped],
      ['in one line of base64', [rfc822, cte('base64')], [base64]],
      [
        'in unpadded base64',
        [rfc822, cte('base64')],
        [base64.replace(/=+$/, '')],
      ],
      [
        'in quoted-printable',
        [rfc822, cte('quoted-printable')],
        message.flatMap((l) => {
          const qp = l.replaceAll('=', '=3D')
          return l.length > 9 ? [`${qp.slice(0, 9)}=`, qp.slice(9)] : [qp]
        }),
      ],
      [
        'after an mbox separator',
        [rfc822],
        ['From a@example.com Thu Jan 1', ...message],
      ],
      ['that is truncated', [rfc822], message.slice(0, -1)],
    ]) {
      for (const disposition of ['inline', 'attachment; filename=fwd.eml']) {
        for (const eol of ['\n', '\r\n']) {
          it(`finds the parts of a message ${name}, ${disposition}, ${JSON.stringify(eol)}`, () => {
            const { body, events, files, input, output } = run(
              forward(
                [...headers, `Content-Disposition: ${disposition}`],
                content,
              ),
              { eol },
            )
            assert.deepEqual(events, [])
            assert.equal(files['evil.exe'], 'MZ')
            const part = body.children[1]
            assert.equal(part.children.length, 1)
            assert.equal(part.children[0].header.get('subject').trim(), 'inner')
            assert.equal(part.children[0].children[0].bodytext.trim(), 'hello')
            assert.equal(output, input)
            if (disposition === 'inline') {
              assert.match(part.bodytext, /^Subject: inner\r?$/m)
            } else {
              assert.match(files['fwd.eml'], /^Subject: inner\r?$/m)
            }
          })
        }
      }
    }

    it('parses the parts of a digest that have no Content-Type as messages', () => {
      const { files, body } = run([
        'Content-Type: multipart/digest; boundary=out',
        '',
        '--out',
        '',
        ...message,
        '--out',
        'Content-Type: text/plain',
        '',
        ...message,
        '--out--',
      ])
      assert.equal(files['evil.exe'], 'MZ')
      assert.deepEqual(
        body.children.map((c) => c.children.length),
        [1, 0],
      )
    })

    it('does not parse other message types', () => {
      const { body } = run(
        forward(['Content-Type: message/delivery-status'], message),
      )
      assert.equal(body.children[1].children.length, 0)
    })

    it('leaves contained messages out of filters and banners', () => {
      const types = []
      const { input, output, body } = run(forward([rfc822], message), {
        setup: (b) => {
          b.add_filter((ct) => void types.push(ct))
          b.set_banner(['BANNER', '<b>BANNER</b>'])
        },
      })
      assert.deepEqual(types, [
        'text/plain',
        'message/rfc822',
        'multipart/mixed; boundary=out',
      ])
      assert.equal(output.match(/BANNER/g).length, 1)
      assert.equal(output.replace(/\nBANNER\n/, ''), input)
      assert.equal(body.children[1].children[0].children[0].bodytext, 'hello\n')
    })

    it('reports the defects and boundaries of a contained message', () => {
      let boundaries = 0
      const { events } = run(
        forward([rfc822], ['Content-Type: multipart/mixed', '', 'x']),
        { setup: (b) => b.on('mime_boundary', () => boundaries++) },
      )
      assert.deepEqual(events, ['no_boundary'])
      assert.equal(boundaries, 2)
      run(forward([rfc822], message), {
        setup: (b) => b.on('mime_boundary', () => boundaries++),
      })
      assert.equal(boundaries, 6)
    })

    const nested = (n) => Array(n).fill([rfc822, '']).flat()

    it('keeps the text of nested messages once', () => {
      const { body, files } = run([...nested(3), ...message])
      assert.equal(files['evil.exe'], 'MZ')
      const [second] = body.children
      const [third] = second.children
      assert.match(body.bodytext, /hello/)
      assert.equal(second.bodytext + third.bodytext, '')
      assert.equal(third.children[0].children[0].bodytext, 'hello\n')
    })

    for (const options of [{ maxMessageDepth: 5 }, { maxMimeDepth: 5 }]) {
      it(`caps messages in messages with ${JSON.stringify(options)}`, () => {
        const deep = run([...nested(6), ...message], { options })
        assert.deepEqual(deep.events, ['too_deep'])
        assert.deepEqual(deep.files, {})
        assert.equal(deep.output, deep.input)
      })
    }

    it('allows as many messages in messages as maxMessageDepth', () => {
      const { events, files } = run([...nested(5), ...message], {
        options: { maxMessageDepth: 5 },
      })
      assert.deepEqual(events, [])
      assert.equal(files['evil.exe'], 'MZ')
    })

    it('counts messages against the part cap', () => {
      const { events, files } = run(
        forward([`${rfc822}; name=fwd.eml`], message),
        {
          options: { maxMimeParts: 2 },
        },
      )
      assert.deepEqual(events, ['too_many_parts'])
      assert.deepEqual(files, {})
    })

    for (const from of ['From : a@example.com', 'From: a@example.com']) {
      it(`keeps a first header written as ${from}`, () => {
        const { body } = run([rfc822, '', from, ' (x)', 'Subject: s', '', 'hi'])
        const { header } = body.children[0]
        assert.equal(header.get('from').trim(), 'a@example.com\n (x)')
        assert.equal(header.get('subject').trim(), 's')
      })
    }

    it('keeps the connection paused until each of its attachments resumes', () => {
      const calls = []
      const connection = {
        pause: () => calls.push('pause'),
        resume: () => calls.push('resume'),
      }
      const streams = []
      const body = new Body()
      body.on('attachment_start', (ct, name, part, stream) => {
        stream.connection = connection
        stream.pause()
        streams.push(stream)
      })
      body.state = 'headers'
      const lines = forward(
        [`${rfc822}; name=fwd.eml`, 'Content-Disposition: attachment'],
        message,
      )
      for (const line of lines) body.parse_more(`${line}\n`)
      body.parse_end()
      assert.deepEqual(calls, ['pause', 'pause'])
      streams[1].resume()
      assert.deepEqual(calls, ['pause', 'pause'])
      streams[0].resume()
      assert.deepEqual(calls, ['pause', 'pause', 'resume'])
    })

    it('an attachment paused at its end does not hold up the next one', () => {
      // as haraka-plugin-attachment does it
      const calls = []
      const connection = {
        pause: () => calls.push('pause'),
        resume: () => calls.push('resume'),
      }
      const body = new Body()
      body.on('attachment_start', (ct, name, part, stream) => {
        stream.on('data', () => {})
        stream.once('end', () => stream.pause())
        if (name !== 'a.zip') return
        stream.connection = connection
        stream.pause()
        stream.resume()
      })
      body.state = 'headers'
      for (const line of [
        'Content-Type: multipart/mixed; boundary=b',
        '',
        '--b',
        'Content-Type: image/png',
        '',
        'x',
        '--b',
        'Content-Type: application/zip; name=a.zip',
        '',
        'PK',
      ]) {
        body.parse_more(`${line}\n`)
      }
      assert.deepEqual(calls, ['pause', 'resume'])
    })

    for (const disposition of ['inline', 'attachment; filename=fwd.eml']) {
      it(`force_end passes on the end of an encoded message, ${disposition}`, () => {
        const files = {}
        const body = new Body()
        body.on('attachment_start', (ct, name, part, stream) => {
          files[name] = ''
          stream.on('data', (d) => (files[name] += d))
          stream.on('end', () => (files[name] += '|end'))
        })
        body.state = 'headers'
        const inner =
          'Content-Type: application/x; name=evil.exe\n\nMZ-payloads'
        const encoded = Buffer.from(inner).toString('base64').replace(/=+$/, '')
        assert.notEqual(encoded.length % 4, 0)
        for (const line of [
          rfc822,
          cte('base64'),
          `Content-Disposition: ${disposition}`,
          '',
          encoded,
        ]) {
          body.parse_more(`${line}\n`)
        }
        body.force_end()
        assert.equal(files['evil.exe'], 'MZ-payloads|end')
      })
    }

    it('force_end after parse_end leaves a paused attachment for its consumer', () => {
      let stream
      let data = ''
      const body = new Body()
      body.on('attachment_start', (ct, name, part, s) => {
        stream = s
        s.pause()
      })
      body.state = 'headers'
      for (const line of [
        rfc822,
        '',
        'Content-Type: application/zip',
        '',
        'PK',
      ]) {
        body.parse_more(`${line}\n`)
      }
      body.parse_end()
      body.force_end()
      stream.on('data', (d) => (data += d))
      stream.on('end', () => (data += '|end'))
      stream.resume()
      assert.equal(data, 'PK\n|end')
    })

    it('force_end ends a paused attachment of a contained message', () => {
      let ends = 0
      const body = new Body()
      body.on('attachment_start', (ct, name, part, stream) => {
        stream.on('end', () => ends++)
        stream.pause()
      })
      body.state = 'headers'
      const lines = forward([rfc822], message.slice(0, -1)).slice(0, -1)
      for (const line of lines) body.parse_more(`${line}\n`)
      body.force_end()
      assert.equal(ends, 1)
    })
  })

  describe('unparsed content', () => {
    const parse = (lines, options) => {
      const body = new Body(undefined, options)
      const events = []
      body.on('mime_defect', (d) => events.push(d))
      body.state = 'headers'
      for (const line of lines) body.parse_more(`${line}\n`)
      body.parse_end()
      return { body, events }
    }
    const multipart = ['Content-Type: multipart/mixed; boundary=b', '']

    it('emits boundary_not_found for content without the boundary', () => {
      const { events } = parse([...multipart, '', 'http://example.com/'])
      assert.deepEqual(events, ['boundary_not_found'])
    })

    const TWO_TYPES = [
      'Content-Type: multipart/alternative; boundary="--b"',
      'Content-Type: text/html; charset=koi8-r',
    ]
    for (const [name, lines, expected] of [
      ['as it is', ['', '<a href="http://a.com">', '', 'x'], undefined],
      [
        'before a closing delimiter',
        ['', 'http://a.com', '----b--'],
        'http://a.com\n',
      ],
      [
        'that is base64',
        [
          'Content-Transfer-Encoding: base64',
          '',
          'aHR0cDov',
          'L2EuY29t',
          '----b--',
        ],
        'http://a.com',
      ],
      [
        'that is quoted-printable',
        [
          'Content-Transfer-Encoding: quoted-printable',
          '',
          'http:=',
          '//a.com=F0',
        ],
        'http://a.comП\n',
      ],
    ]) {
      it(`keeps content without the boundary, ${name}`, () => {
        const { body, events } = parse([...TWO_TYPES, ...lines])
        assert.ok(events.includes('boundary_not_found'))
        assert.equal(
          body.bodytext,
          expected ?? `${lines.slice(1).join('\n')}\n`,
        )
      })
    }

    it('keeps 8-bit content without the boundary, labelled UTF-16', () => {
      const { body } = parse([
        TWO_TYPES[0],
        'Content-Type: text/html; charset=utf-16',
        '',
        'http://a.com',
      ])
      assert.equal(body.bodytext, 'http://a.com\n')
    })

    it('keeps content without the boundary in a nested multipart', () => {
      const { body } = parse([
        ...multipart,
        '',
        '--b',
        'Content-Type: multipart/alternative; boundary=c',
        '',
        'http://a.com',
        '--b',
        '',
        'next',
        '--b--',
      ])
      assert.deepEqual(
        body.children.map(({ bodytext }) => bodytext),
        ['http://a.com\n', 'next\n'],
      )
    })

    it('keeps no preamble that the boundary follows', () => {
      const { body } = parse([...multipart, '', 'pre', '--b', '', 'x', '--b--'])
      assert.equal(body.bodytext, '')
    })

    it('passes content without the boundary on, apart from filters', () => {
      const body = new Body()
      body.add_filter((ct, enc, buf) => buf)
      body.set_banner(['BANNER', 'BANNER'])
      body.state = 'headers'
      const lines = [...TWO_TYPES, '', 'http://a.com', '----b--']
      let out = ''
      for (const line of lines) out += body.parse_more(`${line}\n`)
      assert.equal(out + body.parse_end(), `${lines.join('\n')}\n`)
    })

    for (const [name, lines] of [
      ['returned headers', []],
      ['blank lines', ['', ' ']],
      ['a preamble', ['This is MIME', '--b', '', 'x', '--b--']],
    ]) {
      it(`accepts a multipart with ${name}`, () => {
        assert.deepEqual(parse([...multipart, ...lines]).events, [])
      })
    }

    it('caps the header lines of all parts together', () => {
      const part = ['--b', 'A: 1', 'B: 2', '', 'x']
      const lines = [...multipart, ...part, ...part, ...part, '--b--']
      const { body, events } = parse(lines, { maxHeaderLines: 4 })
      assert.deepEqual(events, ['too_many_headers'])
      assert.deepEqual(
        body.children.map((c) => c.header.header_list.length),
        [2, 1, 0],
      )
      assert.equal(body.children[2].bodytext, 'x\n')
      assert.deepEqual(parse(lines, { maxHeaderLines: 7 }).events, [])
    })

    for (const charset of ['hex', 'base64', 'BASE-64', 'h.e_x']) {
      it(`reads text with charset=${charset}, which is no charset, as UTF-8`, () => {
        const { body } = parse([
          `Content-Type: text/html; charset=${charset}`,
          '',
          'http://example.com/é',
        ])
        assert.equal(body.bodytext, 'http://example.com/é\n')
      })
    }

    it('logs a Content-Transfer-Encoding on one line, escaped', (t) => {
      const logged = []
      t.mock.method(logger, 'logwarn', (msg) => logged.push(msg))
      parse([
        'Content-Transfer-Encoding: x',
        ' [CRIT] forged \x1b[31m',
        '',
        'x',
      ])
      assert.equal(logged.length, 1)
      assert.doesNotMatch(logged[0], /[\n\x1b]/) // eslint-disable-line no-control-regex
    })
  })

  describe('delivered mail', () => {
    const run = (lines, setup) => {
      const body = new Body()
      setup(body)
      body.state = 'headers'
      const out = lines.map((line) =>
        body.parse_more(Buffer.isBuffer(line) ? line : `${line}\n`),
      )
      out.push(body.parse_end())
      return { body, output: Buffer.concat(out.map((o) => Buffer.from(o))) }
    }
    const banner = (body) => body.set_banner(['BANNER', 'HTML'])
    const between = (headers, content) => [
      'Content-Type: multipart/mixed; boundary=out',
      '',
      '--out',
      ...headers,
      ...content,
      '--out',
      'Content-Type: application/x',
      '',
      'x',
      '--out--',
    ]
    // the lines that replace a part's own
    const partOf = (headers, content) => {
      const { output } = run(between(headers, content), banner)
      const [, part] = output.toString().split(/^--out\n/m)
      return part.slice(`${headers.join('\n')}\n`.length)
    }

    for (const [name, headers, expected] of [
      ['html', ['Content-Type: text/html'], '\n<P>HTML</P>\n'],
      ['text', ['Content-Type: text/plain'], '\n\nBANNER\n'],
      [
        'base64',
        ['Content-Type: text/html', 'Content-Transfer-Encoding: base64'],
        `\n${Buffer.from('<P>HTML</P>').toString('base64')}\n`,
      ],
      [
        'quoted-printable',
        [
          'Content-Type: text/plain',
          'Content-Transfer-Encoding: quoted-printable',
        ],
        '\n\nBANNER\n',
      ],
    ]) {
      it(`a banner in an empty ${name} part leaves the next boundary on its own line`, () => {
        assert.equal(partOf(headers, ['']), expected)
      })
    }

    it('a filtered part without a final line break leaves the next boundary on its own line', () => {
      const { output } = run(
        between(['Content-Type: text/plain'], ['', 'a']),
        (b) =>
          b.add_filter((ct) =>
            /plain/.test(ct) ? Buffer.from('b') : undefined,
          ),
      )
      assert.match(output.toString(), /\n\nb\n--out\n/)
    })

    it('puts no banner in the headers of a part without a body', () => {
      assert.equal(partOf(['Content-Type: text/html'], []), '')
    })

    it('keeps raw 8-bit characters in quoted-printable text', () => {
      const { body, output } = run(
        [
          'Content-Type: text/plain; charset=utf-8',
          'Content-Transfer-Encoding: quoted-printable',
          '',
          Buffer.from('café 中 =C3=A9\n'),
        ],
        banner,
      )
      assert.equal(body.bodytext, 'café 中 é\n\nBANNER\n')
      assert.match(
        output.toString(),
        /\n\ncaf=C3=A9 =E4=B8=AD =C3=A9\n\nBANNER\n$/,
      )
    })

    it('leaves the messages of a digest out of banners', () => {
      const lines = [
        'Content-Type: multipart/digest; boundary=d',
        '',
        '--d',
        '',
        'Content-Type: text/html',
        '',
        '<p>x</p>',
        '--d--',
      ]
      const { body, output } = run(lines, banner)
      assert.equal(output.toString(), lines.map((l) => `${l}\n`).join(''))
      assert.equal(body.children[0].ct, 'message/rfc822')
    })

    for (const [enc, content] of [
      ['quoted-printable', ['hello =C3=A9 =', 'world', '=61 ']],
      ['base64', ['SGVs', 'bG8gd29y', 'bGQK']],
      ['7bit', ['hello', 'world']],
    ]) {
      const lines = [
        'Content-Type: text/plain',
        `Content-Transfer-Encoding: ${enc}`,
        '',
        ...content,
      ]
      for (const [what, filter] of [
        ['returns nothing', () => {}],
        ['returns the same content', (ct, e, buf) => Buffer.from(buf)],
      ]) {
        it(`a filter that ${what} leaves ${enc} text as it was`, () => {
          const { output } = run(lines, (b) => b.add_filter(filter))
          assert.equal(output.toString(), lines.map((l) => `${l}\n`).join(''))
        })
      }

      it(`applies a filter that changes ${enc} text in place`, () => {
        const { body } = run(lines, (b) =>
          b.add_filter((ct, e, buf) => void buf.write('J')),
        )
        assert.match(body.bodytext, /^Jello/)
      })
    }

    for (const charset of ['utf-16le', 'utf-16be', 'utf-16']) {
      for (const [type, text, expected] of [
        ['html', '<body>hé</BODY>', '<body>hé<P>HTML</P></BODY>'],
        ['html', 'hé\r\n', 'hé<P>HTML</P>\r\n'],
        ['plain', 'hé', 'hé\nBANNER\n'],
      ]) {
        it(`puts a banner in ${charset} text/${type} ${JSON.stringify(text)}`, () => {
          const { body, output } = run(
            [
              `Content-Type: text/${type}; charset=${charset}`,
              'Content-Transfer-Encoding: base64',
              '',
              iconv.encode(text, charset).toString('base64'),
            ],
            banner,
          )
          assert.equal(body.bodytext, expected)
          const [, sent] = output.toString().split('\n\n')
          assert.equal(
            iconv.decode(Buffer.from(sent, 'base64'), charset),
            expected,
          )
        })
      }
    }

    it('leaves the markup of UTF-7 text alone', () => {
      const { body, output } = run(
        ['Content-Type: text/html; charset=utf-7', '', '<body>a & b</body>'],
        banner,
      )
      assert.match(output.toString(), /\n<body>a & b<P>HTML<\/P><\/body>\n$/)
      assert.ok(body.bodytext.includes('HTML'))
    })

    it('puts an ASCII banner in ASCII text labelled UTF-16', () => {
      const { output } = run(
        ['Content-Type: text/html; charset=utf-16', '', '<body>a</body>'],
        banner,
      )
      assert.match(
        output.toString('latin1'),
        /\n<body>a<P>HTML<\/P><\/body>\n$/,
      )
    })

    it('escapes the line breaks of quoted-printable UTF-16 text', () => {
      const { output } = run(
        [
          'Content-Type: text/plain; charset=utf-16le',
          'Content-Transfer-Encoding: quoted-printable',
          '',
          'h=00i=00=0D=00=0A=00x=00y=00=',
        ],
        banner,
      )
      const [, sent] = output.toString().split('\n\n')
      // as Haraka sends it
      const wire = sent.replace(/\r?\n/g, '\r\n')
      const decoded = libqp.decode(wire.replace(/\r\n$/, ''))
      assert.equal(iconv.decode(decoded, 'utf-16le'), 'hi\r\nxy\nBANNER\n')
    })

    for (const type of [
      'text/calendar; method=REQUEST',
      'text/csv',
      'text/html-x',
    ]) {
      it(`puts no banner in ${type}`, () => {
        const lines = [`Content-Type: ${type}`, '', 'x']
        const { output } = run(lines, banner)
        assert.equal(output.toString(), lines.map((l) => `${l}\n`).join(''))
      })
    }

    it('puts no banner in signed content, and other filters still apply', () => {
      const lines = [
        'Content-Type: multipart/signed; boundary=s',
        '',
        '--s',
        'Content-Type: multipart/mixed; boundary=m',
        '',
        '--m',
        'Content-Type: text/plain',
        '',
        'signed',
        '--m--',
        '--s',
        'Content-Type: application/pgp-signature',
        '',
        'x',
        '--s--',
      ]
      const seen = []
      const { output } = run(lines, (body) => {
        banner(body)
        body.add_filter((ct) => void seen.push(ct))
      })
      assert.equal(output.toString(), lines.map((l) => `${l}\n`).join(''))
      assert.ok(seen.includes('text/plain'))
    })

    it('ends once', () => {
      const body = new Body()
      banner(body)
      body.state = 'headers'
      for (const line of ['Content-Type: text/plain', '', 'x']) {
        body.parse_more(`${line}\n`)
      }
      assert.match(body.parse_end().toString(), /BANNER/)
      assert.equal(body.parse_end().toString(), '')
    })
  })

  describe('uuencode', () => {
    const FILE = ['begin 644 evil.exe', '#0V%T', '`', 'end']

    const run = (headers, lines, { setup, options } = {}) => {
      const body = new Body(undefined, options)
      const files = []
      const defects = []
      body.on('attachment_start', (ct, name, part, stream) => {
        const file = { ct, name, content: '' }
        files.push(file)
        stream.on('data', (data) => (file.content += data))
        stream.on('end', () => (file.ended = true))
      })
      body.on('mime_defect', (defect) => defects.push(defect))
      setup?.(body)
      body.state = 'headers'
      let out = ''
      for (const line of [...headers, '']) body.parse_more(`${line}\r\n`)
      for (const line of lines) {
        out += body.parse_more(`${line}\r\n`)
      }
      out += body.parse_end()
      return {
        body,
        files,
        defects,
        out,
      }
    }
    const evil = {
      ct: 'application/octet-stream',
      name: 'evil.exe',
      content: 'Cat',
      ended: true,
    }

    const received = (ct, name, lines) => ({
      ct,
      name,
      content: lines.map((line) => `${line}\r\n`).join(''),
      ended: true,
    })

    for (const cte of ['x-uuencode', 'X-UUE', 'uuencode', 'uue']) {
      it(`decodes ${cte}`, () => {
        const { files } = run(
          [
            'Content-Type: application/zip',
            `Content-Transfer-Encoding: ${cte}`,
          ],
          FILE,
        )
        assert.deepEqual(files, [received('application/zip', '', FILE), evil])
      })
    }

    it('announces a file under both of its names', () => {
      const { files } = run(
        [
          'Content-Type: application/zip; name=a.zip',
          'Content-Transfer-Encoding: uue',
        ],
        FILE,
      )
      const ct = 'application/zip; name=a.zip'
      assert.deepEqual(files, [
        received(ct, 'a.zip', FILE),
        { ...evil, ct, name: 'a.zip' },
        evil,
      ])
    })

    it('announces each file of an attachment', () => {
      const { files } = run(
        ['Content-Type: application/x', 'Content-Transfer-Encoding: uue'],
        [FILE[0].replace('evil.exe', 'a.txt'), ...FILE.slice(1), ...FILE],
      )
      assert.deepEqual(files.slice(1), [{ ...evil, name: 'a.txt' }, evil])
    })

    it('leaves the text of a part as received', () => {
      const lines = [
        'before',
        FILE[0],
        '`http://evil.example/',
        ...FILE.slice(1),
      ]
      const { body, files } = run(
        ['Content-Transfer-Encoding: uuencode'],
        lines,
      )
      assert.equal(body.bodytext, `${lines.join('\r\n')}\r\n`)
      assert.deepEqual(files, [evil])
    })

    it('filters a part with an unknown disposition once', () => {
      const { out } = run(
        ['Content-Disposition: x', 'Content-Transfer-Encoding: uuencode'],
        ['secret', ...FILE],
        {
          setup: (b) =>
            b.add_filter((ct, enc, buf) =>
              Buffer.from(String(buf).replace('secret', 'XXX')),
            ),
        },
      )
      assert.equal(out, `${['XXX', ...FILE].join('\r\n')}\r\n`)
    })

    it('finds a file in an attached message', () => {
      const { files } = run(
        ['Content-Type: message/rfc822', 'Content-Transfer-Encoding: uue'],
        FILE,
      )
      // from the lines as received, and decoded
      assert.deepEqual(files, [evil, evil])
    })

    const uuencode = (name, text) => {
      const lines = [`begin 644 ${name}`]
      const data = Buffer.from(text)
      for (let i = 0; i < data.length; i += 45) {
        const chunk = data.subarray(i, i + 45)
        let line = String.fromCharCode(32 + chunk.length)
        for (let j = 0; j < chunk.length; j += 3) {
          const bits = Buffer.concat([
            chunk.subarray(j, j + 3),
            Buffer.alloc(2),
          ])
          for (const shift of [18, 12, 6, 0]) {
            const sextet = (bits.readUIntBE(0, 3) >> shift) & 63
            line += String.fromCharCode(sextet ? sextet + 32 : 96)
          }
        }
        lines.push(line)
      }
      return [...lines, '`', 'end']
    }
    const inner = [
      'Content-Type: application/zip; name=inner.zip',
      '',
      'Cat',
      '',
    ].join('\r\n')
    const UUE_MESSAGE = [
      'Content-Type: message/rfc822',
      'Content-Transfer-Encoding: uue',
    ]

    for (const [what, headers] of [
      ['a message', UUE_MESSAGE],
      [
        'a message/global',
        ['Content-Type: message/global', 'Content-Transfer-Encoding: uue'],
      ],
      [
        'an attached message',
        [...UUE_MESSAGE, 'Content-Disposition: attachment'],
      ],
    ]) {
      it(`parses ${what} that is uuencoded`, () => {
        const lines = uuencode('x.eml', inner)
        const { files, out } = run(headers, lines)
        assert.deepEqual(
          files.filter(({ name }) => name === 'inner.zip'),
          [
            {
              ct: 'application/zip; name=inner.zip',
              name: 'inner.zip',
              content: 'Cat\r\n',
              ended: true,
            },
          ],
        )
        assert.ok(files.some(({ name }) => name === 'x.eml'))
        assert.equal(out, `${lines.join('\r\n')}\r\n`)
      })
    }

    it('parses each message in a uuencoded one, at any depth', () => {
      const nested = [...UUE_MESSAGE, '', ...uuencode('b.eml', inner)]
      const { files } = run(UUE_MESSAGE, [
        'X: y',
        '',
        ...uuencode('a.eml', inner),
        ...uuencode('c.eml', nested.join('\r\n')),
      ])
      const names = [...new Set(files.map(({ name }) => name))].sort()
      assert.deepEqual(names, ['a.eml', 'b.eml', 'c.eml', 'inner.zip'])
      assert.equal(files.filter((f) => f.name === 'inner.zip').length, 2)
    })

    it('parses a message that is only labelled uuencode', () => {
      const { files } = run(UUE_MESSAGE, [...inner.split('\r\n'), ...FILE])
      assert.deepEqual(
        files.map(({ name }) => name),
        ['inner.zip', 'evil.exe'],
      )
    })

    it('parses a uuencoded message in an encoded one', () => {
      const message = [...UUE_MESSAGE, '', ...uuencode('x.eml', inner)]
      const { files } = run(UUE_MESSAGE, [
        'Content-Type: message/rfc822',
        'Content-Transfer-Encoding: base64',
        '',
        Buffer.from(message.join('\r\n')).toString('base64'),
      ])
      assert.deepEqual(
        files.map(({ name }) => name),
        ['x.eml', 'x.eml', 'inner.zip'],
      )
    })

    it('announces no content type of null for a part without a body', () => {
      const body = new Body()
      const types = []
      body.on('attachment_start', (ct) => types.push(ct))
      body.state = 'headers'
      body.parse_more('Content-Disposition: foo\r\n')
      body.parse_more('Content-Transfer-Encoding: uue\r\n')
      body.parse_end()
      assert.deepEqual(types, [])
    })

    for (const disposition of ['attachment', 'inline']) {
      it(`announces the file of an ${disposition} message that starts as HTML`, () => {
        const { files } = run(
          [
            'Content-Type: message/rfc822; name=evil.exe',
            'Content-Transfer-Encoding: uue',
            `Content-Disposition: ${disposition}`,
          ],
          ['Content-Type: text/html', '', ...FILE],
        )
        assert.ok(
          files.some((f) => f.name === 'evil.exe' && f.content === 'Cat'),
        )
      })
    }

    for (const [type, disposition] of [
      ['text/plain', 'foo'],
      ['application/zip', 'attachment'],
    ]) {
      const headers = [
        `Content-Type: ${type}`,
        `Content-Disposition: ${disposition}; filename=a.zip`,
        'Content-Transfer-Encoding: uue',
      ]
      it(`announces ${type} as received, and decoded`, () => {
        const hidden = 'PK\x03\x04 a zip in the name of a file'
        const lines = [`begin 644 ${hidden}`, ...FILE.slice(1)]
        const { files } = run(headers, lines)
        assert.deepEqual(files[0], received(type, 'a.zip', lines))
        assert.ok(files.some((f) => f.name === 'a.zip' && f.content === 'Cat'))
      })

      it(`announces ${type} as received past the cap on parts`, () => {
        const { files } = run(headers, [...FILE, ...FILE], {
          options: { maxMimeParts: 0 },
        })
        assert.ok(files.some((f) => f.content.startsWith('begin')))
      })
    }

    it('gives each name of a file its own copy', () => {
      const body = new Body()
      const contents = []
      body.on('attachment_start', (ct, name, part, stream) => {
        stream.on('data', (data) => {
          contents.push(data.toString())
          data.fill('X')
        })
      })
      body.state = 'headers'
      for (const line of [
        'Content-Type: application/zip; name=a.zip',
        'Content-Transfer-Encoding: uue',
        '',
        ...FILE,
      ]) {
        body.parse_more(`${line}\n`)
      }
      body.parse_end()
      assert.deepEqual(contents.slice(1), ['Cat', 'Cat'])
    })

    for (const end of ['`', ' ', '`x']) {
      const lines = [FILE[0], FILE[1], end, FILE[1], 'end']

      it(`reads on after ${JSON.stringify(end)}, and stops there`, () => {
        assert.deepEqual(run([], lines).files, [
          evil,
          { ...evil, content: 'CatCat' },
        ])
      })

      it(`does so under both names of a file with ${JSON.stringify(end)}`, () => {
        const { files } = run(
          ['Content-Type: a/b; name=a.zip', 'Content-Transfer-Encoding: uue'],
          lines,
        )
        for (const name of ['a.zip', 'evil.exe']) {
          for (const content of ['Cat', 'CatCat']) {
            assert.ok(
              files.some((f) => f.name === name && f.content === content),
            )
          }
        }
      })
    }

    it('announces a decoded message under its filename', () => {
      const { files } = run(
        [
          'Content-Type: message/rfc822; name=a.zip',
          'Content-Transfer-Encoding: uue',
          'Content-Disposition: attachment',
        ],
        FILE,
      )
      assert.ok(files.some((f) => f.name === 'a.zip' && f.content === 'Cat'))
    })

    it('limits the depth of uuencoded messages', () => {
      let text = inner
      for (let i = 0; i < 4; i++) {
        text = [...UUE_MESSAGE, '', ...uuencode('x.eml', text)].join('\r\n')
      }
      const { files, defects } = run(UUE_MESSAGE, uuencode('x.eml', text), {
        options: { maxMessageDepth: 3 },
      })
      assert.ok(defects.includes('too_deep'))
      assert.ok(!files.some(({ name }) => name === 'inner.zip'))
    })

    it('decodes text with an unknown disposition under its filename', () => {
      const { body, files } = run(
        [
          'Content-Type: text/plain',
          'Content-Disposition: foo; filename=a.zip',
          'Content-Transfer-Encoding: uue',
        ],
        FILE,
      )
      assert.deepEqual(files, [
        received('text/plain', 'a.zip', FILE),
        { ...evil, ct: 'text/plain', name: 'a.zip' },
        evil,
      ])
      assert.equal(body.bodytext, `${FILE.join('\r\n')}\r\n`)
    })

    for (const lines of [[], ['hi']]) {
      it(`announces text with an unknown disposition and ${lines.length} lines`, () => {
        const { files } = run(
          ['Content-Disposition: foo', 'Content-Transfer-Encoding: uue'],
          lines,
        )
        const content = lines.map((line) => `${line}\r\n`).join('')
        assert.deepEqual(files, [
          { ct: 'text/plain', name: '', content, ended: true },
        ])
      })
    }

    for (const [charset, bytes, name] of [
      ['iso-8859-1', 'caf\xe9.exe', 'caf\u00e9.exe'],
      ['iso-8859-1', 'caf\xc3\xa9.exe', 'caf\u00e9.exe'],
      ['iso-8859-1', '\xa0.exe', '\u00a0.exe'],
      ['shift_jis', '\x83\x65.exe', '\u30c6.exe'],
      ['x-unknown', 'caf\xe9.exe', 'caf\ufffd.exe'],
      ['utf-16', 'caf\xe9.exe', 'caf\ufffd.exe'],
    ]) {
      it(`reads the filename ${JSON.stringify(bytes)} in ${charset} text`, () => {
        const { files } = run(
          [
            `Content-Type: text/plain; charset=${charset}`,
            'Content-Transfer-Encoding: base64',
          ],
          [
            Buffer.from(
              [`begin 644 ${bytes}`, ...FILE.slice(1)].join('\n'),
              'latin1',
            ).toString('base64'),
          ],
        )
        assert.deepEqual(
          files.map((file) => file.name),
          [name],
        )
      })
    }

    it('adds a banner to a part as received', () => {
      const lines = ['hi', ...FILE]
      const { out } = run(['Content-Transfer-Encoding: uuencode'], lines, {
        setup: (body) => body.set_banner(['banner', 'banner']),
      })
      assert.equal(out, `${lines.join('\r\n')}\r\n\nbanner\n`)
    })

    it('finds the filename after other lines', () => {
      const { files } = run(
        [
          'Content-Type: application/zip',
          'Content-Transfer-Encoding: uuencode',
        ],
        ['', ...FILE],
      )
      assert.deepEqual(files[1], evil)
    })

    it('announces an attachment without a begin line', () => {
      const { files } = run(
        [
          'Content-Type: application/zip',
          'Content-Transfer-Encoding: uuencode',
        ],
        ['one', '', 'two'],
      )
      assert.deepEqual(files, [
        {
          ct: 'application/zip',
          name: '',
          content: 'one\r\n\r\ntwo\r\n',
          ended: true,
        },
      ])
    })

    it('prefers a standard encoding to uuencode', () => {
      const { body } = run(
        ['Content-Transfer-Encoding: uue', 'Content-Transfer-Encoding: base64'],
        ['SGVsbG8='],
      )
      assert.equal(body.bodytext, 'Hello')
    })

    for (const cte of ['7bit', 'uuencode']) {
      it(`bounds the zeros that ${cte} lines leave out`, () => {
        const { files, defects } = run(
          [`Content-Transfer-Encoding: ${cte}`],
          ['begin 644 x\n' + '_\n'.repeat(600000)],
        )
        assert.ok(files[0].content.length < 20 * 1024 * 1024)
        assert.deepEqual(defects, ['too_many_zeros'])
      })
    }

    for (const [what, headers, lines] of [
      ['text without headers', [], FILE],
      [
        'text after other text',
        ['Content-Type: text/plain'],
        ['hi', '', ...FILE],
      ],
      ['text without its end', [], FILE.slice(0, 2)],
      ['text with blank lines', [], [FILE[0], '', ...FILE.slice(1)]],
      ['lines with a suffix', [], [FILE[0], `${FILE[1]}zz`, 'end']],
      [
        'text with junk before the data',
        [],
        [FILE[0], 'junk', ...FILE.slice(1)],
      ],
      [
        'uuencoded text labelled UTF-16',
        [
          'Content-Type: text/plain; charset=utf-16',
          'Content-Transfer-Encoding: uue',
        ],
        FILE,
      ],
      [
        'a multipart without a boundary',
        ['Content-Type: multipart/mixed'],
        FILE,
      ],
      [
        'base64 text',
        ['Content-Transfer-Encoding: base64'],
        [Buffer.from(FILE.join('\n')).toString('base64')],
      ],
      [
        'UTF-16 text',
        [
          'Content-Type: text/plain; charset=utf-16le',
          'Content-Transfer-Encoding: base64',
        ],
        [Buffer.from(FILE.join('\n'), 'utf16le').toString('base64')],
      ],
    ]) {
      it(`announces a file in ${what}`, () => {
        assert.deepEqual(run(headers, lines).files, [evil])
      })
    }

    for (const [charset, encode] of [
      ['utf-16le', (text) => Buffer.from(text, 'utf16le')],
      ['utf-16be', (text) => Buffer.from(text, 'utf16le').swap16()],
      ['utf-16', (text) => Buffer.from(`\ufeff${text}`, 'utf16le')],
      ['utf-16', (text) => Buffer.from(`\0\n${text}`)],
    ]) {
      for (const disposition of ['inline', 'attachment', 'x']) {
        it(`finds a file in ${disposition} ${charset} labelled uuencode`, () => {
          const body = new Body()
          const files = []
          body.on('attachment_start', (ct, name) => files.push(name))
          body.state = 'headers'
          for (const line of [
            `Content-Type: text/plain; charset=${charset}`,
            `Content-Disposition: ${disposition}`,
            'Content-Transfer-Encoding: uuencode',
            '',
          ]) {
            body.parse_more(`${line}\r\n`)
          }
          const raw = encode(`${FILE.join('\n')}\n`)
          for (let start = 0; start < raw.length;) {
            const end = raw.indexOf(10, start) + 1 || raw.length
            body.parse_more(raw.subarray(start, end))
            start = end
          }
          body.parse_end()
          assert.equal(files.at(-1), 'evil.exe')
          assert.equal(files.length, disposition === 'inline' ? 1 : 2)
        })
      }
    }

    it('announces each file, and passes the text on as it was', () => {
      const lines = ['hi', ...FILE, 'and', ...FILE, 'bye']
      const { body, files, out } = run([], lines)
      assert.deepEqual(files, [evil, evil])
      assert.equal(out, `${lines.join('\r\n')}\r\n`)
      assert.equal(body.bodytext, out)
    })

    for (const lines of [
      ['begin 644 of these', 'and then stop'],
      ['begin with this', '#0V%T'],
      ['> begin 644 evil.exe', '#0V%T'],
      ['begin 644 evil.exe'],
      ['begin 644 evil.exe', 'end'],
    ]) {
      it(`${JSON.stringify(lines)} is no file`, () => {
        assert.deepEqual(run([], lines).files, [])
      })
    }

    it('ignores HTML, where no client looks for files', () => {
      assert.deepEqual(run(['Content-Type: text/html'], FILE).files, [])
    })

    it('is linear for a begin line with many spaces', () => {
      const start = performance.now()
      run([], [`begin 644 x${' '.repeat(500000)}y`])
      assert.ok(performance.now() - start < 5000)
    })

    it('counts a file as one part, however it may be read', () => {
      const lines = [FILE[0], FILE[1], '`', FILE[1], 'end']
      const { files, defects } = run([], [...lines, ...lines], {
        options: { maxMimeParts: 1 },
      })
      assert.deepEqual(
        files.map(({ content }) => content),
        ['Cat', 'CatCat'],
      )
      assert.deepEqual(defects, ['too_many_parts'])
    })

    it('reports a nested message of which it parsed one reading', () => {
      const file = uuencode('x.eml', inner)
      const message = [...UUE_MESSAGE, '', ...file.slice(0, -1), '#0V%T', 'end']
      const one = run(UUE_MESSAGE, message.slice(3))
      assert.ok(!one.defects.includes('ambiguous_uuencode'))
      const two = run(['Content-Type: message/rfc822'], message)
      assert.ok(two.defects.includes('ambiguous_uuencode'))
      assert.ok(two.files.some(({ name }) => name === 'inner.zip'))
    })

    it('counts files as parts', () => {
      const { files, defects } = run([], [...FILE, ...FILE, ...FILE], {
        options: { maxMimeParts: 2 },
      })
      assert.equal(files.length, 2)
      assert.deepEqual(defects, ['too_many_parts'])
    })

    it('keeps the end of a filename with a line separator', () => {
      const { files } = run([], ['begin 644 a.txt\u2028.exe', ...FILE.slice(1)])
      assert.equal(files[0].name, 'a.txt.exe')
    })

    it('removes characters that disguise a filename', () => {
      const { files } = run([], ['begin 644 a\u202Efdp.exe', ...FILE.slice(1)])
      assert.equal(files[0].name, 'afdp.exe')
    })
  })

  describe('hostile input', () => {
    const multiparts = (n) =>
      Array.from({ length: n }, (_, i) => [
        `Content-Type: multipart/mixed; boundary=b${i}`,
        '',
        `--b${i}`,
      ]).flat()

    it('ends the parts inside a multipart at its boundary, however deep', () => {
      const body = new Body()
      let boundaries = 0
      body.on('mime_boundary', () => boundaries++)
      body.state = 'headers'
      const lines = [
        ...multipart_lines(multiparts(5)),
        '--b1',
        'Content-Type: text/plain',
        '',
        '-- ',
        '--b4',
        '--b1x',
        '--b1--',
        '--b0--',
      ]
      for (const line of lines) body.parse_more(`${line}\n`)
      body.parse_end()
      assert.equal(boundaries, 6)
      const [second] = body.children
      assert.equal(second.children.length, 2)
      assert.equal(second.children[1].bodytext, '-- \n--b4\n--b1x\n')
      let innermost = second.children[0]
      while (innermost.children.length) innermost = innermost.children[0]
      assert.equal(innermost.bodytext, 'inner\n')
    })
    const multipart_lines = (lines) => [...lines, '', 'inner']

    for (const enc of ['base64', 'quoted-printable']) {
      const parse = (lines) => {
        const body = new Body()
        const events = []
        body.on('mime_defect', (d) => events.push(d))
        body.state = 'headers'
        for (const line of [
          'Content-Type: multipart/mixed; boundary=in',
          `Content-Transfer-Encoding: ${enc}`,
          '',
          ...lines,
        ]) {
          body.parse_more(`${line}\n`)
        }
        body.parse_end()
        return events
      }

      it(`emits boundary_not_found for an encoded ${enc} multipart`, () => {
        assert.deepEqual(parse(['LS1pbgo=']), ['boundary_not_found'])
      })

      it(`accepts a multipart that only claims to be ${enc}`, () => {
        assert.deepEqual(parse(['--in', '', 'x', '--in--']), [])
      })
    }
  })

  describe('attachments', () => {
    const attachmentNames = (contentTypes, boundary, partHeaders) => {
      const body = new Body()
      const names = []
      body.on('attachment_start', (ct, filename) => names.push(filename))
      body.state = 'headers'
      for (const line of [
        ...[contentTypes].flat().map((ct) => `Content-Type: ${ct}`),
        '',
        `--${boundary}`,
        ...partHeaders,
        'Content-Type: application/octet-stream',
        '',
        'AAAA',
        `--${boundary}--`,
      ]) {
        body.parse_more(`${line}\n`)
      }
      body.parse_end()
      return names
    }

    const attachmentContents = (lines, { pause = false } = {}) => {
      const body = new Body()
      const parts = []
      body.on('attachment_start', (ct, filename, part, stream) => {
        const p = { chunks: [], ends: 0 }
        parts.push(p)
        stream.on('data', (d) => p.chunks.push(d))
        stream.on('end', () => p.ends++)
        if (pause) stream.pause()
      })
      body.state = 'headers'
      for (const line of lines) body.parse_more(`${line}\n`)
      return { body, parts }
    }
    const contents = ({ parts }) =>
      parts.map((p) => [Buffer.concat(p.chunks).toString(), p.ends])

    describe('attachment content', () => {
      const octets = ['Content-Type: application/octet-stream']
      const base64 = [...octets, 'Content-Transfer-Encoding: base64', '']

      it('decodes the last group of unpadded base64', () => {
        const parsed = attachmentContents([...base64, 'YWJjZA'])
        parsed.body.parse_end()
        assert.deepEqual(contents(parsed), [['abcd', 1]])
      })

      it('decodes base64 split into lines shorter than a group', () => {
        const parsed = attachmentContents([...base64, 'YW', 'Jj', 'ZA=='])
        parsed.body.parse_end()
        assert.deepEqual(contents(parsed), [['abcd', 1]])
      })

      it('skips characters outside the base64 alphabet without shifting groups', () => {
        const parsed = attachmentContents([...base64, 'QUJD!REVG', 'R0hJ'])
        parsed.body.parse_end()
        assert.deepEqual(contents(parsed), [['ABCDEFGHI', 1]])
      })

      it('ends the attachment of a multipart truncated before its closing boundary', () => {
        const parsed = attachmentContents([
          'Content-Type: multipart/mixed; boundary=b',
          '',
          '--b',
          ...octets,
          '',
          'data',
        ])
        parsed.body.parse_end()
        assert.deepEqual(contents(parsed), [['data\n', 1]])
      })

      it('force_end ends a paused attachment of a truncated multipart', () => {
        const parsed = attachmentContents(
          [
            'Content-Type: multipart/mixed; boundary=b',
            '',
            '--b',
            ...octets,
            '',
            'data',
          ],
          { pause: true },
        )
        parsed.body.force_end()
        assert.deepEqual(contents(parsed), [['data\n', 1]])
      })
    })

    it('a whitespace-only line in part headers is a fold, not their end', () => {
      const parsed = attachmentContents([
        'Content-Type: multipart/mixed; boundary=b',
        '',
        '--b',
        'Content-Type: text/plain',
        ' ',
        'Content-Disposition: attachment; filename=evil.exe',
        '',
        'MZ',
        '--b--',
      ])
      parsed.body.parse_end()
      assert.deepEqual(contents(parsed), [['MZ\n', 1]])
    })

    const partBody = (partLines) => {
      const body = new Body()
      body.state = 'headers'
      for (const line of [
        'Content-Type: multipart/mixed; boundary=b',
        '',
        '--b',
        ...partLines,
        '--b--',
      ]) {
        body.parse_more(`${line}\n`)
      }
      body.parse_end()
      return body.children[0]
    }

    it('a part whose separator is a whitespace-only line still has its body read', () => {
      const part = partBody([
        'Content-Type: text/plain',
        ' ',
        'visit http://evil.example',
      ])
      assert.equal(part.bodytext, 'visit http://evil.example\n')
    })

    it('a non-header line in part headers emits malformed_header', () => {
      const body = new Body()
      const defects = []
      body.on('mime_defect', (d) => defects.push(d))
      body.state = 'headers'
      for (const line of [
        'Content-Type: multipart/mixed; boundary=b',
        '',
        '--b',
        'Content-Type: text/plain',
        'not a header',
        '--b--',
      ]) {
        body.parse_more(`${line}\n`)
      }
      body.parse_end()
      assert.deepEqual(defects, ['malformed_header'])
      assert.equal(body.children[0].bodytext, 'not a header\n')
    })

    it('a part that ends inside its headers still has them parsed', () => {
      const part = partBody(['Content-Type: text/html'])
      assert.equal(part.header.get('content-type'), 'text/html\n')
    })

    for (const first of ['', 'bogus']) {
      it(`a ${first ? 'bogus' : 'blank'} first Content-Transfer-Encoding yields to the next`, () => {
        const body = new Body()
        body.state = 'headers'
        for (const line of [
          'Content-Type: text/plain',
          `Content-Transfer-Encoding: ${first}`,
          'Content-Transfer-Encoding: base64',
          '',
          'aGVsbG8gc3BhbQ==',
        ]) {
          body.parse_more(`${line}\n`)
        }
        body.parse_end()
        assert.equal(body.bodytext, 'hello spam')
      })
    }

    it('the first of repeated Content-Transfer-Encodings applies', () => {
      const body = new Body()
      body.state = 'headers'
      for (const line of [
        'Content-Type: text/plain',
        'Content-Transfer-Encoding: base64',
        'Content-Transfer-Encoding: 7bit',
        '',
        'aGVsbG8gc3BhbQ==',
      ]) {
        body.parse_more(`${line}\n`)
      }
      body.parse_end()
      assert.equal(body.bodytext, 'hello spam')
    })

    describe('one reading of the MIME fields', () => {
      const parse = (lines, setup) => {
        const body = new Body()
        setup?.(body)
        const seen = { types: [], defects: [] }
        body.on('attachment_start', (ct) => seen.types.push(ct))
        body.on('mime_defect', (d) => seen.defects.push(d))
        body.state = 'headers'
        let out = ''
        for (const line of lines) out += body.parse_more(`${line}\n`)
        out += body.parse_end()
        return { body, out, ...seen }
      }

      it('an encoded-word is not a Content-Type', () => {
        const { body, types, defects } = parse([
          'Content-Type: =?us-ascii?Q?multipart/mixed?=; boundary=b',
          '',
          '--b',
          'Content-Type: application/x-exe',
          '',
          'MZ',
          '--b--',
        ])
        assert.equal(body.children.length, 0)
        assert.equal(types.length, 1, 'scanned as an attachment')
        assert.ok(defects.includes('ambiguous_params(content-type)'))
      })

      // RFC 2183 §2.8
      it('an unknown disposition is an attachment, with its text', () => {
        for (const encoding of ['7bit', 'base64']) {
          const { body, types } = parse([
            'Content-Type: text/plain',
            'Content-Disposition: inlineish',
            `Content-Transfer-Encoding: ${encoding}`,
            '',
            encoding === 'base64' ? 'aHR0cDovL2EuY29t' : 'http://a.com',
          ])
          assert.deepEqual(types, ['text/plain'])
          assert.equal(body.bodytext.trim(), 'http://a.com')
        }
      })

      for (const contentType of [
        '',
        '; charset=us-ascii',
        'text',
        'TEXT',
        'text/',
        'text; charset=us-ascii',
        'text;ISO-8859-1',
        'TEXT/PLAIN charset=US-ASCII',
        'text/html/x',
        'text,plain',
      ]) {
        it(`"${contentType}" is an attachment, with its text`, () => {
          const headers = [`Content-Type: ${contentType}`]
          const shown = parse([...headers, '', 'http://a.com'])
          assert.deepEqual(shown.types, ['application/octet-stream'])
          assert.equal(shown.body.bodytext, 'http://a.com\n')

          const disposition = 'Content-Disposition: attachment'
          const attached = parse([...headers, disposition, '', 'http://a.com'])
          assert.deepEqual(attached.types, ['application/octet-stream'])
          assert.equal(attached.body.bodytext, '')
        })
      }

      for (const contentType of ['x', 'textile', 'text-x', 'pdf text/']) {
        it(`"${contentType}" is an attachment without text`, () => {
          const { body, types } = parse([
            `Content-Type: ${contentType}`,
            '',
            'http://a.com',
          ])
          assert.deepEqual(types, ['application/octet-stream'])
          assert.equal(body.bodytext, '')
        })
      }

      for (const type of ['', 'text']) {
        it(`reads the charset of text with the type "${type}"`, () => {
          const { body } = parse([
            `Content-Type: ${type}; charset=utf-16le`,
            'Content-Transfer-Encoding: base64',
            '',
            Buffer.from('http://a.com', 'utf16le').toString('base64'),
          ])
          assert.equal(body.bodytext, 'http://a.com')
        })
      }

      for (const [encoding, content] of [
        ['7bit', 'hello'],
        ['base64', 'aGVsbG8='],
        ['7bit', ''],
      ]) {
        it(`filters shown text that it announces: ${encoding} ${content}`, () => {
          for (const end of ['parse_end', 'force_end']) {
            const body = new Body()
            const data = []
            let ended = 0
            body.set_banner(['BANNER', 'BANNER'])
            body.on('attachment_start', (ct, name, part, stream) => {
              stream.on('data', (chunk) => data.push(chunk))
              stream.on('end', () => ended++)
            })
            body.state = 'headers'
            for (const line of [
              'Content-Type: text/plain',
              'Content-Disposition: foo; filename=x.txt',
              `Content-Transfer-Encoding: ${encoding}`,
              '',
              ...(content ? [content] : []),
            ]) {
              body.parse_more(`${line}\n`)
            }
            if (end === 'force_end') body.force_end()
            const out = body.parse_end().toString()
            assert.equal(ended, 1)
            assert.equal(
              Buffer.concat(data).toString().trim(),
              content && 'hello',
            )
            if (end === 'force_end') continue
            if (content) assert.match(body.bodytext, /BANNER/)
            const sent =
              encoding === 'base64' ? Buffer.from(out, 'base64') : out
            assert.match(sent.toString(), /BANNER/)
          }
        })
      }

      it('keeps the text of a message/* part with an unknown disposition', () => {
        const { body, types } = parse([
          'Content-Type: message/delivery-status',
          'Content-Disposition: foo',
          '',
          'http://a.com',
        ])
        assert.deepEqual(types, ['message/delivery-status'])
        assert.equal(body.bodytext, 'http://a.com\n')
      })

      const announced = (lines) => {
        const body = new Body()
        const seen = { body, ended: 0, data: '' }
        body.set_banner(['BANNER', 'BANNER'])
        body.on('attachment_start', (ct, name, part, stream) => {
          seen.stream = stream
          stream.on('data', (chunk) => (seen.data += chunk))
          stream.on('end', () => seen.ended++)
          stream.connection = { pause() {}, resume() {} }
          if (!lines.length) stream.pause()
        })
        body.state = 'headers'
        for (const line of [
          'Content-Type: text/plain',
          'Content-Disposition: foo; filename=x.zip',
          '',
          ...lines,
        ]) {
          body.parse_more(`${line}\n`)
        }
        return seen
      }

      it('force_end after parse_end leaves a paused stream to its consumer', () => {
        const seen = announced([])
        seen.body.parse_end()
        seen.body.force_end()
        assert.equal(seen.ended, 0)
        seen.stream.resume()
        assert.equal(seen.ended, 1)
      })

      it('force_end before parse_end does not lose the text', () => {
        const seen = announced(['hello'])
        seen.body.force_end()
        assert.match(seen.body.parse_end().toString(), /hello[^]*BANNER/)
        assert.match(seen.body.bodytext, /hello/)
        assert.equal(seen.data, 'hello\n')
        assert.equal(seen.ended, 1)
      })

      it('an empty attachment is announced, and ends', () => {
        const names = []
        let ended = 0
        parse(
          [
            'Content-Type: multipart/mixed; boundary=b',
            '',
            '--b',
            'Content-Type: application/x-exe; name=e.exe',
            '',
            '--b',
            'Content-Type: text/plain',
            '',
            '--b--',
          ],
          (b) =>
            b.on('attachment_start', (ct, name, part, stream) => {
              names.push(name)
              stream.on('end', () => ended++)
            }),
        )
        assert.deepEqual(names, ['e.exe'])
        assert.equal(ended, 1)
      })

      it('escapes the Content-Type that it logs', (t) => {
        const logged = []
        t.mock.method(logger, 'logwarn', (msg) => logged.push(msg))
        parse(['Content-Type: multipart/mixed; x="\x1b[31m"', '', 'x'])
        assert.equal(logged.length, 1)
        assert.ok(!logged[0].includes('\x1b'))
      })

      it('runs filters once per part, not per epilogue line', () => {
        const calls = []
        parse(
          [
            'Content-Type: multipart/mixed; boundary=b',
            '',
            '--b',
            'Content-Type: text/plain',
            '',
            'hi',
            '--b--',
            'epilogue 1',
            'epilogue 2',
          ],
          (b) => b.add_filter((ct) => void calls.push(ct.split(';')[0])),
        )
        assert.deepEqual(calls, ['text/plain', 'multipart/mixed'])
      })

      it('a listener added while a part is open hears that part', () => {
        const body = new Body()
        body.state = 'headers'
        for (const line of [
          'Content-Type: multipart/mixed; boundary=b',
          '',
          '--b',
        ]) {
          body.parse_more(`${line}\n`)
        }
        const types = []
        body.on('attachment_start', (ct) => types.push(ct))
        for (const line of [
          'Content-Type: application/pdf',
          '',
          'JVBE',
          '--b--',
        ]) {
          body.parse_more(`${line}\n`)
        }
        body.parse_end()
        assert.deepEqual(types, ['application/pdf'])
      })

      it('a present but invalid Content-Type is an attachment', () => {
        const names = []
        const body = new Body()
        body.on('attachment_start', (ct, name) => names.push(name))
        body.state = 'headers'
        for (const line of [
          'Content-Type: multipart/mixed; boundary=b',
          '',
          '--b',
          'Content-Type: application/pdf name="x.exe"',
          'Content-Transfer-Encoding: base64',
          '',
          'TVo=',
          '--b--',
        ]) {
          body.parse_more(`${line}\n`)
        }
        body.parse_end()
        assert.equal(names.length, 1)
        assert.equal(body.children[0].bodytext, '')
      })

      it('a filter added to one part applies to that part only', () => {
        const body = new Body()
        body.on('attachment_start', (ct, name, part) =>
          part.add_filter((c, e, buf) =>
            Buffer.concat([buf, Buffer.from('X')]),
          ),
        )
        body.state = 'headers'
        for (const line of [
          'Content-Type: multipart/mixed; boundary=b',
          '',
          '--b',
          'Content-Type: application/pdf',
          '',
          'JVBE',
          '--b',
          'Content-Type: text/plain',
          '',
          'hi',
          '--b--',
        ]) {
          body.parse_more(`${line}\n`)
        }
        body.parse_end()
        assert.equal(body.children[1].bodytext, 'hi\n')
      })

      it("a filter added before a part's first line applies to it", () => {
        const body = new Body()
        body.state = 'headers'
        for (const line of [
          'Content-Type: multipart/mixed; boundary=b',
          '',
          '--b',
          'Content-Type: text/plain',
          '',
        ]) {
          body.parse_more(`${line}\n`)
        }
        body.add_filter((c, e, buf) => Buffer.concat([buf, Buffer.from('X')]))
        body.parse_more('hi\n')
        body.parse_more('--b--\n')
        body.parse_end()
        assert.equal(body.children[0].bodytext, 'hi\nX')
      })

      it("a filter added after a part's lines went out repeats none", () => {
        const body = new Body()
        body.state = 'headers'
        let out = ''
        for (const line of [
          'Content-Type: multipart/mixed; boundary=b',
          '',
          '--b',
          'Content-Type: text/plain',
          '',
          'line1',
        ]) {
          out += body.parse_more(`${line}\n`)
        }
        body.add_filter((c, e, buf) => Buffer.concat([buf, Buffer.from('X')]))
        out += body.parse_more('line2\n')
        out += body.parse_more('--b--\n')
        out += body.parse_end()
        assert.equal(out.split('line1').length - 1, 1, out)
        assert.equal(out.split('line2').length - 1, 1, out)
      })

      for (const ct of ['Content-Type:', 'Content-Type: text/html foo']) {
        it(`adds no banner to a part with an invalid type (${ct})`, () => {
          const types = []
          const body = new Body()
          body.set_banner(['BANNER', '<P>BANNER</P>'])
          body.on('attachment_start', (type) => types.push(type))
          body.state = 'headers'
          let out = ''
          for (const line of [
            'Content-Type: multipart/mixed; boundary=b',
            '',
            '--b',
            ct,
            'Content-Transfer-Encoding: base64',
            '',
            'QUJD',
            '--b--',
          ]) {
            out += body.parse_more(`${line}\n`)
          }
          out += body.parse_end()
          assert.deepEqual(types, ['application/octet-stream'])
          assert.ok(!out.includes('BANNER'), out)
          assert.ok(out.includes('QUJD\n--b--\n'), out)
        })
      }

      it('emits too_deep past maxMimeDepth', () => {
        const defects = []
        const body = new Body(undefined, { maxMimeDepth: 1 })
        body.on('mime_defect', (d) => defects.push(d))
        body.state = 'headers'
        for (const line of [
          'Content-Type: multipart/mixed; boundary=a',
          '',
          '--a',
          'Content-Type: multipart/mixed; boundary=b',
          '',
          '--b',
          'Content-Type: application/pdf',
          '',
          'JVBE',
          '--b--',
          '--a--',
        ]) {
          body.parse_more(`${line}\n`)
        }
        body.parse_end()
        assert.deepEqual(defects, ['too_deep'])
      })

      it('reports a repeated Content-Transfer-Encoding', () => {
        const { defects } = parse([
          'Content-Type: application/pdf',
          'Content-Transfer-Encoding: 7bit',
          'Content-Transfer-Encoding: base64',
          '',
          'JVBE',
        ])
        assert.deepEqual(defects, ['repeated(content-transfer-encoding)'])
      })

      it('a part with no body still reports its defects', () => {
        const { defects } = parse([
          'Content-Type: multipart/mixed; boundary=b',
          '',
          '--b',
          'Content-Type: text/plain',
          'Content-Type: text/html',
          '--b--',
        ])
        assert.deepEqual(defects, ['repeated(content-type)'])
      })
    })

    describe('part cap', () => {
      const parse = (lines, maxMimeParts) => {
        const body = new Body(undefined, { maxMimeParts })
        const defects = []
        body.on('mime_defect', (d) => defects.push(d))
        body.state = 'headers'
        for (const line of lines) body.parse_more(`${line}\n`)
        body.parse_end()
        return { body, defects }
      }
      const parts = (n, boundary = 'b') =>
        Array.from({ length: n }, () => [`--${boundary}`, '', 'x']).flat()

      it('stops creating parts past maxMimeParts and emits too_many_parts', () => {
        const { body, defects } = parse(
          ['Content-Type: multipart/mixed; boundary=b', '', ...parts(5)],
          3,
        )
        assert.equal(body.children.length, 3)
        assert.deepEqual(defects, ['too_many_parts'])
      })

      it('counts nested parts against one cap for the message', () => {
        const { defects } = parse(
          [
            'Content-Type: multipart/mixed; boundary=b',
            '',
            '--b',
            'Content-Type: multipart/mixed; boundary=c',
            '',
            ...parts(3, 'c'),
            '--c--',
          ],
          3,
        )
        assert.deepEqual(defects, ['too_many_parts'])
      })

      it('allows a message at the cap', () => {
        const { body, defects } = parse(
          ['Content-Type: multipart/mixed; boundary=b', '', ...parts(3)],
          3,
        )
        assert.equal(body.children.length, 3)
        assert.deepEqual(defects, [])
      })
    })

    for (const type of ['text/plain', 'application/octet-stream']) {
      it(`decodes separately padded base64 chunks in ${type}`, () => {
        const parsed = attachmentContents([
          `Content-Type: ${type}`,
          'Content-Transfer-Encoding: base64',
          '',
          'SGVsbG8=',
          'IHNwYW0gdmlhZ3Jh',
          'IQ==Pw==',
        ])
        parsed.body.parse_end()
        const text =
          type === 'text/plain' ? parsed.body.bodytext : contents(parsed)[0][0]
        assert.equal(text, 'Hello spam viagra!?')
      })
    }

    it('decodes the last group of an unpadded base64 body', () => {
      const body = new Body()
      body.state = 'headers'
      for (const line of [
        'Content-Type: text/plain',
        'Content-Transfer-Encoding: base64',
        '',
        'YWJjZA',
      ]) {
        body.parse_more(`${line}\n`)
      }
      body.parse_end()
      assert.equal(body.bodytext, 'abcd')
    })

    it('a truncated multipart returns the text its last part held for filters', () => {
      const body = new Body()
      body.set_banner(['BANNER', '<b>BANNER</b>'])
      body.state = 'headers'
      let out = ''
      for (const line of [
        'Content-Type: multipart/mixed; boundary=b',
        '',
        '--b',
        'Content-Type: text/plain',
        '',
        'hello',
      ]) {
        out += body.parse_more(`${line}\n`)
      }
      out += body.parse_end()
      assert.match(out, /hello\n\nBANNER\n/)
    })

    describe('multipart boundary', () => {
      const cases = [
        ['quoted', 'multipart/mixed; boundary="abc"', 'abc'],
        ['folded', 'multipart/mixed;\n boundary="abc"', 'abc'],
        [
          'encoded-word',
          'multipart/mixed; boundary="=?utf-8?q?abc?="',
          '=?utf-8?q?abc?=',
        ],
        [
          'decoy x-boundary',
          'multipart/mixed; x-boundary="no"; boundary="abc"',
          'abc',
        ],
        [
          'decoy inside a quoted parameter',
          'multipart/mixed; foo="; boundary=no"; boundary=abc',
          'abc',
        ],
        [
          'RFC 2231 continuation',
          'multipart/mixed; boundary*0=ab; boundary*1=c',
          'abc',
        ],
        ['leading space', 'multipart/mixed; boundary=" b"', ' b'],
        [
          'comment before the name',
          'multipart/mixed; (c) boundary="abc"',
          'abc',
        ],
        [
          'comment between name and =',
          'multipart/mixed; boundary(c)="abc"',
          'abc',
        ],
        [
          'decoy inside a comment',
          'multipart/mixed; (x; boundary=no) boundary=abc',
          'abc',
        ],
        [
          'repeated Content-Type, blank boundary on the first',
          ['multipart/mixed; boundary=" "', 'multipart/mixed; boundary=abc'],
          'abc',
        ],
        [
          'repeated Content-Type, boundary on the second',
          ['multipart/mixed', 'multipart/mixed; boundary=abc'],
          'abc',
        ],
      ]
      for (const [label, contentType, boundary] of cases) {
        it(label, () => {
          assert.deepEqual(attachmentNames(contentType, boundary, []), [''])
        })
      }
    })

    describe('filename', () => {
      const cases = [
        [
          'RFC 2231 value then a parameter without a space',
          "attachment; filename*=utf-8''a.exe;x=y",
          'a.exe',
        ],
        [
          'decoy x-filename',
          'attachment; x-filename="safe.txt"; filename="evil.exe"',
          'evil.exe',
        ],
        [
          'decoy inside a quoted parameter',
          'attachment; foo="; filename=safe.txt"; filename="evil.exe"',
          'evil.exe',
        ],
        [
          'RFC 2047 encoded-word',
          'attachment; filename="=?utf-8?B?Y2Fmw6kucGRm?="',
          'café.pdf',
        ],
        [
          'RFC 2231 non-UTF-8 charset',
          "attachment; filename*=iso-8859-1''caf%E9.txt",
          'café.txt',
        ],
        [
          'RFC 2231 continuation with apostrophes',
          'attachment; filename*0="Bob\'s and Al\'s"; filename*1=".txt"',
          "Bob's and Al's.txt",
        ],
        [
          'comment before the name',
          'attachment; (c) filename="a.exe"',
          'a.exe',
        ],
        [
          'CR/LF in an encoded-word',
          'attachment; filename="=?utf-8?Q?a=0D=0Ab.exe?="',
          'ab.exe',
        ],
        [
          'RFC 2231 value holding a literal encoded-word',
          "attachment; filename*=utf-8''invoice%3D%3Futf-8%3FQ%3F%3D2Eexe%3F%3D",
          'invoice=?utf-8?Q?=2Eexe?=',
        ],
        [
          'CR/LF in an RFC 2231 value',
          "attachment; filename*=utf-8''a%0D%0Ab.exe",
          'ab.exe',
        ],
        [
          'C1 control (NEL) in an RFC 2231 value',
          "attachment; filename*=utf-8''a%C2%85b.exe",
          'ab.exe',
        ],
        [
          'U+2028 and U+2029 line separators',
          "attachment; filename*=utf-8''a%E2%80%A8b%E2%80%A9c.exe",
          'abc.exe',
        ],
        [
          'right-to-left override disguising the extension',
          "attachment; filename*=utf-8''invoice%E2%80%AEfdp.exe",
          'invoicefdp.exe',
        ],
        [
          'bidi isolate and mark in an encoded-word',
          'attachment; filename="=?utf-8?Q?a=E2=81=A6b=E2=80=8F.exe?="',
          'ab.exe',
        ],
      ]
      for (const [label, disposition, expected] of cases) {
        it(label, () => {
          const names = attachmentNames('multipart/mixed; boundary=b', 'b', [
            `Content-Disposition: ${disposition}`,
          ])
          assert.deepEqual(names, [expected])
        })
      }

      it('an empty Content-Disposition filename falls back to the Content-Type name', () => {
        const names = attachmentNames('multipart/mixed; boundary=b', 'b', [
          'Content-Disposition: attachment; filename=""',
          'Content-Type: application/x-msdownload; name="evil.exe"',
        ])
        assert.deepEqual(names, ['evil.exe'])
      })

      it('a control-only filename on a repeated Content-Disposition yields to the next', () => {
        const names = attachmentNames('multipart/mixed; boundary=b', 'b', [
          'Content-Disposition: attachment; filename="=?utf-8?Q?=0D=0A?="',
          'Content-Disposition: attachment; filename="evil.exe"',
        ])
        assert.deepEqual(names, ['evil.exe'])
      })

      for (const [label, disposition] of [
        ['whitespace-only', 'attachment; filename=" "'],
        ['control-only', 'attachment; filename="=?utf-8?Q?=0D=0A?="'],
      ]) {
        it(`a ${label} Content-Disposition filename falls back to the Content-Type name`, () => {
          const names = attachmentNames('multipart/mixed; boundary=b', 'b', [
            `Content-Disposition: ${disposition}`,
            'Content-Type: application/x-msdownload; name="evil.exe"',
          ])
          assert.deepEqual(names, ['evil.exe'])
        })
      }
    })

    describe('mime_defect', () => {
      const defects = (lines) => {
        const body = new Body()
        const found = []
        body.on('mime_defect', (defect) => found.push(defect))
        body.state = 'headers'
        for (const line of lines) body.parse_more(`${line}\n`)
        body.parse_end()
        return found
      }

      it('a well-formed message has none', () => {
        assert.deepEqual(
          defects([
            'Content-Type: multipart/mixed; boundary="b"',
            '',
            '--b',
            'Content-Disposition: attachment; filename="a \\"q\\".txt"',
            '',
            'x',
            '--b--',
          ]),
          [],
        )
      })

      it('unclosed quote in Content-Type', () => {
        assert.deepEqual(
          defects([
            'Content-Type: multipart/mixed; foo="x; boundary=abc',
            '',
            'x',
          ]),
          ['ambiguous_params(content-type)', 'no_boundary'],
        )
      })

      it('unclosed quote in a nested Content-Disposition', () => {
        assert.deepEqual(
          defects([
            'Content-Type: multipart/mixed; boundary=b',
            '',
            '--b',
            'Content-Disposition: attachment; filename="evil.exe',
            '',
            'x',
            '--b--',
          ]),
          ['ambiguous_params(content-disposition)'],
        )
      })

      const partDefects = (disposition) =>
        defects([
          'Content-Type: multipart/mixed; boundary=b',
          '',
          '--b',
          ...[disposition].flat().map((d) => `Content-Disposition: ${d}`),
          '',
          'x',
          '--b--',
        ])

      for (const disposition of [
        'attachment; (") foo="x; filename=evil.exe',
        'attachment; x=\\"; foo="x; filename=evil.exe',
        'attachment; (") filename=safe.txt; (") filename=evil.exe',
      ]) {
        it(`ambiguous by lexing: ${disposition}`, () => {
          assert.deepEqual(partDefects(disposition), [
            'ambiguous_params(content-disposition)',
          ])
        })
      }

      for (const disposition of [
        'attachment; filename="a; b.zip"',
        'attachment; filename="Invoice(1).pdf"',
        'attachment; filename="café.pdf"',
        'attachment;\tfilename = "a.txt" ;',
      ]) {
        it(`unambiguous: ${disposition}`, () => {
          assert.deepEqual(partDefects(disposition), [])
        })
      }

      for (const disposition of [
        'attachment; (say "hi") filename="a.txt"',
        'attachment; x"=1; filename=safe.txt; y"=2; filename=evil.exe',
        'attachment; filename=safe.txt; filename=evil.exe',
        'attachment; FILENAME=safe.txt; filename=evil.exe',
        'attachment; filename=Invoice(1).pdf',
        'attachment; filename; filename=evil.exe',
        "attachment; filename*=utf-8''a.txt; filename*=utf-8''b.exe",
        'attachment; filename*0=a; filename*0=b',
        'attachment; filename*0=a; filename*2=b',
        'attachment; filename*1=a; filename*2=b',
        'attachment; filename=a; filename*0=b; filename*2=c; filename*3=d',
        'attachment; filename*01=a',
        "attachment; filename*=utf-8''a; filename*0=b",
        'attachment;; filename=a.txt',
      ]) {
        it(`ambiguous parameters: ${disposition}`, () => {
          assert.deepEqual(partDefects(disposition), [
            'ambiguous_params(content-disposition)',
          ])
        })
      }

      it('a folded Content-Type with a trailing semicolon is unambiguous', () => {
        assert.deepEqual(
          defects([
            'Content-Type: text/plain; charset=UTF-8;',
            ' format=flowed;',
            '',
            'x',
          ]),
          [],
        )
      })

      for (const disposition of [
        'attachment; filename="a.txt"; filename*=utf-8\'\'b.txt',
        'attachment; filename*0="a"; filename*1=".txt"',
      ]) {
        it(`distinct parameters: ${disposition}`, () => {
          assert.deepEqual(partDefects(disposition), [])
        })
      }

      for (const contentType of [
        'multipart/mixed; boundary=b; boundary=c',
        "multipart/mixed; boundary=b; boundary*=utf-8''c",
        'multipart; boundary=b',
        'multipart/mixed; x"=1; boundary=b; y"=2; boundary=c',
      ]) {
        it(`ambiguous boundary: ${contentType}`, () => {
          assert.ok(
            defects([`Content-Type: ${contentType}`, '', 'x']).includes(
              'ambiguous_params(content-type)',
            ),
          )
        })
      }

      it('repeated Content-Disposition', () => {
        assert.deepEqual(
          partDefects([
            'attachment; filename="safe.txt"',
            'attachment; filename="evil.exe"',
          ]),
          ['repeated(content-disposition)'],
        )
      })

      it('repeated Content-Type in a nested part', () => {
        assert.deepEqual(
          defects([
            'Content-Type: multipart/mixed; boundary=b',
            '',
            '--b',
            'Content-Type: text/plain',
            'Content-Type: application/octet-stream',
            '',
            'x',
            '--b--',
          ]),
          ['repeated(content-type)'],
        )
      })

      it('multipart without a boundary', () => {
        assert.deepEqual(defects(['Content-Type: multipart/mixed', '', 'x']), [
          'no_boundary',
        ])
      })
    })

    describe('content-type-name', () => {
      it('with-quotes', () =>
        new Promise((resolve, reject) => {
          const body = new Body()
          body.on('attachment_start', (ct, filename) => {
            try {
              assert.equal(filename, 'aaaa.zip')
              resolve()
            } catch (err) {
              reject(err)
            }
          })
          body.header.parse(['Content-Type: application/zip; name="aaaa.zip"'])
          body.parse_start('')
        }))

      it('without-quotes', () =>
        new Promise((resolve, reject) => {
          const body = new Body()
          body.on('attachment_start', (ct, filename) => {
            try {
              assert.equal(filename, 'aaaa.zip')
              resolve()
            } catch (err) {
              reject(err)
            }
          })
          body.header.parse(['Content-Type: application/zip; name=aaaa.zip'])
          body.parse_start('')
        }))

      it('with-quotes-and-semicolons', () =>
        new Promise((resolve, reject) => {
          const body = new Body()
          body.on('attachment_start', (ct, filename) => {
            try {
              assert.equal(filename, 'aaaa; bbb; cccc.zip')
              resolve()
            } catch (err) {
              reject(err)
            }
          })
          body.header.parse([
            'Content-Type: application/zip; name="aaaa; bbb; cccc.zip"',
          ])
          body.parse_start('')
        }))

      it('with-one-quote-left', () =>
        new Promise((resolve, reject) => {
          const body = new Body()
          body.on('attachment_start', (ct, filename) => {
            try {
              assert.equal(filename, 'aaaa; bbb; cccc.zip')
              resolve()
            } catch (err) {
              reject(err)
            }
          })
          body.header.parse([
            'Content-Type: application/zip; name="aaaa; bbb; cccc.zip',
          ])
          body.parse_start('')
        }))

      it('with-one-quote-right', () =>
        new Promise((resolve, reject) => {
          const body = new Body()
          body.on('attachment_start', (ct, filename) => {
            try {
              assert.equal(filename, 'aaaa')
              resolve()
            } catch (err) {
              reject(err)
            }
          })
          body.header.parse([
            'Content-Type: application/zip; name=aaaa; bbb; cccc.zip"',
          ])
          body.parse_start('')
        }))
    })
  })
})
