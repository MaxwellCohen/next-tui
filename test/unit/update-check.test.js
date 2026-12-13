import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

let home, tmp
vi.mock('node:os', async (orig) => ({ ...(await orig()), homedir: () => home }))

const { checkForUpdate } = await import('../../src/update-check.js')
const pkgVersion = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version
const stateFile = () => join(home, '.config', 'next-tui', 'state.json')
const saved = { ...process.env }
const ttyDesc = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')
const bump = (v, d = 1) => { const [a, b, c] = v.split('.').map(Number); return `${a}.${b}.${c + d}` }

let fetchMock, onceSpy
beforeEach(() => {
  home = tmp = mkdtempSync(join(tmpdir(), 'upd-'))
  for (const k of ['CI', 'NEXT_TUI_IGNORE_UPDATE_CHECK', 'NO_UPDATE_NOTIFIER']) delete process.env[k]
  Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true })
  fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ version: bump(pkgVersion) }) })
  vi.stubGlobal('fetch', fetchMock)
  onceSpy = vi.spyOn(process, 'once').mockImplementation(() => process)
})
afterEach(() => {
  vi.unstubAllGlobals()
  rmSync(tmp, { recursive: true, force: true })
  Object.assign(process.env, saved)
  for (const k of ['CI', 'NEXT_TUI_IGNORE_UPDATE_CHECK', 'NO_UPDATE_NOTIFIER']) if (!(k in saved)) delete process.env[k]
  if (ttyDesc) Object.defineProperty(process.stdout, 'isTTY', ttyDesc); else delete process.stdout.isTTY
})

describe('checkForUpdate gating', () => {
  it.each([
    ['CI', '1'], ['NEXT_TUI_IGNORE_UPDATE_CHECK', '1'], ['NO_UPDATE_NOTIFIER', '1'],
  ])('skips when %s is set', async (k, v) => {
    process.env[k] = v
    await checkForUpdate()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(existsSync(stateFile())).toBe(false)
  })
  it('skips when stdout is not a TTY', async () => {
    Object.defineProperty(process.stdout, 'isTTY', { value: false, configurable: true })
    await checkForUpdate()
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('only the literal "1" disables via the ignore env vars', async () => {
    process.env.NO_UPDATE_NOTIFIER = '0'
    await checkForUpdate()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
  it('skips when last check was < 1 day ago', async () => {
    mkdirSync(join(home, '.config', 'next-tui'), { recursive: true })
    writeFileSync(stateFile(), JSON.stringify({ lastUpdateCheck: Date.now() - 1000 }))
    await checkForUpdate()
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('checks when last check was > 1 day ago', async () => {
    mkdirSync(join(home, '.config', 'next-tui'), { recursive: true })
    writeFileSync(stateFile(), JSON.stringify({ lastUpdateCheck: Date.now() - 25 * 3600 * 1000 }))
    await checkForUpdate()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
  it('treats corrupt state as empty and preserves nothing bad', async () => {
    mkdirSync(join(home, '.config', 'next-tui'), { recursive: true })
    writeFileSync(stateFile(), '{not json')
    await checkForUpdate()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('checkForUpdate behavior', () => {
  it('writes state (merged) before fetching and calls the registry with a timeout signal', async () => {
    mkdirSync(join(home, '.config', 'next-tui'), { recursive: true })
    writeFileSync(stateFile(), JSON.stringify({ keep: 'me', lastUpdateCheck: 0 }))
    const before = Date.now()
    await checkForUpdate()
    const st = JSON.parse(readFileSync(stateFile(), 'utf8'))
    expect(st.keep).toBe('me')
    expect(st.lastUpdateCheck).toBeGreaterThanOrEqual(before)
    const [url, opts] = fetchMock.mock.calls[0]
    expect(url).toBe('https://registry.npmjs.org/@maxwellcohen%2Fnext-tui/latest')
    expect(opts.signal).toBeInstanceOf(AbortSignal)
  })
  it('registers an exit notice when a newer version exists', async () => {
    const latest = bump(pkgVersion)
    await checkForUpdate()
    expect(onceSpy).toHaveBeenCalledWith('exit', expect.any(Function))
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    onceSpy.mock.calls[0][1]()
    expect(err.mock.calls[0][0]).toContain(`next-tui ${latest} is available (current ${pkgVersion})`)
  })
  it('no notice when versions are equal', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ version: pkgVersion }) })
    await checkForUpdate()
    expect(onceSpy).not.toHaveBeenCalled()
  })
  it('no notice when registry version is older', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ version: '0.0.1' }) })
    await checkForUpdate()
    expect(onceSpy).not.toHaveBeenCalled()
  })
  it('notices a newer minor or major even if patch is lower', async () => {
    const [a, b] = pkgVersion.split('.').map(Number)
    for (const v of [`${a}.${b + 1}.0`, `${a + 1}.0.0`]) {
      onceSpy.mockClear()
      fetchMock.mockResolvedValue({ ok: true, json: async () => ({ version: v }) })
      await checkForUpdate()
      expect(onceSpy).toHaveBeenCalledTimes(1)
      // reset throttle
      rmSync(stateFile())
    }
  })
  it('handles prerelease-style suffixes by splitting on "-"', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ version: `${bump(pkgVersion)}-beta.1` }) })
    await checkForUpdate()
    expect(onceSpy).toHaveBeenCalledTimes(1)
  })
  it('no notice when response is not ok', async () => {
    fetchMock.mockResolvedValue({ ok: false, json: async () => ({ version: '99.0.0' }) })
    await checkForUpdate()
    expect(onceSpy).not.toHaveBeenCalled()
  })
  it('no notice when version is missing', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({}) })
    await checkForUpdate()
    expect(onceSpy).not.toHaveBeenCalled()
  })
  it('swallows fetch errors and never rejects', async () => {
    fetchMock.mockRejectedValue(new Error('offline'))
    await expect(checkForUpdate()).resolves.toBeUndefined()
    expect(onceSpy).not.toHaveBeenCalled()
  })
  it('swallows fs errors (home is a file)', async () => {
    const f = join(home, 'afile'); writeFileSync(f, 'x'); home = f
    await expect(checkForUpdate()).resolves.toBeUndefined()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
