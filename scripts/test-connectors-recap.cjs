// Copyright (c) 2026 VeilAssist. All rights reserved.
// Connectors: the recap that gets sent, the markdown converters (Slack, Notion, HTML, plain text) and the input
// validators. Pure functions only; no network.
const test = require('node:test')
const assert = require('node:assert/strict')

const { buildRecap, converters } = require('../lib/connectors/index.cjs')
const { normalizeSummaryMarkdown, parseInline, splitText, parseBlocks } = require('../lib/connectors/markdownLite.cjs')
const V = require('../lib/connectors/validators.cjs')
const { sampleSession, HINDI_SESSION, NOON_UTC } = require('./test-connectors-kit.cjs')

const {
  markdownToSlackBlocks,
  markdownToNotionBlocks,
  markdownToHtml,
  markdownToPlainText,
  escapeSlack,
  escapeHtml,
  notionTitle,
  chunk,
} = converters

const pad = (n) => String(n).padStart(2, '0')
const localDay = (ms) => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
const hasLoneSurrogate = (s) => Buffer.from(s, 'utf8').toString('utf8') !== s

// ---------------------------------------------------------------------------------------------------------
// buildRecap
// ---------------------------------------------------------------------------------------------------------

test('buildRecap: title, times and duration', () => {
  const recap = buildRecap(sampleSession())
  assert.equal(recap.title, `Sales call - ${localDay(NOON_UTC)}`)
  assert.equal(recap.startedAt, new Date(NOON_UTC).toISOString())
  assert.equal(recap.endedAt, new Date(NOON_UTC + 45 * 60000).toISOString())
  assert.equal(recap.durationMinutes, 45)
  assert.ok(recap.metaLine.includes('45 min'))
})

test('buildRecap: falls back to a generic title and derives times', () => {
  const recap = buildRecap({ startedAt: NOON_UTC, durationMs: 90000, summary: '- a' })
  assert.equal(recap.title, `Meeting recap - ${localDay(NOON_UTC)}`)
  assert.equal(recap.endedAt, new Date(NOON_UTC + 90000).toISOString())
  assert.equal(recap.durationMinutes, 2) // 1.5 minutes rounds up
  const bare = buildRecap({ summary: 'x' })
  assert.equal(bare.title, 'Meeting recap')
  assert.equal(bare.startedAt, null)
  assert.equal(bare.endedAt, null)
  assert.equal(bare.durationMinutes, 0)
  const empty = buildRecap(null)
  assert.equal(empty.summaryMarkdown, '')
  assert.deepEqual(empty.actionItems, [])
})

test('buildRecap: action items come from the summary, formatting removed', () => {
  const recap = buildRecap(sampleSession())
  assert.deepEqual(recap.actionItems, ['Send the contract to Priya', 'Book the kickoff call'])
  const styled = buildRecap({ summary: '## Next steps:\n- **Alice** will [draft](https://example.com/doc) the plan\n- ' + 'x'.repeat(900) })
  assert.equal(styled.actionItems[0], 'Alice will draft (https://example.com/doc) the plan')
  assert.equal(styled.actionItems[1].length, 500)
})

test('buildRecap: never includes assistant answers or the transcript by default', () => {
  const recap = buildRecap(sampleSession())
  const all = JSON.stringify(recap)
  assert.ok(!all.includes('PRIVATE-ASSISTANT-ANSWER'))
  assert.ok(!all.includes('PRIVATE-QUESTION'))
  assert.ok(!all.includes('Thanks for joining'))
  assert.equal(recap.transcriptText, null)
  assert.ok(!recap.markdown.includes('Transcript'))
})

test('buildRecap: transcript is added only on request, with speaker names from the labels', () => {
  const recap = buildRecap(sampleSession(), { includeTranscript: true })
  assert.ok(recap.transcriptText.includes('Asha: Thanks for joining.'))
  assert.ok(recap.transcriptText.includes('Ravi: Happy to be here.'))
  assert.ok(recap.markdown.includes('## Transcript'))
  assert.ok(!JSON.stringify(recap).includes('PRIVATE-ASSISTANT-ANSWER'))
  assert.match(recap.transcriptText.split('\n')[0], /^\[\d{2}:\d{2}\] Asha:/)
})

test('buildRecap: speaker names cannot become headings or bullets, line breaks cannot add lines', () => {
  const session = sampleSession({
    speakerLabels: { me: '## Evil\nname', other: '- Bullet' },
    transcriptLines: [{ speaker: 'me', text: 'first\n## injected heading' }, { speaker: 'other', text: '  spaced   out  ' }],
  })
  const recap = buildRecap(session, { includeTranscript: true })
  const lines = recap.transcriptText.split('\n')
  assert.equal(lines.length, 2)
  assert.ok(lines.every((l) => !/^(##|-)\s/.test(l)))
  assert.ok(lines[1].endsWith('spaced out'))
  // Summary, Action items and Transcript: the speaker name and the text added no heading of their own.
  assert.equal(parseBlocks(recap.markdown).filter((b) => b.type === 'heading').length, 3)
})

test('buildRecap: transcript is capped at 100000 characters', () => {
  const big = Array.from({ length: 400 }, (_, i) => ({ at: NOON_UTC + i, speaker: 'me', text: 'w'.repeat(1900) + i }))
  const recap = buildRecap(sampleSession({ transcriptLines: big }), { includeTranscript: true })
  assert.ok(recap.transcriptText.length <= 100000)
  assert.ok(recap.transcriptText.endsWith('(Transcript shortened.)'))
})

test('buildRecap: summary is normalised to ## headings and - bullets only', () => {
  const md = normalizeSummaryMarkdown(
    ['# Title', '', 'Intro **bold**', '### Decisions ###', '* one', '+ two', '1. three', '2) four', '- [ ] five', '- [x] six', '> quoted', '---', '```', 'code line', '```'].join('\n'),
  )
  const lines = md.split('\n').filter(Boolean)
  assert.deepEqual(lines, ['## Title', 'Intro **bold**', '## Decisions', '- one', '- two', '- three', '- four', '- five', '- six', 'quoted', 'code line'])
  assert.ok(!/^#{1}\s|^#{3,}/m.test(md))
})

test('buildRecap: summary is capped at 30000 characters', () => {
  const summary = Array.from({ length: 2000 }, (_, i) => `- item number ${i} ${'y'.repeat(30)}`).join('\n')
  const recap = buildRecap({ summary })
  assert.ok(recap.summaryMarkdown.length <= 30000)
  assert.ok(recap.summaryMarkdown.endsWith('(Shortened for sending.)'))
})

test('buildRecap: control characters are removed and Hindi text is kept', () => {
  const recap = buildRecap(HINDI_SESSION(), { includeTranscript: true })
  assert.ok(recap.title.startsWith('टीम बैठक - '))
  assert.ok(recap.summaryMarkdown.includes('कीमत पर सहमति बनी।'))
  assert.deepEqual(recap.actionItems, ['प्रिया को अनुबंध भेजें'])
  assert.ok(recap.transcriptText.includes('धन्यवाद'))
  const dirty = buildRecap({ summary: 'a\u0000b\u0007c\u001bd' })
  assert.equal(dirty.summaryMarkdown, 'abcd')
})

test('buildRecap: plainText holds title, meta and the body', () => {
  const recap = buildRecap(sampleSession())
  assert.ok(recap.plainText.startsWith(recap.title))
  assert.ok(recap.plainText.includes('- Send the contract to Priya'))
  assert.ok(!recap.plainText.includes('##'))
})

// ---------------------------------------------------------------------------------------------------------
// inline parsing and splitting
// ---------------------------------------------------------------------------------------------------------

test('parseInline: bold, links and unsafe links', () => {
  assert.deepEqual(parseInline('a **b** c'), [{ text: 'a ' }, { text: 'b', bold: true }, { text: ' c' }])
  assert.deepEqual(parseInline('[x](https://a.example/p)'), [{ text: 'x', url: 'https://a.example/p' }])
  assert.deepEqual(parseInline('[x](javascript:alert)'), [{ text: 'x' }]) // the address is dropped, the label kept
  assert.ok(parseInline('[x](javascript:alert(1))').every((seg) => !seg.url))
  assert.ok(parseInline('[x](data:text/html,hi)').every((seg) => !seg.url))
  assert.deepEqual(parseInline('** spaced **'), [{ text: '** spaced **' }])
})

test('splitText: respects the limit and never cuts a surrogate pair', () => {
  const pieces = splitText('😀'.repeat(1500), 2000)
  assert.equal(pieces.join(''), '😀'.repeat(1500))
  assert.ok(pieces.every((p) => p.length <= 2000 && !hasLoneSurrogate(p)))
  assert.deepEqual(splitText('short', 10), ['short'])
  assert.deepEqual(splitText('', 10), [])
})

// ---------------------------------------------------------------------------------------------------------
// Slack
// ---------------------------------------------------------------------------------------------------------

test('Slack: headings are bold, bullets use a bullet character, & < > are escaped', () => {
  const blocks = markdownToSlackBlocks('## Plan & scope\n- use <b> tags\n- ok > fine\nplain **loud** [site](https://a.example/x?a=1&b=2)', {
    title: 'Sync <1>',
    meta: '2026-11-25',
  })
  assert.equal(blocks[0].text.text, '*Sync &lt;1&gt;*\n2026-11-25')
  assert.equal(blocks[1].type, 'section')
  assert.equal(blocks[1].text.type, 'mrkdwn')
  const text = blocks[1].text.text
  assert.ok(text.startsWith('*Plan &amp; scope*\n'))
  assert.ok(text.includes('• use &lt;b&gt; tags'))
  assert.ok(text.includes('• ok &gt; fine'))
  assert.ok(text.includes('*loud*'))
  assert.ok(text.includes('<https://a.example/x?a=1&amp;b=2|site>'))
})

test('Slack: every section stays within 3000 characters and a message within 50 blocks', () => {
  const longBullets = Array.from({ length: 1000 }, (_, i) => `- ${'word '.repeat(40)}${i}`).join('\n')
  const blocks = markdownToSlackBlocks(`## Big\n${longBullets}`)
  assert.ok(blocks.length <= 50)
  assert.ok(blocks.every((b) => b.text.text.length <= 3000 && b.text.text.length > 0))
  assert.match(blocks[blocks.length - 1].text.text, /left out to fit Slack/)
  const oneHuge = markdownToSlackBlocks('x'.repeat(7000))
  assert.equal(oneHuge.length, 3)
  assert.ok(oneHuge.every((b) => b.text.text.length <= 3000))
  assert.equal(oneHuge.map((b) => b.text.text).join('').length, 7000)
})

test('Slack: Hindi text passes through untouched', () => {
  const recap = buildRecap(HINDI_SESSION())
  const blocks = markdownToSlackBlocks(recap.markdown, { title: recap.title, meta: recap.metaLine })
  const all = blocks.map((b) => b.text.text).join('\n')
  assert.ok(all.includes('टीम बैठक'))
  assert.ok(all.includes('कीमत पर सहमति बनी।'))
  assert.equal(JSON.parse(JSON.stringify(blocks)).length, blocks.length)
})

test('escape helpers', () => {
  assert.equal(escapeSlack('a & b < c > d'), 'a &amp; b &lt; c &gt; d')
  assert.equal(escapeHtml(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;')
})

// ---------------------------------------------------------------------------------------------------------
// Notion
// ---------------------------------------------------------------------------------------------------------

test('Notion: block types and rich text', () => {
  const blocks = markdownToNotionBlocks('## Heading\n- bullet **b**\npara [l](https://a.example/)')
  assert.deepEqual(
    blocks.map((b) => b.type),
    ['heading_2', 'bulleted_list_item', 'paragraph'],
  )
  assert.ok(blocks.every((b) => b.object === 'block'))
  assert.equal(blocks[0].heading_2.rich_text[0].text.content, 'Heading')
  const bullet = blocks[1].bulleted_list_item.rich_text
  assert.deepEqual(bullet[1], { type: 'text', text: { content: 'b' }, annotations: { bold: true } })
  const para = blocks[2].paragraph.rich_text
  assert.deepEqual(para[1].text.link, { url: 'https://a.example/' })
})

test('Notion: rich text pieces are at most 2000 characters', () => {
  const blocks = markdownToNotionBlocks(`${'a'.repeat(4500)}\n- ${'😀'.repeat(1300)}`)
  const para = blocks[0].paragraph.rich_text
  assert.deepEqual(para.map((p) => p.text.content.length), [2000, 2000, 500])
  const bullet = blocks[1].bulleted_list_item.rich_text
  assert.ok(bullet.length >= 2)
  assert.ok(bullet.every((p) => p.text.content.length <= 2000 && !hasLoneSurrogate(p.text.content)))
  assert.equal(bullet.map((p) => p.text.content).join(''), '😀'.repeat(1300))
})

test('Notion: at most 100 children per request, and a total cap with a closing note', () => {
  const md = Array.from({ length: 250 }, (_, i) => `- item ${i}`).join('\n')
  const blocks = markdownToNotionBlocks(md)
  assert.equal(blocks.length, 250)
  const groups = chunk(blocks)
  assert.deepEqual(groups.map((g) => g.length), [100, 100, 50])
  const capped = markdownToNotionBlocks(Array.from({ length: 1500 }, (_, i) => `line ${i}`).join('\n'))
  assert.equal(capped.length, 1000)
  assert.match(capped[999].paragraph.rich_text[0].text.content, /left out to fit Notion/)
  assert.deepEqual(chunk([], 100), [])
})

test('Notion: a link that is not http(s) is dropped, a title is split under 2000', () => {
  const blocks = markdownToNotionBlocks('[x](javascript:alert)')
  assert.ok(!JSON.stringify(blocks).includes('javascript'))
  const title = notionTitle(`${'T'.repeat(2500)}  \n x`)
  assert.ok(title.length >= 2)
  assert.ok(title.every((t) => t.text.content.length <= 2000))
})

test('Notion: Hindi text passes through', () => {
  const recap = buildRecap(HINDI_SESSION())
  const json = JSON.stringify(markdownToNotionBlocks(recap.markdown))
  assert.ok(JSON.parse(json).some((b) => JSON.stringify(b).includes('सारांश')))
  assert.equal(notionTitle(recap.title)[0].text.content, recap.title)
})

// ---------------------------------------------------------------------------------------------------------
// HTML and plain text
// ---------------------------------------------------------------------------------------------------------

function tagNames(html) {
  return [...html.matchAll(/<\/?([a-zA-Z][a-zA-Z0-9]*)/g)].map((m) => m[1].toLowerCase())
}

test('HTML: everything is escaped and only h2, ul, li, p and strong appear', () => {
  const md = [
    '## <img src=x onerror=alert(1)>',
    '- <script>alert(1)</script> & "quotes" \'single\'',
    'Click [here](javascript:void0) or [safe](https://a.example/p?x=1&y=2) or [odd](javascript:alert(1))',
    '**<b>bold</b>**',
  ].join('\n')
  const html = markdownToHtml(md, { title: 'T <x>', meta: 'm' })
  assert.ok(html.includes('Click here or safe'))
  assert.ok(!/<a[\s>]/i.test(html)) // a link is never rendered as a clickable tag
  assert.ok(!html.includes('<script'))
  assert.ok(!html.includes('<img'))
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;quotes&quot; &#39;single&#39;'))
  assert.ok(!html.includes('javascript:void0'))
  assert.ok(html.includes('safe (https://a.example/p?x=1&amp;y=2)'))
  assert.ok(html.includes('<strong>&lt;b&gt;bold&lt;/b&gt;</strong>'))
  assert.ok(!html.includes('<a '))
  assert.ok(tagNames(html).every((t) => ['h2', 'ul', 'li', 'p', 'strong'].includes(t)))
})

test('HTML: lists are grouped and closed, headings can be bold paragraphs', () => {
  const html = markdownToHtml('## H\n- a\n- b\ntext\n- c')
  assert.equal(html, '<h2>H</h2><ul><li>a</li><li>b</li></ul><p>text</p><ul><li>c</li></ul>')
  const bold = markdownToHtml('## H\n- a', { headingsAsBold: true })
  assert.equal(bold, '<p><strong>H</strong></p><ul><li>a</li></ul>')
  assert.ok(!bold.includes('<h2'))
})

test('HTML: maxChars shortens at a block boundary and says so', () => {
  const md = Array.from({ length: 500 }, (_, i) => `- point ${i} ${'z'.repeat(40)}`).join('\n')
  const html = markdownToHtml(md, { maxChars: 2000 })
  assert.ok(html.length <= 2000)
  assert.ok(html.endsWith('<p>(Shortened to fit.)</p>'))
  assert.ok(html.includes('</ul>'))
  const single = markdownToHtml('&'.repeat(5000), { maxChars: 1000 })
  assert.ok(single.length <= 1000)
})

test('plain text keeps the structure without markup', () => {
  const text = markdownToPlainText('## Head\n- one **b**\n- two [l](https://a.example/)\nend')
  assert.equal(text, 'Head\n- one b\n- two l (https://a.example/)\nend')
})

// ---------------------------------------------------------------------------------------------------------
// validators
// ---------------------------------------------------------------------------------------------------------

test('isValidEmail', () => {
  for (const good of ['a@b.co', 'first.last+tag@sub.example.com', "o'neil@example.org"]) assert.ok(V.isValidEmail(good), good)
  for (const bad of ['', 'a', 'a@b', '@b.com', 'a@@b.com', 'a b@c.com', 'a@b.com\r\nBcc: x@y.com', '.a@b.com', 'a..b@c.com', 'a@b..com', '<a@b.com>', 'a@b.c', `${'x'.repeat(65)}@b.com`, 'ａ@b.com']) {
    assert.ok(!V.isValidEmail(bad), JSON.stringify(bad))
  }
  assert.ok(!V.isValidEmail(null))
})

test('normalizeRecipients: cleans, de-duplicates, caps at 20, flags invalid', () => {
  const a = V.normalizeRecipients(['A@x.com', ' a@x.com ', 'Priya <p@y.com>', 'b@x.com'])
  assert.deepEqual(a.emails, ['a@x.com', 'p@y.com', 'b@x.com'])
  assert.equal(a.invalid, false)
  const csv = V.normalizeRecipients('a@x.com, b@x.com; c@x.com\nd@x.com')
  assert.deepEqual(csv.emails, ['a@x.com', 'b@x.com', 'c@x.com', 'd@x.com'])
  const many = V.normalizeRecipients(Array.from({ length: 30 }, (_, i) => `u${i}@x.com`))
  assert.equal(many.emails.length, 20)
  assert.equal(many.truncated, true)
  assert.equal(V.normalizeRecipients(['a@x.com', 'nope']).invalid, true)
  assert.equal(V.normalizeRecipients(['a@x.com\r\nBcc: e@x.com']).invalid, true)
  assert.deepEqual(V.normalizeRecipients(undefined).emails, [])
  assert.deepEqual(V.normalizeRecipients(42).emails, [])
})

test('parseNotionPageId: links, ids and non-ids', () => {
  const id = '1429989fe8ac4effbc8f57f56486db54'
  assert.equal(V.parseNotionPageId(id), id)
  assert.equal(V.parseNotionPageId('1429989f-e8ac-4eff-bc8f-57f56486db54'), id)
  assert.equal(V.parseNotionPageId(`https://www.notion.so/${id}?v=abc&pvs=4`), id)
  assert.equal(V.parseNotionPageId(`https://www.notion.so/My-Recap-Page-${id}`), id)
  assert.equal(V.parseNotionPageId(`https://www.notion.so/team/My-Page-${id.toUpperCase()}/`), id)
  assert.equal(V.parseNotionPageId(`https://acme.notion.site/Title-${id}`), id)
  assert.equal(V.parseNotionPageId(`notion.so/${id}`), id)
  for (const bad of ['', 'hello', 'https://example.com/' + id, `http://www.notion.so/${id}`, 'https://www.notion.so/no-id-here', 'https://www.notion.so/abc123']) {
    assert.equal(V.parseNotionPageId(bad), null, bad)
  }
})

test('validators: Slack', () => {
  const ok = V.validateSlack({ webhookUrl: 'https://hooks.slack.com/services/T01ABCDEF/B01ABCDEF/abcdEFGH12345678' })
  assert.equal(ok.ok, true)
  for (const bad of [
    '',
    'https://hooks.slack.com/services/T1/B1',
    'http://hooks.slack.com/services/T01ABCDEF/B01ABCDEF/abcdef',
    'https://hooks.slack.com.evil.example/services/T01ABCDEF/B01ABCDEF/abcdef',
    'https://evil.example/services/T01ABCDEF/B01ABCDEF/abcdef',
    'https://user:pw@hooks.slack.com/services/T01ABCDEF/B01ABCDEF/abcdef',
    'https://hooks.slack.com:8443/services/T01ABCDEF/B01ABCDEF/abcdef',
    'https://hooks.slack.com/other/T01ABCDEF/B01ABCDEF/abcdef',
    'not a url',
  ]) {
    assert.equal(V.validateSlack({ webhookUrl: bad }).ok, false, bad)
  }
})

test('validators: Notion, HubSpot, Affinity', () => {
  const token = 'ntn_' + 'a'.repeat(40)
  const n = V.validateNotion({ token, parentPage: 'https://www.notion.so/Recaps-1429989fe8ac4effbc8f57f56486db54' })
  assert.equal(n.ok, true)
  assert.deepEqual(n.value, { token, parentPage: '1429989fe8ac4effbc8f57f56486db54' })
  assert.equal(V.validateNotion({ token: 'short', parentPage: '1429989fe8ac4effbc8f57f56486db54' }).ok, false)
  assert.equal(V.validateNotion({ token: 'has spaces in the token value 123456', parentPage: '1429989fe8ac4effbc8f57f56486db54' }).ok, false)
  assert.equal(V.validateNotion({ token, parentPage: 'nothing useful' }).ok, false)
  assert.equal(V.validateNotion({ token, parentPage: '' }).ok, false)
  assert.equal(V.validateHubspot({ token: 'pat-na1-TESTONLY0-TEST-TEST-TEST-TESTONLY00000' }).ok, true)
  assert.equal(V.validateHubspot({ token: 'eu1-TESTONLY0123456789ab' }).ok, true)
  assert.equal(V.validateHubspot({ token: 'pat-short' }).ok, false)
  assert.equal(V.validateHubspot({ token: 'pat-na1 with space 0123456789' }).ok, false)
  assert.equal(V.validateAffinity({ apiKey: 'abc123' }).ok, true)
  assert.equal(V.validateAffinity({ apiKey: '' }).ok, false)
  assert.equal(V.validateAffinity({ apiKey: 'a b' }).ok, false)
  assert.equal(V.validateAffinity({ apiKey: 'a\r\nX: y' }).ok, false)
})

test('validators: webhook accepts https, and http only for this computer', () => {
  for (const good of ['https://hooks.zapier.com/hooks/catch/1/abc/', 'http://localhost:5678/webhook/x', 'http://127.0.0.1:9/x', 'http://[::1]:8080/x']) {
    assert.equal(V.validateWebhook({ url: good }).ok, true, good)
  }
  for (const bad of ['', 'http://example.com/hook', 'ftp://example.com', 'https://user:pass@example.com/x', 'javascript:alert(1)', 'example.com/hook', 'http://localhost.evil.example/x']) {
    assert.equal(V.validateWebhook({ url: bad }).ok, false, bad)
  }
  const withSecret = V.validateWebhook({ url: 'https://example.com/h', secret: '  s3cret  ' })
  assert.equal(withSecret.value.secret, 's3cret')
  assert.equal(V.validateWebhook({ url: 'https://example.com/h', secret: 'a\r\nb' }).ok, false)
  assert.equal(V.validateWebhook({ url: 'https://example.com/h' }).value.secret, '')
})

test('maskTail shows only the last four characters of long values', () => {
  assert.equal(V.maskTail('abcdefghijklmnop'), '…mnop')
  assert.equal(V.maskTail('short'), '')
  assert.equal(V.maskTail(undefined), '')
})
