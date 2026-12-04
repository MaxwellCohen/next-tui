import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkProject, cleanupProjects, capture, setTTY } from './helpers.js'

const sessions = []
vi.mock('../../../src/dev/session.js', async () => {
  const { EventEmitter } = await import('node:events')
  class DevSession extends EventEmitter {
    constructor(opts) {
      super()
      this.opts = opts
      this.s = { status: 'starting', local: null, network: null }
      this.entries = []
      this.quitting = false
      this.start = vi.fn()
      this.stop = vi.fn(async () => {})
      this.kill = vi.fn()
      this.restart = vi.fn()
      this.note = vi.fn()
      globalThis.__sessions.push(this)
    }
    publicURL() { return this.s.publicURL || this.s.tunnel || null }
  }
  return { DevSession }
})
const tuiHandle = { restore: vi.fn(), flash: vi.fn() }
vi.mock('../../../src/dev/tui.js', () => ({
  runTui: vi.fn(),
  ICON: new Proxy({}, { get: () => (t) => `[${t}]` }),
  hhmmss: () => '12:00:00',
}))
const rl = { on: vi.fn() }
vi.mock('node:readline', () => ({ createInterface: vi.fn(() => rl) }))
vi.mock('node:child_process', async (orig) => ({ ...(await orig()), spawn: vi.fn() }))
vi.mock('../../../src/utils.js', async (orig) => ({
  ...(await orig()),
  readLock: vi.fn(), removeLock: vi.fn(), stopProcess: vi.fn(), openUrl: vi.fn(),
  copyText: vi.fn(), hasBin: vi.fn(), confirm: vi.fn(),
}))
import { spawn } from 'node:child_process'
import { runTui } from '../../../src/dev/tui.js'
import { readLock, removeLock, stopProcess, openUrl, copyText, hasBin, confirm } from '../../../src/utils.js'
import { run, meta } from '../../../src/commands/dev.js'

globalThis.__sessions = sessions
const realOn = process.on.bind(process)
let out, handlers, exit, cleanups

beforeEach(() => {
  vi.clearAllMocks()
  sessions.length = 0
  cleanups = []
  out = capture()
  handlers = {}
  const mine = ['SIGINT', 'SIGTERM', 'SIGHUP', 'uncaughtException', 'unhandledRejection', 'exit']
  vi.spyOn(process, 'on').mockImplementation((e, f) => { if (mine.includes(e)) handlers[e] = f; else realOn(e, f); return process })
  exit = vi.spyOn(process, 'exit').mockImplementation(() => {})
  readLock.mockReturnValue(null)
  hasBin.mockReturnValue(true)
  runTui.mockReturnValue(tuiHandle)
  rl.on.mockReset()
  vi.stubEnv('CI', '')
  vi.stubEnv('NEXT_TUI', '')
  vi.stubEnv('NODE_OPTIONS', '')
})
afterEach(() => { cleanups.forEach((f) => f()); vi.unstubAllEnvs(); cleanupProjects(); process.exitCode = undefined })

const tty = (on, cols = 120, rows = 40) => {
  cleanups.push(setTTY(process.stdout, on, { columns: cols, rows }), setTTY(process.stdin, on))
}
const go = (flags = {}, rest = [], files = { 'package.json': {} }) => {
  const cwd = mkProject(files)
  const before = sessions.length
  return run({ cwd, flags, positionals: [], rest }).then(() => ({ cwd, ses: sessions.length > before ? sessions.at(-1) : undefined }))
}
const ready = (ses, local = 'http://localhost:3000', extra = {}) => {
  Object.assign(ses.s, { status: 'ready', local, ...extra })
  ses.emit('change')
}

describe('dev: meta', () => {
  it('has the documented flags', () => {
    expect(meta.name).toBe('dev')
    expect(Object.keys(meta.args)).toEqual(expect.arrayContaining(['port', 'host', 'tunnel', 'https.cert', 'inspect', 'dotenv']))
  })
})

describe('dev: existing server', () => {
  it('ignores an unverified lock with a warning', async () => {
    readLock.mockReturnValue({ pid: 123, verified: false })
    const { ses } = await go()
    expect(out.text()).toMatch(/pid 123, which doesn't look like next-tui/)
    expect(ses).toBeDefined()
    expect(stopProcess).not.toHaveBeenCalled()
  })

  it('ignores a verified lock held by this process', async () => {
    readLock.mockReturnValue({ pid: process.pid, verified: true })
    const { ses } = await go()
    expect(ses).toBeDefined()
  })

  it('non-interactive: reports the running server and exits early (--open opens it)', async () => {
    readLock.mockReturnValue({ pid: 123, verified: true, url: 'http://localhost:3000' })
    let r = await go()
    expect(out.text()).toMatch(/Dev server already running at http:\/\/localhost:3000/)
    expect(r.ses).toBeUndefined()
    expect(openUrl).not.toHaveBeenCalled()
    await go({ open: true })
    expect(openUrl).toHaveBeenCalledWith('http://localhost:3000')
  })

  it('--no-takeover never stops it', async () => {
    readLock.mockReturnValue({ pid: 123, verified: true, url: 'u' })
    tty(true)
    const r = await go({ takeover: false })
    expect(confirm).not.toHaveBeenCalled()
    expect(r.ses).toBeUndefined()
  })

  it('interactive: confirm default is !open; declining keeps the server', async () => {
    readLock.mockReturnValue({ pid: 123, verified: true, url: 'http://localhost:3000' })
    tty(true)
    confirm.mockResolvedValue(false)
    let r = await go({ open: true })
    expect(confirm).toHaveBeenCalledWith('Stop it and start a new one here?', false)
    expect(r.ses).toBeUndefined()
    expect(out.text()).toMatch(/A dev server for this project is already running/)
    confirm.mockResolvedValue(true)
    stopProcess.mockResolvedValue(true)
    r = await go()
    expect(confirm).toHaveBeenLastCalledWith('Stop it and start a new one here?', true)
    expect(stopProcess).toHaveBeenCalledWith(123)
    expect(r.ses).toBeDefined()
  })

  it('--takeover stops the previous server; failure sets exit code 1', async () => {
    readLock.mockReturnValue({ pid: 123, verified: true, url: 'u' })
    stopProcess.mockResolvedValue(true)
    let r = await go({ takeover: true })
    expect(out.text()).toMatch(/Stopped previous dev server \(pid 123\)/)
    expect(r.ses).toBeDefined()
    stopProcess.mockResolvedValue(false)
    r = await go({ takeover: true })
    expect(out.text()).toMatch(/Could not stop the running dev server/)
    expect(process.exitCode).toBe(1)
    expect(sessions).toHaveLength(1)
  })
})

describe('dev: next args and env', () => {
  it('no flags', async () => {
    const { cwd, ses } = await go()
    expect(ses.opts).toEqual({ cwd, nextArgs: [], env: {}, strictPort: undefined })
  })

  it('port/host/https/inspect/rest', async () => {
    const { ses } = await go({
      port: 4000, host: 'h', 'https.cert': 'c.pem', 'https.key': 'k.pem', 'https.ca': 'ca.pem', inspect: '9230', strictPort: true,
    }, ['--turbo'])
    expect(ses.opts.nextArgs).toEqual(['-p', '4000', '-H', 'h', '--experimental-https', '--experimental-https-cert', 'c.pem',
      '--experimental-https-key', 'k.pem', '--experimental-https-ca', 'ca.pem', '--inspect=9230', '--turbo'])
    expect(ses.opts.strictPort).toBe(true)
  })

  it('--public binds 0.0.0.0 (host wins), --https, bare --inspect', async () => {
    let r = await go({ public: true, https: true, inspect: true })
    expect(r.ses.opts.nextArgs).toEqual(['-H', '0.0.0.0', '--experimental-https', '--inspect'])
    expect(r.ses.s.networkPublic).toBe(true)
    r = await go({ public: true, host: 'x' })
    expect(r.ses.opts.nextArgs).toEqual(['-H', 'x'])
  })

  it('--publicURL is stored on the session state', async () => {
    const { ses } = await go({ publicURL: 'https://pub.example' })
    expect(ses.s.publicURL).toBe('https://pub.example')
  })

  it('--dotenv loads the file into env', async () => {
    const { ses } = await go({ dotenv: '.env.dev' }, [], { 'package.json': {}, '.env.dev': 'DEV_NT_TEST=hello' })
    expect(ses.opts.env.DEV_NT_TEST).toBe('hello')
  })

  it('--profile sets NODE_OPTIONS with the quoted profile dir, appending to existing', async () => {
    vi.stubEnv('NODE_OPTIONS', '--max-old-space-size=512')
    const { cwd, ses } = await go({ profile: true })
    expect(ses.opts.env.NODE_OPTIONS).toBe(`--max-old-space-size=512 --cpu-prof --cpu-prof-dir=${JSON.stringify(`${cwd}/next-dev-profiles`)}`)
  })

  it('--profile without existing NODE_OPTIONS has no leading space', async () => {
    vi.stubEnv('NODE_OPTIONS', '')
    const { ses } = await go({ profile: true })
    expect(ses.opts.env.NODE_OPTIONS.startsWith('--cpu-prof')).toBe(true)
  })
})

describe('dev: mode selection', () => {
  it('uses the TUI on a big TTY and passes info rows', async () => {
    tty(true)
    const { cwd, ses } = await go({ profile: true, inspect: true, https: true })
    expect(runTui).toHaveBeenCalledTimes(1)
    const [s, opts] = runTui.mock.calls[0]
    expect(s).toBe(ses)
    expect(opts.extraInfo).toEqual([
      ['CPU profile', `${cwd}/next-dev-profiles`], ['Inspector', '127.0.0.1:9229'], ['HTTPS', 'self-signed (Next/mkcert)'],
    ])
    expect(opts.versions).toEqual({ react: null, pm: 'npm' })
    expect(ses.start).toHaveBeenCalled()
    expect(ses.opts.env.FORCE_COLOR).toBeUndefined()
  })

  it('extra info variants: custom cert, inspector address', async () => {
    tty(true)
    await go({ inspect: '0.0.0.0:9000', 'https.cert': 'c' })
    expect(runTui.mock.calls[0][1].extraInfo).toEqual([['Inspector', '0.0.0.0:9000'], ['HTTPS', 'custom certificate']])
  })

  it('TUI quit callback is the quit handler', async () => {
    tty(true)
    const { ses } = await go()
    await runTui.mock.calls[0][1].onQuit()
    expect(ses.stop).toHaveBeenCalled()
    expect(exit).toHaveBeenCalledWith(0)
  })

  it.each([
    ['not a TTY', () => {}, {}, {}],
    ['--no-tui', () => tty(true), { tui: false }, {}],
    ['NEXT_TUI=plain', () => tty(true), {}, { NEXT_TUI: 'plain' }],
    ['CI', () => tty(true), {}, { CI: 'true' }],
    ['inspector in NODE_OPTIONS', () => tty(true), {}, { NODE_OPTIONS: '--inspect' }],
    ['small terminal', () => tty(true, 30, 5), {}, {}],
    ['terminal size unknown', () => tty(true, null, null), {}, {}],
  ])('plain mode: %s', async (_n, setup, flags, env) => {
    setup()
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v)
    const { ses } = await go(flags)
    expect(runTui).not.toHaveBeenCalled()
    expect(ses.start).toHaveBeenCalled()
  })

  it('plain on a TTY forces color; plain off-TTY does not', async () => {
    tty(true)
    let r = await go({ tui: false })
    expect(r.ses.opts.env.FORCE_COLOR).toBe('1')
    cleanups.pop()(); cleanups.pop()()
    r = await go()
    expect(r.ses.opts.env.FORCE_COLOR).toBeUndefined()
  })

  it('NEXT_TUI=1 forces the TUI even in CI / small terminals', async () => {
    tty(true, 10, 3)
    vi.stubEnv('NEXT_TUI', '1')
    vi.stubEnv('CI', 'true')
    await go()
    expect(runTui).toHaveBeenCalled()
  })

  it('execArgv --inspect disables the TUI', async () => {
    tty(true)
    const orig = process.execArgv
    process.execArgv = ['--inspect-brk']
    cleanups.push(() => { process.execArgv = orig })
    await go()
    expect(runTui).not.toHaveBeenCalled()
  })
})

describe('dev: ready actions', () => {
  it('opens the url once, honoring --open.url (relative resolved against local)', async () => {
    const { ses } = await go({ open: true, 'open.url': '/docs' })
    ready(ses)
    ses.emit('change')
    expect(openUrl).toHaveBeenCalledTimes(1)
    expect(openUrl).toHaveBeenCalledWith('http://localhost:3000/docs')
  })

  it('--open without open.url opens local; absolute open.url wins', async () => {
    let { ses } = await go({ open: true })
    ready(ses)
    expect(openUrl).toHaveBeenLastCalledWith('http://localhost:3000')
    ses = (await go({ open: true, 'open.url': 'https://x.dev/a' })).ses
    ready(ses)
    expect(openUrl).toHaveBeenLastCalledWith('https://x.dev/a')
  })

  it('does nothing until ready and local known', async () => {
    const { ses } = await go({ open: true })
    ses.emit('change')
    Object.assign(ses.s, { status: 'starting', local: 'http://localhost:3000' })
    ses.emit('change')
    Object.assign(ses.s, { status: 'ready', local: null })
    ses.emit('change')
    expect(openUrl).not.toHaveBeenCalled()
  })

  it('--clipboard copies the public url or local url and notes success only', async () => {
    copyText.mockReturnValue(true)
    let { ses } = await go({ clipboard: true })
    ready(ses)
    expect(copyText).toHaveBeenCalledWith('http://localhost:3000')
    expect(ses.note).toHaveBeenCalledWith('notice', 'copied http://localhost:3000 to the clipboard')
    ses = (await go({ clipboard: true, publicURL: 'https://pub' })).ses
    ready(ses)
    expect(copyText).toHaveBeenLastCalledWith('https://pub')
    copyText.mockReturnValue(false)
    ses = (await go({ clipboard: true })).ses
    ready(ses)
    expect(ses.note).not.toHaveBeenCalled()
  })

  it('QR defaults on when a public url exists, off otherwise; --qr / --no-qr override', async () => {
    let { ses } = await go()
    ready(ses)
    expect(ses.note).not.toHaveBeenCalled()
    ses = (await go({ publicURL: 'https://pub' })).ses
    ready(ses)
    expect(ses.note).toHaveBeenCalledWith('notice', 'scan to open https://pub', expect.any(Array))
    expect(ses.note.mock.calls[0][2].length).toBeGreaterThan(1)
    ses = (await go({ publicURL: 'https://pub', qr: false })).ses
    ready(ses)
    expect(ses.note).not.toHaveBeenCalled()
    ses = (await go({ qr: true })).ses
    ready(ses, 'http://localhost:3000', { network: 'http://192.168.1.2:3000' })
    expect(ses.note).toHaveBeenCalledWith('notice', 'scan to open http://192.168.1.2:3000', expect.any(Array))
    ses = (await go({ qr: true })).ses
    ready(ses)
    expect(ses.note).toHaveBeenCalledWith('notice', 'scan to open http://localhost:3000', expect.any(Array))
  })
})

describe('dev: tunnel', () => {
  const fakeProc = () => Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: vi.fn() })

  it('notes an error when cloudflared is missing, and only once', async () => {
    hasBin.mockReturnValue(false)
    const { ses } = await go({ tunnel: true })
    ready(ses)
    ses.emit('change')
    expect(ses.note).toHaveBeenCalledTimes(1)
    expect(ses.note.mock.calls[0][0]).toBe('error')
    expect(ses.note.mock.calls[0][1]).toMatch(/needs cloudflared/)
    expect(spawn).not.toHaveBeenCalled()
  })

  it('spawns cloudflared (0.0.0.0 -> localhost), announces the tunnel url once', async () => {
    const p = fakeProc()
    spawn.mockReturnValue(p)
    const { ses } = await go({ tunnel: true })
    ready(ses, 'http://0.0.0.0:3000')
    expect(spawn).toHaveBeenCalledWith('cloudflared', ['tunnel', '--no-autoupdate', '--url', 'http://localhost:3000'], { stdio: ['ignore', 'pipe', 'pipe'] })
    expect(ses.note).toHaveBeenCalledWith('notice', 'starting Cloudflare quick tunnel → http://localhost:3000')
    p.stdout.emit('data', 'noise')
    p.stderr.emit('data', Buffer.from('| https://abc-def.trycloudflare.com |'))
    p.stdout.emit('data', 'https://abc-def.trycloudflare.com')
    expect(ses.s.tunnel).toBe('https://abc-def.trycloudflare.com')
    const notes = ses.note.mock.calls.filter((c) => /tunnel ready|scan to open/.test(c[1]))
    expect(notes).toHaveLength(2)
    expect(notes[0][2].join('\n')).toMatch(/allowedDevOrigins/)
  })

  it('https targets disable TLS verification; exit warns unless quitting', async () => {
    const p = fakeProc()
    spawn.mockReturnValue(p)
    const { ses } = await go({ tunnel: true })
    ready(ses, 'https://localhost:3000')
    expect(spawn.mock.calls[0][1]).toContain('--no-tls-verify')
    p.emit('exit', 1)
    expect(ses.note).toHaveBeenCalledWith('warn', 'tunnel exited (1)')
    ses.note.mockClear()
    ses.quitting = true
    p.emit('exit', 0)
    expect(ses.note).not.toHaveBeenCalled()
  })

  it('starts the tunnel on the first change with a local url, even before ready', async () => {
    spawn.mockReturnValue(fakeProc())
    const { ses } = await go({ tunnel: true })
    ses.s.local = 'http://localhost:3000'
    ses.emit('change')
    expect(spawn).toHaveBeenCalledTimes(1)
  })
})

describe('dev: shutdown', () => {
  it('registers process handlers', async () => {
    await go()
    expect(Object.keys(handlers).sort()).toEqual(['SIGHUP', 'SIGINT', 'SIGTERM', 'exit', 'uncaughtException', 'unhandledRejection'])
  })

  it('SIGINT stops gracefully (TUI: flash, restore, tail of logs, profile note)', async () => {
    tty(true)
    const { ses } = await go({ profile: true })
    ses.entries = [
      { time: 1, kind: 'info', text: 'a', count: 1 },
      { time: 2, kind: 'error', text: 'b', count: 3 },
    ]
    await handlers.SIGINT()
    expect(tuiHandle.flash).toHaveBeenCalledWith('stopping…')
    expect(ses.stop).toHaveBeenCalled()
    expect(tuiHandle.restore).toHaveBeenCalled()
    expect(out.text()).toMatch(/next-tui · last logs/)
    expect(out.text()).toContain('12:00:00  [a]')
    expect(out.text()).toContain('12:00:00  [b] ×3')
    expect(out.text()).toMatch(/CPU profiles written to/)
    expect(exit).toHaveBeenCalledWith(0)
  })

  it('TUI with no log entries prints no tail', async () => {
    tty(true)
    await go()
    await handlers.SIGTERM()
    expect(out.text()).not.toMatch(/last logs/)
  })

  it('plain mode quit does not touch the TUI or print logs', async () => {
    const { ses } = await go()
    ses.entries = [{ time: 1, kind: 'info', text: 'a', count: 1 }]
    await handlers.SIGINT()
    expect(out.text()).not.toMatch(/last logs/)
    expect(exit).toHaveBeenCalledWith(0)
  })

  it('stops the tunnel process on quit', async () => {
    const p = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: vi.fn() })
    spawn.mockReturnValue(p)
    const { ses } = await go({ tunnel: true })
    ready(ses)
    await handlers.SIGINT()
    expect(p.kill).toHaveBeenCalledWith()
  })

  it('a second quit hard-exits with 130 (kills everything, removes lock)', async () => {
    tty(true)
    const p = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: vi.fn() })
    spawn.mockReturnValue(p)
    const { cwd, ses } = await go({ tunnel: true })
    ready(ses)
    await handlers.SIGINT()
    exit.mockClear()
    await handlers.SIGINT()
    expect(tuiHandle.restore).toHaveBeenCalled()
    expect(ses.kill).toHaveBeenCalledWith('SIGKILL')
    expect(p.kill).toHaveBeenCalledWith('SIGKILL')
    expect(removeLock).toHaveBeenCalledWith(cwd)
    expect(exit).toHaveBeenCalledWith(130)
  })

  it('SIGHUP hard-exits 129; errors hard-exit 1 and print the error; hardExit runs once', async () => {
    const { ses } = await go()
    handlers.SIGHUP()
    expect(exit).toHaveBeenCalledWith(129)
    exit.mockClear()
    handlers.uncaughtException(new Error('x'))
    expect(exit).not.toHaveBeenCalled() // already hard-exiting
    expect(ses.kill).toHaveBeenCalledTimes(1)
  })

  it('uncaughtException / unhandledRejection print the error', async () => {
    await go()
    handlers.uncaughtException(new Error('boom'))
    expect(out.text()).toMatch(/boom/)
    expect(exit).toHaveBeenCalledWith(1)
  })

  it('unhandledRejection hard-exits 1', async () => {
    await go()
    handlers.unhandledRejection('why')
    expect(exit).toHaveBeenCalledWith(1)
    expect(out.text()).toMatch(/why/)
  })

  it('hardExit survives throwing restore/kill', async () => {
    tty(true)
    const p = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: vi.fn(() => { throw new Error('k') }) })
    spawn.mockReturnValue(p)
    const { ses } = await go({ tunnel: true })
    ready(ses)
    tuiHandle.restore.mockImplementationOnce(() => { throw new Error('r') })
    ses.kill.mockImplementation(() => { throw new Error('s') })
    handlers.SIGHUP()
    expect(exit).toHaveBeenCalledWith(129)
  })

  it('exit handler kills the session and tunnel and drops the lock, ignoring errors', async () => {
    const p = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: vi.fn() })
    spawn.mockReturnValue(p)
    const { cwd, ses } = await go({ tunnel: true })
    ready(ses)
    handlers.exit()
    expect(ses.kill).toHaveBeenCalledWith('SIGKILL')
    expect(p.kill).toHaveBeenCalledWith('SIGKILL')
    expect(removeLock).toHaveBeenCalledWith(cwd)
    ses.kill.mockImplementation(() => { throw new Error('x') })
    p.kill.mockImplementation(() => { throw new Error('y') })
    expect(() => handlers.exit()).not.toThrow()
  })
})

describe('dev: plain mode runtime', () => {
  it('writes session lines (ANSI stripped when not a TTY), clears on restart only with --clear', async () => {
    const { ses } = await go()
    ses.emit('line', '\x1b[31mred\x1b[0m')
    expect(out.lines).toContain('red\n')
    out.lines.length = 0
    ses.emit('restart')
    expect(out.lines).toHaveLength(0)
    const r = await go({ clear: true })
    r.ses.emit('restart')
    expect(out.raw).toContain('\x1b[2J\x1b[H')
  })

  it('keeps ANSI when stdout is a TTY', async () => {
    cleanups.push(setTTY(process.stdout, true, { columns: 5, rows: 2 }))
    const { ses } = await go()
    ses.emit('line', '\x1b[31mred\x1b[0m')
    expect(out.raw).toContain('\x1b[31mred\x1b[0m\n')
  })

  it('prints notes with their extra lines', async () => {
    const { ses } = await go()
    ses.emit('note', { text: 'hello', extra: [] })
    ses.emit('note', { text: 'qr', extra: ['l1', 'l2'] })
    expect(out.text()).toMatch(/◆ hello/)
    expect(out.text()).toMatch(/◆ qr\nl1\nl2/)
  })

  it('does not read stdin when it is not a TTY; exit event is a no-op', async () => {
    const { ses } = await go()
    ses.emit('exit')
    expect(rl.on).not.toHaveBeenCalled()
  })

  describe('shortcuts (stdin TTY)', () => {
    let ses, line
    beforeEach(async () => {
      cleanups.push(setTTY(process.stdin, true))
      ses = (await go({ tui: false })).ses
      line = rl.on.mock.calls.find((c) => c[0] === 'line')[1]
      ses.s.local = 'http://localhost:3000'
    })

    it('prints help on first change only', () => {
      ses.emit('change')
      expect(out.text()).toMatch(/shortcuts: .*restart.*quit/)
      out.lines.length = 0
      ses.emit('change')
      expect(out.text()).not.toMatch(/shortcuts/)
    })

    it('r restarts', () => { line(' r '); expect(ses.restart).toHaveBeenCalledWith('manual') })
    it('o opens the public or local url', () => {
      line('o'); expect(openUrl).toHaveBeenLastCalledWith('http://localhost:3000')
      ses.s.publicURL = 'https://pub'; line('o'); expect(openUrl).toHaveBeenLastCalledWith('https://pub')
    })
    it('u lists urls', () => {
      line('u'); expect(out.text()).toMatch(/Local:\s+http:\/\/localhost:3000\n\s+Network: -\n\s+Public:\s+-/)
      ses.s.network = 'http://10.0.0.2:3000'; ses.s.publicURL = 'https://pub'
      out.lines.length = 0; line('u')
      expect(out.text()).toMatch(/Network: http:\/\/10\.0\.0\.2:3000\n\s+Public:\s+https:\/\/pub/)
    })
    it('qr prints a code for public, network, else local url', () => {
      line('qr'); expect(out.text()).toMatch(/[▀▄█]/)
      ses.s.network = 'http://10.0.0.2:3000'; line('qr')
      ses.s.publicURL = 'https://pub'; line('qr')
    })
    it('copy reports clipboard result', () => {
      copyText.mockReturnValue(true); line('copy'); expect(out.text()).toMatch(/copied/)
      expect(copyText).toHaveBeenCalledWith('http://localhost:3000')
      copyText.mockReturnValue(false); line('copy'); expect(out.text()).toMatch(/clipboard unavailable/)
    })
    it('c clears the screen', () => { line('c'); expect(out.raw).toContain('\x1b[2J\x1b[H') })
    it('h and ? print help; unknown input is ignored', () => {
      line('h'); line('?'); expect(out.lines.filter((l) => /shortcuts/.test(l))).toHaveLength(2)
      out.lines.length = 0; line('nonsense'); expect(out.lines).toHaveLength(0)
    })
    it('q quits', async () => {
      line('q')
      await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0))
    })
  })
})
