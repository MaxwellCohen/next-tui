import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdtempSync, realpathSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'

const h = vi.hoisted(() => ({ spawn: vi.fn(), execFileSync: vi.fn(), question: vi.fn(), close: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn: h.spawn, execFileSync: h.execFileSync }))
vi.mock('node:readline/promises', () => ({ createInterface: () => ({ question: h.question, close: h.close }) }))

const u = await import('../../src/utils.js')

const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
const setPlatform = (p) => Object.defineProperty(process, 'platform', { value: p, configurable: true })
const ttyDesc = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
const outTtyDesc = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')

let dir
beforeEach(() => {
  dir = mkdtempSync(join(realpathSync(tmpdir()), 'utils-'))
  h.spawn.mockReset()
  h.execFileSync.mockReset()
  h.question.mockReset()
  h.close.mockReset()
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  Object.defineProperty(process, 'platform', realPlatform)
  for (const [o, d] of [[process.stdin, ttyDesc], [process.stdout, outTtyDesc]]) {
    if (d) Object.defineProperty(o, 'isTTY', d); else delete o.isTTY
  }
  vi.useRealTimers()
})
const write = (rel, src = '') => { const f = join(dir, rel); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, src); return f }

describe('colors and strip', () => {
  it('strip removes CSI and OSC sequences', () => {
    expect(u.strip('\x1b[31mred\x1b[0m')).toBe('red')
    expect(u.strip('\x1b]52;c;abc\x07x')).toBe('x')
    expect(u.strip('\x1b]8;;http://a\x1b\\link')).toBe('link')
    expect(u.strip(42)).toBe('42')
  })
  it('c.* is identity when stdout is not a TTY', () => {
    expect(u.c.red('x')).toBe('x')
    expect(u.c.bold(5)).toBe('5')
  })
  it('c.* emits ANSI when stdout is a TTY and NO_COLOR is unset', async () => {
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true })
    const saved = process.env.NO_COLOR; delete process.env.NO_COLOR
    vi.resetModules()
    const m = await import('../../src/utils.js')
    if (saved !== undefined) process.env.NO_COLOR = saved
    expect(m.c.red('x')).toBe('\x1b[31mx\x1b[0m')
    expect(m.strip(m.c.cyan('hi'))).toBe('hi')
  })
  it('NO_COLOR disables color even on a TTY', async () => {
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true })
    const saved = process.env.NO_COLOR; process.env.NO_COLOR = '1'
    vi.resetModules()
    const m = await import('../../src/utils.js')
    if (saved === undefined) delete process.env.NO_COLOR; else process.env.NO_COLOR = saved
    expect(m.c.red('x')).toBe('x')
  })
})

describe('log', () => {
  it('routes to the right console methods', () => {
    const l = vi.spyOn(console, 'log').mockImplementation(() => {})
    const w = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const e = vi.spyOn(console, 'error').mockImplementation(() => {})
    u.log.info('a', 1); u.log.success('b'); u.log.step('c'); u.log.warn('d'); u.log.error('e')
    expect(l.mock.calls).toEqual([['ℹ', 'a', 1], ['✔', 'b'], ['◆', 'c']])
    expect(w.mock.calls).toEqual([['⚠', 'd']])
    expect(e.mock.calls).toEqual([['✖', 'e']])
  })
  it('box draws a bordered box sized to the widest line', () => {
    const l = vi.spyOn(console, 'log').mockImplementation(() => {})
    u.log.box('Title', ['short', 'a longer line'])
    const lines = l.mock.calls.map((x) => x[0])
    expect(lines).toHaveLength(5)
    expect(new Set(lines.map((s) => s.length)).size).toBe(1)
    expect(lines[0]).toBe('╭' + '─'.repeat('a longer line'.length + 2) + '╮')
    expect(lines[4][0]).toBe('╰')
    expect(lines[1]).toBe('│ Title' + ' '.repeat(9) + '│')
  })
})

describe('fmtMs', () => {
  it.each([[0, '0ms'], [12.4, '12ms'], [999.4, '999ms'], [1000, '1.00s'], [1234, '1.23s']])('%s -> %s', (n, s) => expect(u.fmtMs(n)).toBe(s))
})

describe('readPkg / pkgVersion / buildDir', () => {
  it('readPkg parses package.json or returns null', () => {
    expect(u.readPkg(dir)).toBeNull()
    write('package.json', '{bad')
    expect(u.readPkg(dir)).toBeNull()
    write('package.json', '{"name":"x"}')
    expect(u.readPkg(dir)).toEqual({ name: 'x' })
  })
  it('pkgVersion reads installed versions or null', () => {
    write('package.json', '{}')
    write('node_modules/foo/package.json', '{"name":"foo","version":"1.2.3"}')
    expect(u.pkgVersion(dir, 'foo')).toBe('1.2.3')
    expect(u.pkgVersion(dir, 'definitely-not-installed-xyz')).toBeNull()
  })
  it('buildDir is .next', () => expect(u.buildDir('/a')).toBe(join('/a', '.next')))
})

describe('nextBin', () => {
  it('prefers the JS entry run with this node', () => {
    write('package.json', '{}')
    write('node_modules/next/package.json', '{"name":"next","version":"1.0.0"}')
    const js = write('node_modules/next/dist/bin/next', '')
    expect(u.nextBin(dir)).toEqual([process.execPath, [js]])
  })
  it('falls back to node_modules/.bin/next when dist entry is missing', () => {
    write('package.json', '{}')
    write('node_modules/next/package.json', '{"name":"next"}')
    const bin = write('node_modules/.bin/next', '')
    expect(u.nextBin(dir)).toEqual([bin, []])
  })
  it('uses next.cmd on win32', () => {
    write('package.json', '{}')
    const bin = write('node_modules/.bin/next.cmd', '')
    setPlatform('win32')
    expect(u.nextBin(dir)).toEqual([bin, []])
  })
  it('falls back to npx when next is not installed', () => {
    write('package.json', '{}')
    expect(u.nextBin(dir)).toEqual(['npx', ['--yes', 'next']])
  })
})

describe('detectPM', () => {
  it.each(['npm', 'pnpm', 'yarn', 'bun'])('trusts packageManager field %s', (pm) => {
    write('package.json', JSON.stringify({ packageManager: `${pm}@9.0.0` }))
    expect(u.detectPM(dir)).toBe(pm)
  })
  it('ignores unknown / non-string packageManager and falls to lockfiles', () => {
    write('package.json', JSON.stringify({ packageManager: 'evil; rm -rf@1' }))
    write('yarn.lock')
    expect(u.detectPM(dir)).toBe('yarn')
    write('package.json', JSON.stringify({ packageManager: 5 }))
    expect(u.detectPM(dir)).toBe('yarn')
  })
  it.each([['pnpm-lock.yaml', 'pnpm'], ['bun.lock', 'bun'], ['bun.lockb', 'bun'], ['yarn.lock', 'yarn'], ['package-lock.json', 'npm']])('%s -> %s', (f, pm) => {
    write('package.json', '{}')
    write(f)
    expect(u.detectPM(dir)).toBe(pm)
  })
  it('walks up to parent directories (monorepo)', () => {
    write('pnpm-lock.yaml')
    const sub = join(dir, 'apps', 'web'); mkdirSync(sub, { recursive: true })
    expect(u.detectPM(sub)).toBe('pnpm')
  })
  it('lockfile priority: pnpm > bun > yarn > npm', () => {
    write('package-lock.json'); write('yarn.lock'); write('bun.lock')
    expect(u.detectPM(dir)).toBe('bun')
    write('pnpm-lock.yaml')
    expect(u.detectPM(dir)).toBe('pnpm')
  })
  it('defaults to npm at filesystem root', () => {
    expect(u.detectPM('/')).toBe('npm')
  })
})

describe('installArgs', () => {
  it('npm uses install / --save-dev', () => {
    expect(u.installArgs('npm', ['a', 'b'])).toEqual(['install', 'a', 'b'])
    expect(u.installArgs('npm', ['a'], { dev: true })).toEqual(['install', '--save-dev', 'a'])
  })
  it('others use add / -D', () => {
    for (const pm of ['pnpm', 'yarn', 'bun']) {
      expect(u.installArgs(pm, ['a'])).toEqual(['add', 'a'])
      expect(u.installArgs(pm, ['a'], { dev: true })).toEqual(['add', '-D', 'a'])
    }
  })
  it('handles empty package list', () => expect(u.installArgs('npm', [])).toEqual(['install']))
})

describe('run', () => {
  const mkChild = () => { const p = new EventEmitter(); h.spawn.mockReturnValue(p); return p }
  it('spawns with inherited stdio and no shell on posix, merging opts', async () => {
    const p = mkChild()
    const r = u.run('echo', ['hi'], { cwd: '/x' })
    p.emit('exit', 0, null)
    expect(await r).toBe(0)
    expect(h.spawn).toHaveBeenCalledWith('echo', ['hi'], { stdio: 'inherit', shell: false, cwd: '/x' })
  })
  it('resolves the exit code', async () => {
    const p = mkChild(); const r = u.run('x', []); p.emit('exit', 7, null)
    expect(await r).toBe(7)
  })
  it('resolves 1 for signal exits, 0 for neither', async () => {
    let p = mkChild(); let r = u.run('x', []); p.emit('exit', null, 'SIGKILL')
    expect(await r).toBe(1)
    p = mkChild(); r = u.run('x', []); p.emit('exit', null, null)
    expect(await r).toBe(0)
  })
  it('logs and resolves 127 on spawn error', async () => {
    const e = vi.spyOn(console, 'error').mockImplementation(() => {})
    const p = mkChild(); const r = u.run('nope', [])
    p.emit('error', new Error('ENOENT nope'))
    expect(await r).toBe(127)
    expect(e.mock.calls[0].join(' ')).toContain('ENOENT nope')
  })
  it('uses a shell on win32 only for bare commands', () => {
    setPlatform('win32')
    mkChild(); u.run('npx', [])
    expect(h.spawn.mock.calls[0][2].shell).toBe(true)
    mkChild(); u.run(process.execPath, [])
    expect(h.spawn.mock.calls[1][2].shell).toBe(false)
  })
})

describe('process helpers', () => {
  it('isAlive: true when kill(0) succeeds, true on EPERM, false otherwise', () => {
    const k = vi.spyOn(process, 'kill')
    k.mockImplementation(() => true)
    expect(u.isAlive(5)).toBe(true)
    expect(k).toHaveBeenCalledWith(5, 0)
    k.mockImplementation(() => { throw Object.assign(new Error(), { code: 'EPERM' }) })
    expect(u.isAlive(5)).toBe(true)
    k.mockImplementation(() => { throw Object.assign(new Error(), { code: 'ESRCH' }) })
    expect(u.isAlive(5)).toBe(false)
  })

  describe('isNextTui', () => {
    it('darwin/linux fallback: uses ps', () => {
      setPlatform('darwin')
      h.execFileSync.mockReturnValue('node /usr/bin/next-tui dev')
      expect(u.isNextTui(9)).toBe(true)
      expect(h.execFileSync.mock.calls[0].slice(0, 2)).toEqual(['ps', ['-o', 'command=', '-p', '9']])
      h.execFileSync.mockReturnValue('vim file')
      expect(u.isNextTui(9)).toBe(false)
    })
    it('linux reads /proc/<pid>/cmdline first', () => {
      setPlatform('linux')
      expect(u.isNextTui(process.pid)).toBe(false) // vitest cmdline has no next-tui... unless in path
      // pid with no /proc (macOS host) falls through to ps
      h.execFileSync.mockReturnValue('next-tui')
      expect(u.isNextTui(99999999)).toBe(true)
    })
    it('win32 uses wmic', () => {
      setPlatform('win32')
      h.execFileSync.mockReturnValue('CommandLine\nnode next-tui.js')
      expect(u.isNextTui(3)).toBe(true)
      expect(h.execFileSync.mock.calls[0][0]).toBe('wmic')
      h.execFileSync.mockReturnValue('other')
      expect(u.isNextTui(3)).toBe(false)
    })
    it('trusts the lock when ps is missing (ENOENT) or on win32 failure', () => {
      setPlatform('darwin')
      h.execFileSync.mockImplementation(() => { throw Object.assign(new Error(), { code: 'ENOENT' }) })
      expect(u.isNextTui(1)).toBe(true)
      setPlatform('win32')
      expect(u.isNextTui(1)).toBe(true)
    })
    it('does not trust the lock when ps fails for another reason', () => {
      setPlatform('darwin')
      h.execFileSync.mockImplementation(() => { throw Object.assign(new Error(), { status: 1 }) })
      expect(u.isNextTui(1)).toBe(false)
    })
  })

  describe('stopProcess', () => {
    it('resolves true right away if SIGTERM kills it', async () => {
      let alive = true
      const k = vi.spyOn(process, 'kill').mockImplementation((pid, sig) => {
        if (sig === 0) { if (!alive) throw Object.assign(new Error(), { code: 'ESRCH' }); return true }
        alive = false; return true
      })
      expect(await u.stopProcess(77)).toBe(true)
      expect(k).toHaveBeenCalledWith(77, 'SIGTERM')
      expect(k).not.toHaveBeenCalledWith(77, 'SIGKILL')
    })
    it('escalates to SIGKILL after the timeout', async () => {
      vi.useFakeTimers()
      let alive = true
      const k = vi.spyOn(process, 'kill').mockImplementation((pid, sig) => {
        if (sig === 0) { if (!alive) throw Object.assign(new Error(), { code: 'ESRCH' }); return true }
        if (sig === 'SIGKILL') alive = false
        return true
      })
      const p = u.stopProcess(77, { timeout: 300 })
      await vi.advanceTimersByTimeAsync(3000)
      expect(await p).toBe(true)
      expect(k).toHaveBeenCalledWith(77, 'SIGKILL')
    })
    it('resolves false if the process never dies', async () => {
      vi.useFakeTimers()
      vi.spyOn(process, 'kill').mockImplementation(() => true)
      const p = u.stopProcess(77, { timeout: 200 })
      await vi.advanceTimersByTimeAsync(5000)
      expect(await p).toBe(false)
    })
    it('survives kill throwing', async () => {
      vi.spyOn(process, 'kill').mockImplementation((pid, sig) => { throw Object.assign(new Error(), { code: 'ESRCH' }) })
      expect(await u.stopProcess(77)).toBe(true)
    })
  })
})

describe('lock file', () => {
  it('lockPath is .next/next-tui.lock', () => expect(u.lockPath('/p')).toBe(join('/p', '.next', 'next-tui.lock')))

  it('writeLock creates .next and writes JSON; readLock returns it as verified', () => {
    u.writeLock(dir, { pid: 4321, url: 'http://x' })
    expect(JSON.parse(readFileSync(u.lockPath(dir), 'utf8'))).toEqual({ pid: 4321, url: 'http://x' })
    vi.spyOn(process, 'kill').mockImplementation(() => true)
    setPlatform('darwin')
    h.execFileSync.mockReturnValue('node next-tui')
    expect(u.readLock(dir)).toEqual({ pid: 4321, url: 'http://x', verified: true })
  })
  it('readLock marks live but unrecognised pids as unverified and keeps the lock', () => {
    u.writeLock(dir, { pid: 4321 })
    vi.spyOn(process, 'kill').mockImplementation(() => true)
    setPlatform('darwin')
    h.execFileSync.mockReturnValue('some other thing')
    expect(u.readLock(dir).verified).toBe(false)
    expect(existsSync(u.lockPath(dir))).toBe(true)
  })
  it('readLock deletes stale locks (dead pid)', () => {
    u.writeLock(dir, { pid: 4321 })
    vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error(), { code: 'ESRCH' }) })
    expect(u.readLock(dir)).toBeNull()
    expect(existsSync(u.lockPath(dir))).toBe(false)
  })
  it('readLock returns null for missing / corrupt / invalid-pid / own-pid locks', () => {
    expect(u.readLock(dir)).toBeNull()
    write('.next/next-tui.lock', 'garbage')
    expect(u.readLock(dir)).toBeNull()
    for (const pid of ['12', 0, -4, 1.5, null, undefined, process.pid]) {
      write('.next/next-tui.lock', JSON.stringify({ pid }))
      expect(u.readLock(dir)).toBeNull()
    }
    write('.next/next-tui.lock', 'null')
    expect(u.readLock(dir)).toBeNull()
  })
  it('readLock tolerates failing to delete a stale lock', () => {
    u.writeLock(dir, { pid: 4321 })
    vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error(), { code: 'ESRCH' }) })
    rmSync(u.lockPath(dir))
    write('.next/next-tui.lock', JSON.stringify({ pid: 4321 }))
    expect(u.readLock(dir)).toBeNull()
  })
  it('writeLock swallows errors (unwritable base)', () => {
    const f = write('afile', 'x')
    expect(() => u.writeLock(f, { pid: 1 })).not.toThrow()
  })
  it('removeLock removes only our own lock', () => {
    u.writeLock(dir, { pid: process.pid })
    u.removeLock(dir, 1)
    expect(existsSync(u.lockPath(dir))).toBe(true)
    u.removeLock(dir)
    expect(existsSync(u.lockPath(dir))).toBe(false)
  })
  it('removeLock with explicit pid and missing lock does not throw', () => {
    u.writeLock(dir, { pid: 55 })
    u.removeLock(dir, 55)
    expect(existsSync(u.lockPath(dir))).toBe(false)
    expect(() => u.removeLock(dir)).not.toThrow()
  })
})

describe('system helpers', () => {
  it.each([['darwin', 'open', ['http://u']], ['win32', 'cmd', ['/c', 'start', '', 'http://u']], ['linux', 'xdg-open', ['http://u']]])('openUrl on %s', (plat, bin, args) => {
    setPlatform(plat)
    const unref = vi.fn()
    h.spawn.mockReturnValue({ unref })
    expect(u.openUrl('http://u')).toBe(true)
    expect(h.spawn).toHaveBeenCalledWith(bin, args, { stdio: 'ignore', detached: true })
    expect(unref).toHaveBeenCalled()
  })
  it('openUrl returns false if spawn throws', () => {
    h.spawn.mockImplementation(() => { throw new Error('x') })
    expect(u.openUrl('http://u')).toBe(false)
  })

  describe('copyText', () => {
    it('darwin uses pbcopy', () => {
      setPlatform('darwin')
      expect(u.copyText('hello')).toBe(true)
      expect(h.execFileSync).toHaveBeenCalledWith('pbcopy', [], { input: 'hello', stdio: ['pipe', 'ignore', 'ignore'] })
    })
    it('win32 uses clip', () => {
      setPlatform('win32')
      expect(u.copyText('x')).toBe(true)
      expect(h.execFileSync.mock.calls[0][0]).toBe('clip')
    })
    it('linux tries wl-copy, xclip, xsel in order', () => {
      setPlatform('linux')
      h.execFileSync.mockImplementation((bin) => { if (bin !== 'xsel') throw new Error('missing') })
      expect(u.copyText('x')).toBe(true)
      expect(h.execFileSync.mock.calls.map((c) => c[0])).toEqual(['wl-copy', 'xclip', 'xsel'])
      expect(h.execFileSync.mock.calls[1][1]).toEqual(['-selection', 'clipboard'])
      expect(h.execFileSync.mock.calls[2][1]).toEqual(['-ib'])
    })
    it('falls back to OSC 52 on a TTY', () => {
      setPlatform('darwin')
      h.execFileSync.mockImplementation(() => { throw new Error('x') })
      Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true })
      const w = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
      expect(u.copyText('héllo')).toBe(true)
      expect(w).toHaveBeenCalledWith(`\x1b]52;c;${Buffer.from('héllo').toString('base64')}\x07`)
    })
    it('returns false with no tool and no TTY', () => {
      setPlatform('darwin')
      h.execFileSync.mockImplementation(() => { throw new Error('x') })
      Object.defineProperty(process.stdout, 'isTTY', { value: false, configurable: true })
      expect(u.copyText('x')).toBe(false)
    })
  })

  it('hasBin uses which / where and reports success', () => {
    setPlatform('darwin')
    expect(u.hasBin('git')).toBe(true)
    expect(h.execFileSync).toHaveBeenCalledWith('which', ['git'], { stdio: 'ignore' })
    setPlatform('win32')
    u.hasBin('git')
    expect(h.execFileSync.mock.calls[1][0]).toBe('where')
    h.execFileSync.mockImplementation(() => { throw new Error('x') })
    expect(u.hasBin('nope')).toBe(false)
  })
})

describe('levenshtein / suggest', () => {
  it.each([['', '', 0], ['a', '', 1], ['', 'abc', 3], ['kitten', 'sitting', 3], ['same', 'same', 0], ['dev', 'dve', 2], ['abc', 'abd', 1]])('lev(%j,%j)=%i', (a, b, n) => {
    expect(u.levenshtein(a, b)).toBe(n)
  })
  it('suggest returns closest candidate within threshold', () => {
    expect(u.suggest('biuld', ['build', 'dev', 'start'])).toBe('build')
    expect(u.suggest('dve', ['build', 'dev'])).toBe('dev')
  })
  it('suggest returns null when too far or no candidates', () => {
    expect(u.suggest('zzzzzz', ['build', 'dev'])).toBeNull()
    expect(u.suggest('x', [])).toBeNull()
  })
  it('threshold scales with input length', () => {
    // length 9 -> allows distance 3
    expect(u.suggest('typecheck', ['typeabcck'.replace('abc', 'xyz')])).toBe('typexyzck')
    expect(u.suggest('abc', ['xyz'])).toBeNull()
  })
  it('picks the first of equally close candidates', () => {
    expect(u.suggest('ab', ['ac', 'ad'])).toBe('ac')
  })
})

describe('confirm', () => {
  it('returns default without a TTY', async () => {
    Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true })
    expect(await u.confirm('q?')).toBe(true)
    expect(await u.confirm('q?', false)).toBe(false)
    expect(h.question).not.toHaveBeenCalled()
  })
  it.each([['y', true, false], ['YES', true, false], [' n ', false, true], ['no', false, true], ['', true, true], ['', false, false], ['maybe', false, true]])('answer %j (def %s)', async (ans, expected, def) => {
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true })
    h.question.mockResolvedValue(ans)
    expect(await u.confirm('Proceed?', def)).toBe(expected)
    expect(h.close).toHaveBeenCalled()
    expect(h.question.mock.calls[0][0]).toContain('Proceed?')
    expect(h.question.mock.calls[0][0]).toContain(def ? '(Y/n)' : '(y/N)')
  })
})

describe('versionGte', () => {
  it('false for falsy', () => { expect(u.versionGte(null, 1)).toBe(false); expect(u.versionGte('', 1)).toBe(false) })
  it('compares major and minor', () => {
    expect(u.versionGte('16.0.0', 15)).toBe(true)
    expect(u.versionGte('14.9.9', 15)).toBe(false)
    expect(u.versionGte('15.2.0', 15, 2)).toBe(true)
    expect(u.versionGte('15.1.9', 15, 2)).toBe(false)
    expect(u.versionGte('15.0.0', 15)).toBe(true)
  })
  it('handles prerelease suffixes', () => {
    expect(u.versionGte('15.2.0-canary.3', 15, 2)).toBe(true)
  })
  it('missing minor is NaN -> false at same major with minor requirement', () => {
    expect(u.versionGte('15', 15, 1)).toBe(false)
    expect(u.versionGte('15', 15)).toBe(false) // NaN >= 0 is false (arguably a bug)
  })
})

describe('localBin', () => {
  it('finds a bin in cwd or an ancestor', () => {
    const bin = write('node_modules/.bin/tsc')
    expect(u.localBin(dir, 'tsc')).toBe(bin)
    const sub = join(dir, 'a', 'b'); mkdirSync(sub, { recursive: true })
    expect(u.localBin(sub, 'tsc')).toBe(bin)
  })
  it('returns null when absent', () => {
    expect(u.localBin(dir, 'definitely-no-such-bin-xyz')).toBeNull()
  })
  it('uses .cmd on win32', () => {
    const bin = write('node_modules/.bin/tsc.cmd')
    setPlatform('win32')
    expect(u.localBin(dir, 'tsc')).toBe(bin)
  })
})

describe('dotenvEnv', () => {
  it('returns process.env when no file', () => {
    expect(u.dotenvEnv(dir, undefined)).toBe(process.env)
    expect(u.dotenvEnv(dir, '')).toBe(process.env)
  })
  it('throws for bare --dotenv', () => {
    expect(() => u.dotenvEnv(dir, true)).toThrow('--dotenv requires a file path')
  })
  it('parses assignments, exports, quotes, comments, CRLF', () => {
    write('.env', [
      '# comment', '', 'A=1', 'export B = two  # trailing', 'C="line\\nbreak"', "D='lit\\n'", 'E=`back tick`',
      'F=', 'G.H-I=dotted', 'J=has#hash', 'not a var', 'K="quoted" # c', '  M = spaced',
    ].join('\r\n'))
    const env = u.dotenvEnv(dir, '.env')
    expect(env.A).toBe('1')
    expect(env.B).toBe('two')
    expect(env.C).toBe('line\nbreak')
    expect(env.D).toBe('lit\\n')
    expect(env.E).toBe('back tick')
    expect(env.F).toBe('')
    expect(env['G.H-I']).toBe('dotted')
    expect(env.J).toBe('has#hash')
    expect(env.K).toBe('quoted')
    expect(env.M).toBe('spaced')
    expect('not a var' in env).toBe(false)
  })
  it('process.env wins over file values', () => {
    write('.env', 'PATH=/overridden\nZZ_ONLY_IN_FILE=1')
    const env = u.dotenvEnv(dir, '.env')
    expect(env.PATH).toBe(process.env.PATH)
    expect(env.ZZ_ONLY_IN_FILE).toBe('1')
  })
  it('resolves relative files against cwd and absolute files as-is', () => {
    const f = write('sub/x.env', 'Q=1')
    expect(u.dotenvEnv(dir, 'sub/x.env').Q).toBe('1')
    expect(u.dotenvEnv('/nonexistent', f).Q).toBe('1')
  })
  it('throws when the file is missing', () => {
    expect(() => u.dotenvEnv(dir, 'nope.env')).toThrow()
  })
})
