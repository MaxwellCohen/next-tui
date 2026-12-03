// Scan the app/ and pages/ directories and list pages, route handlers and special files.
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const EXT = /\.(tsx|ts|jsx|js|mdx|md)$/
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']

export function scanRoutes(cwd) {
  const routes = []
  // same lookup order as Next (find-pages-dir): ./app before ./src/app, ./pages before ./src/pages
  const find = (name) => [join(cwd, name), join(cwd, 'src', name)].find((d) => existsSync(d)) || join(cwd, name)
  const appDir = find('app'), pagesDir = find('pages')
  const base = existsSync(join(cwd, 'app')) || existsSync(join(cwd, 'pages')) ? cwd : existsSync(join(cwd, 'src')) ? join(cwd, 'src') : cwd
  if (existsSync(appDir)) walk(appDir, (file) => {
    const rel = relative(appDir, file).split(/[\\/]/)
    const name = rel.pop().replace(EXT, '')
    if (!['page', 'route', 'layout', 'not-found', 'error', 'loading', 'default', 'template', 'global-error'].includes(name)) return
    if (rel.some((s) => s.startsWith('_'))) return // private folders
    const segs = rel.filter((s) => !/^\(.*\)$/.test(s) && !s.startsWith('@')) // drop route groups & parallel slots
    const intercept = rel.some((s) => /^\(\.+\)/.test(s))
    const path = '/' + segs.map((s) => s.replace(/^\(\.+\)/, '')).join('/')
    const type = name === 'page' ? 'page' : name === 'route' ? 'api' : name
    if (type !== 'page' && type !== 'api' && type !== 'layout') return
    routes.push({ router: 'app', type, path, file: relative(cwd, file), dynamic: /\[/.test(path), intercept,
      methods: type === 'api' ? exportedMethods(file) : [], slot: rel.find((s) => s.startsWith('@')) || '' })
  })
  if (existsSync(pagesDir)) walk(pagesDir, (file) => {
    const rel = relative(pagesDir, file).replace(EXT, '').split(/[\\/]/)
    if (rel[0].startsWith('_') && rel.length === 1) return
    if (rel[rel.length - 1] === 'index') rel.pop()
    const path = '/' + rel.join('/')
    const isApi = rel[0] === 'api'
    routes.push({ router: 'pages', type: isApi ? 'api' : 'page', path, file: relative(cwd, file), dynamic: /\[/.test(path), methods: [] })
  })
  for (const n of ['proxy', 'middleware', 'instrumentation']) for (const ext of ['ts', 'js', 'mjs']) {
    const f = join(base, `${n}.${ext}`)
    if (existsSync(f)) routes.push({ router: 'root', type: n, path: '*', file: relative(cwd, f), methods: [] })
  }
  const order = { page: 0, api: 1, layout: 2 }
  return routes.sort((a, b) => a.path.localeCompare(b.path) || (order[a.type] ?? 9) - (order[b.type] ?? 9))
}

function walk(dir, fn) {
  let items = []
  try { items = readdirSync(dir) } catch { return }
  for (const it of items) {
    if (it === 'node_modules' || it.startsWith('.')) continue
    const p = join(dir, it)
    let st; try { st = statSync(p) } catch { continue }
    if (st.isDirectory()) walk(p, fn)
    else if (EXT.test(it)) fn(p)
  }
}

function exportedMethods(file) {
  let src = ''
  try { src = readFileSync(file, 'utf8') } catch {}
  return METHODS.filter((m) => new RegExp(`export\\s+(async\\s+)?(function\\s+${m}\\b|(const|let|var)\\s+${m}\\b)|export\\s*\\{[^}]*\\b${m}\\b`).test(src))
}
