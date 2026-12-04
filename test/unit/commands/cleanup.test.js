import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { existsSync, chmodSync } from 'node:fs'
import { mkProject, cleanupProjects, capture } from './helpers.js'

vi.mock('../../../src/utils.js', async (orig) => ({ ...(await orig()), readLock: vi.fn() }))
import { readLock } from '../../../src/utils.js'
import { run, meta } from '../../../src/commands/cleanup.js'

let out
beforeEach(() => { vi.clearAllMocks(); out = capture(); readLock.mockReturnValue(null) })
afterEach(() => { cleanupProjects(); process.exitCode = undefined })

const files = () => ({
  'package.json': {},
  '.next/BUILD_ID': 'x'.repeat(2048),
  'out/index.html': 'hi',
  'node_modules/.cache/a': 'y',
  'node_modules/keep/index.js': 'z',
  'tsconfig.tsbuildinfo': '{}',
  'src/app.js': '',
})
const go = (d, flags = {}) => run({ cwd: d, flags })

describe('cleanup', () => {
  it('has meta', () => expect(meta.name).toBe('cleanup'))

  it('removes build output and caches but keeps out/ and sources', async () => {
    const d = mkProject(files())
    await go(d)
    expect(existsSync(`${d}/.next`)).toBe(false)
    expect(existsSync(`${d}/node_modules/.cache`)).toBe(false)
    expect(existsSync(`${d}/tsconfig.tsbuildinfo`)).toBe(false)
    expect(existsSync(`${d}/out`)).toBe(true)
    expect(existsSync(`${d}/node_modules/keep/index.js`)).toBe(true)
    expect(existsSync(`${d}/src/app.js`)).toBe(true)
    expect(out.text()).toMatch(/Removed .next 2\.0 KB/)
    expect(out.text()).toMatch(/Freed 2\.0 KB/)
  })

  it('--all also removes out/', async () => {
    const d = mkProject(files())
    await go(d, { all: true })
    expect(existsSync(`${d}/out`)).toBe(false)
  })

  it('--dry-run deletes nothing', async () => {
    const d = mkProject(files())
    await go(d, { 'dry-run': true, all: true })
    expect(existsSync(`${d}/.next`)).toBe(true)
    expect(existsSync(`${d}/out`)).toBe(true)
    expect(out.text()).toMatch(/Would remove .next/)
    expect(out.text()).toMatch(/Would free/)
  })

  it('refuses while a dev server runs, unless --force', async () => {
    readLock.mockReturnValue({ url: 'http://localhost:3000', pid: 42 })
    const d = mkProject(files())
    await go(d)
    expect(existsSync(`${d}/.next`)).toBe(true)
    expect(process.exitCode).toBe(1)
    expect(out.text()).toMatch(/dev server is running.*pid 42/)
    process.exitCode = undefined
    await go(d, { force: true })
    expect(existsSync(`${d}/.next`)).toBe(false)
    expect(process.exitCode).toBeUndefined()
  })

  it('--dry-run is allowed while a dev server runs', async () => {
    readLock.mockReturnValue({ url: 'u', pid: 1 })
    const d = mkProject(files())
    await go(d, { 'dry-run': true })
    expect(process.exitCode).toBeUndefined()
    expect(out.text()).toMatch(/Would remove/)
  })

  it('reports nothing to clean', async () => {
    const d = mkProject({ 'package.json': {} })
    await go(d)
    expect(out.text()).toMatch(/Nothing to clean/)
  })

  it('fails without package.json', async () => {
    const d = mkProject({})
    await go(d)
    expect(process.exitCode).toBe(1)
    expect(out.text()).toMatch(/No package\.json/)
  })

  it('formats MB sizes', async () => {
    const d = mkProject({ 'package.json': {}, '.next/big': Buffer.alloc(1.5 * 1024 * 1024).toString('latin1') })
    await go(d, { 'dry-run': true })
    expect(out.text()).toMatch(/\.next 1\.5 MB/)
  })

  it('reports rm errors and keeps going', async () => {
    const d = mkProject({ 'package.json': {}, '.next/sub/a': 'x', 'tsconfig.tsbuildinfo': '{}' })
    chmodSync(`${d}/.next/sub`, 0o500) // can't unlink children
    try {
      await go(d)
      if (process.platform !== 'win32' && process.getuid?.() !== 0) {
        expect(process.exitCode).toBe(1)
        expect(out.text()).toMatch(/\.next: /)
        expect(existsSync(`${d}/tsconfig.tsbuildinfo`)).toBe(false)
      }
    } finally { chmodSync(`${d}/.next/sub`, 0o700) }
  })
})
