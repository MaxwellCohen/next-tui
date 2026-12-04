import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkProject, cleanupProjects, nextFiles, capture, setTTY } from './helpers.js'

vi.mock('node:child_process', async (orig) => ({ ...(await orig()), execFileSync: vi.fn() }))
vi.mock('../../../src/utils.js', async (orig) => ({ ...(await orig()), readLock: vi.fn(), copyText: vi.fn() }))
import { execFileSync } from 'node:child_process'
import { readLock, copyText } from '../../../src/utils.js'
import { run, meta } from '../../../src/commands/info.js'

let out
beforeEach(() => {
  vi.clearAllMocks()
  out = capture()
  readLock.mockReturnValue(null)
  execFileSync.mockReturnValue(Buffer.from('10.1.0\n'))
})
afterEach(() => { cleanupProjects() })

const full = () => mkProject({
  'package.json': { dependencies: { next: '^16', '@next/mdx': '^1', react: '19', 'next-intl': '^3' }, devDependencies: { '@vercel/analytics': '^1', zod: '1' } },
  'pnpm-lock.yaml': '',
  'next.config.mjs': '',
  'app/page.js': '',
  'src/pages/index.js': '',
  '.next/x': '',
  ...nextFiles('16.0.0'),
  'node_modules/react/package.json': { version: '19.0.0' },
  'node_modules/react-dom/package.json': { version: '19.0.1' },
  'node_modules/typescript/package.json': { version: '5.9.0' },
  'node_modules/@next/mdx/package.json': { version: '16.0.0' },
})

describe('info', () => {
  it('has meta', () => expect(meta.name).toBe('info'))

  it('outputs JSON', async () => {
    const d = full()
    readLock.mockReturnValue({ url: 'http://localhost:3000', pid: 7 })
    await run({ cwd: d, flags: { json: true } })
    const j = JSON.parse(out.lines.at(-1))
    expect(j).toMatchObject({
      next: '16.0.0', react: '19.0.0', reactDom: '19.0.1', typescript: '5.9.0',
      packageManager: 'pnpm@10.1.0', bundler: 'Turbopack (default)', router: 'App Router + Pages Router',
      config: 'next.config.mjs', buildDir: true, devServer: { url: 'http://localhost:3000', pid: 7 },
      nextDependencies: { '@next/mdx': '16.0.0', '@vercel/analytics': '^1', 'next-intl': '^3' },
    })
    expect(execFileSync.mock.calls[0][0]).toBe('pnpm')
    expect(j.node).toBe(process.version)
  })

  it('reports webpack for next < 16 and null fields for an empty project', async () => {
    const d = mkProject({ 'package.json': {}, ...nextFiles('15.2.0') })
    execFileSync.mockImplementation(() => { throw new Error('no pm') })
    await run({ cwd: d, flags: { json: true } })
    const j = JSON.parse(out.lines.at(-1))
    expect(j).toMatchObject({ bundler: 'webpack (default)', packageManager: 'npm', router: null, config: null, react: null, buildDir: false, devServer: null, nextDependencies: {} })
  })

  it('no next installed -> bundler null; warns on missing package.json', async () => {
    const d = mkProject({})
    await run({ cwd: d, flags: { json: true } })
    expect(out.text()).toMatch(/No package\.json in/)
    expect(JSON.parse(out.lines.at(-1))).toMatchObject({ next: null, bundler: null })
  })

  it('prints a table (no clipboard when not a TTY)', async () => {
    const d = full()
    await run({ cwd: d, flags: {} })
    const t = out.text()
    expect(t).toMatch(/Project: /)
    expect(t).toMatch(/Operating system\s+/)
    expect(t).toMatch(/next\s+16\.0\.0/)
    expect(t).toMatch(/Router\s+App Router \+ Pages Router/)
    expect(t).toMatch(/Dev server\s+not running/)
    expect(t).toMatch(/Build dir \(\.next\)\s+yes/)
    expect(copyText).not.toHaveBeenCalled()
  })

  it('shows dev server and missing values as "-"', async () => {
    const d = mkProject({ 'package.json': {} })
    readLock.mockReturnValue({ url: 'http://localhost:3001', pid: 9 })
    await run({ cwd: d, flags: {} })
    expect(out.text()).toMatch(/Dev server\s+http:\/\/localhost:3001 \(pid 9\)/)
    expect(out.text()).toMatch(/typescript\s+-/)
    expect(out.text()).toMatch(/Build dir \(\.next\)\s+no/)
  })

  it('copies a markdown table on a TTY', async () => {
    const d = full()
    const r1 = setTTY(process.stdout, true), r2 = setTTY(process.stdin, true)
    copyText.mockReturnValue(true)
    try { await run({ cwd: d, flags: {} }) } finally { r1(); r2() }
    expect(copyText.mock.calls[0][0]).toMatch(/^\| \| \|\n\| --- \| --- \|\n\| \*\*Operating system\*\* \|/)
    expect(out.text()).toMatch(/Copied as a Markdown table/)
  })

  it('stays quiet when the clipboard is unavailable', async () => {
    const d = full()
    const r1 = setTTY(process.stdout, true), r2 = setTTY(process.stdin, true)
    copyText.mockReturnValue(false)
    try { await run({ cwd: d, flags: {} }) } finally { r1(); r2() }
    expect(out.text()).not.toMatch(/Copied/)
  })
})
