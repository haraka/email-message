# Changelog

The format is based on [Keep a Changelog](https://keepachangelog.com/).

### Unreleased

### [2.3.1] - 2027-01-01

- feat: Header and Body take a logger option
- change: remove set_logger()
- change: don't log that iconv isn't installed

### [2.3.0] - 2027-01-01

- feat: set_logger() replaces the console (#46)
- feat(body): announce uuencoded files in text (#47)
- feat(body): announce files in uuencoded parts (#47)
- change(body): decode base64 with libbase64 (#46)
- fix(header): decode words with white space in them (#46)
- fix(header): add() parses address headers (#45)
- fix(body): read text with an invalid type (#48)
- fix(body): read a multipart without its boundary (#50)
- fix(body): read text with an empty type (#50)

### [2.2.0] - 2026-12-31

- feat(body): parse the messages in message/rfc822 (#42)
- feat(body): cap nested messages; emit too_deep (#42)
- feat(body): emit boundary_not_found (#43)
- feat(body): cap headers; emit too_many_headers (#43)
- fix(attachment): resume when no stream is paused (#42)
- fix(attachment): ignore pause() after an abort (#43)
- fix(body): bound the memory cost of short lines (#43)
- fix(body): look for boundaries only in -- lines (#43)
- fix(body): a banner no longer hides a boundary (#43)
- fix(body): encode a banner in an empty part (#43)
- fix(body): keep 8-bit in quoted-printable text (#43)
- fix(body): digest parts default to message/rfc822 (#43)
- fix(body): no-op filters leave text as received (#43)
- fix(body): encode banner markup in UTF-16 text (#43)
- fix(body): banners only in text/plain and html (#43)
- fix(body): no banners in signed mail (#43)
- fix: charset=hex or base64 no longer hides text (#43)
- fix: escape header values in log messages (#43)
- fix(attachment): emit end once (#43)
- fix(header): keep a space that ends a Q word (#43)
- fix(header): decode raw 8-bit text in Q words (#43)
- fix(header): fold long non-ASCII values in add() (#43)
- fix(header): read the charset once per change (#43)
- fix(attachment): announce empty attachments (#44)
- fix(body): announce unknown dispositions (#44)
- fix(body): put the HTML banner at the end (#44)
- fix: read 8-bit text labelled UTF-16 (#44)
- fix: honor the byte order of UTF-16 text (#44)
- fix(header): bare CRs no longer exhaust memory (#44)
- fix(header): add() encodes names, not addresses (#44)
- deps: bump versions (#44)

### [2.1.0] - 2026-12-20

- change(body): one parser for MIME fields (#40)
- doc: mime_defect event and codes (#40)
- feat(body): cap parts; emit too_many_parts (#40)
- feat(body): emit too_deep past maxMimeDepth (#40)
- feat(body): defect for repeated CTE (#40)
- feat(body): emit malformed_header (#40)
- fix(body): truncated multipart ends last part (#40)
- fix(body): only an empty line ends part headers (#40)
- fix(body): the first known CTE applies (#40)
- fix(body): base64 tail, noise, padded chunks (#40)
- fix(body): filters run once per text part (#40)
- fix(body): child events reach later listeners (#40)
- fix(body): banner without </body> appends (#40)
- fix(body): no buffers for empty parts (#40)
- fix(attachment): end once, in order (#40)
- fix(attachment): an abort fails closed (#40)
- fix(header): decode non-ASCII by origin (#40)
- fix(header): join characters split across words (#40)
- fix(header): parse() after add() indexes once (#40)
- fix(header): drop orphan continuation lines (#40)
- fix(header): add() validates names and values (#40)
- fix: read charset with a quote-aware parser (#38)
- fix(body): strip C1, line separators, bidi from filenames (#38)
- fix(header): decode RFC 2231 parameters in place (#39)

### [2.0.2] - 2026-12-19

- feat(body): emit mime_defect for ambiguous MIME (#36)
- fix: parse MIME parameters from the raw header; emit mime_defect (#36)
- fix: header names with WSP before the colon (#34)
- fix(body): read the multipart from the raw header with a quote-aware parser (#36)
- fix(rfc2231): a bare value ends at `;` (#36)
- fix(body): keep a boundary's leading space (#36)
- perf: Header.remove() strips matches in one pass (#35)

### [2.0.1] - 2026-12-03

- noop (#33)

### [2.0.0] - 2026-12-04

- change: publish as @haraka/email-message (#32)
- change: convert to ESM, require Node 24+ (#32)
- change: exports map; no deep imports (#32)
- dep: @haraka/message-stream 3, promise API (#32)
- dep: @haraka/config 2 (#32)
- feat: .d.ts generated from JSDoc (#32)
- doc(README): show the ESM imports (#32)

### [1.4.5] - 2026-11-21

- deps: bump versions (#31)

### [1.4.4] - 2026-09-03

- fix(security): reject unsafe header names (#30)
- deps(all): bump versions (#30)

### [1.4.3] - 2026-08-04

- fix: strip CR/LF from decoded RFC 2047 encoded words (#29)
- deps(all): bump versions (#29)

### [1.4.2] - 2026-08-01

- fix(header): get_addresses parses the raw header, then decodes phrases (#28)

### [1.4.1] - 2026-07-20

- fix(header): replace RFC 2231 regex with tokenizer `lib/rfc2231` (#27)
  - 20-40% faster typical case, 8,000% faster adversarial case
- fix(header): replace RFC 2047 regex with tokenizer `lib/rfc2047` (#27)
  - 2x-3x faster typical case, 1,500% faster adversarial case
- packaging / meta updates (#26)

### [1.4.0] - 2026-05-26

- feat(header): `header.get_addresses(key)` — returns parsed `(Address | Group)[]` (#25)

### [1.3.4] - 2026-05-13

- fix(attachment-stream): cap paused buffer (default 64MB), abort when exceeded (#24)
- fix(body): require exact MIME boundary delimiter per RFC 2046 §5.1.1 (#24)
- fix(body): pass `contentDisposition` to filters on non-empty bodies (#24)
- fix(body): propagate `#depth + 1` to sibling parts in `parse_child` (#24)
- feat(body): `options.maxMimeDepth` overrides the config-derived cap (#24)
- perf(header): short-circuit `_parse_rfc2231` when the input contains no `*` or `=`; fixes O(n²) backtracking on long unstructured headers (15KB `From:` 117ms → 0.02ms) (#24)
- dep: add `@haraka/email-address` ^3.1.5 (#25)
- deps(all): bumped to latest (#24)

### [1.3.3] - 2026-05-10

- dep(message-stream): update to 2.0.4 (#22)

### [1.3.2] - 2026-03-30

- replace polynomial regex with much faster `slice()` (#21)

### [1.3.1] - 2026-03-30

#### Fixes

- header: prevent prototype pollution (#20)
  - belt: use Object.create instead of {}
  - suspenders: add guards for **proto**, constructor, and prototype
- header: switch from recursion to iteration in parser (#20)
  - prevents stack exhaustion vulnerabilities
- body: added max_mime_depth, default 100 (#20)
- body: disallow empty boundaries (#20)

#### Changes

- dep(message-stream): update to v2 (#20)
- test: added vulnerability test suite (#20)
- test: added additional test coverage (#20)
- test: ES2024, table driven (#20)

### [1.3.0] - 2026-03-24

- change: split index.js into `lib/` files (#18)
- style(esnext): some updates (#18)
  - private fields (#)
- doc(README): practical makeover (#18)
- test: organize the test suite (#18)
- test: switch test runner from mocha to node --test (#18)

### [1.2.7] - 2026-03-23

- fix: Buffer.alloc was being called on empty Buffer causing crash (#17)
- deps(all): bumped versions to latest (#17)
- test: added functional tests (#17), covering:
  - plain text, multipart/alternative, multipart/mixed, nested multiparts
  - base64, quoted-printable, and 8bit transfer encodings
  - edge cases: malformed headers, missing multipart boundaries, and base64 wrapping with irregular line lengths and spaces.
  - backpressure: test for AttachmentStream pause()/resume()
- test: remove unnecessary done callbacks in synchronous tests #16
- doc(README): added coverage badge (#17)

### [1.2.6] - 2025-12-23

- feat: use iconv-lite by default (#15)
  - on conversion error, if iconv is installed (manually), try it
- deps(all): bump to latest (#15)

### [1.2.5] - 2025-01-31

- dep(all): bump to latest (#14)
- dep(eslint): upgrade to v9 (#14)
- style(prettier): move config into package.json (#14)

### [1.2.4] - 2024-09-27

- allow attachment filenames containing semicolons #13

### [1.2.3] - 2024-04-24

- style(es6): replace forEach with for...of (#11)
- doc(CONTRIBUTORS): added (#11)

### [1.2.2] - 2024-04-07

- dep: eslint-plugin-haraka -> @haraka/eslint-config (#9)
- lint: updated .eslintrc (#9)
- package.json: updated scripts (#9)
- prettier (#9)

### [1.2.1] - 2024-04-03

- dep(libqp): bump to 2.1.0 (#7)
- dep(libmime): bump to 5.3.4 (#7)
- dep(haraka-message-stream): bump to 1.2.1 (#7)
- dep(mocha & eslint): remove from devDeps (install as needed with npx) (#7)
- add ./test to .npmignore (#7)

### [1.2.0] - 2022-11-29

- dep(libqp): update from 1.1 -> 2.0.1 (#6)

### [1.1.0] - 2022-09-14

- Do not insert banner in text attachments, #3
- chore(climate): configure code climate (#2)

### [1.0.0] - 2022-06-24

- Imported from [Haraka](https://github.com/haraka/Haraka) (#1)

[1.0.0]: https://github.com/haraka/email-message/releases/tag/v1.0.0
[1.1.0]: https://github.com/haraka/email-message/releases/tag/v1.1.0
[1.2.0]: https://github.com/haraka/email-message/releases/tag/v1.2.0
[1.2.1]: https://github.com/haraka/email-message/releases/tag/v1.2.1
[1.2.2]: https://github.com/haraka/email-message/releases/tag/v1.2.2
[1.2.3]: https://github.com/haraka/email-message/releases/tag/v1.2.3
[1.2.4]: https://github.com/haraka/email-message/releases/tag/v1.2.4
[1.2.5]: https://github.com/haraka/email-message/releases/tag/v1.2.5
[1.2.6]: https://github.com/haraka/email-message/releases/tag/v1.2.6
[1.2.7]: https://github.com/haraka/email-message/releases/tag/v1.2.7
[1.3.0]: https://github.com/haraka/email-message/releases/tag/v1.3.0
[1.3.1]: https://github.com/haraka/email-message/releases/tag/v1.3.1
[1.3.2]: https://github.com/haraka/email-message/releases/tag/v1.3.2
[1.3.3]: https://github.com/haraka/email-message/releases/tag/v1.3.3
[1.3.4]: https://github.com/haraka/email-message/releases/tag/v1.3.4
[1.4.0]: https://github.com/haraka/email-message/releases/tag/v1.4.0
[1.4.1]: https://github.com/haraka/email-message/releases/tag/v1.4.1
[1.4.2]: https://github.com/haraka/email-message/releases/tag/v1.4.2
[1.4.3]: https://github.com/haraka/email-message/releases/tag/v1.4.3
[1.4.4]: https://github.com/haraka/email-message/releases/tag/v1.4.4
[1.4.5]: https://github.com/haraka/email-message/releases/tag/v1.4.5
[2.0.0]: https://github.com/haraka/email-message/releases/tag/v2.0.0
[2.0.1]: https://github.com/haraka/email-message/releases/tag/v2.0.1
[2.0.2]: https://github.com/haraka/email-message/releases/tag/v2.0.2
[2.1.0]: https://github.com/haraka/email-message/releases/tag/v2.1.0
[2.2.0]: https://github.com/haraka/email-message/releases/tag/v2.2.0
[2.3.0]: https://github.com/haraka/email-message/releases/tag/v2.3.0
[2.3.1]: https://github.com/haraka/email-message/releases/tag/v2.3.1
