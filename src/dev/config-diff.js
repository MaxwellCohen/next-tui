// Load next.config in a throwaway Node process and diff two loads by key,
// so a restart can say *which* config keys changed (or that it was formatting only).
import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

// same lookup order as Next.js (CONFIG_FILES in next/dist/shared/lib/constants)
const NAMES = ['next.config.js', 'next.config.mjs', 'next.config.ts', 'next.config.mts', 'next.config.cjs']
export const findNextConfig = (cwd) => NAMES.map((n) => join(cwd, n)).find(existsSync) || null

const LOADER = `
const url = process.argv[1]
const replacer = (k, v) => typeof v === 'function' ? '[fn ' + (v.name || 'anonymous') + ':' + v.toString().length + ']'
  : v instanceof RegExp ? String(v) : typeof v === 'bigint' ? String(v) : v
try {
  const m = await import(url + '?t=' + Date.now())
  let c = m.default ?? m
  if (c && typeof c === 'object' && 'default' in c && Object.keys(c).length === 1) c = c.default
  if (typeof c === 'function') c = await c('phase-development-server', { defaultConfig: {} })
  process.stdout.write(JSON.stringify({ ok: true, config: c }, replacer))
} catch (e) { process.stdout.write(JSON.stringify({ ok: false, error: String(e && e.message || e) })) }
`

/** Snapshot = { config?: object, text: normalized source } */
export function loadConfigSnapshot(file) {
  const text = normalize(safeRead(file))
  return new Promise((resolve) => {
    execFile(process.execPath, ['--no-warnings', '--experimental-strip-types', '--input-type=module', '-e', LOADER, pathToFileURL(file).href],
      { cwd: join(file, '..'), timeout: 8000, env: { ...process.env, NODE_ENV: 'development' } },
      (err, stdout) => {
        try { const r = JSON.parse(stdout); resolve({ text, config: r.ok ? r.config : undefined }) } catch { resolve({ text }) }
      })
  })
}

/** Returns { kind: 'keys', keys[], details[] } | { kind: 'none' } | { kind: 'unknown' } */
export function diffConfig(before, after) {
  if (!before || !after) return { kind: 'unknown' }
  if (before.config !== undefined && after.config !== undefined) {
    const a = flatten(before.config), b = flatten(after.config)
    const changed = [...new Set([...a.keys(), ...b.keys()])]
      .filter((id) => a.has(id) !== b.has(id) || a.get(id).v !== b.get(id).v)
      .map((id) => a.get(id) || b.get(id)).sort((x, y) => (x.name < y.name ? -1 : 1))
    if (!changed.length) return { kind: 'none' }
    const details = changed.map(({ path, name }) => {
      const id = JSON.stringify(path)
      return !a.has(id) ? `+ ${name} = ${short(b.get(id).v)}` : !b.has(id) ? `- ${name} (was ${short(a.get(id).v)})` : `~ ${name}: ${short(a.get(id).v)} → ${short(b.get(id).v)}`
    })
    return { kind: 'keys', keys: collapse(changed), details }
  }
  return before.text === after.text ? { kind: 'none' } : { kind: 'unknown' }
}

// flatten to leaf paths (keyed by JSON path so `{ 'a.b': 1 }` and `{ a: { b: 1 } }` stay distinct); arrays are compared as a whole
function flatten(obj, path = [], out = new Map()) {
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
    const ks = Object.keys(obj)
    if (!ks.length && path.length) out.set(JSON.stringify(path), { path, name: keyName(path), v: '{}' })
    for (const k of ks) flatten(obj[k], [...path, k], out)
  } else out.set(JSON.stringify(path), { path, name: keyName(path), v: JSON.stringify(obj) })
  return out
}
const keyName = (path) => path.map((k) => (/^[\w$-]+$/.test(k) ? k : JSON.stringify(k))).join('.')
// collapse a.b.c, a.b.d → a.b when many siblings changed
function collapse(changed) {
  if (changed.length <= 6) return changed.map((x) => x.name)
  return [...new Set(changed.map((x) => keyName(x.path.slice(0, 2))))]
}
const short = (v) => { const s = String(v); return s.length > 60 ? s.slice(0, 57) + '…' : s }
const safeRead = (f) => { try { return readFileSync(f, 'utf8') } catch { return '' } }
// strip comments and whitespace outside string literals; strings are kept verbatim (quotes unified to ')
function normalize(src) {
  let out = '', i = 0
  while (i < src.length) {
    const ch = src[i]
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1
      while (j < src.length && src[j] !== ch) j += src[j] === '\\' ? 2 : 1
      out += "'" + src.slice(i + 1, j) + "'"
      i = j + 1
    } else if (ch === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++
    } else if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2)
      i = end === -1 ? src.length : end + 2
    } else if (/\s/.test(ch)) {
      i++
    } else {
      if ((ch === '}' || ch === ']') && /[;,]$/.test(out)) out = out.slice(0, -1)
      out += ch
      i++
    }
  }
  return out.replace(/;+$/, '')
}
