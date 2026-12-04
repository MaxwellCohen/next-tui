import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkProject, cleanupProjects, binFiles, capture } from './helpers.js'

vi.mock('../../../src/utils.js', async (orig) => ({ ...(await orig()), run: vi.fn() }))
import { run as exec } from '../../../src/utils.js'
import { run, meta } from '../../../src/commands/lint.js'

let out
beforeEach(() => { vi.clearAllMocks(); out = capture(); exec.mockResolvedValue(0) })
afterEach(() => { cleanupProjects(); process.exitCode = undefined })

const go = (dir, flags = {}, rest = []) => run({ cwd: dir, flags, positionals: [], rest })
const bin = (d, n) => `${d}/node_modules/.bin/${n}`

describe('lint', () => {
  it('has meta', () => expect(meta.name).toBe('lint'))

  it('runs eslint when a config file exists', async () => {
    const d = mkProject({ 'package.json': {}, 'eslint.config.mjs': '', ...binFiles('eslint') })
    await go(d, {}, ['--cache'])
    expect(exec).toHaveBeenCalledWith(bin(d, 'eslint'), ['.', '--cache'], { cwd: d })
    expect(out.text()).toMatch(/Lint passed/)
  })

  it('--fix adds --fix for eslint; legacy rc detected', async () => {
    const d = mkProject({ 'package.json': {}, '.eslintrc.json': '{}', ...binFiles('eslint') })
    await go(d, { fix: true })
    expect(exec.mock.calls[0][1]).toEqual(['.', '--fix'])
  })

  it('detects eslintConfig in package.json', async () => {
    const d = mkProject({ 'package.json': { eslintConfig: {} }, ...binFiles('eslint') })
    await go(d)
    expect(exec.mock.calls[0][0]).toBe(bin(d, 'eslint'))
  })

  it('runs biome lint (with --write for --fix)', async () => {
    const d = mkProject({ 'package.json': {}, 'biome.json': '{}', ...binFiles('biome') })
    await go(d)
    expect(exec.mock.calls[0]).toEqual([bin(d, 'biome'), ['lint', '.'], { cwd: d }])
    await go(d, { fix: true }, ['x'])
    expect(exec.mock.calls[1][1]).toEqual(['lint', '--write', '.', 'x'])
  })

  it('detects biome.jsonc', async () => {
    const d = mkProject({ 'package.json': {}, 'biome.jsonc': '{}', ...binFiles('biome') })
    await go(d)
    expect(exec.mock.calls[0][1]).toEqual(['lint', '.'])
  })

  it('fails with no config', async () => {
    const d = mkProject({ 'package.json': {} })
    await go(d)
    expect(exec).not.toHaveBeenCalled()
    expect(process.exitCode).toBe(1)
    expect(out.text()).toMatch(/No ESLint config or biome\.json/)
  })

  it('fails when the tool is not installed', async () => {
    const d = mkProject({ 'package.json': {}, 'eslint.config.js': '' })
    await go(d)
    expect(out.text()).toMatch(/eslint is configured but not installed/)
    expect(process.exitCode).toBe(1)
  })

  it('does not report success on failure', async () => {
    exec.mockResolvedValue(1)
    const d = mkProject({ 'package.json': {}, 'eslint.config.js': '', ...binFiles('eslint') })
    await go(d)
    expect(process.exitCode).toBe(1)
    expect(out.text()).not.toMatch(/Lint passed/)
  })
})
