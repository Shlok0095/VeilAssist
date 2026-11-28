// Copyright (c) 2026 VeilAssist. All rights reserved.
// Differential test: connector URL safety against Natively's real webhook code (nativelyevidences/sources/services/outputs).
//   node --test scripts/test-connectors-parity-natively.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const FILE = path.join(__dirname, '..', 'nativelyevidences', 'sources', 'services', 'outputs', 'webhooks.js')
let natively = null
let skip = fs.existsSync(FILE) ? false : 'nativelyevidences is not on disk'
if (!skip) {
  try {
    natively = require(FILE)
  } catch (err) {
    skip = `Natively webhooks.js does not load outside Electron: ${err.message}`
  }
}

const { isPrivateHost, checkWebhookUrl } = require('../lib/connectors/validators.cjs')

const HOSTS = [
  'localhost', 'LOCALHOST', 'foo.localhost', '127.0.0.1', '127.1.2.3', '0.0.0.0', '10.0.0.5', '10.255.255.255',
  '172.15.0.1', '172.16.0.9', '172.31.255.1', '172.32.0.1', '192.168.1.20', '192.167.1.1', '169.254.169.254',
  '169.254.10.10', '100.64.0.1', '100.127.255.255', '100.128.0.1', '224.0.0.1', '255.255.255.255',
  '8.8.8.8', '1.1.1.1', '93.184.216.34', '999.1.1.1', '1.2.3.4.5',
  '[::1]', '[::]', '[fe80::1]', '[fd12:3456::1]', '[fc00::1]', '[::ffff:127.0.0.1]', '[::ffff:10.0.0.1]', '[::ffff:8.8.8.8]',
  '[2606:4700:4700::1111]', 'gpu-box', 'intranet', 'printer.local', 'wiki.internal', 'nas.lan', 'router.home.arpa',
  'hooks.zapier.com', 'example.com', 'api.example.co.uk', 'example.com.', 'xn--bcher-kva.example', '',
]

test('isPrivateHost is identical to Natively on every host', { skip }, () => {
  assert.ok(HOSTS.length >= 45)
  const diffs = HOSTS.filter((h) => isPrivateHost(h) !== natively.isPrivateHost(h))
  assert.deepEqual(diffs, [], `we disagree with Natively on: ${diffs.join(', ')}`)
})

const URLS = [
  'https://hooks.zapier.com/hooks/catch/1/abc', 'https://example.com/webhook', 'https://api.example.com:8443/x?y=1',
  'https://10.0.0.5/hook', 'https://192.168.1.10/x', 'https://169.254.169.254/latest/meta-data', 'https://localhost/x',
  'https://[::1]/x', 'https://router.local/x', 'https://intranet/x', 'https://user:pass@example.com/x',
  'http://example.com/x', 'http://192.168.1.10/x', 'ftp://example.com/x', 'not a url', '',
]

test('a public https URL is accepted and anything private or unsafe is refused, as in Natively', { skip }, () => {
  const rows = URLS.map((u) => ({ u, theirs: natively.checkWebhookUrl(u).ok === true, ours: !!checkWebhookUrl(u) }))
  const diffs = rows.filter((r) => r.theirs !== r.ours)
  assert.deepEqual(diffs, [], JSON.stringify(diffs, null, 1))
})

test('the one deliberate difference: plain http to this computer is allowed here (local n8n) and nowhere else', () => {
  assert.ok(checkWebhookUrl('http://localhost:5678/webhook/abc'))
  assert.ok(checkWebhookUrl('http://127.0.0.1/x'))
  assert.equal(checkWebhookUrl('http://192.168.1.10/x'), null)
  assert.equal(checkWebhookUrl('http://10.0.0.5/x'), null)
  if (natively) assert.equal(natively.checkWebhookUrl('http://localhost:5678/x').ok, false)
})
