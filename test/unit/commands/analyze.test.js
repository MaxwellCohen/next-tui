import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkProject, cleanupProjects, nextFiles, nextJs, capture } from './helpers.js'

vi.mock('../../../src/utils.js', async (orig) => ({ ...(await orig()), run: vi.fn() }))
import { run as exec } from '../../../src/utils.js'
import { run, meta } from '../../../src/commands/analyze.js'

let out
beforeEach(() => { vi.clearAllMocks(); out = capture(); exec.mockResolvedValue(0) })
afterEach(() => { cleanupProjects(); process.exitCode = undefined })

const go = (dir, flags = {}, rest = []) => run({ cwd: dir, flags, positionals: [], rest })

describe('analyze', () => {
  it('has meta', () => expect(meta.name).toBe('analyze'))

  it('uses experimental-analyze for 16.1-16.3', async () => {
    const d = mkProject({ 'package.json': {}, ...nextFiles('16.2.0') })
    await go(d, {}, ['--x'])
    expect(exec).toHaveBeenCalledWith(process.execPath, [nextJs(d), 'experimental-analyze', '--x'], { cwd: d })
  })

  it('uses analyze for 16.4+', async () => {
    const d = mkProject({ 'package.json': {}, ...nextFiles('16.4.0') })
    await go(d)
    expect(exec.mock.calls[0][1]).toEqual([nextJs(d), 'analyze'])
  })

  it('warns that --json is ignored (with hint on 16.1+)', async () => {
    const d = mkProject({ 'package.json': {}, ...nextFiles('16.4.0') })
    await go(d, { json: true })
    expect(out.text()).toMatch(/--json is not supported.*next analyze export/)
  })

  it('--json warning has no hint on older next', async () => {
    const d = mkProject({ 'package.json': {}, ...nextFiles('15.0.0'), 'node_modules/@next/bundle-analyzer/package.json': { version: '1.0.0' } })
    await go(d, { json: true })
    expect(out.text()).toMatch(/ignoring\./)
    expect(out.text()).not.toMatch(/Try/)
  })

  it('falls back to @next/bundle-analyzer with ANALYZE=true', async () => {
    const d = mkProject({ 'package.json': {}, ...nextFiles('15.0.0'), 'node_modules/@next/bundle-analyzer/package.json': { version: '1.0.0' } })
    await go(d, {}, ['--y'])
    expect(exec).toHaveBeenCalledWith(process.execPath, [nextJs(d), 'build', '--y'], { cwd: d, env: expect.objectContaining({ ANALYZE: 'true' }) })
    expect(out.text()).toMatch(/Using @next\/bundle-analyzer/)
  })

  it('errors with install hint when nothing is available (next missing)', async () => {
    const d = mkProject({ 'package.json': {}, 'pnpm-lock.yaml': '' })
    await go(d)
    expect(exec).toHaveBeenCalledTimes(0)
    expect(process.exitCode).toBe(1)
    expect(out.text()).toMatch(/found next none/)
    expect(out.text()).toMatch(/pnpm add -D @next\/bundle-analyzer/)
  })

  it('errors mentioning the old next version', async () => {
    const d = mkProject({ 'package.json': {}, ...nextFiles('14.0.0') })
    await go(d)
    expect(out.text()).toMatch(/found next 14\.0\.0/)
    expect(process.exitCode).toBe(1)
  })
})
