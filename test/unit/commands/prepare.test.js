import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkProject, cleanupProjects, nextFiles, nextJs, capture } from './helpers.js'

vi.mock('../../../src/utils.js', async (orig) => ({ ...(await orig()), run: vi.fn() }))
import { run as exec } from '../../../src/utils.js'
import { run, meta } from '../../../src/commands/prepare.js'

let dir, out
beforeEach(() => { vi.clearAllMocks(); dir = mkProject({ 'package.json': {}, ...nextFiles() }); out = capture() })
afterEach(() => { cleanupProjects(); process.exitCode = undefined })

describe('prepare', () => {
  it('has meta', () => expect(meta.name).toBe('prepare'))

  it('runs next typegen with rest args', async () => {
    exec.mockResolvedValue(0)
    await run({ cwd: dir, rest: ['--a'] })
    expect(exec).toHaveBeenCalledWith(process.execPath, [nextJs(dir), 'typegen', '--a'], { cwd: dir })
    expect(out.text()).toMatch(/Types generated/)
    expect(process.exitCode).toBe(0)
  })

  it('reports failure', async () => {
    exec.mockResolvedValue(1)
    await run({ cwd: dir, rest: [] })
    expect(out.text()).toMatch(/typegen failed.*15\.5/)
    expect(process.exitCode).toBe(1)
  })
})
