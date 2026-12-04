import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { utimesSync } from 'node:fs'
import { mkProject, cleanupProjects, nextFiles, nextJs, capture } from './helpers.js'

vi.mock('../../../src/utils.js', async (orig) => ({ ...(await orig()), run: vi.fn() }))
import { run as exec } from '../../../src/utils.js'
import { run, meta } from '../../../src/commands/generate.js'

let out
beforeEach(() => { vi.clearAllMocks(); out = capture(); exec.mockResolvedValue(0) })
afterEach(() => { cleanupProjects(); process.exitCode = undefined })

describe('generate', () => {
  it('has meta', () => expect(meta.name).toBe('generate'))

  it('runs next build and counts files in a fresh out/', async () => {
    const d = mkProject({ 'package.json': {}, ...nextFiles(), 'out/index.html': '', 'out/a/b.html': '', 'out/a/c/d.txt': '' })
    await run({ cwd: d, flags: {}, rest: ['--x'] })
    expect(exec).toHaveBeenCalledWith(process.execPath, [nextJs(d), 'build', '--x'], { cwd: d, env: process.env })
    expect(out.text()).toMatch(/Exported 3 files to out\/ in/)
    expect(out.text()).toMatch(/npx serve out/)
    expect(process.exitCode).toBe(0)
  })

  it('warns when out/ is missing', async () => {
    const d = mkProject({ 'package.json': {}, ...nextFiles() })
    await run({ cwd: d, flags: {}, rest: [] })
    expect(out.text()).toMatch(/no fresh out\/ was produced/)
  })

  it('warns when out/ is stale', async () => {
    const d = mkProject({ 'package.json': {}, ...nextFiles(), 'out/index.html': '' })
    const old = new Date(Date.now() - 3600_000)
    utimesSync(`${d}/out`, old, old)
    await run({ cwd: d, flags: {}, rest: [] })
    expect(out.text()).toMatch(/no fresh out\/ was produced/)
  })

  it('passes --dotenv env and reports failure', async () => {
    const d = mkProject({ 'package.json': {}, ...nextFiles(), '.env.x': 'GEN_NT_TEST=1' })
    exec.mockResolvedValue(1)
    await run({ cwd: d, flags: { dotenv: '.env.x' }, rest: [] })
    expect(exec.mock.calls[0][2].env.GEN_NT_TEST).toBe('1')
    expect(out.text()).toMatch(/Build failed after/)
    expect(process.exitCode).toBe(1)
  })
})
