// Load next.config in a throwaway Node process and diff two loads by key,
// so a restart can say *which* config keys changed (or that it was formatting only).
import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const NAMES = ['next.config.ts', 'next.config.mts', 'next.config.mjs', 'next.config.js', 'next.config.cjs']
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
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]).sort()
    if (!keys.length) return { kind: 'none' }
    const details = keys.map((k) => !(k in a) ? `+ ${k} = ${short(b[k])}` : !(k in b) ? `- ${k} (was ${short(a[k])})` : `~ ${k}: ${short(a[k])} → ${short(b[k])}`)
    return { kind: 'keys', keys: collapse(keys), details }
  }
  return before.text === after.text ? { kind: 'none' } : { kind: 'unknown' }
}

// flatten to dotted keys; arrays are compared as a whole
function flatten(obj, prefix = '', out = {}) {
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
    const ks = Object.keys(obj)
    if (!ks.length && prefix) out[prefix] = '{}'
    for (const k of ks) flatten(obj[k], prefix ? `${prefix}.${k}` : k, out)
  } else out[prefix] = JSON.stringify(obj)
  return out
}
// collapse a.b.c, a.b.d → a.b when many siblings changed
function collapse(keys) {
  if (keys.length <= 6) return keys
  const groups = {}
  for (const k of keys) { const top = k.split('.').slice(0, 2).join('.'); groups[top] = (groups[top] || 0) + 1 }
  return Object.keys(groups)
}
const short = (v) => { const s = String(v); return s.length > 60 ? s.slice(0, 57) + '…' : s }
const safeRead = (f) => { try { return readFileSync(f, 'utf8') } catch { return '' } }
const normalize = (src) => src.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').replace(/\s+/g, '').replace(/[;,](?=[}\])])/g, '').replace(/"/g, "'")
