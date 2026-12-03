import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, dirname, relative } from 'node:path'
import { c, log, pkgVersion, versionGte, suggest } from '../utils.js'

const TEMPLATES = ['page', 'layout', 'loading', 'error', 'not-found', 'route', 'component', 'action', 'middleware', 'hook', 'api']
const ROUTE_TEMPLATES = ['page', 'layout', 'loading', 'error', 'not-found', 'route']
const NAME_OPTIONAL = ['not-found', 'middleware']

export const meta = {
  name: 'add',
  description: 'Scaffold a file from a template (alias: add-template)',
  args: {
    template: { type: 'positional', description: TEMPLATES.join(' | '), values: TEMPLATES },
    name: { type: 'positional', description: 'Route path or name' },
    force: { type: 'boolean', alias: 'f', description: 'Overwrite existing files' },
  },
}

const pascal = (s) => s.split(/[^a-zA-Z0-9]+/).filter(Boolean).map((p) => p[0].toUpperCase() + p.slice(1)).join('')
const camel = (s) => pascal(s).replace(/^./, (x) => x.toLowerCase())
const ident = (s, fallback) => (/^[A-Za-z]/.test(s) ? s : fallback + s)

function dynamicParams(segments) {
  return segments.flatMap((s) => {
    let m
    if ((m = s.match(/^\[\[\.\.\.(.+)\]\]$/))) return [{ key: m[1], type: 'string[]', optional: true }]
    if ((m = s.match(/^\[\.\.\.(.+)\]$/))) return [{ key: m[1], type: 'string[]' }]
    if ((m = s.match(/^\[(.+)\]$/))) return [{ key: m[1], type: 'string' }]
    return []
  })
}

const key = (k) => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : `'${k}'`)

/** Returns { file (relative to cwd, without extension logic applied), content }. */
function render(cwd, template, name) {
  const ts = existsSync(join(cwd, 'tsconfig.json'))
  const has = (p) => existsSync(join(cwd, p))
  // Next ignores src/app and src/pages when a root app/ or pages/ exists.
  const base = has('app') || has('pages') ? '' : has('src') ? 'src' : ''
  const next = pkgVersion(cwd, 'next')
  const asyncParams = !next || versionGte(next, 15)
  const jsx = ts ? 'tsx' : 'jsx'
  const js = ts ? 'ts' : 'js'
  const T = (s) => (ts ? s : '')
  const at = (...p) => join(base, ...p)

  const segments = name.split('/').filter(Boolean)
  if (segments.some((s) => s === '.' || s === '..' || s.includes('\\'))) throw new Error(`Invalid name "${name}"`)

  if (ROUTE_TEMPLATES.includes(template)) {
    if (!has(at('app'))) log.warn(`No ${at('app')}/ directory found; creating it (App Router).`)
    const words = pascal(segments.filter((s) => !/^[(@]/.test(s)).join('-')) || 'Home'
    const fn = (suffix) => ident(words + suffix, 'Route')
    const params = dynamicParams(segments)
    const shape = `{ ${params.map((p) => `${key(p.key)}${p.optional ? '?' : ''}: ${p.type}`).join('; ')} }`
    const paramsType = asyncParams ? `Promise<${shape}>` : shape
    const read = params.length ? `  const ${asyncParams ? 'resolved = await params' : 'resolved = params'}\n` : ''
    const asyncKw = params.length && asyncParams ? 'async ' : ''
    const dump = params.length ? '\n      <pre>{JSON.stringify(resolved)}</pre>' : ''
    const title = segments.at(-1) || 'Home'
    const file = (stem, ext) => at('app', ...segments, `${stem}.${ext}`)
    switch (template) {
      case 'page': return [file('page', jsx), `export default ${asyncKw}function ${fn('Page')}(${params.length ? `{ params }${T(`: { params: ${paramsType} }`)}` : ''}) {
${read}  return (
    <main>
      <h1>{${JSON.stringify(title)}}</h1>${dump}
    </main>
  )
}
`]
      case 'layout': {
        const root = !segments.length
        const body = root ? `<html lang="en">\n      <body>{children}</body>\n    </html>` : '<section>{children}</section>'
        const type = T(`: { children: React.ReactNode${params.length ? `; params: ${paramsType}` : ''} }`)
        return [file('layout', jsx), `export default ${asyncKw}function ${fn('Layout')}({ children${params.length ? ', params' : ''} }${type}) {
${read}  return (
    ${body}
  )
}
`]
      }
      case 'loading': return [file('loading', jsx), `export default function ${fn('Loading')}() {
  return <p>Loading…</p>
}
`]
      case 'error': return [file('error', jsx), `'use client'

export default function ${fn('Error')}({ error, reset }${T(': { error: Error & { digest?: string }; reset: () => void }')}) {
  return (
    <div>
      <h2>Something went wrong</h2>
      <p>{error.message}</p>
      <button onClick={() => reset()}>Try again</button>
    </div>
  )
}
`]
      case 'not-found': return [file('not-found', jsx), `export default function ${fn('NotFound')}() {
  return <h2>Not found</h2>
}
`]
      case 'route': {
        const args = params.length ? `request${T(': Request')}, { params }${T(`: { params: ${paramsType} }`)}` : ''
        const json = params.length ? 'resolved' : '{ ok: true }'
        return [file('route', js), `export async function GET(${args}) {
${read}  return Response.json(${json})
}
`]
      }
    }
  }

  const dirs = segments.slice(0, -1)
  const leaf = segments.at(-1) || ''
  if (template !== 'middleware' && !pascal(leaf)) throw new Error(`Invalid name "${name}"`)

  switch (template) {
    case 'component': {
      const Name = ident(pascal(leaf), 'Component')
      return [at('components', ...dirs, `${Name}.${jsx}`), `${T(`type ${Name}Props = {\n  children?: React.ReactNode\n}\n\n`)}export default function ${Name}({ children }${T(`: ${Name}Props`)}) {
  return <div>{children}</div>
}
`]
    }
    case 'action': {
      const fn = ident(camel(leaf), 'action')
      return [at('actions', ...dirs, `${leaf}.${js}`), `'use server'

export async function ${fn}(formData${T(': FormData')}) {
  const data = Object.fromEntries(formData)
  return { ok: true, data }
}
`]
    }
    case 'middleware': {
      const proxy = !next || versionGte(next, 16)
      const fn = proxy ? 'proxy' : 'middleware'
      return [at(`${fn}.${js}`), `import { NextResponse } from 'next/server'
${T("import type { NextRequest } from 'next/server'\n")}
export function ${fn}(request${T(': NextRequest')}) {
  return NextResponse.next()
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
}
`]
    }
    case 'hook': {
      const Name = pascal(leaf.replace(/^use(?=[-_A-Z])/, ''))
      return [at('hooks', ...dirs, `use${Name}.${js}`), `import { useState } from 'react'

export function use${Name}(initial${T('?: unknown')}) {
  const [value, setValue] = useState(initial)
  return [value, setValue]${T(' as const')}
}
`]
    }
    case 'api': {
      if (has('app') || has('src/app') || !(has('pages') || has('src/pages'))) {
        throw new Error(`"api" is for Pages Router projects only. Use: next-tui add route api/${segments.join('/')}`)
      }
      const rel = segments[0] === 'api' ? segments.slice(1) : segments
      if (!rel.length) throw new Error(`Invalid name "${name}"`)
      return [at('pages', 'api', ...rel.slice(0, -1), `${rel.at(-1)}.${js}`), `${T("import type { NextApiRequest, NextApiResponse } from 'next'\n\n")}export default function handler(req${T(': NextApiRequest')}, res${T(': NextApiResponse')}) {
  res.status(200).json({ ok: true })
}
`]
    }
  }
}

async function prompt(template) {
  const { createInterface } = await import('node:readline/promises')
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  rl.on('SIGINT', () => { rl.close(); process.exit(130) })
  try {
    if (!template) {
      TEMPLATES.forEach((t, i) => console.log(`  ${c.cyan(String(i + 1).padStart(2))} ${t}`))
      const a = (await rl.question(`${c.cyan('?')} Template (number or name) `)).trim()
      template = TEMPLATES[Number(a) - 1] || a
    }
    let name = ''
    if (template !== 'middleware' && TEMPLATES.includes(template)) {
      const hint = ROUTE_TEMPLATES.includes(template) ? 'Route path (e.g. blog/[slug], / for root)' : 'Name'
      name = (await rl.question(`${c.cyan('?')} ${hint} `)).trim()
    }
    return [template, name]
  } finally { rl.close() }
}

export async function run({ cwd, flags, positionals }) {
  const fail = (msg) => { log.error(msg); process.exitCode = 1 }
  let [template, name] = positionals
  const interactive = !template && process.stdin.isTTY
  if (interactive) [template, name] = await prompt()
  if (!template) return fail(`Usage: next-tui add <template> <name>. Templates: ${TEMPLATES.join(', ')}`)
  if (!TEMPLATES.includes(template)) {
    const s = suggest(template, TEMPLATES)
    return fail(`Unknown template "${template}"${s ? ` — did you mean ${s}?` : ''} Templates: ${TEMPLATES.join(', ')}`)
  }
  if (!name && !NAME_OPTIONAL.includes(template)) {
    return fail(`Missing name: next-tui add ${template} <name>${ROUTE_TEMPLATES.includes(template) ? ' (use / for the root route)' : ''}`)
  }
  let file, content
  try { [file, content] = render(cwd, template, name || '') } catch (e) { return fail(e.message) }
  const path = join(cwd, file)
  const stem = path.replace(/\.[jt]sx?$/, '')
  const existing = ['tsx', 'ts', 'jsx', 'js'].map((e) => `${stem}.${e}`).find((p) => existsSync(p))
  if (existing && !flags.force) return fail(`${relative(cwd, existing)} already exists. Use ${c.cyan('--force')} to overwrite.`)
  if (existing && existing !== path) log.warn(`${relative(cwd, existing)} also exists; remove it to avoid conflicts.`)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
  log.success(`Created ${c.cyan(file)}`)
}
