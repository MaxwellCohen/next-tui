// Fuzz harness: `node test/fuzz.mjs [iterations] [seed]`
// Exercises the output parser, the TUI renderer (frame-size invariants), the arg parser,
// config diffing and the route scanner with random and mutated inputs.
import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { DevSession } from '../src/dev/session.js'
import { runTui, __test } from '../src/dev/tui.js'
import { parseArgs } from '../src/cli.js'
import { diffConfig } from '../src/dev/config-diff.js'
import { scanRoutes } from '../src/dev/routes.js'
import { strip } from '../src/utils.js'

const ITER = +(process.argv[2] || 300)
let seed = +(process.argv[3] || Date.now() % 1e9)
const SEED0 = seed
const rand = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296 }
const pick = (a) => a[Math.floor(rand() * a.length)]
const int = (n) => Math.floor(rand() * n)

// ---------- input generators ----------
const NEXT_LINES = [
  '   ▲ Next.js 16.5.0 (Turbopack)', '   ▲ Next.js 14.2.3', '   ▲ Next.js 15.0.0-canary.12 (webpack)',
  '   - Local:        http://localhost:3000', '   - Network:      http://192.168.1.5:3000', '   - Environments: .env.local, .env',
  '   - Experiments (use with caution):', '     · turbopackFileSystemCacheForDev', ' ✓ Starting...', ' ✓ Ready in 1234ms', ' ✓ Ready in 2.1s',
  ' ✓ Running next.config.ts took 12ms', ' ○ Compiling / ...', ' ○ Compiling /api/[id] ...', ' ✓ Compiled / in 2.3s', ' ✓ Compiled in 8ms (412 modules)',
  ' GET / 200 in 120ms', ' GET /api/x 404 in 9ms (next.js: 1.6ms, application-code: 8ms)', ' POST /api/checkout 500 in 1.2s (compile: 800ms, render: 400ms)',
  ' GET /a?b=c 200 in 3ms (next.js: 0.8ms, proxy.ts: 1.0ms, application-code: 1.1ms)', ' HEAD / 304 in 1µs', ' DELETE /x 204 in 2ms',
  ' ⚠ Port 3000 is in use by process 123, using available port 3001 instead.', ' ⚠ Fast Refresh had to perform a full reload.',
  ' ⨯ ./app/page.tsx:3:1', 'Module not found: Can\'t resolve \'./foo\'', '  1 | import x from "./foo"', '> 3 | export default 1', '    |  ^', '    at a (b.js:1:2)',
  '    at Object.<anonymous> (node_modules/next/dist/server.js:1:1)', 'https://nextjs.org/docs/messages/module-not-found', ' ⨯ TypeError: Cannot read properties of undefined',
  '  2 | {', "  digest: '3921131734'", '}', ' ⨯ Another next dev server is already running.', '   - PID:          97680', '   - Dir:          /tmp/x',
  ' ⚠ Found a change in next.config.mjs. Restarting the server to apply the changes...', 'Reload env: .env.local', '[db] SELECT 1', 'Error: boom', 'Unhandled Rejection: x',
  '', '   ', '\r', ' ✓ Compiled /x in 1s\r ○ Compiling /y ...',
]
const NASTY = ['\x1b[31mred\x1b[0m', '\x1b]8;;http://x\x07link\x1b]8;;\x07', '日本語テキスト', '🚀🔥✨ emoji', '​‍', '\t\ttabs', 'a'.repeat(5000), '\x00\x01\x07\x08', '│┌┐', '%s %d %o', '\\u001b[2J', '<script>', '../../etc/passwd', '😀'.repeat(300), '✅ connected', '❌ failed ⚡ fast ✨', 'e\u0301\u0301', '👨‍👩‍👧 family', '\ufe0f\u20e3']
function mutate(s) {
  switch (int(8)) {
    case 0: return s + pick(NASTY)
    case 1: return pick(NASTY) + s
    case 2: return s.slice(0, int(s.length + 1))
    case 3: return s.replace(/\d+/g, () => String(int(1e7)))
    case 4: return s.split('').reverse().join('')
    case 5: return Array.from({ length: int(40) }, () => String.fromCharCode(int(0x2fff))).join('')
    case 6: return s.replace(/ms|s\b/, pick(['', 'µs', 'm', 'h', 'xs']))
    default: return s
  }
}
const randLine = () => (rand() < 0.75 ? mutate(pick(NEXT_LINES)) : mutate(pick(NASTY)))

// ---------- fakes ----------
const tmp = mkdtempSync(join(tmpdir(), 'next-tui-fuzz-'))
writeFileSync(join(tmp, 'package.json'), '{"name":"fuzz-app"}')
function fakeSession() {
  const s = new DevSession({ cwd: tmp, nextArgs: [] })
  s.configFile = null // never spawn config loads
  s.start = () => {}; s.kill = () => false
  s.restart = (reason) => { s.s.status = 'restarting'; s.s.restart = { reason, time: new Date() }; s.changed() }
  return s
}
function fakeTerm(cols, rows) {
  const out = new EventEmitter()
  Object.assign(out, { columns: cols, rows, frames: [], write(d) { this.frames.push(String(d)) } })
  const input = new EventEmitter()
  Object.assign(input, { setRawMode() {}, setEncoding() {}, resume() {} })
  return { out, input }
}
const KEYS = ['r', 'R', 'o', 'y', 'Y', 'i', 'l', 'e', 'n', 'p', 'c', 'T', 't', 'a', 'f', '/', '?', 'h', 'j', 'k', 'g', 'G', '\r', '\x1b', '\x7f', '\x12',
  '\x1b[A', '\x1b[B', '\x1b[C', '\x1b[D', '\x1b[5~', '\x1b[6~', '\x1b[<64;5;5M', '\x1b[<65;5;5M', '\x1b[<0;3;4M', '\x1b[<0;3;4m', 'x', 'é', '日', '🚀', '\x1b[1;2A']

// frame invariant: exactly `rows` lines, none wider than `cols`
function checkFrame(term, ctx) {
  const all = term.out.frames.join('')
  const start = all.lastIndexOf('\x1b[?2026h')
  if (start < 0) return
  const end = all.indexOf('\x1b[?2026l', start)
  const frame = all.slice(start, end < 0 ? undefined : end).replace(/^\x1b\[\?2026h\x1b\[H/, '').replace(/\x1b\[J$/, '')
  const lines = frame.split('\r\n')
  assert.equal(lines.length, term.out.rows, `${ctx}: frame has ${lines.length} lines, expected ${term.out.rows}`)
  lines.forEach((l, i) => {
    const w = __test.vlen(l)
    assert.ok(w <= term.out.columns, `${ctx}: line ${i} is ${w} wide > ${term.out.columns}: ${JSON.stringify(strip(l).slice(0, 120))}`)
  })
  term.out.frames = []
}

// ---------- fuzz targets ----------
const results = {}
async function target(name, n, fn) {
  const t0 = Date.now()
  for (let i = 0; i < n; i++) {
    const s0 = seed
    try { await fn(i) } catch (e) {
      console.error(`\n✖ ${name} failed at iteration ${i} (seed state ${s0}, run seed ${SEED0})`)
      throw e
    }
  }
  results[name] = `${n} iterations in ${Date.now() - t0}ms`
}

await target('parser', ITER, () => {
  const s = fakeSession()
  const n = 50 + int(400)
  for (let i = 0; i < n; i++) s.ingest(randLine())
  assert.ok(s.entries.length <= 5000)
  assert.ok(s.pending.length <= 200)
  for (const e of s.entries) {
    assert.equal(typeof e.text, 'string'); assert.ok(Array.isArray(e.extra)); assert.ok(e.count >= 1)
    assert.ok(e.extra.length <= 500, 'continuation cap')
  }
  for (const r of s.requests) { assert.ok(Number.isFinite(r.totalMs)); assert.ok(r.status >= 100 && r.status <= 999) }
  assert.ok(!s.s.conflictPid || s.entries.some((e) => e.conflict), 'conflictPid only set after a conflict message')
})

await target('parser-volume', Math.max(3, ITER / 50), () => {
  const s = fakeSession()
  for (let i = 0; i < 20000; i++) s.ingest(rand() < 0.5 ? ' GET /x 200 in 3ms' : randLine())
  assert.ok(s.entries.length <= 5000, `entries grew to ${s.entries.length}`)
  assert.ok(s.requests.length <= 2000)
})

await target('render', ITER, async () => {
  const cols = pick([20, 39, 40, 41, 60, 80, 112, 200, 300]), rows = pick([5, 9, 10, 11, 16, 24, 50, 120])
  const term = fakeTerm(cols, rows)
  const s = fakeSession()
  let quit = false
  const ui = runTui(s, { out: term.out, input: term.input, onQuit: () => { quit = true }, openUrl: () => true, copyText: () => true, kill: () => {}, versions: { react: '19', pm: 'npm' } })
  try {
    for (let step = 0; step < 60; step++) {
      const r = rand()
      if (r < 0.45) for (let i = int(30); i >= 0; i--) s.ingest(randLine())
      else if (r < 0.85) { const k = pick(KEYS); if (k !== 'q') term.input.emit('data', k) }
      else if (r < 0.92) { term.out.columns = pick([20, 40, 61, 112, 250]); term.out.rows = pick([8, 10, 24, 60]); term.out.emit('resize') }
      else term.input.emit('data', Array.from({ length: int(6) }, () => pick(KEYS)).join(''))
      term.out.frames = []
      ui._render()
      if (term.out.columns < 40 || term.out.rows < 10) assert.match(term.out.frames.join(''), /too small/)
      else checkFrame(term, `render ${term.out.columns}x${term.out.rows} step ${step}`)
    }
  } finally { ui.restore() }
  assert.equal(quit, false)
})

await target('render-long', Math.max(2, ITER / 100), async () => {
  const term = fakeTerm(pick([80, 112, 160]), pick([24, 40]))
  const s = fakeSession()
  const ui = runTui(s, { out: term.out, input: term.input, onQuit: () => {}, openUrl: () => true, copyText: () => true, kill: () => {} })
  try {
    for (let i = 0; i < 6500; i++) s.ingest(rand() < 0.4 ? ` GET /p/${i} 200 in ${int(900)}ms (next.js: 1ms, application-code: 2ms)` : randLine())
    for (const view of ['l', 'n', 'p', 'e', 'i']) {
      term.input.emit('data', '\x1b\x1b' + view)
      for (const k of ['g', 'G', '\x1b[5~', 'k', 'k', '/', 'a', '\r', 'f', '\r', '\x1b[C', '\x1b']) {
        term.input.emit('data', k)
        const t0 = performance.now()
        term.out.frames = []
        ui._render()
        const ms = performance.now() - t0
        assert.ok(ms < 60, `frame took ${ms.toFixed(1)}ms in view ${view} after ${JSON.stringify(k)}`)
        checkFrame(term, `long ${view} ${JSON.stringify(k)}`)
      }
    }
    // more output after a trim must not break selection
    for (let i = 0; i < 1200; i++) s.ingest(' GET /after 200 in 1ms')
    term.input.emit('data', '\x1b\x1bn'); term.out.frames = []; ui._render(); checkFrame(term, 'after trim')
  } finally { ui.restore() }
})

await target('helpers', ITER * 5, () => {
  const str = Array.from({ length: int(30) }, () => pick([...NASTY, 'abc', '\x1b[1m', '\x1b[0m', '日', '🚀', ' '])).join('')
  const w = int(120)
  const t = __test.trunc(str, w)
  assert.ok(__test.vlen(t) <= Math.max(0, w), `trunc width ${__test.vlen(t)} > ${w}`)
  for (const l of __test.wrap(strip(str), Math.max(8, w))) assert.ok(__test.vlen(l) <= Math.max(8, w))
})

await target('args', ITER * 5, () => {
  const toks = ['--port', '-p', '3000', '--port=1', '--no-tui', '--tui=false', '-H', '0.0.0.0', '--', '--weird', '-xyz', '=', '--=', '---', '--https.cert', 'x', '--open', '-o', '--help', 'dev', '', '--no-', '--no-nope', '--cwd', '..']
  const argv = Array.from({ length: int(12) }, () => pick(toks))
  const spec = { port: { type: 'string', alias: 'p' }, host: { type: 'string', alias: 'H' }, tui: { type: 'boolean', default: true }, open: { type: 'boolean', alias: 'o' }, 'https.cert': { type: 'string' } }
  const r = parseArgs(argv, spec)
  assert.ok(r.flags && Array.isArray(r.positionals) && Array.isArray(r.rest) && Array.isArray(r.errors))
  // an unknown flag (not a known next value flag) must never take the next token as its value
  r.rest.forEach((t, i) => { if (!t.startsWith('-') && i > 0 && !argv.slice(argv.indexOf('--') + 1 || argv.length).includes(t)) assert.ok(false, `rest swallowed ${t}`) })
  if ('tui' in r.flags) assert.equal(typeof r.flags.tui, 'boolean')
})

await target('config-diff', ITER * 3, () => {
  const v = () => pick([1, 'a', true, null, undefined, [], [1, 2], {}, { a: { b: int(3) } }, '[fn x:10]'])
  const obj = () => Object.fromEntries(Array.from({ length: int(6) }, () => [pick(['a', 'b', 'images', 'x.y', '']), v()]))
  const d = diffConfig({ text: 'a', config: rand() < 0.2 ? undefined : obj() }, { text: rand() < 0.5 ? 'a' : 'b', config: rand() < 0.2 ? undefined : obj() })
  assert.ok(['keys', 'none', 'unknown'].includes(d.kind))
  if (d.kind === 'keys') assert.ok(d.keys.length > 0)
})

await target('routes', Math.max(5, ITER / 10), () => {
  const root = mkdtempSync(join(tmpdir(), 'next-tui-routes-'))
  try {
    const segs = ['blog', '[id]', '[...slug]', '[[...opt]]', '(group)', '@modal', '(.)photo', '_private', 'api', '日本', 'a b', '.hidden']
    for (let i = 0; i < 15; i++) {
      const dir = join(root, pick(['app', 'src/app', 'pages']), ...Array.from({ length: int(4) }, () => pick(segs)))
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, pick(['page.tsx', 'route.ts', 'layout.jsx', 'index.js', 'x.md', 'loading.tsx'])), rand() < 0.5 ? 'export async function GET(){}\nexport const POST = 1' : '')
    }
    const routes = scanRoutes(root)
    for (const r of routes) { assert.ok(r.path.startsWith('/') || r.path === '*'); assert.ok(r.router !== 'app' || !/\(|@/.test(r.path.replace(/\[.*?\]/g, '')) || r.intercept, JSON.stringify(r)) }
  } finally { rmSync(root, { recursive: true, force: true }) }
})

// ---------- deterministic regressions (from code review) ----------
await target('regressions', 1, async () => {
  // webpack compile error: message + Read more + stack stay with the header
  let s = fakeSession()
  for (const l of [' ⨯ ./app/x.module.css:1:1', 'Syntax error: /app/x.module.css Unclosed block', 'Read more: https://nextjs.org/docs/messages/css-error', '    at foo (x.js:1:1)']) s.ingest(l)
  assert.equal(s.entries.length, 1, 'compile error split: ' + JSON.stringify(s.entries.map((e) => e.text)))
  // app console.error doesn't swallow the next unrelated log line
  s = fakeSession()
  for (const l of ['Error: boom', 'retrying connection']) s.ingest(l)
  assert.equal(s.entries.length, 2)
  // a conflict block ends at the next boot banner, so the new Local URL is recorded
  s = fakeSession()
  for (const l of [' ⨯ Another next dev server is already running.', '', '- Local: http://localhost:3475', '- PID: 4242', '   ▲ Next.js 16.5.0 (Turbopack)', '   - Local:        http://localhost:3473']) s.ingest(l)
  s.s.status = 'restarting'
  assert.equal(s.s.conflictPid, 4242)
  assert.equal(s.s.local, 'http://localhost:3473')
  // experiments block uses two-space indents; disabled ones are not errors
  s = fakeSession()
  for (const l of ['   - Experiments (use with caution):', '  ⨯ ppr', '  ✓ authInterrupts', '  · typedRoutes', '  ? bogusKey', '', ' ✓ Ready in 1ms']) s.ingest(l)
  assert.deepEqual(s.s.experiments, ['ppr (off)', 'authInterrupts', 'typedRoutes', 'bogusKey (unknown)'])
  assert.equal(s.s.errs, 0); assert.notEqual(s.s.status, 'error')
  // turbopack puts a blank line before the code frame and import trace: they stay with the error
  s = fakeSession()
  for (const l of [' ⨯ ./app/page.tsx:1:1', "Module not found: Can't resolve './missing'", '', '> 1 | import x from "./missing"', '    | ^', '', 'https://nextjs.org/docs/messages/module-not-found']) s.ingest(l)
  assert.equal(s.entries.length, 1, 'error split by blank line: ' + JSON.stringify(s.entries.map((e) => e.text)))
  // --internal-trace takes an optional level without eating the project dir
  const pa = parseArgs(['--internal-trace', 'overview', './app'], {})
  assert.deepEqual(pa.positionals, ['./app']); assert.deepEqual(pa.rest, ['--internal-trace', 'overview'])
  // a lock held by a live process that isn't next-tui is kept but marked unverified
  {
    const { spawn } = await import('node:child_process')
    const { readLock, writeLock, lockPath } = await import('../src/utils.js')
    const { existsSync } = await import('node:fs')
    const p = spawn('sleep', ['30'], { stdio: 'ignore' })
    writeLock(tmp, { pid: p.pid, url: 'http://localhost:1', port: 1 })
    const l = readLock(tmp)
    p.kill('SIGKILL')
    assert.equal(l?.verified, false); assert.ok(existsSync(lockPath(tmp)))
    await new Promise((r) => setTimeout(r, 100))
    assert.equal(readLock(tmp), null, 'dead pid lock removed'); assert.ok(!existsSync(lockPath(tmp)))
  }
  // request ids are unique past the cap
  s = fakeSession()
  for (let i = 0; i < 2300; i++) s.ingest(` GET /r/${i} 200 in 1ms`)
  assert.equal(new Set(s.requests.map((r) => r.id)).size, s.requests.length)

  // TUI: unterminated paste can't lock input; Ctrl-C still quits
  const term = fakeTerm(100, 30)
  s = fakeSession()
  let quits = 0
  const ui = runTui(s, { out: term.out, input: term.input, onQuit: () => { quits++ }, openUrl: () => true, copyText: () => true, kill: () => {} })
  try {
    term.input.emit('data', '\x1b[200~abc')
    await new Promise((r) => setTimeout(r, 900))
    term.input.emit('data', '\x03')
    assert.equal(quits, 1, 'Ctrl-C after an unterminated paste')
    // mouse click on the first request row (screen row 2, under the header) selects request 0
    for (let i = 0; i < 5; i++) s.ingest(` GET /m/${i} 200 in 1ms`)
    term.input.emit('data', 'n'); ui._render()
    term.input.emit('data', '\x1b[<0;10;2M'); term.out.frames = []; ui._render()
    assert.match(strip(term.out.frames.join('')), /▌\S*\s+GET\s+200\s+\/m\/0/, 'click selects the row under the pointer')
    // a detail view keeps showing the same request after old ones are trimmed
    term.input.emit('data', '\r'); ui._render()
    for (let i = 0; i < 2300; i++) s.ingest(` GET /later/${i} 200 in 1ms`)
    term.out.frames = []; ui._render()
    const shown = strip(term.out.frames.join(''))
    assert.ok(/\/m\/0/.test(shown) || /no longer/.test(shown), 'detail view switched to another request')
  } finally { ui.restore() }
})

rmSync(tmp, { recursive: true, force: true })
console.log(`fuzz ok (seed ${SEED0})`)
for (const [k, v] of Object.entries(results)) console.log(`  ${k.padEnd(14)} ${v}`)
process.exit(0)
