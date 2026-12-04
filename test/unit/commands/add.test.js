import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { mkProject, cleanupProjects, nextFiles, capture, setTTY } from './helpers.js'

const answers = []
const rlHandlers = {}
const rl = { question: vi.fn(async () => answers.shift() ?? ''), on: vi.fn((e, f) => { rlHandlers[e] = f }), close: vi.fn() }
vi.mock('node:readline/promises', () => ({ createInterface: () => rl }))
import { run, meta } from '../../../src/commands/add.js'

let out
beforeEach(() => { vi.clearAllMocks(); answers.length = 0; out = capture() })
afterEach(() => { cleanupProjects(); process.exitCode = undefined })

const TS = { 'package.json': {}, 'tsconfig.json': '{}', 'app/.keep': '' }
const JS = { 'package.json': {}, 'app/.keep': '' }
const go = async (files, positionals, flags = {}) => {
  const cwd = mkProject(files)
  await run({ cwd, flags, positionals })
  return { cwd, read: (p) => readFileSync(`${cwd}/${p}`, 'utf8'), has: (p) => existsSync(`${cwd}/${p}`) }
}

describe('add: validation', () => {
  it('has meta', () => expect(meta.args.template.values).toContain('page'))

  it('usage when no template (non-interactive)', async () => {
    await go(JS, [])
    expect(out.text()).toMatch(/Usage: next-tui add <template> <name>/)
    expect(process.exitCode).toBe(1)
  })

  it('unknown template with and without suggestion', async () => {
    await go(JS, ['pgae', 'x'])
    expect(out.text()).toMatch(/Unknown template "pgae" — did you mean page\?/)
    out.lines.length = 0
    await go(JS, ['zzzzzzzzzzzz', 'x'])
    expect(out.text()).toMatch(/Unknown template "zzzzzzzzzzzz" Templates:/)
  })

  it('missing name (route hint vs plain)', async () => {
    await go(JS, ['page'])
    expect(out.text()).toMatch(/Missing name: next-tui add page <name> \(use \/ for the root route\)/)
    out.lines.length = 0
    await go(JS, ['hook'])
    expect(out.text()).toMatch(/Missing name: next-tui add hook <name>$/m)
  })

  it('rejects path traversal and invalid names', async () => {
    for (const [t, n] of [['page', '../x'], ['page', 'a/./b'], ['page', 'a\\b'], ['component', '---'], ['api', '/']]) {
      process.exitCode = undefined
      const r = await go({ 'package.json': {}, 'pages/.keep': '' }, [t, n])
      expect(process.exitCode).toBe(1)
      expect(r.has('x.js')).toBe(false)
    }
    expect(out.text()).toMatch(/Invalid name "\.\.\/x"/)
  })
})

describe('add: routes', () => {
  it('TS page at root', async () => {
    const r = await go(TS, ['page', '/'])
    expect(r.read('app/page.tsx')).toBe(`export default function HomePage() {
  return (
    <main>
      <h1>{"Home"}</h1>
    </main>
  )
}
`)
    expect(out.text()).toMatch(/Created app\/page\.tsx/)
  })

  it('JS page, nested, ignoring route groups in the name', async () => {
    const r = await go(JS, ['page', '(marketing)/about-us'])
    expect(r.read('app/(marketing)/about-us/page.jsx')).toContain('function AboutUsPage()')
  })

  it('page name starting with a digit gets a Route prefix', async () => {
    const r = await go(JS, ['page', '404'])
    expect(r.read('app/404/page.jsx')).toContain('function Route404Page()')
  })

  it('dynamic params: async (next >= 15 / unknown) in TS', async () => {
    const r = await go({ ...TS, ...nextFiles('15.1.0') }, ['page', 'blog/[slug]'])
    const c = r.read('app/blog/[slug]/page.tsx')
    expect(c).toContain('export default async function BlogSlugPage({ params }: { params: Promise<{ slug: string }> }) {')
    expect(c).toContain('const resolved = await params')
    expect(c).toContain('<pre>{JSON.stringify(resolved)}</pre>')
  })

  it('dynamic params: sync on next 14, JS', async () => {
    const r = await go({ ...JS, ...nextFiles('14.2.0') }, ['page', 'blog/[slug]'])
    const c = r.read('app/blog/[slug]/page.jsx')
    expect(c).toContain('export default function BlogSlugPage({ params }) {')
    expect(c).toContain('const resolved = params')
  })

  it('catch-all, optional catch-all and odd param keys', async () => {
    let r = await go(TS, ['page', 'docs/[...parts]'])
    expect(r.read('app/docs/[...parts]/page.tsx')).toContain('Promise<{ parts: string[] }>')
    r = await go(TS, ['page', 'x/[[...opt]]/[my-id]'])
    const c = r.read('app/x/[[...opt]]/[my-id]/page.tsx')
    expect(c).toContain("{ opt?: string[]; 'my-id': string }")
  })

  it('layout: root has html/body, nested is a section; params supported', async () => {
    let r = await go(TS, ['layout', '/'])
    expect(r.read('app/layout.tsx')).toContain('<html lang="en">\n      <body>{children}</body>\n    </html>')
    expect(r.read('app/layout.tsx')).toContain('{ children }: { children: React.ReactNode }')
    r = await go(TS, ['layout', 'shop/[id]'])
    const c = r.read('app/shop/[id]/layout.tsx')
    expect(c).toContain('export default async function ShopIdLayout({ children, params }: { children: React.ReactNode; params: Promise<{ id: string }> })')
    expect(c).toContain('<section>{children}</section>')
    r = await go(JS, ['layout', 'a'])
    expect(r.read('app/a/layout.jsx')).toContain('function ALayout({ children }) {')
  })

  it('loading, error (TS/JS), not-found (name optional)', async () => {
    let r = await go(JS, ['loading', 'a'])
    expect(r.read('app/a/loading.jsx')).toBe('export default function ALoading() {\n  return <p>Loading…</p>\n}\n')
    r = await go(TS, ['error', 'a'])
    expect(r.read('app/a/error.tsx')).toContain("'use client'")
    expect(r.read('app/a/error.tsx')).toContain('({ error, reset }: { error: Error & { digest?: string }; reset: () => void })')
    r = await go(JS, ['error', 'a'])
    expect(r.read('app/a/error.jsx')).toContain('({ error, reset }) {')
    r = await go(JS, ['not-found'])
    expect(r.read('app/not-found.jsx')).toBe('export default function HomeNotFound() {\n  return <h2>Not found</h2>\n}\n')
  })

  it('route handlers (TS/JS, with params)', async () => {
    let r = await go(TS, ['route', 'api/ping'])
    expect(r.read('app/api/ping/route.ts')).toBe('export async function GET() {\n  return Response.json({ ok: true })\n}\n')
    r = await go({ ...TS, ...nextFiles('15.0.0') }, ['route', 'api/[id]'])
    expect(r.read('app/api/[id]/route.ts')).toContain('GET(request: Request, { params }: { params: Promise<{ id: string }> })')
    expect(r.read('app/api/[id]/route.ts')).toContain('return Response.json(resolved)')
    r = await go(JS, ['route', 'api/[id]'])
    expect(r.read('app/api/[id]/route.js')).toContain('GET(request, { params })')
  })

  it('warns and creates app/ when absent; uses src/ when it exists', async () => {
    let r = await go({ 'package.json': {} }, ['page', 'a'])
    expect(r.has('app/a/page.jsx')).toBe(true)
    expect(out.text()).toMatch(/No app\/ directory found/)
    r = await go({ 'package.json': {}, 'src/.keep': '' }, ['page', 'a'])
    expect(r.has('src/app/a/page.jsx')).toBe(true)
    r = await go({ 'package.json': {}, 'pages/.keep': '', 'src/.keep': '' }, ['page', 'a'])
    expect(r.has('app/a/page.jsx')).toBe(true) // root pages/ wins over src/
  })
})

describe('add: non-route templates', () => {
  it('component (TS/JS, nested dirs, ident fallback)', async () => {
    let r = await go(TS, ['component', 'ui/my-button'])
    expect(r.read('components/ui/MyButton.tsx')).toBe(`type MyButtonProps = {
  children?: React.ReactNode
}

export default function MyButton({ children }: MyButtonProps) {
  return <div>{children}</div>
}
`)
    r = await go({ ...JS, 'src/.keep': '' }, ['component', '3d'])
        expect(r.read('components/Component3d.jsx')).toContain('export default function Component3d({ children }) {')
  })

  it('component goes under src/ when src exists and no root app', async () => {
    const r = await go({ 'package.json': {}, 'src/app/.keep': '' }, ['component', 'Card'])
    expect(r.has('src/components/Card.jsx')).toBe(true)
  })

  it('action', async () => {
    let r = await go(TS, ['action', 'forms/save-user'])
    expect(r.read('actions/forms/save-user.ts')).toContain("'use server'")
    expect(r.read('actions/forms/save-user.ts')).toContain('export async function saveUser(formData: FormData) {')
    r = await go(JS, ['action', '9lives'])
    expect(r.read('actions/9lives.js')).toContain('export async function action9lives(formData) {')
  })

  it('middleware: proxy on next >=16 or unknown, middleware before', async () => {
    let r = await go(TS, ['middleware'])
    expect(r.read('proxy.ts')).toContain("import type { NextRequest } from 'next/server'")
    expect(r.read('proxy.ts')).toContain('export function proxy(request: NextRequest) {')
    r = await go({ ...JS, ...nextFiles('16.0.0') }, ['middleware'])
    expect(r.read('proxy.js')).toContain('export function proxy(request) {')
    r = await go({ ...JS, ...nextFiles('15.5.0') }, ['middleware'])
    expect(r.read('middleware.js')).toContain('export function middleware(request) {')
    expect(r.read('middleware.js')).toContain("matcher: ['/((?!_next/static|_next/image|favicon.ico).*)']")
  })

  it('hook strips a use prefix', async () => {
    let r = await go(TS, ['hook', 'useCounter'])
    expect(r.read('hooks/useCounter.ts')).toContain('export function useCounter(initial?: unknown) {')
    expect(r.read('hooks/useCounter.ts')).toContain('return [value, setValue] as const')
    r = await go(JS, ['hook', 'a/use-toggle'])
    expect(r.read('hooks/a/useToggle.js')).toContain('export function useToggle(initial) {')
    expect(r.read('hooks/a/useToggle.js')).toContain('return [value, setValue]\n')
    r = await go(JS, ['hook', 'user'])
    expect(r.has('hooks/useUser.js')).toBe(true)
  })

  it('api: Pages Router only', async () => {
    let r = await go({ 'package.json': {}, 'tsconfig.json': '{}', 'pages/.keep': '' }, ['api', 'users/list'])
    expect(r.read('pages/api/users/list.ts')).toContain("import type { NextApiRequest, NextApiResponse } from 'next'")
    expect(r.read('pages/api/users/list.ts')).toContain('handler(req: NextApiRequest, res: NextApiResponse)')
    r = await go({ 'package.json': {}, 'src/pages/.keep': '' }, ['api', 'api/hello'])
    expect(r.read('src/pages/api/hello.js')).toContain('export default function handler(req, res) {')
    expect(r.read('src/pages/api/hello.js')).toContain('res.status(200).json({ ok: true })')
    r = await go({ 'package.json': {}, 'app/.keep': '' }, ['api', 'x/y'])
    expect(out.text()).toMatch(/"api" is for Pages Router projects only\. Use: next-tui add route api\/x\/y/)
    out.lines.length = 0
    r = await go({ 'package.json': {} }, ['api', 'x'])
    expect(out.text()).toMatch(/Pages Router projects only/)
    out.lines.length = 0
    process.exitCode = undefined
    r = await go({ 'package.json': {}, 'pages/.keep': '' }, ['api', 'api'])
    expect(out.text()).toMatch(/Invalid name "api"/)
  })
})

describe('add: existing files', () => {
  it('refuses to overwrite, --force overwrites', async () => {
    const cwd = mkProject({ ...JS, 'app/a/page.jsx': 'old' })
    await run({ cwd, flags: {}, positionals: ['page', 'a'] })
    expect(process.exitCode).toBe(1)
    expect(out.text()).toMatch(/app\/a\/page\.jsx already exists\. Use --force/)
    expect(readFileSync(`${cwd}/app/a/page.jsx`, 'utf8')).toBe('old')
    await run({ cwd, flags: { force: true }, positionals: ['page', 'a'] })
    expect(readFileSync(`${cwd}/app/a/page.jsx`, 'utf8')).toContain('function APage')
  })

  it('detects an existing file with another extension; --force warns and writes alongside', async () => {
    const cwd = mkProject({ ...TS, 'app/a/page.js': 'old' })
    await run({ cwd, flags: {}, positionals: ['page', 'a'] })
    expect(out.text()).toMatch(/app\/a\/page\.js already exists/)
    process.exitCode = undefined
    await run({ cwd, flags: { force: true }, positionals: ['page', 'a'] })
    expect(out.text()).toMatch(/app\/a\/page\.js also exists; remove it/)
    expect(existsSync(`${cwd}/app/a/page.tsx`)).toBe(true)
  })
})

describe('add: interactive', () => {
  let restore
  beforeEach(() => { restore = setTTY(process.stdin, true) })
  afterEach(() => restore())

  it('prompts for template by number, then name', async () => {
    answers.push('1', 'blog/[slug]')
    const cwd = mkProject(JS)
    await run({ cwd, flags: {}, positionals: [] })
    expect(existsSync(`${cwd}/app/blog/[slug]/page.jsx`)).toBe(true)
    expect(rl.close).toHaveBeenCalled()
    expect(rl.question.mock.calls[0][0]).toMatch(/Template \(number or name\)/)
  })

  it('accepts a template name; name prompt uses plain hint for non-routes', async () => {
    answers.push('hook', 'counter')
    const cwd = mkProject(JS)
    await run({ cwd, flags: {}, positionals: [] })
    expect(existsSync(`${cwd}/hooks/useCounter.js`)).toBe(true)
    expect(rl.question.mock.calls[1][0]).toMatch(/Name $/)
  })

  it('route templates get a route hint', async () => {
    answers.push('page', '/')
    await run({ cwd: mkProject(JS), flags: {}, positionals: [] })
    expect(rl.question.mock.calls[1][0]).toMatch(/Route path/)
  })

  it('middleware and unknown templates skip the name prompt', async () => {
    answers.push('middleware')
    const cwd = mkProject(JS)
    await run({ cwd, flags: {}, positionals: [] })
    expect(rl.question).toHaveBeenCalledTimes(1)
    expect(existsSync(`${cwd}/proxy.js`)).toBe(true)
    answers.push('bogus')
    await run({ cwd, flags: {}, positionals: [] })
    expect(out.text()).toMatch(/Unknown template "bogus"/)
  })

  it('SIGINT handler closes and exits 130', async () => {
    answers.push('middleware')
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {})
    await run({ cwd: mkProject(JS), flags: {}, positionals: [] })
    rlHandlers.SIGINT()
    expect(exit).toHaveBeenCalledWith(130)
  })

  it('does not prompt when a template is given', async () => {
    await run({ cwd: mkProject(JS), flags: {}, positionals: ['loading', 'a'] })
    expect(rl.question).not.toHaveBeenCalled()
  })
})
