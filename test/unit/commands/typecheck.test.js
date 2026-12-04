import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkProject, cleanupProjects, nextFiles, nextJs, binFiles, capture } from './helpers.js'

vi.mock('../../../src/utils.js', async (orig) => ({ ...(await orig()), run: vi.fn() }))
import { run as exec } from '../../../src/utils.js'
import { run, meta } from '../../../src/commands/typecheck.js'

let out
beforeEach(() => { vi.clearAllMocks(); out = capture(); exec.mockResolvedValue(0) })
afterEach(() => { cleanupProjects(); process.exitCode = undefined })

const go = (dir, flags = {}, rest = []) => run({ cwd: dir, flags, positionals: [], rest })
const full = () => mkProject({ 'package.json': {}, 'tsconfig.json': '{}', ...nextFiles(), ...binFiles('tsc') })

describe('typecheck', () => {
  it('has meta', () => expect(meta.name).toBe('typecheck'))

  it('runs typegen then tsc --noEmit', async () => {
    const d = full()
    await go(d, {}, ['--pretty'])
    expect(exec.mock.calls[0]).toEqual([process.execPath, [nextJs(d), 'typegen'], { cwd: d }])
    expect(exec.mock.calls[1]).toEqual([`${d}/node_modules/.bin/tsc`, ['--noEmit', '--pretty'], { cwd: d }])
    expect(out.text()).toMatch(/No type errors/)
  })

  it('--watch adds --watch', async () => {
    const d = full()
    await go(d, { watch: true })
    expect(exec.mock.calls[1][1]).toEqual(['--noEmit', '--watch'])
  })

  it('continues when typegen fails', async () => {
    const d = full()
    exec.mockResolvedValueOnce(1).mockResolvedValueOnce(0)
    await go(d)
    expect(out.text()).toMatch(/typegen failed.*continuing/)
    expect(exec).toHaveBeenCalledTimes(2)
  })

  it('reports tsc failure', async () => {
    const d = full()
    exec.mockResolvedValueOnce(0).mockResolvedValueOnce(2)
    await go(d)
    expect(process.exitCode).toBe(2)
    expect(out.text()).toMatch(/Type check failed/)
  })

  it('fails without typescript, suggesting the detected pm', async () => {
    const d = mkProject({ 'package.json': {}, 'pnpm-lock.yaml': '' })
    await go(d)
    expect(process.exitCode).toBe(1)
    expect(out.text()).toMatch(/pnpm add -D typescript @types\/react @types\/node/)
  })

  it('fails without tsconfig.json', async () => {
    const d = mkProject({ 'package.json': {}, ...binFiles('tsc') })
    await go(d)
    expect(out.text()).toMatch(/No tsconfig\.json/)
    expect(exec).not.toHaveBeenCalled()
  })
})
