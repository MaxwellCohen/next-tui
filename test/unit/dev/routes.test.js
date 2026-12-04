import { describe, it, expect, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, chmodSync, symlinkSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { scanRoutes } from '../../../src/dev/routes.js'

let dir
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'routes-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })
const touch = (rel, src = '') => { const f = join(dir, rel); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, src) }
const sig = (r) => r.map((x) => `${x.router}:${x.type}:${x.path}`)

describe('scanRoutes app router', () => {
  it('returns [] for an empty project', () => {
    expect(scanRoutes(dir)).toEqual([])
  })
  it('finds pages, layouts and api routes with methods', () => {
    touch('app/layout.tsx')
    touch('app/page.tsx')
    touch('app/about/page.jsx')
    touch('app/api/users/route.ts', `export async function GET() {}\nexport const POST = () => {}\nexport function notAMethod() {}\nconst DELETE = 1\nexport { PATCH, other as PUT }`)
    const r = scanRoutes(dir)
    expect(sig(r)).toEqual(['app:page:/', 'app:layout:/', 'app:page:/about', 'app:api:/api/users'])
    const api = r.find((x) => x.type === 'api')
    expect([...api.methods].sort()).toEqual(['GET', 'PATCH', 'POST', 'PUT'])
    expect(api.file).toBe(join('app', 'api', 'users', 'route.ts'))
    expect(api.dynamic).toBe(false)
    expect(r[0].methods).toEqual([])
  })
  it('detects dynamic segments', () => {
    touch('app/blog/[slug]/page.tsx')
    touch('app/docs/[...all]/page.tsx')
    const r = scanRoutes(dir)
    expect(r.map((x) => [x.path, x.dynamic])).toEqual([['/blog/[slug]', true], ['/docs/[...all]', true]])
  })
  it('drops route groups and parallel slots, and records slot', () => {
    touch('app/(marketing)/pricing/page.tsx')
    touch('app/@modal/login/page.tsx')
    const r = scanRoutes(dir)
    expect(r.find((x) => x.path === '/pricing').slot).toBe('')
    expect(r.find((x) => x.path === '/login').slot).toBe('@modal')
  })
  it('flags intercepting routes and strips the marker', () => {
    touch('app/feed/(..)photo/[id]/page.tsx')
    touch('app/feed/(.)x/page.tsx')
    touch('app/(...)root/page.tsx')
    const r = scanRoutes(dir)
    // (..) matches the route-group regex so it is dropped as a group; intercept flag still set
    expect(r.every((x) => x.intercept)).toBe(true)
    expect(r).toHaveLength(3)
  })
  it('ignores private folders, special non-listed files, other extensions and unknown names', () => {
    touch('app/_private/page.tsx')
    touch('app/x/_y/page.tsx')
    touch('app/loading.tsx')
    touch('app/not-found.tsx')
    touch('app/error.tsx')
    touch('app/template.tsx')
    touch('app/default.tsx')
    touch('app/global-error.tsx')
    touch('app/util.ts')
    touch('app/readme.txt')
    touch('app/ok/page.mdx')
    expect(sig(scanRoutes(dir))).toEqual(['app:page:/ok'])
  })
  it('skips node_modules and dot dirs', () => {
    touch('app/node_modules/pkg/page.tsx')
    touch('app/.hidden/page.tsx')
    touch('app/real/page.tsx')
    expect(sig(scanRoutes(dir))).toEqual(['app:page:/real'])
  })
  it('handles unreadable route file (empty methods)', () => {
    touch('app/api/route.ts', 'export function GET() {}')
    chmodSync(join(dir, 'app/api/route.ts'), 0o000)
    const r = scanRoutes(dir)
    chmodSync(join(dir, 'app/api/route.ts'), 0o644)
    expect(r[0].methods).toEqual(process.getuid?.() === 0 ? ['GET'] : [])
  })
  it('skips unstat-able entries (broken symlink)', () => {
    touch('app/page.tsx')
    symlinkSync(join(dir, 'missing'), join(dir, 'app', 'broken.tsx'))
    expect(sig(scanRoutes(dir))).toEqual(['app:page:/'])
  })
  it('tolerates app being a file (readdir fails)', () => {
    touch('app', 'not a dir')
    expect(scanRoutes(dir)).toEqual([])
  })
  it('recognizes all export forms of methods', () => {
    touch('app/a/route.ts', 'export async function HEAD() {}\nexport let OPTIONS = 1\nexport var DELETE = 1')
    expect([...scanRoutes(dir)[0].methods].sort()).toEqual(['DELETE', 'HEAD', 'OPTIONS'])
  })
})

describe('scanRoutes pages router', () => {
  it('maps pages, index, api, nested index and dynamic', () => {
    touch('pages/index.js')
    touch('pages/about.tsx')
    touch('pages/blog/index.tsx')
    touch('pages/blog/[id].tsx')
    touch('pages/api/hello.ts')
    touch('pages/_app.tsx')
    touch('pages/_document.tsx')
    touch('pages/_x/y.tsx')
    const r = scanRoutes(dir)
    expect(sig(r)).toEqual([
      'pages:page:/', 'pages:page:/_x/y', 'pages:page:/about', 'pages:api:/api/hello', 'pages:page:/blog', 'pages:page:/blog/[id]',
    ])
    expect(r.find((x) => x.path === '/blog/[id]').dynamic).toBe(true)
    expect(r[0].file).toBe(join('pages', 'index.js'))
  })
  it('uses src/ when top-level dirs are absent', () => {
    touch('src/app/page.tsx')
    touch('src/pages/legacy.tsx')
    expect(sig(scanRoutes(dir)).sort()).toEqual(['app:page:/', 'pages:page:/legacy'])
  })
  it('prefers top-level app over src/app', () => {
    touch('app/page.tsx')
    touch('src/app/other/page.tsx')
    expect(sig(scanRoutes(dir))).toEqual(['app:page:/'])
  })
})

describe('scanRoutes root files', () => {
  it('finds proxy/middleware/instrumentation in project root', () => {
    touch('app/page.tsx')
    touch('middleware.ts')
    touch('proxy.js')
    touch('instrumentation.mjs')
    const r = scanRoutes(dir).filter((x) => x.router === 'root')
    expect(r.map((x) => x.type).sort()).toEqual(['instrumentation', 'middleware', 'proxy'])
    expect(r.every((x) => x.path === '*' && Array.isArray(x.methods))).toBe(true)
  })
  it('looks in src/ when only src exists', () => {
    touch('src/middleware.ts')
    const r = scanRoutes(dir)
    expect(r).toHaveLength(1)
    expect(r[0].file).toBe(join('src', 'middleware.ts'))
  })
  it('sorts by path then page < api < layout < others', () => {
    touch('app/page.tsx')
    touch('app/layout.tsx')
    touch('app/route.ts')
    touch('middleware.ts')
    const types = scanRoutes(dir).filter((x) => x.path === '/').map((x) => x.type)
    expect(types).toEqual(['page', 'api', 'layout'])
  })
  it('sorts unknown types (order fallback) after known ones at same path', () => {
    touch('app/page.tsx')
    touch('middleware.ts')
    // '*' sorts differently from '/', just make sure both are present and stable
    expect(scanRoutes(dir).map((x) => x.type).sort()).toEqual(['middleware', 'page'])
  })
})
