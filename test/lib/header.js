import { spawnSync } from 'node:child_process'
import { describe, it } from 'node:test'
import assert from 'node:assert'
import Header, { contentTypeCharset } from '../../lib/header.js'
import logger from '../../lib/logger.js'

const rawLines = [
  'Return-Path: <helpme@gmail.com>',
  'Received: from [1.1.1.1] ([2.2.2.2])',
  '       by smtp.gmail.com with ESMTPSA id abcdef.28.2016.03.31.12.51.37',
  '       for <foo@bar.com>',
  '       (version=TLSv1/SSLv3 cipher=OTHER);',
  '       Thu, 31 Mar 2016 12:51:37 -0700 (PDT)',
  'From: Matt Sergeant <helpme@gmail.com>',
  `FromUTF8: =?UTF-8?B?S29obOKAmXM=?=
 <Kohls@s.kohls.com>`,
  'Content-Type: multipart/alternative;',
  '   boundary=Apple-Mail-F2C5DAD3-7EB3-409D-9FE0-135C9FD43B69',
  'Content-Type2: multipart/mixed; boundary="nqp=nb64=()I9WT8XjoN"',
  'Content-Transfer-Encoding: 7bit',
  'Mime-Version: 1.0 (1.0)',
  'Subject: Re: Haraka Rocks!',
  'Message-Id: <616DF75E-D799-4F3C-9901-1642B494C45D@gmail.com>',
  'Date: Thu, 31 Mar 2016 15:51:36 -0400',
  'To: The World <world@example.com>',
  'X-Mailer: iPhone Mail (13E233)',
]

const makeHeader = () => {
  const h = new Header()
  h.parse(rawLines)
  return h
}

describe('header', () => {
  describe('encoded words', () => {
    const decoded = (value) => {
      const h = new Header()
      h.parse([`Subject: ${value}\n`])
      return h.get_decoded('subject').trimEnd()
    }

    for (const [value, expected] of [
      ['=?utf-8?Q?Hello_?= =?utf-8?Q?World?=', 'Hello World'],
      ['=?utf-8?Q?café_中?=', 'café 中'],
      ['=?iso-8859-1?Q?café_=E9?=', 'café é'],
      ['=?hex?Q?spam?=', 'spam'],
      ['=?base64?B?c3BhbQ==?=', 'spam'],
    ]) {
      it(`decodes ${value}`, () => assert.equal(decoded(value), expected))
    }

    // Haraka reads the lines of a HELO session as latin1
    for (const [charset, bytes, expected] of [
      ['gb2312', '\xc4\xe3\xba\xc3', '你好'],
      ['koi8-r', '\xf0\xd2\xc9', 'При'],
      ['windows-1252', '\x93a\x94', '“a”'],
      ['utf-8', '\xc3\xa9', 'é'],
    ]) {
      it(`decodes raw ${charset} bytes in a Q word`, () => {
        assert.equal(decoded(`=?${charset}?Q?${bytes}?=`), expected)
      })
    }

    for (const charset of [
      ...['hex', 'base64', 'binary', 'ascii', 'iso-8859-1', 'gb18030'],
      ...['ucs2', 'utf-16', 'utf-16be', 'utf-32', 'utf-7', 'x-unknown'],
    ]) {
      it(`keeps the text of a Q word labelled ${charset}`, () => {
        assert.equal(decoded(`=?${charset}?Q?Привет_viagra?=`), 'Привет viagra')
        assert.equal(decoded(`=?${charset}?Q?viagra_pills?=`), 'viagra pills')
        assert.doesNotThrow(() => decoded(`=?${charset}?Q?\xe9\ud800=FF?=`))
        assert.doesNotThrow(() => decoded(`=?${charset}?B?/w==?=`))
      })
    }

    it('decodes real UTF-16 words', () => {
      assert.equal(decoded('=?utf-16be?B?AGEAYg==?='), 'ab')
      assert.equal(decoded('=?utf-16?B?/v9OLWWH?='), '中文')
      assert.equal(decoded('=?utf-16?B?//4tTodl?='), '中文')
    })

    it('raw text in one UTF-16 word does not change how others are read', () => {
      const real = Buffer.from('viagra 中文', 'utf16le').toString('base64')
      for (const [value, expected] of [
        [
          `=?utf-16le?Q?a_Привет_b?= =?utf-16le?B?${real}?=`,
          'a Привет bviagra 中文',
        ],
        [
          `=?utf-16le?B?${real}?= =?utf-16le?Q?a_Привет?=`,
          'viagra 中文a Привет',
        ],
      ]) {
        assert.equal(decoded(value), expected)
      }
    })

    it('reads a short word by its UTF-16 label', () => {
      assert.equal(decoded('=?utf-16le?B?YE99WQ==?='), '你好')
    })

    it('decodes a raw byte once, whatever the Content-Type', () => {
      const h = new Header()
      h.parse([
        'Content-Type: text/plain; charset=macintosh\n',
        'Subject: =?macintosh?Q?Caf\x8e?=\n',
      ])
      assert.equal(h.get_decoded('subject').trimEnd(), 'Café')
    })

    it('a UTF-16 Content-Type does not apply to other headers', () => {
      const h = new Header()
      h.parse(['Content-Type: text/plain; charset=utf-16\n', 'Subject: Café\n'])
      assert.equal(h.get_decoded('subject').trimEnd(), 'Café')
    })

    for (const value of ['日本語'.repeat(60), 'é a '.repeat(80).trim()]) {
      it(`add() folds a long value: ${value.slice(0, 9)}`, () => {
        const h = new Header()
        h.add('Subject', value)
        const lines = h.lines()[0].trimEnd().split('\r\n')
        assert.ok(lines.length > 1)
        for (const line of lines) assert.ok(line.length <= 90, line)
        assert.equal(h.get_decoded('subject'), value)
        const received = new Header()
        received.parse(h.lines())
        assert.equal(received.get_decoded('subject').trimEnd(), value)
      })
    }

    it('reads the charset once for many raw 8-bit values, until it changes', () => {
      const h = new Header()
      const raw = 'Subject: \xe9\n'
      h.parse(['Content-Type: text/plain; charset=iso-8859-2\n', raw, raw, raw])
      let reads = 0
      const get_all = h.get_all
      h.get_all = (key) => {
        if (key === 'content-type') reads++
        return get_all.call(h, key)
      }
      assert.equal(h.get_decoded('subject'), 'é\né\né')
      assert.equal(reads, 1)
      h.remove('content-type')
      h.add('Content-Type', 'text/plain; charset=koi8-r')
      assert.equal(h.get_decoded('subject').split('\n')[0], 'И')
      assert.equal(reads, 2)
    })

    it('logs a malformed header on one line', (t) => {
      const logged = []
      t.mock.method(logger, 'lognotice', (msg) => logged.push(msg))
      new Header().parse(['bad \x1b[31m\n', ' [CRIT] forged\n'])
      assert.equal(logged.length, 1)
      assert.doesNotMatch(logged[0], /[\n\x1b]/) // eslint-disable-line no-control-regex
    })
  })

  describe('add_headers', () => {
    it('add_basic', () => {
      const h = makeHeader()
      h.add('Foo', 'bar')
      assert.equal(h.lines()[0], 'Foo: bar\n')
      h.add_end('Fizz', 'buzz')
      assert.equal(h.lines()[14], 'Fizz: buzz\n')
    })

    it('add_utf8', () => {
      const h = makeHeader()
      h.add('Foo', 'bøø')
      assert.equal(h.lines()[0], 'Foo: =?UTF-8?Q?b=C3=B8=C3=B8?=\n')
      assert.equal(h.get_decoded('Foo'), 'bøø')

      h.add(
        'Bar',
        'bøø 1234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890',
      )
      assert.equal(
        h.lines()[0],
        'Bar: =?UTF-8?Q?b=C3=B8=C3=B8?= 1234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890\n',
      )
      assert.equal(
        h.get_decoded('Bar'),
        'bøø 1234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890',
      )
    })

    it('add/add_end with missing key', () => {
      const h = new Header()
      h.add('', 'value1')
      assert.equal(h.get('X-Haraka-Blank'), 'value1')
      h.add_end(null, 'value2')
      assert.equal(h.get_all('X-Haraka-Blank')[1], 'value2')
    })
  })

  describe('encoded words with white space in them', () => {
    for (const [value, decoded] of [
      ['=?utf-8?Q?J=C3=B6 b ?= c', 'Jö b  c'],
      ['=?utf-8?Q?a\tb\t?=', 'a\tb\t'],
      ['=?utf-8?B?SsO2 IGI=?=', 'Jö b'],
      ['=?utf-8?Q?a\r\n b?=', 'a b'],
      ['=?utf-8?Q?J=C3=B6 ü?=', 'Jö ü'],
      ['=?utf-8?Q? is not closed', '=?utf-8?Q? is not closed'],
    ]) {
      it(JSON.stringify(value), () => {
        const h = new Header()
        h.parse([`Subject: ${value}\r\n`])
        assert.equal(h.get_decoded('subject'), decoded)
      })
    }
  })

  describe('add address headers', () => {
    for (const [value, names, addresses] of [
      [
        'Jösé <a@x.com>, Jürgen <b@y.com>',
        ['Jösé', 'Jürgen'],
        ['a@x.com', 'b@y.com'],
      ],
      ['"Müller, \\"Jörg\\"" <a@x.com>', ['"Müller, \\"Jörg\\""'], ['a@x.com']],
      [
        'Mary Müller <a@x.com>, b@y.com',
        ['Mary Müller', ''],
        ['a@x.com', 'b@y.com'],
      ],
      [
        `${'Jürgen '.repeat(20).trim()} <a@x.com>`,
        ['Jürgen '.repeat(20).trim()],
        ['a@x.com'],
      ],
    ]) {
      it(`keeps the addresses of ${value.slice(0, 40)}`, () => {
        const h = new Header()
        h.add('To', value)
        assert.match(h.lines()[0], /^[\x20-\x7e\r\n]+$/)
        const parsed = h.get_addresses('to')
        assert.deepEqual(
          parsed.map((a) => a.address),
          addresses,
        )
        assert.deepEqual(
          parsed.map((a) => a.phrase ?? ''),
          names,
        )
      })
    }

    for (const junk of ['\\"', '\\(', '(', '"(', '<']) {
      it(`add() is linear for unclosed ${junk}`, () => {
        const value = `é"${junk.repeat(200000)}`
        const start = performance.now()
        new Header().add('To', value)
        assert.ok(performance.now() - start < 5000)
      })
    }

    for (const [value, decoded, count] of [
      ['=?UTF-8?Q?J=C3=B6s?= Müller <a@x.com>', 'JösMüller <a@x.com>', 1],
      ['Müller, Jörg <a@x.com>', 'Müller, Jörg <a@x.com>', 1],
      ['Jösé "Joe <a@x.com>', 'Jösé "Joe <a@x.com>'],
      ['Jösé @ Müller (Sales) <a@x.com>', 'Jösé @ Müller (Sales) <a@x.com>', 1],
      ['山田太郎\u3000<a@x.com>', '山田太郎\u3000<a@x.com>', 1],
      ['Mary\u00a0<a@x.com>', 'Mary\u00a0<a@x.com>', 1],
      ['"é <x@y.com>, B" <a@x.com>', 'é <x@y.com>, B <a@x.com>', 1],
      ['Jösé <a@x.com>,Jürgen <b@y.com>', 'Jösé <a@x.com>,Jürgen <b@y.com>', 2],
      [
        'Dr. Jörg <a@x.com>, J. Bo <b@y.com>',
        'Dr. Jörg <a@x.com>, J. Bo <b@y.com>',
        2,
      ],
      ['b@y.com, Müller, Jörg <a@x.com>', 'b@y.com, Müller, Jörg <a@x.com>'],
      ['b@y.com (Jösé)', 'b@y.com (Jösé)', 1],
      ['Jösé [HR] <a@x.com>, é <b@y.com>', 'Jösé [HR] <a@x.com>, é <b@y.com>'],
      ['é <a@x.com> ; ü <b@y.com>', 'é <a@x.com> ; ü <b@y.com>', 1],
    ]) {
      it(`encodes ${JSON.stringify(value)}`, () => {
        const h = new Header()
        h.add('To', value)
        assert.match(h.lines()[0], /^[\x20-\x7e\r\n]+$/)
        assert.equal(h.get_decoded('to'), decoded)
        if (count) assert.equal(h.get_addresses('to').length, count)
      })
    }

    it('leaves an address as it is', () => {
      const h = new Header()
      h.add('Cc', 'é <jösé@x.com>')
      assert.equal(h.get('cc'), '=?UTF-8?Q?=C3=A9?= <jösé@x.com>')
      h.add('Bcc', 'jösé@x.com')
      assert.equal(h.get('bcc'), 'jösé@x.com')
    })

    it('leaves an encoded name unquoted', () => {
      const h = new Header()
      h.add('To', '=?UTF-8?Q?J._M=C3=BC?= <a@x.com>, b@y.com (é)')
      assert.doesNotMatch(h.get('to'), /"/)
      assert.equal(h.get_decoded('to'), 'J. Mü <a@x.com>, b@y.com (é)')
    })

    it('keeps the folds of a group', () => {
      const h = new Header()
      const members = Array.from({ length: 60 }, (_, i) => `m${i}@example.com`)
      h.add('To', `Jösé: ${members.join(',\r\n ')};`)
      assert.equal(h.get('to').split('\r\n').length, 60)
      assert.equal(h.get_addresses('to')[0].addresses.length, 60)
    })

    for (const name of [
      '"é <x@y.com>, ü"',
      '"é\\" <x@y.com>, \\"ü"',
      '(é <x@y.com>, ü)',
    ]) {
      for (const address of ['<a@x.com>', '<a@x.com.>']) {
        it(`takes no address from ${name} before ${address}`, () => {
          const h = new Header()
          h.add('From', `${name} ${address}`)
          assert.doesNotMatch(h.get('from'), /x@y\.com/)
          assert.match(h.get('from'), /a@x\.com/)
        })
      }
    }
  })

  describe('continuations', () => {
    it('continuations_decoded', () => {
      const h = makeHeader()
      assert.ok(!/\n/.test(h.get_decoded('content-type')))
    })
  })

  it('bare CRs do not multiply the memory of a header', () => {
    const { status, stderr } = spawnSync(
      process.execPath,
      [
        '--max-old-space-size=96',
        '--input-type=module',
        '-e',
        `import Header from ${JSON.stringify(new URL('../../lib/header.js', import.meta.url).href)}
        const line = 'X:' + '\\r'.repeat(988) + '\\r\\n'
        new Header().parse(Array(6000).fill(line))`,
      ],
      { encoding: 'utf8' },
    )
    assert.equal(status, 0, stderr.slice(0, 300))
  })

  describe('decode', () => {
    const cases = [
      {
        name: 'multiline 8bit header (#2675)',
        input: [
          'Content-Disposition: attachment;\n',
          " filename*0*=utf-8''%E8%AC%9B%E6%BC%94%E4%BC%9A%E6;\n",
          ' filename*1*=%A1%88%E5%86%85%E6%9B%B8%EF%BC%86%E7%94%B3%E8%BE%BC%E6%9B%B8;\n',
          ' filename*2*=%E6%94%B9%2Etxt\n',
        ],
        expected: '講演会案内書＆申込書改.txt',
      },
      {
        name: 'unfolding (#2702)',
        input: [
          'Subject: =?UTF-8?Q?Die_beliebtesten_CAD-_und_AVA-Programme;_die_kl=C3=BCgsten_K?=\n',
          ' =?UTF-8?Q?=C3=B6pfe_der_Branche;_Abschluss_eines_BIM-Pilotprojekts;_Bauen?=\n',
          ' =?UTF-8?Q?_in_Zeiten_des_Klimawandels;_u.v.m?=\n',
        ],
        expected:
          'Die beliebtesten CAD- und AVA-Programme; die klügsten Köpfe der Branche; Abschluss eines BIM-Pilotprojekts; Bauen in Zeiten des Klimawandels; u.v.m',
      },
      {
        name: 'Subject with emoji',
        input: [
          'Subject: =?utf-8?q?=F0=9F=A7=A1You_can__get_a_date_with_me_if_you_seek_a_beautiful_companion=2E=F0=9F=92=9E?=\r\n',
        ],
        expected:
          '🧡You can  get a date with me if you seek a beautiful companion.💞',
      },
      {
        name: 'UTF-8 character split across two encoded-words',
        input: ['Subject: =?UTF-8?Q?caf=C3?= =?UTF-8?Q?=A9?='],
        expected: 'café',
      },
      {
        name: 'split character across B and Q words in one charset',
        input: ['Subject: =?utf-8?B?Y2Fmww==?= =?UTF-8?Q?=A9?='],
        expected: 'café',
      },
      {
        name: 'Invalid encoding type',
        input: ['Subject: =?UTF-8?Z?foo?='],
        expected: '=?UTF-8?Z?foo?=',
      },
      {
        name: 'Multiple encoded words with space between',
        input: ['Subject: =?UTF-8?Q?foo?= =?UTF-8?Q?bar?='],
        expected: 'foobar',
      },
      {
        name: 'RFC2231 with different charset',
        input: [
          "Content-Type: application/x-stuff; title*=us-ascii'en-us'This%20is%20it",
        ],
        expected: 'title="This is it"',
      },
    ]

    for (const c of cases) {
      it(c.name, () => {
        const h = new Header()
        h.parse(c.input)
        assert.ok(
          h.get_decoded(c.input[0].split(':')[0]).includes(c.expected),
          `Failed: ${c.name}`,
        )
      })
    }
  })

  describe('get', () => {
    it('get_all for nonexistent key', () => {
      const h = new Header()
      const all = h.get_all('nonexistent')
      assert.deepEqual(all, [])
      assert.ok(Object.isFrozen(all))
    })
  })

  describe('get_addresses', () => {
    it('returns parsed addresses for a From header', () => {
      const h = makeHeader()
      const r = h.get_addresses('from')
      assert.equal(r.length, 1)
      assert.equal(r[0].address, 'helpme@gmail.com')
      assert.equal(r[0].phrase, 'Matt Sergeant')
    })

    it('decodes RFC 2047 phrases', () => {
      const h = makeHeader()
      const r = h.get_addresses('FromUTF8')
      assert.equal(r.length, 1)
      assert.equal(r[0].address, 'Kohls@s.kohls.com')
      assert.equal(r[0].phrase, 'Kohl’s')
    })

    it('parses an encoded phrase containing commas', () => {
      const h = new Header()
      h.parse([
        'From: =?utf-8?Q?PORT_Mozipremierek=2C_filmes_h=C3=ADrek=2C_=C3=A9rdekess=C3=A9g?=\n',
        ' =?utf-8?Q?ek=2C_kritik=C3=A1k_=2831=2E_h=C3=A9t=29?= <hirlevel@example.hu>\n',
      ])
      const r = h.get_addresses('from')
      assert.equal(r.length, 1)
      assert.equal(r[0].address, 'hirlevel@example.hu')
      assert.equal(
        r[0].phrase,
        'PORT Mozipremierek, filmes hírek, érdekességek, kritikák (31. hét)',
      )
    })

    it('decodes encoded phrases inside a group', () => {
      const h = new Header()
      h.parse([
        'To: =?utf-8?Q?Kohl=E2=80=99s?=: =?utf-8?Q?Bob=2C_Jr?= <b@y.test>;',
      ])
      const r = h.get_addresses('to')
      assert.equal(r[0].phrase, 'Kohl’s')
      assert.equal(r[0].addresses.length, 1)
      assert.equal(r[0].addresses[0].address, 'b@y.test')
      assert.equal(r[0].addresses[0].phrase, 'Bob, Jr')
    })

    it('returns an empty array for a missing header', () => {
      const h = makeHeader()
      assert.deepEqual(h.get_addresses('nonexistent'), [])
    })

    it('handles multiple addresses in a single header', () => {
      const h = new Header()
      h.parse(['To: a@x.test, "Bob" <b@y.test>, group: c@z.test, d@z.test;'])
      const r = h.get_addresses('to')
      assert.equal(r.length, 3)
      assert.equal(r[0].address, 'a@x.test')
      assert.equal(r[1].address, 'b@y.test')
      // r[2] is a Group with two members
      assert.equal(r[2].addresses.length, 2)
    })
  })

  describe('parse', () => {
    it('get_decoded', () => {
      const h = makeHeader()
      assert.equal(h.lines().length, 13)
      assert.equal(
        h.get_decoded('content-type'),
        'multipart/alternative;   boundary=Apple-Mail-F2C5DAD3-7EB3-409D-9FE0-135C9FD43B69',
      )
      assert.equal(h.get_decoded('fromUTF8'), 'Kohl\u2019s <Kohls@s.kohls.com>')
    })

    it('content type w/parens', () => {
      const h = makeHeader()
      assert.equal(h.lines().length, 13)
      assert.equal(
        h.get_decoded('content-type2'),
        'multipart/mixed; boundary="nqp=nb64=()I9WT8XjoN"',
      )
    })

    it('parse malformed line', () => {
      const h = new Header()
      h.parse(['This is not a header line'])
      assert.deepEqual(h.header_list, ['This is not a header line'])
    })

    it('obsolete syntax: whitespace before the colon', () => {
      const h = new Header()
      h.parse(['X-Test : one', 'X-TEST\t: two'])
      assert.deepEqual(h.get_all('x-test'), ['one', 'two'])
    })

    describe('RFC 2231', () => {
      const decoded = (name, value) => {
        const h = new Header()
        h.parse([`${name}: ${value}\n`])
        return h.get_decoded(name)
      }

      for (const [label, value, expected] of [
        [
          'replaces the encoded parameter',
          "attachment; filename*=utf-8''caf%C3%A9.txt",
          'attachment; filename="café.txt"',
        ],
        [
          'escapes a decoded quote so it cannot forge a parameter',
          "attachment; filename*=utf-8''a%22%3B%20name%3D%22evil.exe",
          'attachment; filename="a\\"; name=\\"evil.exe"',
        ],
        [
          'strips a decoded CR/LF',
          "attachment; filename*=utf-8''a%0D%0AX-Evil:%201",
          'attachment; filename="aX-Evil: 1"',
        ],
        [
          'decodes a non-UTF-8 charset',
          "attachment; filename*=iso-8859-1''caf%E9.txt",
          'attachment; filename="café.txt"',
        ],
        [
          'decodes each parameter with its own charset',
          "attachment; name*=iso-8859-1''caf%E9; title*=utf-8''caf%C3%A9",
          'attachment; name="café"; title="café"',
        ],
        [
          'leaves plain sections percent-encoded',
          'attachment; filename*0="100%25"; filename*1=".txt"',
          'attachment; filename="100%25.txt"',
        ],
        [
          'ignores *= inside a quoted value',
          'attachment; filename="safe.txt"; x="filename*=evil.exe"',
          'attachment; filename="safe.txt"; x="filename*=evil.exe"',
        ],
        [
          'joins sections case-insensitively',
          'attachment; FILENAME*0=a; filename*1=b.exe',
          'attachment; filename="ab.exe"',
        ],
        [
          'does not decode a literal encoded-word twice',
          "attachment; filename*=utf-8''invoice%3D%3Futf-8%3FQ%3F%3D2Eexe%3F%3D",
          'attachment; filename="invoice=?utf-8?Q?=2Eexe?="',
        ],
        [
          'still decodes an encoded-word in a plain parameter',
          'attachment; name="=?utf-8?Q?caf=C3=A9?="; title*=utf-8\'\'x',
          'attachment; name="café"; title="x"',
        ],
      ]) {
        it(label, () => {
          assert.equal(decoded('Content-Disposition', value), expected)
        })
      }

      for (const [label, value] of [
        [
          'a quoted leading value',
          `"attachment; filename=evil.exe"; filename*=utf-8''safe.txt`,
        ],
        [
          'an escaped ; in the leading value',
          `attachment\\; filename=evil.exe; filename*=utf-8''safe.txt`,
        ],
        [
          'a quote in a parameter name',
          `attachment; x"; filename=evil.exe; y*=utf-8''z`,
        ],
      ]) {
        it(`leaves ${label} unrebuilt`, () => {
          assert.equal(decoded('Content-Disposition', value), value)
        })
      }

      it('is not applied outside MIME parameter headers', () => {
        assert.equal(
          decoded('Subject', 'Re: price*=5 today'),
          'Re: price*=5 today',
        )
      })
    })

    it('RFC2231 decodeURIComponent failure', () => {
      const h = new Header()
      h.parse(['Content-Disposition: attachment; filename*=%E8%AC%9B%E6%BC%94'])
      const decoded = h.get_decoded('content-disposition')
      assert.ok(decoded.includes('%E8%AC%9B%E6%BC%94'))
    })

    it('non-ASCII header without encoding', () => {
      const h = new Header()
      h.parse([
        'Content-Type: text/plain; charset=iso-8859-1\n',
        'X-Bio: Matt l\xf8v\xeas Haraka\n',
      ])
      const decoded = h.get_decoded('x-bio')
      assert.ok(decoded.includes('l\xf8v\xeas'))
    })

    it('a charset that is not a charset name is skipped for the next instance', () => {
      const h = new Header()
      h.parse([
        "Content-Type: text/plain; charset*=utf-8''x%0D%0Aforged\n",
        'Content-Type: text/plain; charset=iso-8859-1\n',
      ])
      assert.equal(contentTypeCharset(h), 'iso-8859-1')
    })

    for (const [label, subject] of [
      ['already decoded as UTF-8', 'Привет'],
      [
        'raw UTF-8 bytes decoded as latin1',
        Buffer.from('Привет').toString('latin1'),
      ],
      [
        'raw charset bytes decoded as latin1',
        Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]).toString('latin1'),
      ],
    ]) {
      it(`non-ASCII header ${label}, with a windows-1251 Content-Type`, () => {
        const h = new Header()
        h.parse([
          'Content-Type: text/plain; charset=windows-1251\n',
          `Subject: ${subject}\n`,
        ])
        assert.equal(h.get_decoded('subject'), 'Привет')
      })
    }

    it('decodes raw 8-bit text by a Content-Type added after it', () => {
      const h = new Header()
      const cp1251 = Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]).toString(
        'latin1',
      )
      h.parse([`Subject: ${cp1251}\n`])
      h.add_end('Content-Type', 'text/plain; charset=windows-1251')
      assert.equal(h.get_decoded('subject'), 'Привет')
    })

    it('non-ASCII header ignores an x-charset decoy', () => {
      const h = new Header()
      h.parse([
        'Content-Type: text/plain; x-charset=koi8-r; charset=iso-8859-1\n',
        'X-Bio: Matt l\xf8v\xeas Haraka\n',
      ])
      assert.ok(h.get_decoded('x-bio').includes('l\xf8v\xeas'))
    })
  })

  describe('parse after add', () => {
    it('indexes added headers once', () => {
      const h = new Header()
      h.add('X-Added', 'a')
      h.add_end('X-Appended', 'b')
      h.parse(['Subject: s\n'])
      h.parse(['X-Late: l\n'])
      assert.deepEqual(h.get_all('x-added'), ['a'])
      assert.deepEqual(h.get_all('x-appended'), ['b'])
      assert.deepEqual(h.get_all('subject'), ['s\n'])
      assert.equal(h.get_decoded('x-added'), 'a')
      assert.equal(h.get_decoded('subject'), 's')
      assert.deepEqual(h.lines(), [
        'X-Added: a\n',
        'X-Appended: b\n',
        'Subject: s\n',
        'X-Late: l\n',
      ])
    })
  })

  describe('orphan continuation lines', () => {
    it('drops one that begins the headers, so it cannot fold into a later add()', () => {
      const h = new Header()
      h.parse([' evil\n', 'Subject: s\n'])
      h.add('Authentication-Results', 'x')
      assert.equal(h.toString(), 'Authentication-Results: x\nSubject: s\n')
      assert.deepEqual(h.invalid_headers, [' evil\n'])
    })

    it('drops one that begins a later parse()', () => {
      const h = new Header()
      h.add_end('Authentication-Results', 'x')
      h.parse([' evil\n', 'Subject: s\n'])
      assert.deepEqual(h.get_all('authentication-results'), ['x'])
      assert.equal(h.toString(), 'Authentication-Results: x\nSubject: s\n')
    })

    it('still folds within one parse()', () => {
      const h = new Header()
      h.parse(['Subject: one\n', ' two\n'])
      assert.deepEqual(h.get_all('subject'), ['one\n two\n'])
    })
  })

  describe('headers_decoded', () => {
    it('is an own, enumerable, assignable property', () => {
      const h = new Header()
      h.parse(['Subject: =?utf-8?Q?caf=C3=A9?=\n'])
      assert.deepEqual(JSON.parse(JSON.stringify(h)).headers_decoded, {
        subject: ['café'],
      })
      h.headers_decoded = { subject: ['replaced'] }
      assert.equal(h.get_decoded('subject'), 'replaced')
    })
  })

  describe('add header names', () => {
    for (const key of ['A: b', 'X Foo', 'X-Foo\u00e9', ':']) {
      it(`refuses ${JSON.stringify(key)}`, () => {
        const h = new Header()
        h.add(key, 'v')
        h.add_end(key, 'v')
        assert.deepEqual(h.lines(), [])
      })
    }

    it('trims surrounding whitespace and strips CR/LF', () => {
      const h = new Header()
      h.add(' X-Foo\t', 'a')
      h.add_end('X-Ba\r\nr', 'b')
      assert.deepEqual(h.lines(), ['X-Foo: a\n', 'X-Bar: b\n'])
    })
  })

  describe('add values with blank lines', () => {
    for (const value of ['a\n\nb', 'a\n \nb', 'a\r\n\t\r\nb', 'a\n ']) {
      it(`leaves no whitespace-only line: ${JSON.stringify(value)}`, () => {
        const h = new Header()
        h.add('X-Test', value)
        const lines = h
          .toString()
          .split(/\r\n|\r|\n/)
          .slice(0, -1)
        assert.ok(
          lines.every((l) => /\S/.test(l)),
          JSON.stringify(h.toString()),
        )
      })
    }

    it('keeps a fold as it was', () => {
      const h = new Header()
      h.add('DKIM-Signature', 'v=1;\r\n\tb=abc')
      assert.equal(h.toString(), 'DKIM-Signature: v=1;\r\n\tb=abc\n')
    })
  })

  describe('add non-string values', () => {
    it('stringifies a number', () => {
      const h = new Header()
      h.add('X-Count', 5)
      h.add_end('X-Score', 1.5)
      assert.equal(h.get('x-count'), '5')
      assert.equal(h.get('x-score'), '1.5')
    })

    it('treats null and undefined as empty', () => {
      const h = new Header()
      h.add('X-Null', null)
      h.add_end('X-Undef', undefined)
      assert.deepEqual(h.get_all('x-null'), [''])
      assert.deepEqual(h.get_all('x-undef'), [''])
    })
  })

  describe('remove', () => {
    it('removes only specified header', () => {
      const h = makeHeader()
      h.add('X-Test', 'remove-me')
      h.add('X-Test-1', 'do-not-remove-me')
      h.remove('X-Test')
      assert.equal(h.get('X-Test'), '')
      assert.equal(h.get('X-Test-1'), 'do-not-remove-me')
      assert.ok(
        h.header_list.find((name) => name === 'X-Test-1: do-not-remove-me\n'),
      )
    })

    it('removes multiple matching headers', () => {
      const h = makeHeader()
      h.add('X-Test', 'remove me')
      h.add('X-Test', 'and remove me')
      h.add('X-Test-No', 'leave me')
      h.remove('X-Test')
      assert.equal(h.get('X-Test'), '')
      assert.equal(h.get('X-Test-No'), 'leave me')
      assert.ok(h.header_list.find((name) => name === 'X-Test-No: leave me\n'))
    })

    it('removes obsolete-syntax headers', () => {
      const h = new Header()
      h.parse(['X-Test : one', 'X-Test\t: two', 'X-Test-1 : keep'])
      h.remove('X-Test')
      assert.equal(h.get('X-Test'), '')
      assert.deepEqual(h.header_list, ['X-Test-1 : keep'])
    })

    it('mutates header_list in place', () => {
      const h = new Header()
      h.parse(['X-Test: one', 'Keep: me', 'X-Test: two'])
      const list = h.header_list
      h.remove('X-Test')
      assert.equal(h.header_list, list)
      assert.deepEqual(list, ['Keep: me'])
    })

    it('removes many matching headers', () => {
      const h = new Header()
      h.parse(Array.from({ length: 20000 }, (_, i) => `X-Test: ${i}`))
      h.remove('X-Test')
      assert.deepEqual(h.header_list, [])
    })

    it('remove nonexistent key', () => {
      const h = new Header()
      h.add('Exists', 'yes')
      h.remove('Nonexistent')
      assert.equal(h.get('Exists'), 'yes')
    })
  })
})
