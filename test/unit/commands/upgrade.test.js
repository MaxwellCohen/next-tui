import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { existsSync } from 'node:fs'
import { mkProject, cleanupProjects, nextFiles, capture } from './helpers.js'

vi.mock('../../../src/utils.js', async (orig) => ({ ...(await orig()), run: vi.fn(), confirm: vi.fn() }))
import { run as exec, confirm } from '../../../src/utils.js'
import { run, meta } from '../../../src/commands/upgrade.js'

let out
beforeEach(() => { vi.clearAllMocks(); out = capture(); exec.mockResolvedValue(0); confirm.mockResolvedValue(true) })
afterEach(() => { cleanupProjects(); process.exitCode = undefined })

const go = (cwd, flags = {}, rest = []) => run({ cwd, flags: { channel: 'stable', ...flags }, positionals: [], rest })

describe('upgrade', () => {
  it('has meta', () => expect(meta.name).toBe('upgrade'))

  it('installs next@latest + react with npm and removes .next', async () => {
    const d = mkProject({ 'package.json': {}, ...nextFiles('14.0.0'), '.next/x': '' })
    await go(d, {}, ['--legacy-peer-deps'])
    expect(exec).toHaveBeenCalledWith('npm', ['install', 'next@latest', 'react@latest', 'react-dom@latest', '--legacy-peer-deps'], { cwd: d })
    expect(existsSync(`${d}/.next`)).toBe(false)
    expect(out.text()).toMatch(/Tip: next-tui upgrade --codemod/)
    expect(out.text()).toMatch(/next 14\.0\.0 → 14\.0\.0/)
    expect(out.text()).toMatch(/Removed \.next cache/)
  })

  it.each([['canary', 'canary'], ['rc', 'rc']])('channel %s', async (channel, tag) => {
    const d = mkProject({ 'package.json': {}, 'pnpm-lock.yaml': '' })
    await go(d, { channel })
    expect(exec.mock.calls[0]).toEqual(['pnpm', ['add', `next@${tag}`, 'react@latest', 'react-dom@latest'], { cwd: d }])
    expect(out.text()).toMatch(/next none → unknown/)
  })

  it('unknown channel and missing package.json fail', async () => {
    await go(mkProject({ 'package.json': {} }), { channel: 'beta' })
    expect(out.text()).toMatch(/Unknown channel "beta"/)
    expect(process.exitCode).toBe(1)
    out.lines.length = 0
    await go(mkProject({}))
    expect(out.text()).toMatch(/No package\.json/)
    expect(exec).not.toHaveBeenCalled()
  })

  it('--codemod runs the official flow and skips installs', async () => {
    const d = mkProject({ 'package.json': {} })
    await go(d, { codemod: true, channel: 'canary' }, ['--x'])
    expect(exec).toHaveBeenCalledTimes(1)
    expect(exec).toHaveBeenCalledWith('npx', ['--yes', '@next/codemod@latest', 'upgrade', 'canary', '--x'], { cwd: d })
    expect(out.text()).toMatch(/official Next\.js upgrade codemod/)
  })

  it('--codemod stops on failure', async () => {
    exec.mockResolvedValue(1)
    await go(mkProject({ 'package.json': {} }), { codemod: true })
    expect(process.exitCode).toBe(1)
    expect(out.text()).not.toMatch(/→/)
  })

  it('--force removes node_modules and lockfiles after confirm', async () => {
    const d = mkProject({ 'package.json': {}, 'yarn.lock': '', 'node_modules/a/index.js': '', 'package-lock.json': '' })
    await go(d, { force: true })
    expect(confirm).toHaveBeenCalledWith('Remove node_modules and lockfile?', false)
    expect(existsSync(`${d}/node_modules`)).toBe(false)
    expect(existsSync(`${d}/yarn.lock`)).toBe(false)
    expect(existsSync(`${d}/package-lock.json`)).toBe(false)
    expect(exec.mock.calls[0][0]).toBe('yarn') // pm detected before lockfile removal
    expect(out.text()).toMatch(/Removed yarn\.lock/)
  })

  it('--force aborts when not confirmed', async () => {
    confirm.mockResolvedValue(false)
    const d = mkProject({ 'package.json': {}, 'node_modules/a/index.js': '' })
    await go(d, { force: true })
    expect(existsSync(`${d}/node_modules`)).toBe(true)
    expect(exec).not.toHaveBeenCalled()
    expect(out.text()).toMatch(/Aborted/)
    expect(process.exitCode).toBe(1)
  })

  it('install failure stops before dedupe', async () => {
    exec.mockResolvedValue(1)
    await go(mkProject({ 'package.json': {} }), { dedupe: true })
    expect(exec).toHaveBeenCalledTimes(1)
    expect(out.text()).toMatch(/Install failed/)
  })

  it('--dedupe runs <pm> dedupe, except for yarn', async () => {
    const d = mkProject({ 'package.json': {} })
    await go(d, { dedupe: true })
    expect(exec.mock.calls[1]).toEqual(['npm', ['dedupe'], { cwd: d }])
    exec.mockClear()
    const y = mkProject({ 'package.json': {}, 'yarn.lock': '' })
    await go(y, { dedupe: true })
    expect(exec).toHaveBeenCalledTimes(1)
    expect(out.text()).toMatch(/Skipping --dedupe: not supported for yarn/)
  })
})
