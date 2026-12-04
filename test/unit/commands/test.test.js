import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkProject, cleanupProjects, binFiles, capture } from './helpers.js'

vi.mock('../../../src/utils.js', async (orig) => ({ ...(await orig()), run: vi.fn() }))
import { run as exec } from '../../../src/utils.js'
import { run, meta } from '../../../src/commands/test.js'

let out
beforeEach(() => { vi.clearAllMocks(); out = capture(); exec.mockResolvedValue(0) })
afterEach(() => { cleanupProjects(); process.exitCode = undefined })

const go = (dir, flags = {}, positionals = [], rest = []) => run({ cwd: dir, flags, positionals, rest })
const bin = (d, n) => `${d}/node_modules/.bin/${n}`
const proj = (dep, binName, dev = true) => mkProject({ 'package.json': { [dev ? 'devDependencies' : 'dependencies']: { [dep]: '1' } }, ...binFiles(binName) })

describe('test', () => {
  it('has meta', () => expect(meta.name).toBe('test'))

  it.each([
    ['vitest', 'vitest', false, ['run']],
    ['vitest', 'vitest', true, ['watch']],
    ['jest', 'jest', false, []],
    ['jest', 'jest', true, ['--watch']],
    ['@playwright/test', 'playwright', false, ['test']],
    ['@playwright/test', 'playwright', true, ['test', '--ui']],
    ['cypress', 'cypress', false, ['run']],
    ['cypress', 'cypress', true, ['open']],
  ])('%s watch=%s', async (dep, b, watch, args) => {
    const d = proj(dep, b)
    await go(d, { watch, e2e: b === 'playwright' || b === 'cypress' }, ['a.test.js'], ['--z'])
    expect(exec).toHaveBeenCalledWith(bin(d, b), [...args, 'a.test.js', '--z'], { cwd: d })
  })

  it('reads runtime dependencies too and logs the step', async () => {
    const d = proj('vitest', 'vitest', false)
    await go(d)
    expect(out.text()).toMatch(/vitest run/)
  })

  it('--e2e skips unit runners', async () => {
    const d = mkProject({ 'package.json': { devDependencies: { vitest: '1', cypress: '1' } }, ...binFiles('vitest', 'cypress') })
    await go(d, { e2e: true })
    expect(exec.mock.calls[0][0]).toBe(bin(d, 'cypress'))
  })

  it('suggests vitest when no runner', async () => {
    const d = mkProject({ 'package.json': {} })
    await go(d)
    expect(process.exitCode).toBe(1)
    expect(out.text()).toMatch(/No test runner found.*npm install --save-dev vitest/)
  })

  it('suggests playwright for --e2e (no package.json at all)', async () => {
    const d = mkProject({ 'yarn.lock': '' })
    await go(d, { e2e: true })
    expect(out.text()).toMatch(/No e2e test runner found.*yarn add -D @playwright\/test/)
  })

  it('fails when runner listed but not installed', async () => {
    const d = mkProject({ 'package.json': { devDependencies: { jest: '1' } } })
    await go(d)
    expect(out.text()).toMatch(/jest is listed in package.json but not installed/)
    expect(process.exitCode).toBe(1)
  })
})
