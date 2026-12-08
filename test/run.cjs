// test/run.js — self-check for the export engine (no browser needed).
// Loads content.js in a VM with stubbed chrome/document, then runs the
// canvas replay, regex engine, citations and branch extraction against the
// upstream exporter's real conversation fixtures.

'use strict'

const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.join(__dirname, '..')
const file = fs.readFileSync(path.join(ROOT, 'providers/chatgpt.js'), 'utf8')

// the provider wraps its body in createChatGPTProvider(); unwrap it for the VM
// wrap the factory body in a function so `return` stays legal, then call it
const start = file.indexOf('function createChatGPTProvider() {')
const code = file.slice(start)

const sandbox = {
  console,
  document: { cookie: '' },
  chrome: { runtime: { onMessage: { addListener() {} }, sendMessage() {} } },
  URL, Blob: class {
    constructor(parts) {
      this.parts = Array.isArray(parts) ? parts : [parts]
      this.size = this.parts.reduce((n, p) => n + (p.byteLength || p.size || p.length || 0), 0)
    }
    async arrayBuffer() {
      const chunks = []
      for (const p of this.parts) {
        if (p && typeof p.arrayBuffer === 'function') chunks.push(Buffer.from(await p.arrayBuffer()))
        else if (p instanceof Uint8Array) chunks.push(Buffer.from(p.buffer, p.byteOffset, p.byteLength))
        else chunks.push(Buffer.from(p))
      }
      const buf = Buffer.concat(chunks)
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
    }
  },
  TextEncoder, TextDecoder,
  setTimeout, structuredClone,
  CompressionStream: undefined,
}
sandbox.globalThis = sandbox
// The engine functions live inside the factory closure. Instead of copying
// them out, run the whole factory with a captured scope: append a getter
// object assignment at the END of the factory body (before its return), so
// the tests can reach every internal function.
const factoryStart = code.indexOf('function createChatGPTProvider() {')
const bodyStart = code.indexOf('\n', factoryStart) + 1
const lastReturn = code.lastIndexOf('  return {')
// the factory's own return is the LAST '  return {' followed by provider keys; find it by locating 'currentChatId'
const returnIdx = code.lastIndexOf('    currentChatId: () => getChatIdFromUrl(),')
const returnBlockStart = code.lastIndexOf('\n  return {', returnIdx) + 1  // newline-anchored: inner 6-space returns substring-match otherwise
const factoryBody = code.slice(bodyStart, returnBlockStart)
// string concat, NOT a template literal: the factory body itself contains
// backticks and ${} which would terminate an outer template string
// build a self-contained factory: body + engine capture + the original return
// block (from the anchored '  return {' to the end of file)
const returnBlock = code.slice(returnBlockStart)
const moduleCode =
  'function createChatGPTProvider() {\n' +
  factoryBody +
  '\n  globalThis.__engine = { toRegExp, expandReplacement, applyCanvasUpdate, replayCanvases, transformContentReferences, transformFootNotes, extractBranch, shouldSkipMessage, buildZip, collectFileSources, collectImageSources };\n' +
  returnBlock +
  '\ncreateChatGPTProvider();'
sandbox.globalThis = sandbox
vm.createContext(sandbox)
vm.runInContext(moduleCode, sandbox)

const {
  toRegExp, expandReplacement, applyCanvasUpdate, replayCanvases,
  transformContentReferences, transformFootNotes, extractBranch, shouldSkipMessage, buildZip,
  collectFileSources, collectImageSources,
} = sandbox.__engine

let failures = 0
function eq(actual, expected, label) {
  const a = JSON.stringify(actual)
  const b = JSON.stringify(expected)
  if (a === b) { console.log(`  ok  ${label}`) }
  else { failures++; console.error(`  FAIL ${label}\n    expected: ${b}\n    actual:   ${a}`) }
}

function fixture(name) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures', name + '.json'), 'utf8'))
}

// ---- Python-regex engine (cases from the upstream canvas tests) -----------
console.log('canvas regex engine:')
eq(applyCanvasUpdate('First line\nSecond line\n', { pattern: '.*', replacement: 'Only line\n' }), 'Only line\n', 'full rewrite .*')
eq(applyCanvasUpdate('one two one', { pattern: 'one', replacement: 'three' }), 'three two one', 'first match')
eq(applyCanvasUpdate('one two one', { pattern: 'one', replacement: 'three', multiple: true }), 'three two three', 'multiple')
eq(applyCanvasUpdate('First line\nSecond line\n', { pattern: '$', replacement: '\\nThird line' }), 'First line\nSecond line\nThird line\n', '$ before final newline')
eq(applyCanvasUpdate('Total: 10 apples', { pattern: '(\\d+) (\\w+)', replacement: '\\2 \\1' }), 'Total: apples 10', 'numbered groups')
eq(applyCanvasUpdate('Total: 10 apples', { pattern: '(?P<count>\\d+)', replacement: '[\\g<count>]' }), 'Total: [10] apples', 'named groups')
eq(applyCanvasUpdate('Title\nBody', { pattern: 'Title', replacement: 'Heading\\n=======' }), 'Heading\n=======\nBody', 'replacement escapes')
eq(applyCanvasUpdate('aaa', { pattern: 'a', replacement: '\\g<0>b', multiple: true }), 'ababab', '\\g<0> whole match')
eq(applyCanvasUpdate('abc', { pattern: 'x', replacement: 'y' }), null, 'no match fails')
eq(expandReplacement('\\q', ['b']), null, 'bad escape fails')
eq(expandReplacement('\\1', ['b']), null, 'group out of range fails')
eq(applyCanvasUpdate('cost', { pattern: 'cost', replacement: '$1 and $&' }), '$1 and $&', 'replacement is literal')

// ---- canvas replay on real fixtures ----------------------------------------
console.log('canvas replay:')
{
  const convo = fixture('canvas-document-rewrite')
  const arts = replayCanvases(convo)
  eq(arts.length, 2, 'document-rewrite produces 2 canvas steps')
  eq(arts[0].label, 'created', 'step 1 is a create')
  eq(arts[0].content, 'canvas 1', 'create content')
  eq(arts[1].label, 'updated', 'step 2 is an update')
  eq(arts[1].content, 'canvas 2', 'updated content')
}
{
  const convo = fixture('canvas-code-rewrites')
  const arts = replayCanvases(convo)
  const final = new Map()
  for (const a of arts) if (a.content !== undefined) final.set(a.docId, a)
  const titles = [...final.values()].map(a => a.title)
  eq(titles.includes('canvas title 2') && titles.includes('canvas title 7'), true, 'two distinct code canvases survive')
  const t2 = final.get(arts.find(a => a.title === 'canvas title 2' && a.content)?.docId)
  // the last replayable version of canvas title 2 after multiple rewrites
  const versions2 = arts.filter(a => a.title === 'canvas title 2')
  const lastKnown2 = [...versions2].reverse().find(a => a.content !== undefined)
  eq(lastKnown2.content.includes('canvas 5') || lastKnown2.content === 'canvas 5', true, 'canvas 2 replays through 5 versions')
  const failed = arts.filter(a => a.content === undefined)
  eq(failed.length >= 2, true, 'hand-edited canvases reported unavailable')
}

// ---- branch extraction on the image-generation fixture ---------------------
console.log('branch extraction:')
{
  const convo = fixture('image-generation')
  const branch = extractBranch(convo)
  const roles = branch.map(n => n.message.author.role)
  eq(roles.includes('system'), false, 'no system messages')
  const recap = branch.some(n => n.message.content.content_type === 'reasoning_recap')
  eq(recap, false, 'reasoning recap skipped')
  const emptyAssistant = branch.some(n => n.message.author.role === 'assistant'
    && n.message.content.content_type === 'text'
    && !n.message.content.parts.join('').trim())
  eq(emptyAssistant, false, 'empty assistant text skipped')
  const images = collectImageSources(convo)
  eq(images.length, 5, '5 unique image pointers collected (deduped across nodes)')
  const sandboxLinks = collectFileSources(convo)
  eq(sandboxLinks.length, 0, 'no file links in fixture')
}

// ---- citations --------------------------------------------------------------
console.log('citations:')
{
  const md = transformContentReferences(
    'answer \uE200cite\uE202turn0search1\uE201 end',
    { content_references: [
      { type: 'webpage', matched_text: '\uE200cite\uE202turn0search1\uE201', items: [{ title: 'Example', url: 'https://example.com' }] },
      { type: 'sources_footnote', sources: [{ title: 'Src', url: 'https://src.com' }] },
    ] },
  )
  eq(md.includes('[Example](<https://example.com>)'), true, 'inline citation becomes a link')
  eq(md.includes('**Sources:**'), true, 'sources section appended')
  eq(/[\uE200-\uE20F]/.test(md), false, 'no markers left')
}
{
  // transformFootNotes lives inside the factory; grab it via a scoped eval
  const old = transformFootNotes('see 【1†(PrintWiki)】 now', {
    citations: [{ metadata: { extra: { cited_message_idx: 1 }, title: 'PrintWiki' } }],
  })
  eq(old.includes('[^1]'), true, 'old-style footnote marker converted')
  eq(old.includes('[^1]: PrintWiki'), true, 'footnote definition appended')
}
{
  const url = transformContentReferences('go \uE200url\uE202Example\uE202https://example.com\uE201 now', {})
  eq(url.includes('[Example](<https://example.com>)'), true, 'url marker becomes a link')
}

// ---- zip builder -------------------------------------------------------------
console.log('zip:')
;(async () => {
  const files = new Map([
    ['chat.md', new Blob(['# hello\n\nworld'])],
    ['files/file_x/data.csv', new Blob(['a,b\n1,2'])],
  ])
  const zip = await buildZip(files)
  fs.writeFileSync(path.join(__dirname, 'out.zip'), Buffer.from(await zip.arrayBuffer()))
  console.log(`  wrote test/out.zip (${fs.statSync(path.join(__dirname, 'out.zip')).size} bytes) — verify with unzip -t`)
  if (failures === 0) console.log('\nALL PASS')
  else { console.error(`\n${failures} FAILURES`); process.exit(1) }
})()
