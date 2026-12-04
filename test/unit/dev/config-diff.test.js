import { describe, it, expect, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { findNextConfig, loadConfigSnapshot, diffConfig } from '../../../src/dev/config-diff.js'

let dir
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'cfgdiff-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

describe('findNextConfig', () => {
  it('returns null when no config exists', () => {
    expect(findNextConfig(dir)).toBeNull()
  })
  it('finds each supported extension', () => {
    for (const n of ['next.config.ts', 'next.config.mts', 'next.config.mjs', 'next.config.js', 'next.config.cjs']) {
      const d = mkdtempSync(join(tmpdir(), 'cfgdiff-n-'))
      writeFileSync(join(d, n), '')
      expect(findNextConfig(d)).toBe(join(d, n))
      rmSync(d, { recursive: true, force: true })
    }
  })
  it('uses the same order as Next.js: js, mjs, ts, mts, cjs', () => {
    writeFileSync(join(dir, 'next.config.cjs'), '')
    expect(findNextConfig(dir)).toBe(join(dir, 'next.config.cjs'))
    writeFileSync(join(dir, 'next.config.mts'), '')
    expect(findNextConfig(dir)).toBe(join(dir, 'next.config.mts'))
    writeFileSync(join(dir, 'next.config.ts'), '')
    expect(findNextConfig(dir)).toBe(join(dir, 'next.config.ts'))
    writeFileSync(join(dir, 'next.config.mjs'), '')
    expect(findNextConfig(dir)).toBe(join(dir, 'next.config.mjs'))
    writeFileSync(join(dir, 'next.config.js'), '')
    expect(findNextConfig(dir)).toBe(join(dir, 'next.config.js'))
  })
})

describe('loadConfigSnapshot', () => {
  const load = (name, src) => { const f = join(dir, name); writeFileSync(f, src); return loadConfigSnapshot(f) }

  it('loads an ESM default export and normalizes text', async () => {
    const s = await load('next.config.mjs', '// c\nexport default { reactStrictMode: true, /* x */ a: { b: 1 }, }\n')
    expect(s.config).toEqual({ reactStrictMode: true, a: { b: 1 } })
    expect(s.text).not.toMatch(/\s|\/\//)
  })
  it('keeps string contents when normalizing text', async () => {
    const a = await load('a.ts', "export default { u: 'https://a.com/x', s: 'a b' } // c\n")
    const b = await load('b.ts', "export default { u: 'https://a.com/y', s: 'ab' }")
    expect(a.text).toBe("exportdefault{u:'https://a.com/x',s:'a b'}")
    expect(diffConfig({ text: a.text }, { text: b.text })).toEqual({ kind: 'unknown' })
  })
  it('normalizes formatting-only edits to the same text', async () => {
    const a = await load('a.mjs', 'export default {\n  a: "x", /* c */\n  b: [1, 2,],\n};\n')
    const b = await load('b.mjs', "export default { a: 'x', b: [1, 2] }")
    expect(a.text).toBe(b.text)
  })
  it('unwraps a lone nested default', async () => {
    const s = await load('next.config.mjs', 'export default { default: { x: 1 } }')
    expect(s.config).toEqual({ x: 1 })
  })
  it('calls function configs and serializes functions, regexps, bigint', async () => {
    const s = await load('next.config.mjs', `export default async (phase) => ({ phase, f() {}, g: () => 1, r: /a+/g, n: 10n, anon: (() => () => 1)() })`)
    expect(s.config.phase).toBe('phase-development-server')
    expect(s.config.f).toMatch(/^\[fn f:\d+\]$/)
    expect(s.config.g).toMatch(/^\[fn g:\d+\]$/)
    expect(s.config.r).toBe('/a+/g')
    expect(s.config.n).toBe('10')
    expect(s.config.anon).toMatch(/^\[fn anonymous:\d+\]$/)
  })
  it('works with a CJS module', async () => {
    const s = await load('next.config.cjs', 'module.exports = { z: 2 }')
    expect(s.config).toEqual({ z: 2 })
  })
  it('returns text only when the config throws', async () => {
    const s = await load('next.config.mjs', 'throw new Error("boom")')
    expect(s.config).toBeUndefined()
    expect(s.text).toBe('thrownewError('+"'boom'"+')')
  })
  it('throwing non-error values are handled', async () => {
    const s = await load('next.config.mjs', 'throw 0')
    expect(s.config).toBeUndefined()
  })
  it('returns text only when stdout is not valid JSON', async () => {
    const s = await load('next.config.mjs', 'process.stdout.write("garbage"); export default {}')
    expect(s.config).toBeUndefined()
    expect(typeof s.text).toBe('string')
  })
  it('missing file gives empty text and no config', async () => {
    const s = await loadConfigSnapshot(join(dir, 'nope.mjs'))
    expect(s).toEqual({ text: '' })
  })
})

describe('diffConfig', () => {
  it('unknown when either side is missing', () => {
    expect(diffConfig(null, { text: 'a' })).toEqual({ kind: 'unknown' })
    expect(diffConfig({ text: 'a' }, undefined)).toEqual({ kind: 'unknown' })
  })
  it('none for equal configs', () => {
    expect(diffConfig({ config: { a: { b: 1 }, l: [1, 2] }, text: 'x' }, { config: { a: { b: 1 }, l: [1, 2] }, text: 'y' })).toEqual({ kind: 'none' })
  })
  it('reports added, removed and changed keys, sorted', () => {
    const r = diffConfig(
      { config: { a: 1, gone: 'x', same: true, deep: { v: 1 } } },
      { config: { a: 2, added: 'y', same: true, deep: { v: 1 } } })
    expect(r.kind).toBe('keys')
    expect(r.keys).toEqual(['a', 'added', 'gone'])
    expect(r.details).toEqual(['~ a: 1 → 2', '+ added = "y"', '- gone (was "x")'])
  })
  it('compares arrays as a whole', () => {
    const r = diffConfig({ config: { l: [1, 2] } }, { config: { l: [1, 3] } })
    expect(r).toEqual({ kind: 'keys', keys: ['l'], details: ['~ l: [1,2] → [1,3]'] })
  })
  it('represents empty nested objects', () => {
    const r = diffConfig({ config: { a: {} } }, { config: { a: { b: 1 } } })
    expect(r.keys).toEqual(['a', 'a.b'])
    expect(r.details).toEqual(['- a (was {})', '+ a.b = 1'])
  })
  it('flattens an empty root config', () => {
    expect(diffConfig({ config: {} }, { config: {} })).toEqual({ kind: 'none' })
  })
  it('flattens null / primitive root', () => {
    expect(diffConfig({ config: null }, { config: 1 }).kind).toBe('keys')
  })
  it('truncates long values in details', () => {
    const long = 'x'.repeat(100)
    const r = diffConfig({ config: { a: long } }, { config: { a: 'y' } })
    expect(r.details[0]).toContain('…')
    expect(r.details[0].length).toBeLessThan(100)
  })
  it('collapses to two-level prefixes when more than 6 keys changed', () => {
    const a = {}, b = {}
    for (let i = 0; i < 4; i++) { a[`x`] = a.x || {}; a.x[`k${i}`] = { v: 1 }; b.x = b.x || {}; b.x[`k${i}`] = { v: 2 } }
    a.y = { z: { q: 1, w: 1, e: 1 } }; b.y = { z: { q: 2, w: 2, e: 2 } }
    const r = diffConfig({ config: a }, { config: b })
    expect(r.details).toHaveLength(7)
    expect(r.keys.sort()).toEqual(['x.k0', 'x.k1', 'x.k2', 'x.k3', 'y.z'])
  })
  it('does not collapse at exactly 6 keys', () => {
    const a = {}, b = {}
    for (let i = 0; i < 6; i++) { a[`k${i}`] = 1; b[`k${i}`] = 2 }
    expect(diffConfig({ config: a }, { config: b }).keys).toHaveLength(6)
  })
  it('falls back to text comparison without configs', () => {
    expect(diffConfig({ text: 'a' }, { text: 'a' })).toEqual({ kind: 'none' })
    expect(diffConfig({ text: 'a' }, { text: 'b' })).toEqual({ kind: 'unknown' })
    expect(diffConfig({ config: { a: 1 }, text: 'a' }, { text: 'a' })).toEqual({ kind: 'none' })
  })
})

describe('diffConfig key paths', () => {
  it('distinguishes a dotted key from a nested path', () => {
    const r = diffConfig({ config: { 'a.b': 1 } }, { config: { a: { b: 1 } } })
    expect(r).toEqual({ kind: 'keys', keys: ['"a.b"', 'a.b'], details: ['- "a.b" (was 1)', '+ a.b = 1'] })
  })
  it('treats Object.prototype names as ordinary keys', () => {
    expect(diffConfig({ config: {} }, { config: { toString: 'x' } })).toEqual({ kind: 'keys', keys: ['toString'], details: ['+ toString = "x"'] })
    expect(diffConfig({ config: JSON.parse('{"__proto__":{"a":1}}') }, { config: JSON.parse('{"__proto__":{"a":2}}') }).keys).toEqual(['__proto__.a'])
  })
})
