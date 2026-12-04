import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const h = vi.hoisted(() => ({ watchCb: null, watcher: null, watchThrows: false, snap: vi.fn(), spawnMock: vi.fn(), execMock: vi.fn(), rmThrows: false }))

vi.mock('node:child_process', () => ({ spawn: (...a) => h.spawnMock(...a), execFileSync: (...a) => h.execMock(...a), execFile: vi.fn() }))
vi.mock('node:fs', async (orig) => {
  const real = await orig()
  return {
    ...real,
    watch: (dir, cb) => {
      if (h.watchThrows) throw new Error('nowatch')
      h.watchCb = cb
      h.watcher = Object.assign(new EventEmitter(), { close: vi.fn() })
      return h.watcher
    },
    rmSync: (...a) => { if (h.rmThrows) throw new Error('busy'); return real.rmSync(...a) },
  }
})
vi.mock('../../../src/dev/config-diff.js', async (orig) => ({ ...(await orig()), loadConfigSnapshot: (...a) => h.snap(...a) }))

const { DevSession } = await import('../../../src/dev/session.js')

let tmp, children, sessions
function fakeChild() {
  const ch = new EventEmitter()
  Object.assign(ch, { stdout: new PassThrough(), stderr: new PassThrough(), stdin: Object.assign(new EventEmitter(), { end: vi.fn() }), pid: 4242 + children.length, exitCode: null, signalCode: null, kill: vi.fn() })
  children.push(ch)
  return ch
}
function mk(opts = {}, pkg = { name: 'my-app' }) {
  if (pkg) writeFileSync(join(tmp, 'package.json'), JSON.stringify(pkg))
  const s = new DevSession({ cwd: tmp, nextArgs: ['-p', '3000'], ...opts })
  sessions.push(s)
  return s
}
const feed = (s, ...lines) => lines.forEach((l) => s.ingest(l))
const last = (s) => s.entries[s.entries.length - 1]
const exitChild = (ch, code = 0, sig = null) => { ch.exitCode = code; ch.signalCode = sig; ch.emit('exit', code, sig) }

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
  tmp = mkdtempSync(join(tmpdir(), 'next-tui-sess-'))
  children = []; sessions = []
  h.watchCb = null; h.watcher = null; h.watchThrows = false; h.rmThrows = false
  h.snap = vi.fn(async () => ({ text: 'x', config: { a: 1 } }))
  h.spawnMock = vi.fn(() => fakeChild())
  h.execMock = vi.fn()
  vi.spyOn(process, 'kill').mockImplementation(() => true)
})
afterEach(() => {
  h.rmThrows = false
  for (const s of sessions) { clearTimeout(s.compileTimer); s.child?.killTimer && clearTimeout(s.child.killTimer) }
  vi.useRealTimers()
  rmSync(tmp, { recursive: true, force: true })
})

describe('constructor', () => {
  it('uses package name, falls back to dir basename', () => {
    expect(mk().s.appName).toBe('my-app')
    rmSync(join(tmp, 'package.json'))
    const s = new DevSession({ cwd: tmp, nextArgs: [] })
    expect(s.s.appName).toBe(tmp.split('/').pop())
    expect(s.s.status).toBe('starting')
    expect(s.configFile).toBeNull()
  })
  it('detects next.config', () => {
    writeFileSync(join(tmp, 'next.config.mjs'), 'export default {}')
    expect(mk().configFile).toBe(join(tmp, 'next.config.mjs'))
  })
})

describe('banner parsing', () => {
  it('Next 16 turbopack banner', () => {
    const s = mk()
    feed(s, '   ▲ Next.js 16.5.0 (Turbopack)', '   - Local:        http://localhost:3000', '   - Network:      http://192.168.1.5:3000',
      '   - Environments: .env.local, .env', '   - Experiments (use with caution):', '     ✓ turbopackFileSystemCacheForDev', '     ⨯ ppr', '     · foo', '     ? mystery',
      ' ✓ Starting...', ' ✓ Ready in 1234ms')
    expect(s.s).toMatchObject({ version: '16.5.0', bundler: 'Turbopack', local: 'http://localhost:3000', network: 'http://192.168.1.5:3000', envFiles: '.env.local, .env', status: 'ready', readyIn: '1234ms', stage: 'waiting for first request' })
    expect(s.s.experiments).toEqual(['turbopackFileSystemCacheForDev', 'ppr (off)', 'foo', 'mystery (unknown)'])
    expect(last(s)).toMatchObject({ kind: 'ready', text: 'Ready in 1234ms' })
  })
  it('Next 14 defaults to webpack; canary version', () => {
    const s = mk()
    feed(s, '   ▲ Next.js 14.2.3')
    expect(s.s).toMatchObject({ version: '14.2.3', bundler: 'webpack', stage: 'loading next.config' })
    feed(s, '▲ Next.js 15.0.0-canary.12 (webpack)')
    expect(s.s.version).toBe('15.0.0-canary.12')
  })
  it('experiments inline value, dot-line flags, and block end on blank/other line', () => {
    const s = mk()
    feed(s, '   - Experiments (use with caution): inlineCss', '   · optimizeCss')
    expect(s.s.experiments).toEqual(['inlineCss', 'optimizeCss'])
    feed(s, '   - Experiments:', '     ✓ a', '')
    feed(s, '     ✓ b')  // after blank: no longer in experiments
    expect(s.s.experiments).toEqual(['inlineCss', 'optimizeCss', 'a'])
    expect(last(s).kind).toBe('compiled')
  })
  it('experiments cap at 50', () => {
    const s = mk()
    feed(s, '- Experiments:')
    for (let i = 0; i < 60; i++) feed(s, `  ✓ f${i}`)
    for (let i = 0; i < 60; i++) feed(s, `· g${i}`)
    expect(s.s.experiments).toHaveLength(50)
  })
  it('experiments block ends on a non-flag line', () => {
    const s = mk()
    feed(s, '- Experiments:', ' ✓ Starting...')
    expect(s.inExperiments).toBe(false)
    expect(s.s.stage).toBe('starting server')
  })
  it('config load time', () => {
    const s = mk()
    feed(s, ' ✓ Running next.config.ts took 12ms')
    expect(s.s.configMs).toBe('12ms')
    expect(last(s)).toMatchObject({ kind: 'compiled', text: 'next.config.ts loaded in 12ms' })
  })
  it('next.config loaded entries never become pending for requests', () => {
    const s = mk()
    feed(s, ' ✓ Running next.config.js took 3ms')
    expect(s.pending).toEqual([])
  })
  it('Local/Network only accepted while booting or unset', () => {
    const s = mk()
    feed(s, '- Local: http://localhost:3000', '- Network: http://10.0.0.1:3000', ' ✓ Ready in 1s')
    feed(s, '- Local: http://other:9', '- Network: http://other:9')
    expect(s.s.local).toBe('http://localhost:3000')
    expect(s.s.network).toBe('http://10.0.0.1:3000')
    expect(last(s).kind).toBe('info')
    const t = mk()
    t.s.status = 'ready'
    feed(t, '- Local: http://x:1', '- Network: http://y:1')
    expect(t.s.local).toBe('http://x:1')
    expect(t.s.network).toBe('http://y:1')
  })
  it('writes lock file with parsed port (including IPv6)', () => {
    const s = mk()
    s.start()
    feed(s, '- Local: http://[::1]:3456/')
    const lock = JSON.parse(readFileSync(join(tmp, '.next', 'next-tui.lock'), 'utf8'))
    expect(lock).toMatchObject({ port: 3456, url: 'http://[::1]:3456/', pid: process.pid, childPid: s.child.pid, tui: true })
  })
  it('lock without child / port', () => {
    const s = mk()
    feed(s, '- Local: weird')
    expect(JSON.parse(readFileSync(join(tmp, '.next', 'next-tui.lock'), 'utf8'))).toMatchObject({ port: 0 })
  })
  it('Ready sets empty stage once first compile happened', () => {
    const s = mk()
    feed(s, ' ✓ Compiled / in 2.3s', ' ✓ Ready in 2.1s')
    expect(s.s.stage).toBe('')
  })
})

describe('compile lines', () => {
  it('compiling then compiled', () => {
    const s = mk()
    s.s.status = 'ready'
    feed(s, ' ○ Compiling /api/[id] ...')
    expect(s.s).toMatchObject({ status: 'compiling', stage: 'compiling /api/[id]' })
    expect(last(s)).toMatchObject({ kind: 'compile', text: 'Compiling /api/[id]…' })
    feed(s, ' ✓ Compiled /api/[id] in 2.3s')
    expect(s.s).toMatchObject({ status: 'ready', stage: '', lastCompile: '/api/[id] in 2.3s', firstCompile: '/api/[id] in 2.3s' })
    feed(s, ' ✓ Compiled in 8ms (412 modules)')
    expect(s.s.lastCompile).toBe('in 8ms (412 modules)')
    expect(s.s.firstCompile).toBe('/api/[id] in 2.3s')
  })
  it('compile without trailing dots', () => {
    const s = mk()
    feed(s, ' ○ Compiling /_error')
    expect(s.s.stage).toBe('compiling /_error')
  })
  it('compile watchdog resets stuck status after 10s', () => {
    const s = mk()
    feed(s, ' ○ Compiling /_error ...')
    vi.advanceTimersByTime(9999)
    expect(s.s.status).toBe('compiling')
    vi.advanceTimersByTime(2)
    expect(s.s).toMatchObject({ status: 'ready', stage: '' })
  })
  it('watchdog does nothing if no longer compiling', () => {
    const s = mk()
    feed(s, ' ○ Compiling /x ...')
    s.s.status = 'error'
    vi.advanceTimersByTime(11000)
    expect(s.s.status).toBe('error')
  })
  it('compiled clears watchdog; recompiling replaces it', () => {
    const s = mk()
    feed(s, ' ○ Compiling /a ...', ' ○ Compiling /b ...', ' ✓ Compiled /b in 1s')
    s.s.status = 'compiling'
    vi.advanceTimersByTime(20000)
    expect(s.s.status).toBe('compiling')
  })
  it('compiled recovers from error status', () => {
    const s = mk()
    feed(s, ' ⨯ ./app/page.tsx:3:1')
    expect(s.s.status).toBe('error')
    feed(s, ' ✓ Compiled / in 1s')
    expect(s.s.status).toBe('ready')
  })
  it('generic ✓ and ○ notices', () => {
    const s = mk()
    feed(s, ' ✓ Generated AGENTS.md', ' ○ Something else')
    expect(s.entries.map((e) => [e.kind, e.text])).toEqual([['compiled', 'Generated AGENTS.md'], ['compile', 'Something else']])
  })
  it('✓ Starting sets stage', () => {
    const s = mk()
    feed(s, ' ✓ Starting...')
    expect(s.s.stage).toBe('starting server')
  })
})

describe('requests', () => {
  it('parses simple request', () => {
    const s = mk()
    feed(s, ' GET / 200 in 120ms')
    expect(s.requests[0]).toMatchObject({ method: 'GET', path: '/', status: 200, total: '120ms', totalMs: 120, timings: [], raw: '' })
    expect(s.s.reqs).toBe(1)
    expect(s.s.firstCompile).toBe('/ in 120ms')
    expect(last(s)).toMatchObject({ kind: 'req', text: 'GET / 200 in 120ms', reqId: s.requests[0].id })
  })
  it('timing breakdown with proxy.ts', () => {
    const s = mk()
    feed(s, ' GET /a?b=c 200 in 3ms (next.js: 0.8ms, proxy.ts: 1.0ms, application-code: 1.1ms)')
    const r = s.requests[0]
    expect(r.path).toBe('/a?b=c')
    expect(r.timings).toEqual([{ label: 'next.js', ms: 0.8 }, { label: 'proxy.ts', ms: 1 }, { label: 'application-code', ms: 1.1 }])
    expect(r.raw).toBe('next.js: 0.8ms, proxy.ts: 1.0ms, application-code: 1.1ms')
    expect(last(s).text).toContain('(next.js: 0.8ms')
  })
  it('compile/render timings, seconds, ignores junk parts', () => {
    const s = mk()
    feed(s, ' POST /api/checkout 500 in 1.2s (compile: 800ms, render: 400ms, bogus, x: abc)')
    const r = s.requests[0]
    expect(r.totalMs).toBe(1200)
    expect(r.timings).toEqual([{ label: 'compile', ms: 800 }, { label: 'render', ms: 400 }])
    expect(last(s).kind).toBe('req-error')
  })
  it('all duration units', () => {
    const s = mk()
    feed(s, ' HEAD / 304 in 1µs', ' GET /m 200 in 2min', ' GET /h 200 in 1h', ' GET /mm 200 in 3m', ' GET /bad 200 in zzz')
    expect(s.requests.map((r) => r.totalMs)).toEqual([0.001, 120000, 3600000, 180000, 0])
  })
  it('status classes', () => {
    const s = mk()
    feed(s, ' GET /a 404 in 9ms', ' DELETE /x 204 in 2ms', ' GET /e 503 in 1ms')
    expect(s.entries.map((e) => e.kind)).toEqual(['req-warn', 'req', 'req-error'])
    expect(s.s.errs).toBe(1)
  })
  it('requests do not collapse', () => {
    const s = mk()
    feed(s, ' GET / 200 in 1ms', ' GET / 200 in 1ms')
    expect(s.entries).toHaveLength(2)
  })
  it('request clears compiling status and first-request stage', () => {
    const s = mk()
    feed(s, ' ✓ Ready in 1s')
    expect(s.s.stage).toBe('waiting for first request')
    feed(s, ' ○ Compiling / ...', ' GET / 200 in 5ms')
    expect(s.s).toMatchObject({ status: 'ready', stage: '' })
    const t = mk(); t.s.stage = 'waiting for first request'
    feed(t, ' GET / 200 in 5ms')
    expect(t.s.stage).toBe('')
  })
  it('attributes pending logs to the request', () => {
    const s = mk()
    feed(s, '[db] SELECT 1', ' ⚠ slow thing', ' GET /x 200 in 5ms')
    const r = s.requests[0]
    expect(r.logIds).toHaveLength(2)
    expect(s.entries.filter((e) => e.reqId === r.id)).toHaveLength(3)
    expect(s.pending).toEqual([])
    feed(s, ' GET /y 200 in 1ms')
    expect(s.requests[1].logIds).toEqual([])
  })
  it('a 500 after Next printed its own error counts one failure', () => {
    const s = mk()
    feed(s, ' ⨯ Error: boom', ' GET /x 500 in 5ms')
    expect(s.s.errs).toBe(1)
    expect(s.s.status).toBe('error')
  })
  it('a 500 with no logged error counts one', () => {
    const s = mk()
    feed(s, ' GET /x 500 in 5ms')
    expect(s.s.errs).toBe(1)
  })
  it('a 2xx request clears error status; 4xx does not', () => {
    const s = mk()
    feed(s, ' ⨯ boom')
    feed(s, ' GET /x 404 in 5ms')
    expect(s.s.status).toBe('error')
    feed(s, ' GET /x 200 in 5ms')
    expect(s.s.status).toBe('ready')
  })
  it('Next 16 server action / fetch sub-lines attach to the request', () => {
    const s = mk()
    feed(s, ' POST / 200 in 30ms', ' └─ ƒ addItem() in 5ms', ' │ GET https://api.example.com/x 200 in 3ms')
    expect(last(s).extra).toEqual(['└─ ƒ addItem() in 5ms', '│ GET https://api.example.com/x 200 in 3ms'])
    expect(s.entries).toHaveLength(1)
  })
  it('request list is capped', () => {
    const s = mk()
    for (let i = 0; i < 2001; i++) feed(s, ` GET /${i} 200 in 1ms`)
    expect(s.requests).toHaveLength(1801)
    expect(s.trims).toBe(1)
  })
  it('entry list is capped', () => {
    const s = mk()
    for (let i = 0; i < 5001; i++) feed(s, `line ${i}`)
    expect(s.entries).toHaveLength(4001)
    expect(s.trims).toBe(1)
    expect(s.pending.length).toBeLessThanOrEqual(200)
  })
})

describe('errors and continuation', () => {
  it('folds a compile error code frame and import trace', () => {
    const s = mk()
    feed(s, ' ⨯ ./app/page.tsx:3:1', "Module not found: Can't resolve './foo'", '', '  1 | import x from "./foo"', '> 3 | export default 1', '    |  ^', '', 'Import trace for requested module:', './app/page.tsx', 'https://nextjs.org/docs/messages/module-not-found')
    expect(s.entries).toHaveLength(1)
    const e = s.entries[0]
    expect(e).toMatchObject({ kind: 'error', text: "Module not found: Can't resolve './foo' · ./app/page.tsx:3:1", counted: true })
    expect(e.extra).toEqual(expect.arrayContaining(['  1 | import x from "./foo"', '> 3 | export default 1', 'Import trace for requested module:', 'https://nextjs.org/docs/messages/module-not-found']))
    expect(s.s).toMatchObject({ errs: 1, status: 'error' })
  })
  it('Next 16: unindented `Error:` line after a location header becomes the headline', () => {
    const s = mk()
    feed(s, ' ⨯ ./src/app/page.tsx:4:1', "Error: Module not found: Can't resolve 'foo'", '> 4 | import x from "foo"', ' ⨯ ./src/app/b.tsx:1:1', "Error: Module not found: Can't resolve 'bar'")
    expect(s.entries.map((e) => [e.text, e.extra])).toEqual([
      ["Module not found: Can't resolve 'foo' · ./src/app/page.tsx:4:1", ['> 4 | import x from "foo"']],
      ["Module not found: Can't resolve 'bar' · ./src/app/b.tsx:1:1", []],
    ])
    expect(s.s.errs).toBe(2)
  })
  it('Next 16: location header without line:col still takes the message', () => {
    const s = mk()
    feed(s, ' ⨯ ./src/app/globals.css', 'Error: Unknown word')
    expect(s.entries.map((e) => e.text)).toEqual(['Unknown word · ./src/app/globals.css'])
  })
  it('second blank line closes the error', () => {
    const s = mk()
    feed(s, ' ⨯ TypeError: x', '', '', '    at a (b.js:1:2)')
    expect(s.entries).toHaveLength(2)
    expect(last(s).kind).toBe('info')
  })
  it('blank line closes error after CONT_WINDOW', () => {
    const s = mk()
    feed(s, ' ⨯ TypeError: x')
    vi.advanceTimersByTime(500)
    feed(s, '')
    expect(s.cont).toBe(null)
  })
  it('blank line does not hold info open', () => {
    const s = mk()
    feed(s, 'hello', '')
    expect(s.cont).toBe(null)
  })
  it('continuation expires after window', () => {
    const s = mk()
    feed(s, ' ⨯ TypeError: x')
    vi.advanceTimersByTime(401)
    feed(s, '    at a (b.js:1:2)')
    expect(s.entries).toHaveLength(2)
    expect(last(s).kind).toBe('info')
  })
  it('extra lines are capped at 500', () => {
    const s = mk()
    feed(s, ' ⨯ boom')
    for (let i = 0; i < 510; i++) feed(s, `    at f${i} (x.js:1:1)`)
    expect(s.entries[0].extra).toHaveLength(500)
    expect(s.entries.length).toBeGreaterThan(1)
  })
  it('digest line is captured; closing brace and error-object noise dropped', () => {
    const s = mk()
    feed(s, ' ⨯ TypeError: Cannot read properties of undefined', '  2 | {', "  digest: '3921131734'", '}')
    const e = s.entries[0]
    expect(e.digest).toBe('3921131734')
    expect(e.extra).toEqual(['  2 |'])
  })
  it('closing brace kept when no digest', () => {
    const s = mk()
    feed(s, ' ⨯ TypeError: x', '}')
    expect(s.entries[0].extra).toEqual(['}'])
  })
  it('app console.error only keeps error-ish continuation', () => {
    const s = mk()
    feed(s, 'Error: boom', '    at a (b.js:1:2)', 'hello world')
    expect(s.entries[0]).toMatchObject({ kind: 'error' })
    expect(s.entries[0].extra).toEqual(['    at a (b.js:1:2)'])
    expect(s.s.status).toBe('starting')
    expect(s.entries[1]).toMatchObject({ kind: 'info', text: 'hello world' })
  })
  it('counted errors keep every unmarked line', () => {
    const s = mk()
    feed(s, ' ⨯ Failed to compile', 'some random words')
    expect(s.entries[0].extra).toEqual(['some random words'])
  })
  it('marked lines end continuation', () => {
    const s = mk()
    feed(s, ' ⨯ Failed', ' ✓ Compiled / in 1s')
    expect(s.entries).toHaveLength(2)
  })
  it('error variants', () => {
    const s = mk()
    for (const l of ['Unhandled Rejection: x', 'TypeError: y', 'ReferenceError: z', 'SyntaxError: q', 'RangeError: r', '[Error]: e', ' ✗ bad']) { feed(s, l); vi.advanceTimersByTime(500) }
    expect(s.entries.map((e) => e.kind)).toEqual(['error', 'error', 'error', 'error', 'error', 'error', 'error'])
    expect(s.s.errs).toBe(2)
    expect(s.entries[6].text).toBe('bad')
  })
  it('warnings count and strip marker', () => {
    const s = mk()
    feed(s, ' ⚠ Fast Refresh had to perform a full reload.', 'https://nextjs.org/docs/messages/fast-refresh-reload')
    expect(s.s.warns).toBe(1)
    expect(s.entries[0]).toMatchObject({ kind: 'warn', text: 'Fast Refresh had to perform a full reload.', extra: ['https://nextjs.org/docs/messages/fast-refresh-reload'] })
  })
  it('docs link not attached to info', () => {
    const s = mk()
    feed(s, 'hello', 'https://nextjs.org/docs/foo')
    expect(s.entries[0].extra).toEqual([])
    expect(s.entries).toHaveLength(2)
  })
  it('identical consecutive entries collapse with count', () => {
    const s = mk()
    feed(s, 'tick', 'tick', 'tick')
    expect(s.entries).toHaveLength(1)
    expect(s.entries[0].count).toBe(3)
  })
  it('does not collapse when previous has extra', () => {
    const s = mk()
    feed(s, ' ⨯ boom', '    at a (b.js:1:1)')
    vi.advanceTimersByTime(1000)
    feed(s, ' ⨯ boom')
    expect(s.entries).toHaveLength(2)
  })
  it('port in use: rewrites local port and warns', () => {
    const s = mk()
    feed(s, '- Local: http://localhost:3000')
    feed(s, ' ⚠ Port 3000 is in use by process 123, using available port 3001 instead.')
    expect(s.s.local).toBe('http://localhost:3001')
    expect(s.s.warns).toBe(1)
    expect(s.entries.at(-1).kind).toBe('warn')
  })
  it('port notice before local is known is harmless', () => {
    const s = mk()
    feed(s, ' ⚠ Port 3000 is in use, using available port 3001 instead.')
    expect(s.s.local).toBe('')
  })
  it('strictPort kills the server', () => {
    const s = mk({ strictPort: true })
    s.start()
    feed(s, ' ⚠ Port 3000 is in use, using available port 3001 instead.')
    expect(s.entries.some((e) => e.kind === 'error' && /strictPort/.test(e.text) && /3001/.test(e.text))).toBe(true)
    expect(process.kill).toHaveBeenCalledWith(-s.child.pid, 'SIGTERM')
  })
  it('port notice on non-warn line still rewrites url (plain text)', () => {
    const s = mk()
    s.s.local = 'http://localhost:3000/'
    feed(s, 'using available port 4000')
    expect(s.s.local).toBe('http://localhost:4000/')
  })
})

describe('another dev server running', () => {
  const block = [' ⨯ Another next dev server is already running.', '', '   - Local:        http://localhost:3000', '   - PID:          97680', '   - Dir:          /tmp/x', '   - PID:          1', ' You can access it at the URL above', 'Run kill 97680 to stop it']
  it('keeps block inside the conflict entry and records first PID', () => {
    const s = mk()
    s.start()
    feed(s, '   ▲ Next.js 16.5.0 (Turbopack)', '   - Local: http://localhost:3000')
    feed(s, ...block)
    const e = s.entries.find((x) => x.conflict)
    expect(e.text).toMatch(/Another next dev server is already running/)
    expect(s.s.conflictPid).toBe(97680)
    expect(e.extra).toEqual(expect.arrayContaining(['- PID:          97680', '- Dir:          /tmp/x']))
    expect(s.s.errs).toBe(1)
    expect(s.conflict).toBe(e)
  })
  it('a line after an Experiments block does not end the conflict block', () => {
    const s = mk()
    s.start()
    feed(s, ' ⨯ Another next dev server is already running.', ' ✓ Starting...', '   - Experiments (use with caution):', '     ✓ a', '   - PID:          97680')
    expect(s.conflict).toBeTruthy()
    expect(s.s.conflictPid).toBe(97680)
  })
  it('does not leak other server URL', () => {
    const s = mk()
    s.s.status = 'ready'; s.s.local = 'http://localhost:3001'
    feed(s, ...block)
    expect(s.s.local).toBe('http://localhost:3001')
  })
  it('new boot banner ends the block', () => {
    const s = mk()
    feed(s, block[0], ' ▲ Next.js 16.0.0')
    expect(s.conflict).toBe(null)
    expect(s.s.version).toBe('16.0.0')
  })
  it('block expires after 2s', () => {
    const s = mk()
    feed(s, block[0])
    vi.advanceTimersByTime(2500)
    feed(s, '   - PID:          5')
    expect(s.s.conflictPid).toBe(0)
  })
  it('exit with conflict does not push the exit entry', () => {
    const s = mk()
    s.start()
    feed(s, block[0], '- PID: 12')
    const n = s.entries.length
    exitChild(s.child, 1)
    expect(s.entries).toHaveLength(n)
    expect(s.s.status).toBe('exited')
  })
})

describe('restarts from output', () => {
  it('next.config change without config file', () => {
    const s = mk()
    const spy = vi.fn(); s.on('restart', spy)
    feed(s, ' ⚠ Found a change in next.config.mjs. Restarting the server to apply the changes...')
    expect(s.s).toMatchObject({ status: 'restarting', restarts: 1, restart: { reason: 'next.config.mjs changed' } })
    expect(spy).toHaveBeenCalledWith('next.config.mjs changed')
    expect(s.entries.at(-1)).toMatchObject({ kind: 'restart', text: '↻ next.config.mjs changed, restarting' })
  })
  it('restart/ready entries reset pending', () => {
    const s = mk()
    feed(s, 'foo')
    expect(s.pending).toHaveLength(1)
    feed(s, ' ⚠ Found a change in .env. Restarting the server')
    expect(s.pending).toEqual([])
  })
  async function withConfig() {
    writeFileSync(join(tmp, 'next.config.mjs'), 'export default {}')
    const s = mk()
    s.configSnap = { text: 'a', config: { a: 1, b: 1 } }
    return s
  }
  it('explains config change by keys', async () => {
    const s = await withConfig()
    h.snap = vi.fn(async () => ({ text: 'b', config: { a: 2, b: 1, c: 3 } }))
    feed(s, ' ⚠ Found a change in next.config.mjs. Restarting the server to apply the changes...')
    await vi.advanceTimersByTimeAsync(0)
    expect(s.s.restart.reason).toBe('next.config.mjs changed: a, c')
    const e = s.entries.find((x) => x.kind === 'restart')
    expect(e.text).toBe('↻ next.config.mjs changed: a, c')
    expect(e.extra).toEqual(['~ a: 1 → 2', '+ c = 3'])
    expect(s.configSnap.config.c).toBe(3)
  })
  it('truncates long key lists', async () => {
    const s = await withConfig()
    const cfg = {}; for (let i = 0; i < 8; i++) cfg['k' + i] = { v: i }
    s.configSnap = { text: 'a', config: {} }
    h.snap = vi.fn(async () => ({ text: 'b', config: Object.fromEntries(Object.entries(cfg).map(([k, v]) => [k, v.v])) }))
    feed(s, ' ⚠ Found a change in next.config.mjs. Restarting')
    await vi.advanceTimersByTimeAsync(0)
    expect(s.s.restart.reason).toMatch(/\+\d+$|k0/)
  })
  it('formatting only', async () => {
    const s = await withConfig()
    h.snap = vi.fn(async () => ({ text: 'b', config: { a: 1, b: 1 } }))
    feed(s, ' ⚠ Found a change in next.config.mjs. Restarting')
    await vi.advanceTimersByTimeAsync(0)
    expect(s.s.restart.reason).toBe('next.config.mjs changed (formatting only, no config keys differ)')
  })
  it('unknown diff (no previous snapshot)', async () => {
    const s = await withConfig()
    s.configSnap = null
    feed(s, ' ⚠ Found a change in next.config.mjs. Restarting')
    await vi.advanceTimersByTimeAsync(0)
    expect(s.s.restart.reason).toBe('next.config.mjs changed')
    expect(s.entries.find((x) => x.kind === 'restart').text).toBe('↻ next.config.mjs changed')
  })
  it('explain tolerates missing restart state', async () => {
    const s = await withConfig()
    const e = { text: '', extra: [] }
    s.s.restart = null
    await s['#explainConfigChange']?.(e)
    // private; exercise via output with restart cleared mid-flight
    feed(s, ' ⚠ Found a change in next.config.mjs. Restarting')
    s.s.restart = null
    await vi.advanceTimersByTimeAsync(0)
    expect(s.s.restart).toBe(null)
  })
  it('non-config file change is not explained', () => {
    const s = mk()
    writeFileSync(join(tmp, 'next.config.mjs'), '')
    s.configFile = join(tmp, 'next.config.mjs')
    feed(s, ' ⚠ Found a change in .env.local. Restarting')
    expect(h.snap).not.toHaveBeenCalled()
  })
  it('Reload env', () => {
    const s = mk()
    feed(s, 'Reload env: .env.local')
    expect(s.s.restart.reason).toBe('env reloaded (.env.local)')
    expect(s.entries.at(-1)).toMatchObject({ kind: 'restart', text: '↻ env reloaded: .env.local' })
  })
})

describe('line splitting and sanitising', () => {
  it('emits raw line event without trailing CR', () => {
    const s = mk(); const spy = vi.fn(); s.on('line', spy)
    s.ingest('\x1b[32mhi\x1b[0m\r')
    expect(spy).toHaveBeenCalledWith('\x1b[32mhi\x1b[0m')
  })
  it('strips ANSI, tabs, control chars, trailing whitespace, progress CRs', () => {
    const s = mk()
    feed(s, '\x1b[31mred\x1b[0m\tx\x07  ', ' ✓ Compiled /x in 1s\r ○ Compiling /y ...')
    expect(s.entries[0].text).toBe('red    x')
    expect(s.entries[1]).toMatchObject({ kind: 'compile', text: 'Compiling /y…' })
  })
  it('truncates huge lines', () => {
    const s = mk()
    feed(s, 'a'.repeat(5000))
    expect(last(s).text).toBe('a'.repeat(4000) + ' … (1000 more characters)')
  })
  it('blank lines never create entries; first output timestamp set once', () => {
    const s = mk()
    feed(s, '', '   ', '\r')
    expect(s.entries).toHaveLength(0)
    expect(s.s.firstOutputAt).toBe(Date.now())
    const t = s.s.firstOutputAt
    vi.advanceTimersByTime(50)
    feed(s, 'x')
    expect(s.s.firstOutputAt).toBe(t)
  })
  it('stream chunking, stderr, end flush, overflow', () => {
    const s = mk()
    s.start()
    s.child.stdout.write('hel')
    s.child.stdout.write('lo\nwor')
    s.child.stderr.write('Error: e1\n')
    s.child.stdout.write('tail'); s.child.stdout.emit('end')
    expect(s.entries.map((e) => e.text)).toEqual(['hello', 'Error: e1', 'wortail'])
    const t = mk(); t.start()
    t.child.stdout.write('z'.repeat(16001))
    expect(last(t).text.length).toBeGreaterThan(4000)
    t.child.stderr.end()
  })
  it('stale child output is ignored', () => {
    const s = mk(); s.start()
    const old = s.child
    s.child = fakeChild()
    old.stdout.write('ghost\n')
    expect(s.entries).toHaveLength(0)
  })
})

describe('lifecycle', () => {
  it('spawns guard with env and args', () => {
    const s = mk({ env: { FOO: '1', NODE_OPTIONS: '--x' }, nextArgs: ['-p', '4000'] })
    s.start()
    const [cmd, args, opts] = h.spawnMock.mock.calls[0]
    expect(cmd).toBe(process.execPath)
    expect(args[0]).toMatch(/guard\.js$/)
    expect(args.slice(-3)).toEqual(['dev', '-p', '4000'])
    expect(opts).toMatchObject({ cwd: tmp, detached: true, stdio: ['pipe', 'pipe', 'pipe'] })
    expect(opts.env).toMatchObject({ FORCE_COLOR: '0', FOO: '1', NEXT_TUI_CHILD_NODE_OPTIONS: '--x' })
    expect(s.s).toMatchObject({ status: 'starting', stage: 'spawning next dev' })
  })
  it('respects existing telemetry env and omits child node options', () => {
    const old = process.env.NEXT_TELEMETRY_DISABLED
    process.env.NEXT_TELEMETRY_DISABLED = '0'
    try {
      const s = mk(); s.start()
      const env = h.spawnMock.mock.calls[0][2].env
      expect(env.NEXT_TELEMETRY_DISABLED).toBe('0')
      expect('NEXT_TUI_CHILD_NODE_OPTIONS' in env).toBe(false)
    } finally { if (old === undefined) delete process.env.NEXT_TELEMETRY_DISABLED; else process.env.NEXT_TELEMETRY_DISABLED = old }
  })
  it('defaults telemetry disabled', () => {
    const old = process.env.NEXT_TELEMETRY_DISABLED
    delete process.env.NEXT_TELEMETRY_DISABLED
    try { const s = mk(); s.start(); expect(h.spawnMock.mock.calls[0][2].env.NEXT_TELEMETRY_DISABLED).toBe('1') }
    finally { if (old !== undefined) process.env.NEXT_TELEMETRY_DISABLED = old }
  })
  it('emits change on start, loads config snapshot once, starts dep watcher once', async () => {
    writeFileSync(join(tmp, 'next.config.mjs'), '')
    const s = mk(); const spy = vi.fn(); s.on('change', spy)
    s.start()
    expect(spy).toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(0)
    expect(s.configSnap).toEqual({ text: 'x', config: { a: 1 } })
    s.start()
    expect(h.snap).toHaveBeenCalledTimes(1)
    expect(h.watcher.close).not.toHaveBeenCalled()
  })
  it('stdin errors swallowed', () => {
    const s = mk(); s.start()
    expect(() => s.child.stdin.emit('error', new Error('EPIPE'))).not.toThrow()
  })
  it('spawn error becomes an error entry', () => {
    const s = mk(); s.start()
    s.child.emit('error', new Error('ENOENT'))
    expect(last(s)).toMatchObject({ kind: 'error', text: 'failed to start next: ENOENT' })
  })
  it('unexpected exit: code', () => {
    const s = mk(); s.start()
    feed(s, '- Local: http://localhost:3000')
    expect(existsSync(join(tmp, '.next', 'next-tui.lock'))).toBe(true)
    exitChild(s.child, 1)
    expect(s.s).toMatchObject({ status: 'exited', exitCode: 1 })
    expect(last(s)).toMatchObject({ kind: 'error', text: 'next dev exited (1). Press r to restart.' })
    expect(existsSync(join(tmp, '.next', 'next-tui.lock'))).toBe(false)
  })
  it('clean exit is info; signal reported', () => {
    const s = mk(); s.start()
    exitChild(s.child, 0)
    expect(last(s)).toMatchObject({ kind: 'info', text: 'next dev exited (0). Press r to restart.' })
    s.start()
    exitChild(s.child, null, 'SIGSEGV')
    expect(s.s.exitCode).toBe('SIGSEGV')
    expect(last(s).text).toBe('next dev exited (SIGSEGV). Press r to restart.')
  })
  // BUG src/dev/session.js:79: death by signal has code null, so it is logged as info, not error
  it('signal death is logged as an error', () => {
    const s = mk(); s.start()
    exitChild(s.child, null, 'SIGSEGV')
    expect(last(s).kind).toBe('error')
  })
  it('exit from a stale child is ignored', () => {
    const s = mk(); s.start()
    const old = s.child
    s.start()
    exitChild(old, 1)
    expect(s.s.status).toBe('starting')
  })
  it('exit clears kill timer', () => {
    const s = mk(); s.start()
    s.kill()
    expect(s.child.killTimer).toBeTruthy()
    const ch = s.child
    exitChild(ch, 0, 'SIGTERM')
    vi.advanceTimersByTime(5000)
    expect(process.kill).toHaveBeenCalledTimes(1)
  })
  it('alive()', () => {
    const s = mk()
    expect(s.alive()).toBe(false)
    s.start()
    expect(s.alive()).toBe(true)
    s.child.signalCode = 'SIGTERM'
    expect(s.alive()).toBe(false)
  })
})

describe('kill', () => {
  it('returns false when not alive', () => {
    expect(mk().kill()).toBe(false)
  })
  it('signals the process group and escalates to SIGKILL after timeout', () => {
    const s = mk(); s.start()
    expect(s.kill()).toBe(true)
    expect(process.kill).toHaveBeenCalledWith(-s.child.pid, 'SIGTERM')
    expect(s.kill()).toBe(true) // does not stack timers
    vi.advanceTimersByTime(3000)
    expect(process.kill).toHaveBeenLastCalledWith(-s.child.pid, 'SIGKILL')
  })
  it('does not escalate if child was replaced or died', () => {
    const s = mk(); s.start()
    s.kill()
    s.child.exitCode = 0
    vi.advanceTimersByTime(3000)
    expect(process.kill).toHaveBeenCalledTimes(1)
    const t = mk(); t.start(); t.kill()
    t.child = fakeChild()
    vi.advanceTimersByTime(3000)
    expect(process.kill).toHaveBeenCalledTimes(2)
  })
  it('falls back to child.kill when group kill throws; swallows both failing', () => {
    const s = mk(); s.start()
    process.kill.mockImplementation(() => { throw new Error('ESRCH') })
    expect(s.kill('SIGKILL')).toBe(true)
    expect(s.child.kill).toHaveBeenCalledWith('SIGKILL')
    s.child.kill.mockImplementation(() => { throw new Error('x') })
    expect(() => s.kill('SIGKILL')).not.toThrow()
  })
})

describe('kill on windows', () => {
  let orig
  beforeEach(() => { orig = Object.getOwnPropertyDescriptor(process, 'platform'); vi.resetModules() })
  afterEach(() => Object.defineProperty(process, 'platform', orig))
  async function win() {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const mod = await import('../../../src/dev/session.js?win')
    const s = new mod.DevSession({ cwd: tmp, nextArgs: [] })
    sessions.push(s)
    return s
  }
  it('SIGTERM ends stdin; SIGKILL runs taskkill; falls back to child.kill', async () => {
    const s = await win(); s.start()
    expect(h.spawnMock.mock.calls.at(-1)[2].detached).toBe(false)
    s.kill()
    expect(s.child.stdin.end).toHaveBeenCalled()
    s.kill('SIGKILL')
    expect(h.execMock).toHaveBeenCalledWith('taskkill', ['/pid', String(s.child.pid), '/T', '/F'], { stdio: 'ignore' })
    h.execMock.mockImplementation(() => { throw new Error('x') })
    s.kill('SIGKILL')
    expect(s.child.kill).toHaveBeenCalled()
    s.child.kill.mockImplementation(() => { throw new Error('y') })
    expect(() => s.kill('SIGKILL')).not.toThrow()
    s.child.stdin.end.mockImplementation(() => { throw new Error('z') })
    expect(() => s.kill()).not.toThrow()
  })
})

describe('stop', () => {
  it('resolves immediately if nothing to kill', async () => {
    const s = mk()
    await s.stop()
    expect(s.quitting).toBe(true)
  })
  it('waits for exit and emits exit', async () => {
    const s = mk(); s.start()
    const spy = vi.fn(); s.on('exit', spy)
    const p = s.stop()
    expect(s.depWatcher.close).toHaveBeenCalled()
    exitChild(s.child, 0, 'SIGTERM')
    await p
    expect(spy).toHaveBeenCalled()
    expect(s.s.status).toBe('starting') // no 'exited' transition while quitting
  })
  it('gives up after timeout', async () => {
    const s = mk(); s.start()
    const p = s.stop()
    await vi.advanceTimersByTimeAsync(3500)
    await p
    expect(process.kill).toHaveBeenCalledWith(-s.child.pid, 'SIGKILL')
  })
})

describe('restart()', () => {
  it('kills a live child then respawns on exit', () => {
    const s = mk(); s.start()
    const spy = vi.fn(); s.on('restart', spy)
    const first = s.child
    s.restart('because')
    expect(s.s.status).toBe('restarting')
    expect(s.manualRestart).toBe('because')
    expect(process.kill).toHaveBeenCalled()
    exitChild(first, 0, 'SIGTERM')
    expect(spy).toHaveBeenCalledWith('because')
    expect(h.spawnMock).toHaveBeenCalledTimes(2)
    expect(s.s).toMatchObject({ restarts: 1, status: 'starting' })
    expect(s.s.restart.reason).toBe('because')
  })
  it('defaults to manual; respawns directly when not alive', () => {
    const s = mk()
    s.restart()
    expect(s.s.restart.reason).toBe('manual')
    expect(h.spawnMock).toHaveBeenCalledTimes(1)
    s.child.exitCode = 1
    s.restart('again')
    expect(h.spawnMock).toHaveBeenCalledTimes(2)
    expect(s.s.restarts).toBe(2)
  })
  it('clean restart removes .next dirs', () => {
    for (const d of ['dev', 'cache', 'server', 'static', 'keep']) { mkdirSync(join(tmp, '.next', d), { recursive: true }) }
    const s = mk()
    s.restart('x', { clean: true })
    for (const d of ['dev', 'cache', 'server', 'static']) expect(existsSync(join(tmp, '.next', d))).toBe(false)
    expect(existsSync(join(tmp, '.next', 'keep'))).toBe(true)
    expect(s.entries.some((e) => e.kind === 'restart' && e.text === '↻ cleared .next cache')).toBe(true)
    expect(s.cleanAfterKill).toBe(false)
  })
  it('clean restart warns when files are in use', () => {
    h.rmThrows = true
    const s = mk()
    s.restart('x', { clean: true })
    expect(s.entries.some((e) => e.kind === 'warn' && /could not clear \.next\/dev, \.next\/cache, \.next\/server, \.next\/static/.test(e.text))).toBe(true)
  })
  it('clean after kill happens on exit', () => {
    mkdirSync(join(tmp, '.next', 'cache'), { recursive: true })
    const s = mk(); s.start()
    const ch = s.child
    s.restart('x', { clean: true })
    expect(existsSync(join(tmp, '.next', 'cache'))).toBe(true)
    exitChild(ch, 0, 'SIGTERM')
    expect(existsSync(join(tmp, '.next', 'cache'))).toBe(false)
  })
})

describe('dependency watcher', () => {
  const touch = (f) => h.watchCb('change', f)
  function setup(deps = { a: '1' }) {
    const s = mk({}, { name: 'x', dependencies: deps })
    s.start()
    return s
  }
  it('ignores unrelated files and missing names', () => {
    const s = setup()
    touch('README.md'); touch(null)
    vi.advanceTimersByTime(5000)
    expect(h.spawnMock).toHaveBeenCalledTimes(1)
    expect(s.s.restarts).toBe(0)
  })
  it('restarts when package.json dependencies change (debounced)', () => {
    const s = setup()
    writeFileSync(join(tmp, 'package.json'), JSON.stringify({ name: 'x', dependencies: { a: '2' } }))
    touch('package.json'); touch('package.json')
    vi.advanceTimersByTime(1499)
    expect(s.s.restarts).toBe(0)
    vi.advanceTimersByTime(2)
    expect(s.entries.some((e) => e.text === '↻ dependencies changed (package.json), restarting')).toBe(true)
    expect(s.manualRestart).toBe('dependencies changed (package.json)')
  })
  it('package.json change without dep change is ignored', () => {
    const s = setup()
    writeFileSync(join(tmp, 'package.json'), JSON.stringify({ name: 'renamed', dependencies: { a: '1' } }))
    touch('package.json')
    vi.advanceTimersByTime(2000)
    expect(s.manualRestart).toBe(null)
    expect(s.s.restarts).toBe(0)
  })
  it('lockfile change restarts even if package.json unchanged', () => {
    const s = setup()
    touch('pnpm-lock.yaml')
    vi.advanceTimersByTime(2000)
    expect(s.manualRestart).toBe('dependencies changed (pnpm-lock.yaml)')
  })
  it('does nothing once exited or quitting', () => {
    const s = setup()
    s.s.status = 'exited'
    touch('yarn.lock')
    vi.advanceTimersByTime(2000)
    expect(s.manualRestart).toBe(null)
    s.s.status = 'ready'; s.quitting = true
    touch('bun.lock')
    vi.advanceTimersByTime(2000)
    expect(s.manualRestart).toBe(null)
  })
  it('unreadable package.json tolerated', () => {
    const s = mk({}, null)
    s.start()
    rmSync(join(tmp, 'package.json'), { force: true })
    touch('package.json')
    vi.advanceTimersByTime(2000)
    expect(s.s.restarts).toBe(0)
  })
  it('watcher errors swallowed; watch() throwing is tolerated', () => {
    const s = setup()
    expect(() => h.watcher.emit('error', new Error('x'))).not.toThrow()
    h.watchThrows = true
    const t = mk(); expect(() => t.start()).not.toThrow()
    expect(t.depWatcher).toBeUndefined()
  })
})

describe('helpers', () => {
  it('note adds entry with lines and emits note', () => {
    const s = mk(); const spy = vi.fn(); s.on('note', spy)
    const e = s.note('info', 'tunnel up', ['a', 'b'])
    expect(e.extra).toEqual(['a', 'b'])
    expect(spy).toHaveBeenCalledWith(e)
    expect(s.note('info', 'x').extra).toEqual([])
  })
  it('clear resets state', () => {
    const s = mk()
    feed(s, ' ⨯ boom', ' ⚠ w', ' GET / 200 in 1ms')
    s.s.status = 'error'
    const t = s.trims
    s.clear()
    expect(s).toMatchObject({ entries: [], requests: [], pending: [], cont: null })
    expect(s.s).toMatchObject({ reqs: 0, warns: 0, errs: 0, status: 'ready' })
    expect(s.trims).toBe(t + 1)
    s.s.status = 'compiling'; s.clear()
    expect(s.s.status).toBe('compiling')
  })
  it('lastError prefers error, then req-error', () => {
    const s = mk()
    expect(s.lastError()).toBeUndefined()
    feed(s, ' GET /x 500 in 1ms')
    expect(s.lastError().kind).toBe('req-error')
    feed(s, 'Error: e')
    expect(s.lastError().kind).toBe('error')
  })
  it('publicURL precedence', () => {
    const s = mk()
    expect(s.publicURL()).toBe('')
    s.s.network = 'http://n'
    expect(s.publicURL()).toBe('')
    s.s.networkPublic = true
    expect(s.publicURL()).toBe('http://n')
    s.s.tunnel = 'https://t'
    expect(s.publicURL()).toBe('https://t')
    s.s.publicURL = 'https://p'
    expect(s.publicURL()).toBe('https://p')
  })
})
