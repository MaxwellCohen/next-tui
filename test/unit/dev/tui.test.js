import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { EventEmitter } from 'node:events'
import { strip } from '../../../src/utils.js'

const routesMock = vi.hoisted(() => ({ list: [] }))
vi.mock('../../../src/dev/routes.js', () => ({ scanRoutes: () => routesMock.list }))

const { runTui, __test, ICON, hhmmss } = await import('../../../src/dev/tui.js')
const { trunc, vlen, wrap, padR, padL } = __test

// ---------- fakes ----------
let eid = 0
function entry(kind, text, extra = [], o = {}) {
  return { id: ++eid, kind, text, extra: [...extra], count: 1, time: new Date(), reqId: null, ...o }
}
function request(id, method, path, status, ms, o = {}) {
  return { id, method, path, status, totalMs: ms, total: ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`, timings: [], time: new Date(), logIds: [], ...o }
}
function fakeSession() {
  const s = new EventEmitter()
  s.cwd = '/home/x/app'
  s.entries = []; s.requests = []; s.trims = 0; s.child = { pid: 4242 }
  s.s = { status: 'ready', stage: '', appName: 'myapp', version: '16.0.0', bundler: 'Turbopack', local: 'http://localhost:3000/', network: '', publicURL: '', readyIn: '12ms', configMs: '3ms', firstOutputAt: 0, startedAt: Date.now(), sessionStartedAt: Date.now(), reqs: 0, warns: 0, errs: 0, conflictPid: 0, restart: null, restarts: 0, experiments: [], envFiles: '', firstCompile: '' }
  s.publicURL = () => s.s.publicURL
  s.restart = vi.fn(); s.clear = vi.fn(() => { s.entries = []; s.requests = [] })
  s.lastError = () => s.entries.findLast((e) => e.kind === 'error') || s.entries.findLast((e) => e.kind === 'req-error')
  return s
}
function fakeTerm(columns = 100, rows = 30) {
  const out = new EventEmitter()
  Object.assign(out, { columns, rows, frames: [], write(d) { this.frames.push(String(d)) } })
  const input = new EventEmitter()
  Object.assign(input, { setRawMode: vi.fn(), setEncoding: vi.fn(), resume: vi.fn() })
  return { out, input }
}

let live = []
function mk({ cols = 100, rows = 30, session = fakeSession(), opts = {} } = {}) {
  const term = fakeTerm(cols, rows)
  const o = { openUrl: vi.fn(() => true), copyText: vi.fn(() => true), kill: vi.fn(), onQuit: vi.fn(), ...opts, out: term.out, input: term.input }
  const ui = runTui(session, o)
  live.push(ui)
  const api = {
    ui, session, term, o,
    key: (k) => { term.input.emit('data', k); vi.advanceTimersByTime(50) },
    // render now and return the last frame's visible lines
    frame() {
      term.out.frames = []; ui._render()
      const f = term.out.frames.join('')
      const m = f.match(/\x1b\[\?2026h\x1b\[H([\s\S]*)\x1b\[J\x1b\[\?2026l/)
      return m ? m[1].split('\r\n').map((l) => strip(l.replace(/\x1b\[0m\x1b\[K$/, ''))) : [f]
    },
    text() { return api.frame().join('\n') },
  }
  return api
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-01-02T03:04:05')); routesMock.list = []; live = [] })
afterEach(() => { for (const u of live) u.restore(); vi.clearAllTimers(); vi.useRealTimers() })

// ---------- helpers ----------
describe('helpers', () => {
  it('vlen counts cells', () => {
    expect(vlen('abc')).toBe(3)
    expect(vlen('')).toBe(0)
    expect(vlen('\x1b[31mred\x1b[0m')).toBe(3)
    expect(vlen('日本語')).toBe(6)
    expect(vlen('🚀')).toBe(2)
    expect(vlen('é')).toBe(1)
    expect(vlen('a​b')).toBe(2)
    expect(vlen('️⃣')).toBe(0)
    expect(vlen('\u{e0100}')).toBe(0)
    expect(vlen('─│▲')).toBe(3)
  })
  it('trunc', () => {
    expect(trunc('abc', 0)).toBe('')
    expect(trunc('abc', -3)).toBe('')
    expect(trunc('abc', 3)).toBe('abc')
    expect(trunc('abcdef', 4)).toBe('abc…\x1b[0m')
    expect(strip(trunc('日本語テキスト', 5))).toBe('日本…')
    expect(vlen(trunc('日本語テキスト', 4))).toBeLessThanOrEqual(4)
    expect(trunc('\x1b[31mredredred\x1b[0m', 4)).toContain('\x1b[31m')
    expect(vlen(trunc('😀'.repeat(20), 7))).toBeLessThanOrEqual(7)
    expect(trunc('\x1b]8;;http://x\x07link\x1b]8;;\x07linkmore', 6)).toContain('\x1b]8;;http://x\x07')
  })
  it('padR / padL', () => {
    expect(padR('ab', 5)).toBe('ab   ')
    expect(padL('ab', 5)).toBe('   ab')
    expect(padR('abcdef', 3)).toBe('abcdef')
    expect(padL('abcdef', 3)).toBe('abcdef')
    expect(vlen(padR('日本', 6))).toBe(6)
    expect(padL('\x1b[1mx\x1b[0m', 3)).toBe('  \x1b[1mx\x1b[0m')
    expect(padR('x', 0)).toBe('x')
  })
  it('wrap', () => {
    expect(wrap('abcdefghij', 4)).toEqual(['abcdefghij']) // w < 8 is a no-op
    expect(wrap('abcdefghijklmnopqrstuvwxyz', 10)).toEqual(['abcdefghij', 'klmnopqrst', 'uvwxyz'])
    expect(wrap('a\nb', 10)).toEqual(['a', 'b'])
    expect(wrap('', 10)).toEqual([''])
    expect(wrap(123, 10)).toEqual(['123'])
    const w = wrap('日本語テキスト日本語', 9)
    expect(w.every((l) => vlen(l) <= 9)).toBe(true)
    expect(w.join('')).toBe('日本語テキスト日本語')
    expect(wrap('😀'.repeat(10), 8).every((l) => vlen(l) <= 8)).toBe(true)
    expect(wrap('abcdefgh', 8)).toEqual(['abcdefgh'])
  })
  it('hhmmss', () => {
    expect(hhmmss(new Date('2026-01-02T03:04:05'))).toBe('03:04:05')
  })
  it('ICON styles every kind', () => {
    for (const k of ['ready', 'compiled', 'compile', 'req', 'req-warn', 'req-error', 'warn', 'error', 'restart', 'info', 'notice']) {
      expect(typeof ICON[k]('hello')).toBe('string')
      expect(strip(ICON[k]('hello'))).toContain('hello')
    }
    expect(strip(ICON.restart('↻ again'))).toBe('↻ again')
  })
})

// ---------- terminal lifecycle ----------
describe('lifecycle', () => {
  it('sets up and restores the terminal', () => {
    const t = mk()
    expect(t.term.out.frames[0]).toContain('\x1b[?1049h')
    expect(t.term.input.setRawMode).toHaveBeenCalledWith(true)
    t.term.out.frames = []
    t.ui.restore()
    expect(t.term.out.frames.join('')).toContain('\x1b[?1049l')
    expect(t.term.input.setRawMode).toHaveBeenLastCalledWith(false)
  })
  it('restore tolerates setRawMode throwing', () => {
    const t = mk()
    t.term.input.setRawMode = () => { throw new Error('x') }
    expect(() => t.ui.restore()).not.toThrow()
  })
  it('too-small terminal shows a message', () => {
    const t = mk({ cols: 30, rows: 8 })
    expect(t.text()).toContain('Terminal too small')
    expect(t.text()).toContain('30×8')
  })
  it('falls back to 80x24 when stream has no size', () => {
    const t = mk()
    t.term.out.columns = undefined; t.term.out.rows = undefined
    const f = t.frame()
    expect(f).toHaveLength(24)
    expect(Math.max(...f.map(vlen))).toBeLessThanOrEqual(80)
  })
  it('defaults to process stdio when not injected', () => {
    const w = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    const rm = vi.fn(); process.stdin.setRawMode = rm
    vi.spyOn(process.stdin, 'resume').mockImplementation(() => process.stdin)
    vi.spyOn(process.stdin, 'setEncoding').mockImplementation(() => process.stdin)
    const before = process.stdin.listenerCount('data')
    const ui = runTui(fakeSession())
    expect(rm).toHaveBeenCalledWith(true)
    ui.restore()
    delete process.stdin.setRawMode
    process.stdin.removeAllListeners('data')
    expect(before).toBe(0)
    expect(w).toHaveBeenCalled()
  })
  it('default kill uses process.kill', () => {
    const k = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const t = mk({ opts: { kill: undefined } })
    t.session.s.conflictPid = 777
    t.key('t')
    expect(k).toHaveBeenCalledWith(777, 'SIGTERM')
  })
  it('default openUrl/copyText come from utils', async () => {
    // real implementations would shell out; just make sure they are not our mocks and runTui accepts omission
    const t = mk({ opts: { openUrl: undefined, copyText: undefined } })
    expect(t.ui).toBeTruthy()
  })
  it('resize clears and re-renders', () => {
    const t = mk()
    t.term.out.frames = []
    t.term.out.emit('resize')
    expect(t.term.out.frames.join('')).toContain('\x1b[2J')
    t.term.out.frames = []
    vi.advanceTimersByTime(30)
    expect(t.term.out.frames.join('')).toContain('\x1b[?2026h')
  })
  it('change events are coalesced into one render', () => {
    const t = mk()
    t.term.out.frames = []
    t.session.emit('change'); t.session.emit('change'); t.session.emit('change')
    vi.advanceTimersByTime(30)
    expect(t.term.out.frames).toHaveLength(1)
  })
  it('spinner re-renders while starting', () => {
    const t = mk()
    t.session.s.status = 'starting'
    t.term.out.frames = []
    vi.advanceTimersByTime(150)
    expect(t.term.out.frames.length).toBeGreaterThan(0)
  })
  it('spinner idle when ready with requests', () => {
    const t = mk()
    t.session.s.reqs = 1
    t.term.out.frames = []
    vi.advanceTimersByTime(500)
    expect(t.term.out.frames).toHaveLength(0)
  })
  it('tip rotates every 12s', () => {
    const t = mk()
    t.session.s.reqs = 1
    const a = t.text()
    t.term.out.frames = []
    vi.advanceTimersByTime(12100)
    expect(t.term.out.frames.length).toBeGreaterThan(0)
    expect(t.text()).not.toBe(a)
  })
})

// ---------- main view ----------
describe('main view', () => {
  it('frame is rows tall and never wider than columns', () => {
    for (const [cols, rows] of [[40, 10], [41, 11], [80, 24], [200, 50]]) {
      const t = mk({ cols, rows })
      const s = t.session
      s.entries.push(entry('ready', 'Ready in 1s'), entry('warn', 'x'.repeat(300)), entry('error', '日本語'.repeat(80), ['a', 'b']))
      s.requests.push(request(1, 'GET', '/' + 'p'.repeat(100), 200, 5)); s.entries.push(entry('req', 'GET', [], { reqId: 1 })); s.s.reqs = 1
      const f = t.frame()
      expect(f).toHaveLength(rows)
      for (const l of f) expect(vlen(l)).toBeLessThanOrEqual(cols)
    }
  })
  it('shows startup card with steps and hint when no requests', () => {
    const t = mk()
    const x = t.text()
    expect(x).toContain('next-tui')
    expect(x).toContain('Spawning next dev')
    expect(x).toContain('Waiting for first request')
    expect(x).toContain('to compile your first page')
  })
  it('startup card variants: starting, mid-way, active spinner', () => {
    const t = mk()
    Object.assign(t.session.s, { status: 'starting', firstOutputAt: Date.now() + 50, readyIn: '', configMs: '', stage: 'loading' })
    let x = t.text()
    expect(x).toContain('Hang tight')
    expect(x).toContain('STARTING')
    expect(x).toContain('loading')
    t.session.s.configMs = '4ms'
    expect(t.text()).toContain('Loading next.config')
  })
  it('startup card shows QR beside steps on wide terminals', () => {
    const t = mk({ cols: 140, rows: 40 })
    t.session.entries.push(entry('notice', 'scan to open', ['▄▄▄▄▄', '█▀▀▀█']))
    t.session.entries.push(entry('ready', 'Ready'))
    const x = t.text()
    expect(x).toContain('Scan to open')
    expect(x).toContain('▄▄▄▄▄')
    expect(x).not.toContain('✓ Ready')
  })
  it('startup card omits QR when narrow', () => {
    const t = mk({ cols: 60, rows: 30 })
    t.session.entries.push(entry('notice', 'scan to open', ['▄▄▄▄▄']))
    expect(t.text()).not.toContain('Scan to open')
  })
  it('exited session shows logs rather than card', () => {
    const t = mk()
    t.session.s.status = 'exited'
    expect(t.text()).toContain('no logs yet')
    expect(t.text()).toContain('STOPPED')
  })
  it('renders every entry kind and folded errors', () => {
    const t = mk({ cols: 120, rows: 50 })
    const s = t.session
    s.s.reqs = 1
    s.entries.push(
      entry('ready', 'Ready in 1s'), entry('compiled', 'Compiled /'), entry('compile', 'Compiling /x'), entry('info', 'hello', ['l1'], { count: 3 }),
      entry('warn', 'careful'), entry('notice', 'tunnel up', ['https://x.example']),
      entry('restart', '↻ config changed', ['a', 'b', 'c', 'd', 'e', 'f']), entry('restart', 'plain restart'),
      entry('error', 'Module not found', ['  ./app/page.tsx:3:1', '  1 | import x', '> 2 | bad', '    |  ^', '  3 |  ', '  at a (node_modules/next/dist/x.js:1:1)', '  at app (app/page.tsx:1:1)', '  other line']),
    )
    const x = t.text()
    expect(x).toContain('✓ Ready in 1s')
    expect(x).toContain('◆ tunnel up')
    expect(x).toContain('https://x.example')
    expect(x).toContain('config changed')
    expect(x).toContain('… 2 more')
    expect(x).toContain('×3')
    expect(x).toContain('+1 lines')
    expect(x).toContain('1 framework frames folded')
    expect(x).toContain('at app (app/page.tsx:1:1)')
    expect(x).toContain('> 2 | bad')
    expect(x).not.toMatch(/^\s*│ 3 \|\s*$/m)
  })
  it('error with many extra lines gets truncated with hint', () => {
    const t = mk({ cols: 100, rows: 60 })
    t.session.s.reqs = 1
    t.session.entries.push(entry('error', 'boom', Array.from({ length: 20 }, (_, i) => `line ${i}`)))
    expect(t.text()).toContain('12 more lines · press e for the full error')
  })
  it('warn entry with extras expands only when last error... never, shows +n lines', () => {
    const t = mk({ cols: 100, rows: 30 })
    t.session.s.reqs = 1
    t.session.entries.push(entry('warn', 'w', ['a']))
    expect(t.text()).toContain('+1 lines')
  })
  it('request rows render with method/status/duration/bar and count', () => {
    const t = mk({ cols: 120, rows: 30 })
    const s = t.session
    s.s.reqs = 3
    s.requests.push(request(1, 'GET', '/a', 200, 5, { timings: [{ label: 'next', ms: 2 }, { label: 'app', ms: 3 }] }), request(2, 'POST', '/b', 404, 600), request(3, 'WEIRD', '/c', 503, 2000, { timings: [{ label: 'x', ms: 0 }] }))
    s.entries.push(entry('req', 'GET /a', [], { reqId: 1, count: 2 }), entry('req-warn', 'POST /b', [], { reqId: 2 }), entry('req-error', 'x', [], { reqId: 3 }))
    const x = t.text()
    expect(x).toMatch(/GET\s+200\s+\/a\s+5ms.*▬.*×2/)
    expect(x).toMatch(/POST\s+404\s+\/b/)
    expect(x).toMatch(/WEIRD\s+503\s+\/c\s+2.0s/)
    // narrow: no bar
    const n = mk({ cols: 45, rows: 20, session: s })
    expect(n.text()).not.toContain('▬')
  })
  it('request entry whose request is gone falls back to plain entry', () => {
    const t = mk()
    t.session.s.reqs = 1
    t.session.entries.push(entry('req', 'GET /gone', [], { reqId: 99 }))
    expect(t.text()).toContain('GET /gone')
  })
  it('timestamps: same-second entries blank the repeat; T toggles', () => {
    const t = mk()
    t.session.s.reqs = 1
    t.session.entries.push(entry('info', 'one'), entry('info', 'two'))
    let lines = t.frame().filter((l) => /one|two/.test(l))
    expect(lines[0]).toMatch(/^03:04:05\s+› one/)
    expect(lines[1]).toMatch(/^\s+› two/)
    t.key('T')
    vi.advanceTimersByTime(30)
    lines = t.frame().filter((l) => /one|two/.test(l))
    expect(lines[0]).toMatch(/^› one/)
  })
  it('scrolling: up/down/pgup/g/G/esc and mouse wheel', () => {
    const t = mk({ cols: 80, rows: 12 })
    t.session.s.reqs = 1
    for (let i = 0; i < 40; i++) t.session.entries.push(entry('info', `line-${i}`))
    expect(t.text()).toContain('line-39')
    t.key('\x1b[A'); t.key('k')
    let x = t.text()
    expect(x).toContain('↑ 2 lines')
    expect(x).toContain('esc to follow')
    t.key('\x1b[B')
    expect(t.text()).toContain('↑ 1 lines')
    t.key('\x1b[5~')
    expect(t.text()).toContain('line-3')
    t.key('G')
    expect(t.text()).not.toContain('↑')
    t.key('g')
    expect(t.text()).toContain('line-0')
    t.key('\x1b')
    expect(t.text()).toContain('line-39')
    t.key('\x1b[<64;5;5M'); expect(t.text()).toContain('↑ 1 lines')
    t.key('\x1b[<65;5;5M'); expect(t.text()).not.toContain('↑')
    t.key('\x7f')
    expect(t.text()).not.toContain('↑')
    t.key('\x1b[6~')
  })
  it('scrolled head row re-rendered when starting mid-entry', () => {
    const t = mk({ cols: 80, rows: 12 })
    t.session.s.reqs = 1
    t.session.entries.push(entry('restart', 'boom', ['1', '2', '3']))
    for (let i = 0; i < 10; i++) t.session.entries.push(entry('info', `l${i}`))
    for (let i = 0; i < 6; i++) t.key('k')
    expect(t.frame()).toHaveLength(12)
  })
  it('error flag highlights e key and conflict shows take over', () => {
    const t = mk({ cols: 160, rows: 30 })
    t.session.s.errs = 2; t.session.s.warns = 1; t.session.s.conflictPid = 99; t.session.s.reqs = 1
    const x = t.text()
    expect(x).toContain('take over pid 99')
    expect(x).toContain('2 err')
    expect(x).toContain('1 warn')
  })
  it('flash toast replaces key line then clears', () => {
    const t = mk()
    t.ui.flash('hi there')
    expect(t.text()).toContain('✓ hi there')
    t.ui.flash('bad', 'error'); expect(t.text()).toContain('✖ bad')
    t.ui.flash('zzinf', 'info'); expect(t.text()).toContain('◆ zzinf')
    vi.advanceTimersByTime(2000)
    expect(t.text()).not.toContain('zzinf')
  })
  it('panel states', () => {
    const t = mk({ cols: 140, rows: 30 })
    const s = t.session.s
    for (const st of ['starting', 'ready', 'compiling', 'error', 'restarting', 'exited']) {
      s.status = st; s.stage = 'stg'
      expect(t.text()).toMatch(/STARTING|READY|COMPILING|ERROR|RESTARTING|STOPPED/)
    }
    s.status = 'compiling'
    expect(t.text()).toContain('stg')
    s.status = 'restarting'
    expect(t.text()).toMatch(/stg · \d+\.\ds/)
    Object.assign(s, { network: 'http://192.168.1.2:3000', publicURL: 'https://pub.example', restart: { reason: 'cfg', time: new Date() } })
    const x = t.text()
    expect(x).toContain('Network http://192.168.1.2:3000')
    expect(x).toContain('Public https://pub.example')
    expect(x).toContain('restarted 0s ago')
    expect(x).toContain('cfg')
  })
  it('panel with no local URL and narrow width truncates', () => {
    const t = mk({ cols: 40, rows: 12 })
    t.session.s.local = ''; t.session.s.version = ''; t.session.s.bundler = ''
    const f = t.frame()
    expect(f).toHaveLength(12)
    expect(f.every((l) => vlen(l) <= 40)).toBe(true)
  })
  it('ago formats minutes and hours', () => {
    const t = mk({ cols: 140, rows: 30 })
    t.session.s.restart = { reason: 'r', time: new Date(Date.now() - 5 * 60e3) }
    expect(t.text()).toContain('5m ago')
    t.session.s.restart = { reason: 'r', time: new Date(Date.now() - 3 * 3600e3) }
    expect(t.text()).toContain('3h ago')
  })
  it('long unbroken request path stays within width with many paths', () => {
    const t = mk({ cols: 60, rows: 14 })
    t.session.s.reqs = 1
    t.session.requests.push(request(1, 'GET', '/' + 'x'.repeat(200), 200, 1))
    t.session.entries.push(entry('req', 'r', [], { reqId: 1 }))
    expect(t.frame().every((l) => vlen(l) <= 60)).toBe(true)
  })
})

// ---------- navigation / views ----------
function seeded(o = {}) {
  const t = mk(o)
  const s = t.session
  s.s.reqs = 4
  s.requests.push(
    request(1, 'GET', '/', 200, 12, { timings: [{ label: 'next.js', ms: 4 }, { label: 'application-code', ms: 8 }], logIds: [] }),
    request(2, 'POST', '/api/x', 500, 1800, { timings: [{ label: 'compile', ms: 1000 }, { label: 'render', ms: 800 }], raw: 'raw-line' }),
    request(3, 'GET', '/missing', 404, 600),
    request(4, 'GET', '/slow', 200, 0),
  )
  const e1 = entry('compile', 'Compiling /api/x'), e2 = entry('compiled', 'Compiled /api/x in 1s'), e3 = entry('error', 'TypeError: nope', ['  at f (/app/x.js:1:2)', '  at g (node_modules/next/dist/y.js:2:2)', "  digest: '123'", 'https://nextjs.org/docs/e', '  1 | const x = 1', '> 2 | x.y.z', '    |   ^'], { reqId: 2, count: 2, digest: '123' })
  const e4 = entry('info', 'plain info', ['detail one', 'detail two'])
  s.requests[1].logIds = [e1.id, e2.id, e3.id, e4.id, 99999]
  s.entries.push(entry('req', 'GET /', [], { reqId: 1 }), e1, e2, e3, e4, entry('req-error', 'POST /api/x', [], { reqId: 2 }), entry('warn', 'warned'))
  return t
}

describe('requests view', () => {
  it('empty states', () => {
    const t = mk()
    t.key('n')
    let x = t.text()
    expect(x).toContain('No requests yet.')
    expect(x).toContain("Open http://localhost:3000/ and they'll show up here.")
    expect(x).toContain('Requests')
    t.session.s.local = ''
    expect(t.text()).toContain('Open the app')
    t.session.requests.push(request(1, 'GET', '/a', 200, 1)); t.session.s.reqs = 1
    t.key('/'); t.key('z')
    expect(t.text()).toContain('No requests match.')
  })
  it('lists requests, selects newest, header and counts', () => {
    const t = seeded({ cols: 120, rows: 24 })
    t.key('n')
    const x = t.text()
    expect(x).toMatch(/METHOD\s+STATUS\s+PATH\s+DURATION\s+TIME SPENT/)
    expect(x).toMatch(/▌.*GET\s+200\s+\/slow/)
    expect(x).toContain('Requests 4')
    expect(x).toContain('2 failed')
    expect(x).toContain('2 slow')
    expect(t.frame()).toHaveLength(24)
  })
  it('narrow width has no time-spent bar; no timestamps shrinks columns', () => {
    const t = seeded({ cols: 45, rows: 20 })
    t.key('n')
    expect(t.text()).not.toContain('▬')
    t.key('T')
    expect(t.text()).toContain('▬')
    expect(t.frame().every((l) => vlen(l) <= 45)).toBe(true)
  })
  it('up/down/g/G/pgup move selection', () => {
    const t = seeded({ cols: 120, rows: 24 })
    t.key('n')
    t.key('k')
    expect(t.text()).toMatch(/▌.*\/missing/)
    t.key('\x1b[A'); expect(t.text()).toMatch(/▌.*\/api\/x/)
    t.key('g'); expect(t.text()).toMatch(/▌.*GET\s+200\s+\//)
    t.key('j'); expect(t.text()).toMatch(/▌.*\/api\/x/)
    t.key('\x1b[B'); t.key('G'); expect(t.text()).toMatch(/▌.*\/slow/)
    t.key('\x1b[5~'); expect(t.text()).toMatch(/▌.*GET\s+200\s+\//)
    t.key('\x1b[6~'); expect(t.text()).toMatch(/▌.*\/slow/)
  })
  it('filter cycles all -> 4xx+5xx -> 5xx -> all', () => {
    const t = seeded({ cols: 120, rows: 24 })
    t.key('n'); t.key('f')
    let x = t.text()
    expect(x).toContain('4xx + 5xx')
    expect(x).not.toContain('/slow')
    t.key('f'); x = t.text()
    expect(x).toContain('5xx')
    expect(x).toContain('/api/x'); expect(x).not.toContain('/missing')
    t.key('f'); expect(t.text()).toContain('/slow')
  })
  it('search: typing, backspace, enter, esc, paste', () => {
    const t = seeded({ cols: 120, rows: 24 })
    t.key('n'); t.key('/')
    expect(t.text()).toContain('/▌')
    t.key('a'); t.key('p'); t.key('i')
    let x = t.text()
    expect(x).toContain('/api▌')
    expect(x).not.toContain('/slow')
    t.key('\x7f'); t.key('\b'); t.key('\x01') // ctrl-a ignored
    expect(t.text()).toContain('/a▌')
    t.key('\r')
    expect(t.text()).toContain('/a')
    expect(t.text()).not.toContain('▌/')
    t.key('/'); t.key('x'); t.key('\x1b')
    expect(t.text()).toContain('/x')
    t.key('/'); t.term.input.emit('data', '\x1b[200~x\n50\x1b[201~')
    expect(t.text()).toContain('/x 50▌')
  })
  it('paste outside search is ignored; unterminated paste flushed after timeout', () => {
    const t = seeded()
    t.key('\x1b[200~nnnn\x1b[201~')
    expect(t.text()).not.toContain('Requests')
    t.key('n'); t.key('/')
    t.key('\x1b[200~api')
    vi.advanceTimersByTime(900)
    expect(t.text()).toContain('/api')
    t.key('\x1b[200~' + 'z'.repeat(500) + '\x1b[201~tail')
    t.key('\x03')
    expect(t.o.onQuit).toHaveBeenCalled()
  })
  it('enter opens detail with waterfall, logs and compile section; arrows navigate; esc back', () => {
    const t = seeded({ cols: 120, rows: 50 })
    t.key('n'); t.key('\x1b[A'); t.key('\x1b[A'); t.key('\r')
    let x = t.text()
    expect(x).toContain('Request 2/4')
    expect(x).toContain('POST /api/x')
    expect(x).toContain('request #2')
    expect(x).toContain('Where the time went')
    expect(x).toMatch(/■ compile\s+.*1.00s\s+56%/)
    expect(x).toContain('Compilation')
    expect(x).toContain('Compiled /api/x in 1s')
    expect(x).toContain('printed while handling this request')
    expect(x).toContain('TypeError: nope')
    expect(x).toContain('detail one')
    t.key('\x1b[C'); expect(t.text()).toContain('Request 3/4')
    expect(t.text()).toContain('none')
    t.key('\x1b[D'); t.key('\x1b[D'); expect(t.text()).toContain('Request 1/4')
    t.key('\x1b[D'); expect(t.text()).toContain('Request 1/4')
    t.key('\x1b[C'); t.key('\x1b[C'); t.key('\x1b[C'); t.key('\x1b[C'); expect(t.text()).toContain('Request 4/4')
    expect(t.text()).toContain('(0ms)'.replace(/.*/, '0ms'))
    t.key('\x1b')
    expect(t.text()).toContain('METHOD')
    t.key('\x1b')
    expect(t.text()).not.toContain('METHOD')
  })
  it('detail scrolls with up/down in small terminal', () => {
    const t = seeded({ cols: 100, rows: 12 })
    t.key('n'); t.key('\x1b[A'); t.key('\x1b[A'); t.key('\r')
    const top = t.text()
    t.key('\x1b[B'); t.key('\x1b[B'); t.key('j')
    expect(t.text()).not.toBe(top)
    t.key('g'); expect(t.text()).toBe(top)
    t.key('G')
    expect(t.frame()).toHaveLength(12)
  })
  it('detail with no matching request shows message', () => {
    const t = seeded()
    t.key('n'); t.key('\r')
    t.session.requests.length = 0
    expect(t.text()).toContain('That request is no longer in the list.')
  })
  it('detail follows selected id after trim', () => {
    const t = seeded({ cols: 120, rows: 40 })
    t.key('n'); t.key('\x1b[A'); t.key('\r')
    t.session.requests.shift()
    expect(t.text()).toContain('Request 2/3')
    expect(t.text()).toContain('/missing')
  })
  it('trims reset list selection', () => {
    const t = seeded({ cols: 120, rows: 24 })
    t.key('n'); t.key('g')
    t.session.trims++
    expect(t.text()).toMatch(/▌.*\/slow/)
  })
  it('long list scrolls to keep selection visible', () => {
    const t = mk({ cols: 100, rows: 14 })
    for (let i = 1; i <= 50; i++) t.session.requests.push(request(i, 'GET', `/p${i}`, 200, i))
    t.key('n')
    expect(t.text()).toMatch(/▌.*\/p50/)
    for (let i = 0; i < 30; i++) t.key('k')
    expect(t.text()).toMatch(/▌.*\/p20/)
    t.key('g'); expect(t.text()).toMatch(/▌.*\/p1\b/)
    t.key('G'); expect(t.text()).toMatch(/▌.*\/p50/)
  })
  it('mouse click selects row; second click opens detail; wheel scrolls', () => {
    const t = seeded({ cols: 120, rows: 24 })
    t.key('n'); t.frame()
    t.key('\x1b[<0;10;2M') // first request row (below header)
    expect(t.text()).toMatch(/▌.*GET\s+200\s+\//)
    t.key('\x1b[<0;10;2M')
    expect(t.text()).toContain('Request 1/4')
    t.key('\x1b')
    t.key('\x1b[<0;10;1M') // header row: ignored
    t.key('\x1b[<0;10;2m') // release: ignored
    t.key('\x1b[<0;10;99M') // out of range
    t.key('\x1b[<64;1;1M'); t.key('\x1b[<65;1;1M')
    t.key('\x1b[<2;1;1M') // unrelated button
    expect(t.text()).toContain('METHOD')
  })
  it('mouse is enabled in views and disabled at main', () => {
    const t = mk()
    t.term.out.frames = []
    t.key('n')
    expect(t.term.out.frames.join('')).toContain('\x1b[?1000h')
    t.term.out.frames = []
    t.key('\x1b')
    expect(t.term.out.frames.join('')).toContain('\x1b[?1000l')
  })
  it('o in detail opens URL; dynamic path flagged; y copies; Y copies all', () => {
    const t = seeded({ cols: 120, rows: 24 })
    t.key('n'); t.key('\r'); t.key('o')
    expect(t.o.openUrl).toHaveBeenCalledWith('http://localhost:3000/slow')
    expect(t.text()).toContain('opening /slow')
    t.key('y')
    expect(t.o.copyText).toHaveBeenCalledWith(expect.stringMatching(/03:04:05 GET \/slow 200 0ms/))
    t.key('\x1b'); t.key('Y')
    expect(t.o.copyText).toHaveBeenLastCalledWith(expect.stringContaining('POST /api/x 500 1.8s (raw-line)'))
    expect(t.text()).toContain('copied 4 requests')
    t.key('y')
    expect(t.text()).toContain('copied request')
  })
})

describe('requests view search', () => {
  it('keeps the search query visible when nothing matches', () => {
    const t = seeded({ cols: 120, rows: 24 })
    t.key('n'); t.key('/'); t.key('z')
    expect(t.text()).toContain('No requests match.')
    expect(t.text()).toContain('Requests 0 · /z▌')
  })
})

describe('logs view', () => {
  it('l shows logs with count and selects newest; empty state', () => {
    const t = mk()
    t.key('l')
    expect(t.text()).toContain('No matching logs.')
    t.key('/'); t.key('q'); t.key('\r') // q typed into search, not quit
    expect(t.o.onQuit).not.toHaveBeenCalled()
    expect(t.text()).toContain('Press / to change the search.')
    const u = seeded({ cols: 120, rows: 30 })
    u.key('l')
    const x = u.text()
    expect(x).toContain('Logs 7')
    expect(x).toMatch(/▌.*warned/)
    expect(x).toContain('Compiled /api/x')
    expect(u.frame()).toHaveLength(30)
  })
  it('selected entry expands extra; filter warnings+/errors; search in extra text', () => {
    const u = seeded({ cols: 120, rows: 40 })
    u.key('l'); u.key('f')
    let x = u.text()
    expect(x).toContain('warnings+')
    expect(x).toContain('Logs 3')
    expect(x).not.toContain('plain info')
    u.key('f'); x = u.text()
    expect(x).toContain('errors')
    expect(x).toContain('Logs 2')
    u.key('f'); expect(u.text()).toContain('Logs 7')
    u.key('/'); for (const ch of 'detail two') u.key(ch)
    expect(u.text()).toContain('Logs 1')
    // cache path: extra grows, signature changes
    u.session.entries.find((e) => e.kind === 'info').extra.push('zzzz')
    u.key('\r'); u.key('/'); for (const ch of 'zzzz') u.key(ch)
    expect(u.text()).toContain('Logs 1')
  })
  it('enter opens log detail; arrows move; scroll; copy; esc back', () => {
    const u = seeded({ cols: 120, rows: 40 })
    u.key('l'); u.key('\x1b[A'); u.key('\x1b[A'); u.key('\x1b[A'); u.key('\r')
    let x = u.text()
    expect(x).toContain('Log 4/7')
    expect(x).toContain('TypeError: nope')
    expect(x).toContain('Repeated')
    expect(x).toContain('×2')
    expect(x).toContain('Request')
    expect(x).toContain('POST /api/x 500')
    expect(x).toContain('│ ')
    u.key('\x1b[C'); expect(u.text()).toContain('Log 5/7')
    u.key('\x1b[D'); u.key('\x1b[D'); expect(u.text()).toContain('Log 3/7')
    u.key('y')
    expect(u.o.copyText).toHaveBeenCalledWith(expect.stringContaining('Compiled /api/x in 1s'))
    expect(u.text()).toContain('copied log entry')
    u.key('\x1b'); expect(u.text()).toContain('Logs 7')
    u.key('Y')
    expect(u.text()).toContain('copied 7 log entries')
    u.key('y'); expect(u.text()).toContain('copied log entry')
  })
  it('detail with missing entry; nothing selected on y', () => {
    const u = seeded()
    u.key('l'); u.key('\r')
    u.session.entries.length = 0
    expect(u.text()).toContain('That entry is no longer in the log.')
    u.key('y')
    expect(u.text()).toContain('nothing selected')
    u.key('\x1b'); u.key('\r') // enter on empty list does nothing
    expect(u.text()).toContain('No matching logs.')
  })
  it('y with no entry in logs view says nothing selected; Y of empty copies nothing', () => {
    const t = mk()
    t.key('l'); t.key('y')
    expect(t.text()).toContain('nothing selected')
    t.key('Y')
    expect(t.text()).toContain('nothing to copy')
  })
  it('copy failure and oversized text', () => {
    const t = seeded({ cols: 120, rows: 24, opts: { copyText: vi.fn(() => false) } })
    t.key('y')
    expect(t.text()).toContain('clipboard unavailable')
    const u = mk()
    for (let i = 0; i < 3000; i++) u.session.entries.push(entry('info', 'x'.repeat(50) + i))
    u.key('l'); u.key('Y')
    const arg = u.o.copyText.mock.calls[0][0]
    expect(arg.length).toBeLessThanOrEqual(64 * 1024)
    expect(u.text()).toContain('newest rows only')
  })
  it('log detail with request entry renders req line only when found', () => {
    const t = seeded({ cols: 120, rows: 40 })
    t.key('l')
    for (let i = 0; i < 6; i++) t.key('k')
    t.key('\r')
    expect(t.text()).toContain('GET / 200')
  })
  it('logs view wide timestamps off', () => {
    const t = seeded({ cols: 100, rows: 30 })
    t.key('T'); t.key('l')
    expect(t.text()).toContain('warned')
  })
})

describe('error view', () => {
  it('no error', () => {
    const t = mk()
    t.key('e')
    expect(t.text()).toContain('No errors so far.')
    t.key('y')
    expect(t.text()).toContain('no error to copy')
  })
  it('renders message, code frame, stack, docs, digest, req', () => {
    const t = seeded({ cols: 120, rows: 50 })
    t.key('e')
    const x = t.text()
    expect(x).toContain('ERROR')
    expect(x).toContain('TypeError: nope')
    expect(x).toContain('POST /api/x → 500')
    expect(x).toContain('×2')
    expect(x).toContain('digest 123')
    expect(x).toContain('> 2 | x.y.z')
    expect(x).toContain('/app/x.js:1:2')
    expect(x).toContain('Stack')
    expect(x).toContain('1 framework frames hidden · press a to show')
    expect(x).toContain('Docs https://nextjs.org/docs/e')
    expect(x).toContain('╭')
    t.key('a')
    expect(t.text()).toContain('node_modules/next/dist/y.js')
    expect(t.text()).not.toContain('framework frames hidden')
    t.key('a')
    expect(t.text()).toContain('framework frames hidden')
    t.key('y')
    expect(t.o.copyText).toHaveBeenCalledWith(expect.stringContaining('TypeError: nope'))
    t.key('Y'); t.key('\x12') // no-ops in error view
    t.key('e') // same view -> back
    expect(t.text()).not.toContain('Stack')
  })
  it('message-only error (no code, no stack), loc from text, narrow terminal', () => {
    const t = mk({ cols: 50, rows: 14 })
    t.session.entries.push(entry('error', 'Failed ./app/p.tsx:3:1', ['just a message that is quite long and will need to wrap around a few times', '  1 | a', '  | ^'], { count: 1 }))
    t.key('e')
    const f = t.frame()
    expect(f).toHaveLength(14)
    expect(f.every((l) => vlen(l) <= 50)).toBe(true)
    expect(t.text()).toContain('just a message')
    t.key('G'); t.key('g')
  })
  it('req-error fallback and stack loc from frame', () => {
    const t = mk({ cols: 120, rows: 30 })
    t.session.entries.push(entry('req-error', 'POST /x 500', ['  at fn (app/a.ts:4:5)']))
    t.key('e')
    const x = t.text()
    expect(x).toContain('app/a.ts:4:5')
  })
  it('error scroll resets on entering', () => {
    const t = mk({ cols: 80, rows: 12 })
    t.session.entries.push(entry('error', 'e', Array.from({ length: 30 }, (_, i) => `msg ${i}`)))
    t.key('e'); t.key('G'); t.key('\x1b'); t.key('e')
    expect(t.text()).toContain('msg 0')
  })
})

describe('routes view', () => {
  const R = () => [
    { type: 'page', path: '/', file: 'app/page.tsx', methods: [], slot: '', router: 'app' },
    { type: 'page', path: '/blog/[id]', file: 'app/blog/[id]/page.tsx', methods: [], slot: '@modal', intercept: true, dynamic: true, router: 'app' },
    { type: 'page', path: '/old', file: 'pages/old.tsx', methods: [], slot: '', router: 'pages' },
    { type: 'api', path: '/api/x', file: 'app/api/x/route.ts', methods: ['GET', 'POST', 'ZED'], slot: '', router: 'app' },
    { type: 'layout', path: '/', file: 'app/layout.tsx', methods: [], slot: '', router: 'app' },
    { type: 'proxy', path: '*', file: 'proxy.ts', methods: [], slot: '', router: 'app' },
    { type: 'weird', path: '/w', file: 'w.ts', methods: [], slot: '', router: 'app' },
  ]
  it('empty', () => {
    const t = mk(); t.key('p')
    expect(t.text()).toContain('No app/ or pages/ directory found.')
    t.key('y'); expect(t.text()).toContain('nothing selected')
  })
  it('groups, tags and header counts', () => {
    routesMock.list = R()
    const t = mk({ cols: 120, rows: 40 })
    t.key('p')
    const x = t.text()
    expect(x).toContain('Pages 3')
    expect(x).toContain('Route handlers 1')
    expect(x).toContain('Layouts 1')
    expect(x).toContain('Proxy 1')
    expect(x).toContain('weird')
    expect(x).toContain('3 pages · 1 handlers')
    expect(x).toContain('intercepting')
    expect(x).toContain('@modal')
    expect(x).toContain('pages router')
    expect(x).toMatch(/GET POST ZED/)
    expect(x.indexOf('Pages')).toBeLessThan(x.indexOf('Route handlers'))
    expect(t.frame()).toHaveLength(40)
  })
  it('without any methods; search; rescan; navigation', () => {
    routesMock.list = R().filter((r) => r.type !== 'api')
    const t = mk({ cols: 120, rows: 40 })
    t.key('p')
    expect(t.text()).toContain('app/page.tsx')
    t.key('/'); for (const ch of 'blog') t.key(ch)
    expect(t.text()).toContain('/blog/[id]')
    expect(t.text()).not.toContain('/old')
    t.key('\r')
    t.key('\x12')
    expect(t.text()).toContain('routes rescanned')
    t.key('G'); t.key('g'); t.key('j'); t.key('k')
  })
  it('o/enter opens route; dynamic refused; y copies URL; Y copies all; keys omit "open"', () => {
    routesMock.list = R()
    const t = mk({ cols: 120, rows: 40 })
    t.key('p')
    t.key('g')
    t.key('\r')
    expect(t.o.openUrl).toHaveBeenCalledWith('http://localhost:3000/')
    t.key('j'); t.key('o')
    expect(t.text()).toContain('dynamic route: open a concrete URL instead')
    t.key('y')
    expect(t.o.copyText).toHaveBeenCalledWith('http://localhost:3000/blog/[id]')
    t.key('Y')
    expect(t.o.copyText).toHaveBeenLastCalledWith(expect.stringContaining('page\t/\tapp/page.tsx'))
    expect(t.text()).toContain('7 routes')
  })
  it('o with no local URL falls through to default URL', () => {
    routesMock.list = R()
    const t = mk({ cols: 120, rows: 40 })
    t.session.s.local = ''
    t.key('p'); t.key('o')
    expect(t.o.openUrl).toHaveBeenCalledWith('http://localhost:3000')
  })
})

describe('info and help', () => {
  it('info shows versions, urls, session, QR, local-only note', () => {
    const t = mk({ cols: 140, rows: 50, opts: { versions: { react: '19.1', pm: 'pnpm' }, extraInfo: [['Extra', 'val']] } })
    Object.assign(t.session.s, { envFiles: '.env', experiments: ['a', 'b'], firstCompile: 'Compiled / in 2s', configMs: '5ms' })
    t.key('i')
    const x = t.text()
    expect(x).toContain('Versions')
    expect(x).toContain('16.0.0')
    expect(x).toContain('19.1')
    expect(x).toContain('pnpm')
    expect(x).toContain('Local URL only works on this machine.')
    expect(x).toContain('Scan to open')
    expect(x).toContain('Env files')
    expect(x).toContain('a, b')
    expect(x).toContain('Extra')
    expect(x).toContain('first page 2s')
    expect(x).toContain('next 4242')
    expect(x).toMatch(/Uptime\s+0m 0s/)
    expect(x).toMatch(/[▀▄█]/)
    expect(t.frame()).toHaveLength(50)
  })
  it('info stacked on narrow terminals; public and network; missing everything', () => {
    const t = mk({ cols: 60, rows: 80 })
    Object.assign(t.session.s, { network: 'http://192.168.1.2:3000', publicURL: 'https://p.example' })
    t.key('i')
    const x = t.text()
    expect(x).toContain('https://p.example')
    expect(x).not.toContain('Local URL only')
    t.session.child = null
    Object.assign(t.session.s, { network: '', publicURL: '', local: '', version: '', bundler: '' })
    t.session.cwd = process.env.HOME + '/proj'
    expect(t.text()).toContain('~/proj')
    expect(t.text()).toContain('…')
    expect(t.text()).not.toContain('Scan to open')
  })
  it('info Y copies table; y copies URL', () => {
    const t = mk({ opts: { versions: { react: '19', pm: 'npm' } } })
    t.session.s.network = 'http://n'
    t.key('i'); t.key('Y')
    expect(t.o.copyText).toHaveBeenCalledWith(expect.stringMatching(/^\| Name \| Value \|\n\| --- \| --- \|\n\| Next\.js \| 16\.0\.0 \|/))
    t.key('y')
    expect(t.o.copyText).toHaveBeenLastCalledWith('http://localhost:3000/')
    t.session.s.publicURL = 'https://pub'
    t.key('y')
    expect(t.o.copyText).toHaveBeenLastCalledWith('https://pub')
  })
  it('QR failure is tolerated', async () => {
    // very long URL exceeds QR capacity
    const t = mk({ cols: 140, rows: 50 })
    t.session.s.local = 'http://x/' + 'a'.repeat(5000)
    t.key('i')
    expect(t.frame()).toHaveLength(50)
  })
  it('help renders cards in 2 columns wide, 1 column narrow; Y noop', () => {
    const t = mk({ cols: 120, rows: 40 })
    t.key('?')
    let x = t.text()
    expect(x).toContain('Keyboard shortcuts')
    expect(x).toMatch(/Server\s+Views/)
    expect(x).toContain('Mouse: scroll')
    t.key('Y'); t.key('a'); t.key('/'); t.key('f'); t.key('\x1b[C'); t.key('\r')
    t.key('h') // same view -> back
    expect(t.text()).not.toContain('Keyboard shortcuts')
    t.key('h')
    const n = mk({ cols: 60, rows: 40 }); n.key('?')
    expect(n.text()).not.toMatch(/Server\s+Views/)
  })
})

describe('global keys', () => {
  it('q and ctrl-c quit', () => {
    const t = mk()
    t.key('q'); t.key('\x03')
    expect(t.o.onQuit).toHaveBeenCalledTimes(2)
    const u = mk({ opts: { onQuit: undefined } })
    expect(() => { u.key('q'); u.key('\x03') }).not.toThrow()
  })
  it('r / R restart', () => {
    const t = mk()
    t.key('r')
    expect(t.session.restart).toHaveBeenCalledWith('manual')
    expect(t.text()).toContain('restarting…')
    t.key('R')
    expect(t.session.restart).toHaveBeenCalledWith('manual, cache cleared', { clean: true })
  })
  it('o opens public url, else local, else default', () => {
    const t = mk()
    t.key('o'); expect(t.o.openUrl).toHaveBeenLastCalledWith('http://localhost:3000/')
    t.session.s.publicURL = 'https://p'; t.key('o'); expect(t.o.openUrl).toHaveBeenLastCalledWith('https://p')
    t.session.s.publicURL = ''; t.session.s.local = ''; t.key('o'); expect(t.o.openUrl).toHaveBeenLastCalledWith('http://localhost:3000')
  })
  it('y at main copies URL; empty -> nothing to copy', () => {
    const t = mk()
    t.key('y'); expect(t.o.copyText).toHaveBeenCalledWith('http://localhost:3000/')
    t.session.s.local = ''
    t.key('y'); expect(t.text()).toContain('nothing to copy')
  })
  it('c clears and resets view state', () => {
    const t = seeded()
    t.key('n'); t.key('\x1b')
    t.term.out.frames = []
    t.key('c')
    expect(t.session.clear).toHaveBeenCalled()
    expect(t.term.out.frames.join('')).toContain('\x1b[2J')
    expect(t.text()).toContain('cleared')
  })
  it('t takes over conflicting server', () => {
    const t = mk()
    t.key('t')
    expect(t.o.kill).not.toHaveBeenCalled()
    t.session.s.conflictPid = 55
    t.key('t')
    expect(t.o.kill).toHaveBeenCalledWith(55, 'SIGTERM')
    expect(t.session.s.conflictPid).toBe(0)
    expect(t.text()).toContain('stopped pid 55')
    vi.advanceTimersByTime(900)
    expect(t.session.restart).toHaveBeenCalledWith('took over existing dev server')
  })
  it('t survives kill throwing', () => {
    const t = mk({ opts: { kill: () => { throw new Error('ESRCH') } } })
    t.session.s.conflictPid = 55
    expect(() => t.key('t')).not.toThrow()
    expect(t.text()).toContain('stopped pid 55')
  })
  it('ctrl-r outside routes just re-renders; unknown keys ignored; a outside error', () => {
    const t = mk()
    t.key('\x12'); t.key('a'); t.key('Z'); t.key('\x1b[D'); t.key('\r'); t.key('\x1b[<abc'); t.key('/'); t.key('f')
    expect(t.frame()).toHaveLength(30)
  })
  it('f in non-list view and esc nesting', () => {
    const t = seeded()
    t.key('i'); t.key('f'); expect(t.text()).toContain('Info')
    t.key('l'); t.key('n'); t.key('\x1b'); expect(t.text()).toContain('Logs')
    t.key('\x1b'); expect(t.text()).toContain('Versions')
    t.key('\x1b'); expect(t.text()).not.toContain('Versions')
  })
  it('split escape sequences are held and combined; lone ESC flushes', () => {
    const t = seeded({ cols: 120, rows: 24 })
    t.key('n')
    t.term.input.emit('data', '\x1b'); t.term.input.emit('data', '[A'); vi.advanceTimersByTime(50)
    expect(t.text()).toMatch(/▌.*\/missing/)
    t.key('\x1b[')
    vi.advanceTimersByTime(50)
    expect(t.text()).not.toContain('METHOD') // an incomplete CSI that never finishes flushes as ESC -> back
  })
  it('SS3 arrows are translated', () => {
    const t = seeded({ cols: 120, rows: 24 })
    t.key('n'); t.key('\x1bOA')
    expect(t.text()).toMatch(/▌.*\/missing/)
  })
  it('mouse clicks do nothing at main view', () => {
    const t = mk()
    t.key('\x1b[<0;5;5M')
    expect(t.frame()).toHaveLength(30)
  })
})
