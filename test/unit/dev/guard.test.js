import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { EventEmitter } from 'node:events'

const h = vi.hoisted(() => ({ spawn: vi.fn(), execFileSync: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn: h.spawn, execFileSync: h.execFileSync }))

const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
const realArgv = process.argv
const realEnv = { ...process.env }
const setPlatform = (p) => Object.defineProperty(process, 'platform', { value: p, configurable: true })

let child, exit, kill, procHandlers, stdinHandlers, stdoutWrite

async function load({ argv = ['node', 'guard.js', 'next', 'dev', '-p', '3000'], platform } = {}) {
  vi.resetModules()
  process.argv = argv
  if (platform) setPlatform(platform)
  await import('../../../src/dev/guard.js')
}

beforeEach(() => {
  child = Object.assign(new EventEmitter(), { pid: 4242, kill: vi.fn() })
  h.spawn.mockReset().mockReturnValue(child)
  h.execFileSync.mockReset().mockReturnValue('')
  exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
  kill = vi.spyOn(process, 'kill').mockImplementation(() => true)
  procHandlers = {}
  stdinHandlers = {}
  vi.spyOn(process, 'on').mockImplementation((ev, fn) => { procHandlers[ev] = fn; return process })
  vi.spyOn(process.stdin, 'on').mockImplementation((ev, fn) => { stdinHandlers[ev] = fn; return process.stdin })
  vi.spyOn(process.stdin, 'resume').mockImplementation(() => process.stdin)
  stdoutWrite = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  delete process.env.NEXT_TUI_CHILD_NODE_OPTIONS
})
afterEach(() => {
  vi.useRealTimers()
  process.argv = realArgv
  Object.defineProperty(process, 'platform', realPlatform)
  for (const k of Object.keys(process.env)) if (!(k in realEnv)) delete process.env[k]
  Object.assign(process.env, realEnv)
})

describe('guard spawn', () => {
  it('spawns the command with stdout/stderr on fd 1 and stdin ignored', async () => {
    await load()
    expect(h.spawn).toHaveBeenCalledTimes(1)
    const [cmd, args, opts] = h.spawn.mock.calls[0]
    expect(cmd).toBe('next')
    expect(args).toEqual(['dev', '-p', '3000'])
    expect(opts.stdio).toEqual(['ignore', 1, 1])
  })
  it('swaps NEXT_TUI_CHILD_NODE_OPTIONS into NODE_OPTIONS for the child', async () => {
    process.env.NODE_OPTIONS = '--guard-only'
    process.env.NEXT_TUI_CHILD_NODE_OPTIONS = '--cpu-prof'
    await load()
    const env = h.spawn.mock.calls[0][2].env
    expect(env.NODE_OPTIONS).toBe('--cpu-prof')
    expect('NEXT_TUI_CHILD_NODE_OPTIONS' in env).toBe(false)
  })
  it('leaves NODE_OPTIONS alone when no override is set', async () => {
    process.env.NODE_OPTIONS = '--keep'
    await load()
    expect(h.spawn.mock.calls[0][2].env.NODE_OPTIONS).toBe('--keep')
  })
  it('ignores SIGTERM, SIGINT and SIGHUP', async () => {
    await load()
    for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
      expect(typeof procHandlers[s]).toBe('function')
      expect(procHandlers[s]()).toBeUndefined()
    }
    expect(exit).not.toHaveBeenCalled()
  })
  it('reports spawn errors with exit 127', async () => {
    await load()
    child.emit('error', new Error('ENOENT'))
    expect(stdoutWrite).toHaveBeenCalledWith(expect.stringContaining('failed to start next: ENOENT'))
    expect(exit).toHaveBeenCalledWith(127)
  })
})

describe('guard child exit', () => {
  it('mirrors the exit code', async () => {
    await load()
    child.emit('exit', 3, null)
    expect(exit).toHaveBeenCalledWith(3)
  })
  it('mirrors exit code 0 (not treated as missing)', async () => {
    await load()
    child.emit('exit', 0, null)
    expect(exit).toHaveBeenCalledWith(0)
  })
  it.each([['SIGHUP', 129], ['SIGINT', 130], ['SIGKILL', 137], ['SIGTERM', 143], ['SIGUSR1', 128]])('signal %s -> %i', async (sig, code) => {
    await load()
    child.emit('exit', null, sig)
    expect(exit).toHaveBeenCalledWith(code)
  })
  it('exits 1 when neither code nor signal', async () => {
    await load()
    child.emit('exit', null, null)
    expect(exit).toHaveBeenCalledWith(1)
  })
  it('SIGKILLs other members of our process group, but not itself or other groups', async () => {
    const me = process.pid
    h.execFileSync.mockReturnValue(`  ${me} ${me}\n  111 ${me}\n  222 999\n 333 ${me}\n`)
    kill.mockImplementation((pid) => { if (pid === 333) throw new Error('ESRCH'); return true })
    await load()
    child.emit('exit', 0, null)
    const [bin, args] = h.execFileSync.mock.calls[0]
    expect(bin).toBe('ps')
    expect(args).toEqual(['-A', '-o', 'pid=,pgid='])
    expect(kill).toHaveBeenCalledWith(111, 'SIGKILL')
    expect(kill).toHaveBeenCalledWith(333, 'SIGKILL')
    expect(kill).not.toHaveBeenCalledWith(222, expect.anything())
    expect(kill).not.toHaveBeenCalledWith(me, 'SIGKILL')
    expect(exit).toHaveBeenCalledWith(0)
  })
  it('still exits when ps fails', async () => {
    h.execFileSync.mockImplementation(() => { throw new Error('no ps') })
    await load()
    child.emit('exit', 5, null)
    expect(exit).toHaveBeenCalledWith(5)
  })
  it('does not run ps on win32', async () => {
    await load({ platform: 'win32' })
    child.emit('exit', 2, null)
    expect(h.execFileSync).not.toHaveBeenCalled()
    expect(exit).toHaveBeenCalledWith(2)
  })
})

describe('guard parent gone', () => {
  it('registers stdin end/close/error handlers and resumes stdin', async () => {
    await load()
    expect(Object.keys(stdinHandlers).sort()).toEqual(['close', 'end', 'error'])
    expect(process.stdin.resume).toHaveBeenCalled()
  })
  it('sends SIGTERM to the group then SIGKILL + exit(1) after 3s, only once', async () => {
    vi.useFakeTimers()
    await load()
    stdinHandlers.end()
    stdinHandlers.close()
    stdinHandlers.error()
    expect(kill.mock.calls).toEqual([[-process.pid, 'SIGTERM']])
    vi.advanceTimersByTime(2999)
    expect(exit).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(kill).toHaveBeenLastCalledWith(-process.pid, 'SIGKILL')
    expect(exit).toHaveBeenCalledWith(1)
  })
  it('falls back to killing the child when group kill fails', async () => {
    vi.useFakeTimers()
    kill.mockImplementation(() => { throw new Error('EPERM') })
    await load()
    stdinHandlers.close()
    expect(child.kill).toHaveBeenCalledWith('SIGTERM')
  })
  it('swallows errors from child.kill fallback', async () => {
    vi.useFakeTimers()
    kill.mockImplementation(() => { throw new Error('EPERM') })
    await load()
    child.kill.mockImplementation(() => { throw new Error('gone') })
    expect(() => stdinHandlers.end()).not.toThrow()
    expect(() => vi.advanceTimersByTime(3000)).not.toThrow()
    expect(exit).toHaveBeenCalledWith(1)
  })
  it('uses taskkill on win32', async () => {
    vi.useFakeTimers()
    await load({ platform: 'win32' })
    stdinHandlers.end()
    expect(h.execFileSync).toHaveBeenCalledWith('taskkill', ['/pid', '4242', '/T', '/F'], { stdio: 'ignore' })
    expect(kill).not.toHaveBeenCalled()
  })
  it('ignores taskkill failures on win32', async () => {
    vi.useFakeTimers()
    h.execFileSync.mockImplementation(() => { throw new Error('nope') })
    await load({ platform: 'win32' })
    expect(() => stdinHandlers.end()).not.toThrow()
  })
})
