import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkProject, cleanupProjects, nextFiles, nextJs, capture } from './helpers.js'

vi.mock('../../../src/utils.js', async (orig) => ({ ...(await orig()), run: vi.fn() }))
import { run as exec } from '../../../src/utils.js'
import { run, meta } from '../../../src/commands/build.js'

let dir, out
beforeEach(() => { vi.clearAllMocks();
  dir = mkProject({ 'package.json': {}, ...nextFiles() })
  out = capture()
  exec.mockResolvedValue(0)
})
afterEach(() => { cleanupProjects(); process.exitCode = undefined })

describe('build', () => {
  it('has meta', () => expect(meta.name).toBe('build'))

  it('runs next build with defaults', async () => {
    await run({ cwd: dir, flags: {}, positionals: [], rest: [] })
    expect(exec).toHaveBeenCalledWith(process.execPath, [nextJs(dir), 'build'], { cwd: dir, env: process.env })
    expect(out.text()).toMatch(/Build completed in/)
    expect(process.exitCode).toBe(0)
  })

  it('passes --profile, --debug and rest', async () => {
    await run({ cwd: dir, flags: { profile: true, debug: true }, positionals: [], rest: ['--x'] })
    expect(exec.mock.calls[0][1]).toEqual([nextJs(dir), 'build', '--profile', '--debug', '--x'])
  })

  it('logLevel verbose implies --debug', async () => {
    await run({ cwd: dir, flags: { logLevel: 'verbose' }, positionals: [], rest: [] })
    expect(exec.mock.calls[0][1]).toEqual([nextJs(dir), 'build', '--debug'])
  })

  it('logLevel silent mutes stdout and success message', async () => {
    await run({ cwd: dir, flags: { logLevel: 'silent' }, positionals: [], rest: [] })
    expect(exec.mock.calls[0][2].stdio).toEqual(['inherit', 'ignore', 'inherit'])
    expect(out.text()).not.toMatch(/Build completed/)
  })

  it('loads --dotenv into env', async () => {
    const d = mkProject({ 'package.json': {}, ...nextFiles(), '.env.ci': 'FOO_NT_TEST=bar\n' })
    await run({ cwd: d, flags: { dotenv: '.env.ci' }, positionals: [], rest: [] })
    expect(exec.mock.calls[0][2].env.FOO_NT_TEST).toBe('bar')
  })

  it('warns for --prerender', async () => {
    await run({ cwd: dir, flags: { prerender: true }, positionals: [], rest: [] })
    expect(out.text()).toMatch(/--prerender/)
  })

  it('reports failure and sets exit code', async () => {
    exec.mockResolvedValue(2)
    await run({ cwd: dir, flags: {}, positionals: [], rest: [] })
    expect(out.text()).toMatch(/Build failed after/)
    expect(process.exitCode).toBe(2)
  })
})
