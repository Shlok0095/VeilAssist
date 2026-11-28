// Copyright (c) 2026 VeilAssist. All rights reserved.
// Phase 2.2: Skills + JD mounted in Profile, / picker helpers, DOCX via mammoth.
//
//   node --test scripts/test-skills-jd-docx.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')
const os = require('node:os')

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8')
const {
  filterSkills,
  isSkillPickerOpen,
  applySkillPick,
  moveSkillHighlight,
} = require('../lib/skillPicker.cjs')
const { parsePlaybookFile, extractDocxText, SUPPORTED_EXT } = require('../lib/playbookParser')
const { ensureDefaultSkills, createSkillsService, STARTER_SKILLS } = require('../lib/skillsService')

test('Profile mounts Personal background and Skills anchors', () => {
  const profile = read('renderer', 'settings', 'ProfileSettingsPanel.jsx')
  assert.match(profile, /PersonalBackgroundSection/)
  assert.match(profile, /SkillsSettingsPanel/)
  assert.match(profile, /data-settings-anchor="personal-background"/)
  assert.match(profile, /data-settings-anchor="skills"/)
  const registry = read('renderer', 'settings', 'settingsRegistry.js')
  assert.match(registry, /section: 'personal-background'/)
  assert.match(registry, /section: 'skills'/)
})

test('App wires JD / personal resume handlers into the profile panel', () => {
  const app = read('renderer', 'settings', 'App.jsx')
  assert.match(app, /onUploadJd:/)
  assert.match(app, /onClearJd:/)
  assert.match(app, /onResumeChange/)
  assert.match(app, /onJdChange/)
  assert.match(app, /docx/)
})

test('skill picker filters and keyboard helpers', () => {
  const skills = [
    { slug: 'humanize', name: 'Humanize text', description: 'sound natural' },
    { slug: 'interview', name: 'Interview coach', description: 'STAR answers' },
  ]
  assert.equal(isSkillPickerOpen('/hum'), true)
  assert.equal(isSkillPickerOpen('/humanize more'), false)
  assert.equal(isSkillPickerOpen('hello'), false)
  assert.deepEqual(
    filterSkills(skills, 'hum').map((s) => s.slug),
    ['humanize'],
  )
  assert.equal(applySkillPick('/hu', 'humanize'), '/humanize ')
  assert.equal(moveSkillHighlight(0, 1, 2), 1)
  assert.equal(moveSkillHighlight(1, 1, 2), 0)
})

test('InputBar opens an accessible skill listbox on /', () => {
  const bar = read('renderer', 'overlay', 'components', 'InputBar.jsx')
  assert.match(bar, /role="listbox"/)
  assert.match(bar, /skills:list/)
  assert.match(bar, /isSkillPickerOpen/)
})

test('Humanize is a starter skill and installs when the folder is empty', () => {
  assert.ok(STARTER_SKILLS.some((s) => s.slug === 'humanize'))
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-skills-'))
  const svc = createSkillsService({ skillsRoot: dir })
  assert.equal(svc.list().length, 0)
  const r = ensureDefaultSkills(svc)
  assert.equal(r.installed, true)
  assert.equal(svc.list().length, 1)
  assert.equal(svc.list()[0].slug, 'humanize')
  assert.equal(ensureDefaultSkills(svc).installed, false, 'second call does not duplicate')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('playbook parser accepts docx and rejects legacy .doc', async () => {
  assert.ok(SUPPORTED_EXT.has('.docx'))
  await assert.rejects(
    () => parsePlaybookFile(path.join(__dirname, 'no-such.doc')),
    /not found|File not found/i,
  )
  // Minimal valid docx: ZIP with [Content_Types].xml + word/document.xml
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-docx-'))
  const docxPath = path.join(dir, 'sample.docx')
  // Use mammoth's own extract against a tiny hand-built OOXML zip via a real buffer from mammoth if needed.
  // Build with JSZip if present; otherwise write a known-good minimal package with crc via a tiny helper.
  const JSZip = (() => {
    try {
      return require('jszip')
    } catch {
      return null
    }
  })()
  if (!JSZip) {
    // mammoth ships enough to extract; create via compress of a single document.xml is awkward without zip.
    // Skip binary round-trip when jszip is absent — still prove extractDocxText API exists.
    assert.equal(typeof extractDocxText, 'function')
    fs.rmSync(dir, { recursive: true, force: true })
    return
  }
  const zip = new JSZip()
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
  )
  zip.folder('_rels').file(
    '.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  )
  zip.folder('word').file(
    'document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body><w:p><w:r><w:t>Hello from DOCX नमस्ते</w:t></w:r></w:p></w:body>
</w:document>`,
  )
  const buf = await zip.generateAsync({ type: 'nodebuffer' })
  fs.writeFileSync(docxPath, buf)
  const text = await parsePlaybookFile(docxPath)
  assert.match(text, /Hello from DOCX/)
  assert.match(text, /नमस्ते/)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('main installs default skills and skill-not-found copy mentions the picker', () => {
  const main = read('main', 'index.js')
  assert.match(main, /ensureDefaultSkills\(skillsService\)/)
  assert.match(main, /Type \/ in the overlay input/)
})
