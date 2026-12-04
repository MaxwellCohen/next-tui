import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkProject, cleanupProjects, nextFiles, nextJs, capture } from './helpers.js'

vi.mock('node:child_process', async (orig) => ({ ...(await orig()), spawn: vi.fn() }))
vi.mock('../../../src/utils.js', async (orig) => ({
  ...(await orig()), readLock: vi.fn(), removeLock: vi.fn(), stopProcess: vi.fn(),
}))
import { spawn } from 'node:child_process'
import { readLock, removeLock, stopProcess } from '../../../src/utils.js'
import { run, meta } from '../../../src/commands/start.js'

let out, child
const exits = (...args) => setImmediate(() => child.emit('exit', ...args))
beforeEach(() => {
  vi.clearAllMocks()
  out = capture()
  readLock.mockReturnValue(null)
  child = Object.assign(new EventEmitter(), { kill: vi.fn() })
  spawn.mockImplementation(() => { exits(0, null); return child })
})
afterEach(() => { cleanupProjects(); process.exitCode = undefined })

const proj = (extra = {}) => mkProject({ 'package.json': {}, '.next/BUILD_ID': 'abc', ...nextFiles(), ...extra })
const go = (cwd, flags = {}, rest = []) => run({ cwd, flags, rest })

describe('start', () => {
  it('has meta', () => expect(meta.name).toBe('start'))

  it('fails without a production build', async () => {
    const d = mkProject({ 'package.json': {} })
    await go(d)
    expect(process.exitCode).toBe(1)
    expect(out.text()).toMatch(/No production build found/)
    expect(spawn).not.toHaveBeenCalled()
  })

  it('spawns next start with defaults and cleans up signal handlers', async () => {
    const d = proj()
    const before = process.listenerCount('SIGINT')
    await go(d, {}, ['--keepAliveTimeout', '5'])
    expect(spawn).toHaveBeenCalledWith(process.execPath, [nextJs(d), 'start', '--keepAliveTimeout', '5'], { cwd: d, env: process.env, stdio: 'inherit', shell: false })
    expect(process.exitCode).toBe(0)
    expect(process.listenerCount('SIGINT')).toBe(before)
  })

  it('forwards signals to the child while running', async () => {
    const d = proj()
    spawn.mockImplementation(() => { setImmediate(() => { process.emit('SIGTERM', 'SIGTERM'); child.emit('exit', null, 'SIGTERM') }); return child })
    await go(d)
    expect(child.kill).toHaveBeenCalledWith('SIGTERM')
    expect(process.exitCode).toBe(0)
  })

  it('exit code semantics: code, SIGINT/SIGTERM -> 0, other signal -> 1', async () => {
    const d = proj()
    spawn.mockImplementation(() => { exits(3, null); return child })
    await go(d); expect(process.exitCode).toBe(3)
    spawn.mockImplementation(() => { exits(null, 'SIGINT'); return child })
    await go(d); expect(process.exitCode).toBe(0)
    spawn.mockImplementation(() => { exits(null, 'SIGKILL'); return child })
    await go(d); expect(process.exitCode).toBe(1)
  })

  it('child error -> 127', async () => {
    const d = proj()
    spawn.mockImplementation(() => { setImmediate(() => child.emit('error', new Error('boom'))); return child })
    await go(d)
    expect(process.exitCode).toBe(127)
    expect(out.text()).toMatch(/boom/)
  })

  it('passes --port, --host forms', async () => {
    const d = proj()
    await go(d, { port: '4000', host: 'example.com' })
    expect(spawn.mock.calls[0][1]).toEqual([nextJs(d), 'start', '--port', '4000', '--hostname', 'example.com'])
    await go(d, { host: true })
    expect(spawn.mock.calls[1][1]).toEqual([nextJs(d), 'start', '--hostname', '0.0.0.0'])
  })

  it('--dotenv PORT is used for the port check but not passed as --port', async () => {
    const d = proj({ '.env.p': 'PORT=4100' })
    readLock.mockReturnValue({ port: 4100, pid: 5, verified: true })
    await go(d, { dotenv: '.env.p' })
    expect(process.exitCode).toBe(1)
    expect(out.text()).toMatch(/Port 4100 is used by a running server/)
  })

  it('refuses when lock holder is unverified', async () => {
    readLock.mockReturnValue({ port: 3000, pid: 5, verified: false })
    await go(proj(), { takeover: true })
    expect(out.text()).toMatch(/doesn't look like next-tui/)
    expect(process.exitCode).toBe(1)
    expect(stopProcess).not.toHaveBeenCalled()
  })

  it('refuses without --takeover when port is in use', async () => {
    readLock.mockReturnValue({ port: 3000, pid: 5, verified: true })
    await go(proj())
    expect(out.text()).toMatch(/--takeover/)
    expect(spawn).not.toHaveBeenCalled()
  })

  it('--takeover stops the holder, removes its lock and starts', async () => {
    const d = proj()
    readLock.mockReturnValue({ port: 3000, pid: 5, verified: true })
    stopProcess.mockResolvedValue(true)
    await go(d, { takeover: true })
    expect(stopProcess).toHaveBeenCalledWith(5)
    expect(removeLock).toHaveBeenCalledWith(d, 5)
    expect(spawn).toHaveBeenCalled()
  })

  it('--takeover fails if the process will not exit', async () => {
    readLock.mockReturnValue({ port: 3000, pid: 5, verified: true })
    stopProcess.mockResolvedValue(false)
    await go(proj(), { takeover: true })
    expect(out.text()).toMatch(/did not exit/)
    expect(process.exitCode).toBe(1)
    expect(spawn).not.toHaveBeenCalled()
  })

  it('--takeover with nothing on the port just informs (also with a lock on another port)', async () => {
    readLock.mockReturnValue({ port: 9999, pid: 5, verified: true })
    await go(proj(), { takeover: true })
    expect(out.text()).toMatch(/Nothing to take over on port 3000/)
    expect(spawn).toHaveBeenCalled()
  })
})
