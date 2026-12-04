/**
 * This oracle owns the promise behind the restart message "the restart message
 * names the config keys that changed, or says the edit was formatting only"
 * (README, feature list), checked on what `diffConfig(before, after)` returns
 * for two config snapshots, on the file that `findNextConfig(cwd)` picks, and on the
 * snapshot that `loadConfigSnapshot(file)` resolves. It owns all three in
 * `src/dev/config-diff.js`, with the helpers they call.
 *
 * ```ts
 * diffConfig({ config: { a: 1, b: 2 } }, { config: { b: 2, a: 1 } })   // → { kind: 'none' }: key order is formatting
 * diffConfig({ config: { a: { b: 1 } } }, { config: { a: { b: 2 } } }) // → keys ['a.b'], details ['~ a.b: 1 → 2']
 * diffConfig({ config: { r: [1, 2] } }, { config: { r: [2, 1] } })     // → keys ['r']: an array changes as a whole
 * diffConfig(sevenChanges, sevenChangesMore)                           // → keys grouped by their first two segments
 * diffConfig({ text: 'a' }, { text: 'b' })                             // → { kind: 'unknown' } when no config loaded
 * findNextConfig(dirWith('next.config.js', 'next.config.ts'))          // → '<dir>/next.config.ts'
 * await loadConfigSnapshot('next.config.mjs')                           // → { text: normalized source, config: loaded JSON }
 * ```
 *
 * The hook: two snapshots differ in `text` (a comment, a reindent, a trailing
 * comma) and still hold the same config. Whether the edit is "formatting only"
 * is decided by the loaded config, never by the text, and only when a snapshot
 * has no config does the (normalized) text decide, and then only between
 * "formatting only" and "unknown". Equally, two snapshots with identical text
 * may hold different configs (a config that reads the environment).
 *
 * The mechanism has three parts. A snapshot is `{ text, config? }`: `text` is
 * the normalized source and `config` is the JSON the loader produced, so a
 * function arrives as a marker string. A key is the path to a leaf, its
 * segments joined with dots; a segment is shown as written when it is nonempty
 * and made of letters, digits, `_`, `$` and `-`, and as JSON text otherwise, so
 * the nested path a.b and the single key "a.b" are two keys. Plain objects are
 * walked, while an array, a scalar and an empty object are leaves (an empty
 * object only below the root); `toString` and `__proto__` are ordinary
 * segments. A change is a key whose leaf is present on one side only or renders
 * differently on the two sides.
 *
 * The laws, one property each:
 * - formatting-only: with a config on both sides, the edit is formatting only
 *   exactly when no key changed, whatever the key order or the text.
 * - text fallback: otherwise the edit is formatting only when the texts are
 *   equal and unknown when they differ; a missing snapshot is unknown.
 * - names keys: at most six changed keys are listed by name in ascending
 *   code-unit order.
 * - groups keys: more than six changed keys are listed as the distinct first
 *   two segments of the sorted keys, in order of first appearance.
 * - details: one line per changed key in key order: `+ key = new` for an
 *   added key, `- key (was old)` for a removed one, `~ key: old → new` for a
 *   changed one, where a value is its JSON text cut to 57 characters plus an
 *   ellipsis when longer than 60.
 * - priority: `findNextConfig` returns the highest-priority existing file of
 *   js, mjs, ts, mts, cjs (Next.js's own order), or null.
 * - load config / load text: `loadConfigSnapshot` resolves the module's config
 *   in the loader's JSON form (absent when it throws, does not parse, never
 *   settles, outlasts the 8-second limit or is missing) and the normalized text.
 *
 * How the oracle knows: the model re-derives the changed keys from the two
 * configs with its own leaf walk; it never reads the history's edits. The
 * history grammar builds `after` from `before` by edits (set, remove, reorder
 * keys) so near-equal pairs are common. The driver calls `diffConfig` and
 * records the whole result, so extra or missing fields are visible. The check
 * compares at checkpoint `result`.
 *
 * Limits and open questions (each is a behavior of production that the laws
 * leave out, with a minimal repro in the report):
 * - Arrays hold scalars only. Production compares arrays by their JSON text, so
 *   reordering the keys of an object inside an array is reported as a change.
 * - A root config that is not a plain object is not generated.
 * - Text normalization keeps a string's inner text as written, so a quote-style
 *   change that changes the escaping (`"it's"` to `'it\'s'`) changes the text, and
 *   a `;` between two statements is kept. Only a `;` at the end of the file or
 *   before a closer is dropped. Template literals with `${}`, regular expression
 *   literals holding quotes or slashes, and `;` between statements are not
 *   generated. A string left open at the end of a file is taken to end there.
 *   The text only decides the outcome when no config loaded.
 * - The sort comparator's tie branch cannot run (key names are unique), and three
 *   `<` to `<=` edits at the ends of the scanner's loops change no output. Mutants
 *   that make the scanner loop forever time out; that is a known CLI limitation.
 * - `--experimental-strip-types` is a no-op on Node 23.6+, so dropping it cannot
 *   be observed on a current Node; only Node 22.6 to 23.5 sees it.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import fc from 'fast-check'
import { differs, oracleProperty, pass, violation } from '@tanstack/oracles'
import type { Observation, Verdict } from '@tanstack/oracles'
import { diffConfig, findNextConfig, loadConfigSnapshot } from '../../src/dev/config-diff.js'

// ---------------------------------------------------------------- history grammar

type Scalar = number | string | boolean | null
type Tree = Scalar | Array<number | string> | { [key: string]: Tree }
type Edit =
  | { op: 'set'; path: Array<string>; value: Tree }
  | { op: 'remove'; path: Array<string> }
  | { op: 'reorder'; path: Array<string> }
type Shape =
  | 'both'
  | 'noBeforeConfig'
  | 'noAfterConfig'
  | 'neither'
  | 'noBefore'
  | 'noAfter'
type History = {
  shape: Shape
  before: { [key: string]: Tree }
  edits: Array<Edit>
  beforeText: string
  afterText: string
}

const PLAIN_KEYS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const
// Keys that a dotted display name can confuse, that need quoting, or that are
// Object.prototype members. `__proto__` is an own property here, as JSON.parse makes it.
const ODD_KEYS = ['a.b', 'a-b', 'a b', '$x', 'toString', 'constructor', '__proto__', '', '"q"', 'é', '1'] as const
const key = fc.oneof(
  { weight: 3, arbitrary: fc.constantFrom(...PLAIN_KEYS) },
  { weight: 2, arbitrary: fc.constantFrom(...ODD_KEYS) },
)
// JSON text of these is 57..64 characters, around the 60-character cut.
const longText = fc.integer({ min: 55, max: 62 }).map(
  (n) => 's'.repeat(n),
  (value) => {
    if (typeof value !== 'string' || !/^s+$/.test(value)) throw new Error('not a long text')
    return value.length
  },
)
const small = fc.oneof(fc.integer({ min: 0, max: 3 }), fc.constantFrom('x', 'y'))
const scalar = fc.oneof(
  fc.integer({ min: 0, max: 3 }),
  fc.constantFrom('x', 'y', '[fn a:10]', '[fn a:11]', '{}'),
  fc.boolean(),
  fc.constant(null),
  longText,
)
const leaf = fc.oneof(
  { weight: 5, arbitrary: scalar },
  { weight: 1, arbitrary: fc.array(small, { maxLength: 3 }) },
)
const { tree } = fc.letrec<{ tree: Tree }>((tie) => ({
  tree: fc.oneof(
    { maxDepth: 4, depthSize: 'small' },
    leaf,
    fc.dictionary(key, tie('tree'), { maxKeys: 4 }),
  ),
}))
const root = fc.dictionary(key, tree, { maxKeys: 5 })
const edit: fc.Arbitrary<Edit> = fc.oneof(
  fc.record({
    op: fc.constant('set' as const),
    path: fc.array(key, { minLength: 1, maxLength: 3 }),
    value: tree,
  }),
  fc.record({
    op: fc.constant('remove' as const),
    path: fc.array(key, { minLength: 1, maxLength: 3 }),
  }),
  fc.record({
    op: fc.constant('reorder' as const),
    path: fc.array(key, { maxLength: 2 }),
  }),
)
const text = fc.constantFrom('t0', 't1')
const shape: fc.Arbitrary<Shape> = fc.oneof(
  { weight: 6, arbitrary: fc.constant<Shape>('both') },
  {
    weight: 1,
    arbitrary: fc.constantFrom<Array<Shape>>(
      'noBeforeConfig',
      'noAfterConfig',
      'neither',
      'noBefore',
      'noAfter',
    ),
  },
)
const history: fc.Arbitrary<History> = fc.record({
  shape,
  before: root,
  edits: fc.array(edit, { maxLength: 8 }),
  beforeText: text,
  afterText: text,
})

// ---------------------------------------------------------------- resolve: history -> plan

type Snapshot = { text: string; config?: { [key: string]: Tree } }
type Plan = { before: Snapshot | null | undefined; after: Snapshot | null | undefined }

const isObject = (value: unknown): value is { [key: string]: Tree } =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T

// Own-property access only: `node['__proto__']` must not reach Object.prototype.
const own = (node: { [key: string]: Tree }, k: string): Tree | undefined =>
  Object.prototype.hasOwnProperty.call(node, k) ? node[k] : undefined
const put = (node: { [key: string]: Tree }, k: string, value: Tree): void => {
  Object.defineProperty(node, k, { value, enumerable: true, writable: true, configurable: true })
}

// Applying an edit is plan construction, not prediction: the model never sees it.
function applyEdit(rootObject: { [key: string]: Tree }, e: Edit): void {
  let node: { [key: string]: Tree } = rootObject
  const walk = e.op === 'reorder' ? e.path : e.path.slice(0, -1)
  for (const step of walk) {
    let next = own(node, step)
    if (!isObject(next)) {
      if (e.op !== 'set') return
      next = {}
      put(node, step, next)
    }
    node = next
  }
  const last = e.path[e.path.length - 1]!
  if (e.op === 'set') put(node, last, clone(e.value))
  else if (e.op === 'remove') delete node[last]
  else {
    const entries = Object.entries(node).reverse()
    for (const [k] of entries) delete node[k]
    for (const [k, v] of entries) put(node, k, v)
  }
}

function resolve(h: History): Plan {
  const afterConfig = clone(h.before)
  for (const e of h.edits) applyEdit(afterConfig, e)
  const snap = (t: string, config: { [key: string]: Tree }, loaded: boolean): Snapshot =>
    loaded ? { text: t, config } : { text: t }
  const s = h.shape
  return {
    before:
      s === 'noBefore'
        ? null
        : snap(h.beforeText, clone(h.before), s !== 'noBeforeConfig' && s !== 'neither'),
    after:
      s === 'noAfter'
        ? undefined
        : snap(h.afterText, afterConfig, s !== 'noAfterConfig' && s !== 'neither'),
  }
}

// ---------------------------------------------------------------- model

type Expected = {
  kind: 'none' | 'keys' | 'unknown'
  changed: Array<string> // every changed key, ascending code-unit order
  keys: Array<string> | null
  details: Array<string> | null
  fields: Array<string>
}

// A leaf is a path of segments. Its key name joins the segments with dots, a segment
// being shown as written when it is nonempty and made of letters, digits, `_`, `$` and `-`,
// and as JSON text otherwise (so `a.b` the nested path and "a.b" the one key differ).
// A plain object is walked; an array, a scalar and (below the root) an empty object are leaves.
type Leaf = { segs: Array<string>; value: string }
const WORD = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_$-'
const show = (seg: string): string =>
  seg !== '' && [...seg].every((c) => WORD.includes(c)) ? seg : JSON.stringify(seg)
const nameOf = (segs: Array<string>): string => segs.map(show).join('.')
function leaves(config: { [key: string]: Tree }): Map<string, Leaf> {
  const out = new Map<string, Leaf>()
  const walk = (node: Tree, segs: Array<string>): void => {
    if (isObject(node)) {
      const names = Object.keys(node)
      if (names.length === 0 && segs.length > 0) out.set(nameOf(segs), { segs, value: '{}' })
      for (const name of names) walk(own(node, name)!, [...segs, name])
    } else out.set(nameOf(segs), { segs, value: JSON.stringify(node) })
  }
  walk(config, [])
  return out
}

const byCodeUnit = (x: string, y: string): number => (x < y ? -1 : x > y ? 1 : 0)
const cut = (rendered: string): string =>
  rendered.length > 60 ? rendered.slice(0, 57) + '…' : rendered

function expectedDiff(plan: Plan): Expected {
  const none = (kind: 'none' | 'unknown'): Expected => ({
    kind,
    changed: [],
    keys: null,
    details: null,
    fields: ['kind'],
  })
  const { before, after } = plan
  if (!before || !after) return none('unknown')
  if (before.config === undefined || after.config === undefined)
    return none(before.text === after.text ? 'none' : 'unknown')
  const was = leaves(before.config)
  const now = leaves(after.config)
  const changed = [...new Set([...was.keys(), ...now.keys()])]
    .filter((name) => was.get(name)?.value !== now.get(name)?.value)
    .sort(byCodeUnit)
  if (changed.length === 0) return none('none')
  const keys =
    changed.length <= 6
      ? changed
      : [
          ...new Set(
            changed.map((name) => nameOf((was.get(name) ?? now.get(name))!.segs.slice(0, 2))),
          ),
        ]
  const details = changed.map((path) => {
    const old = was.get(path)?.value
    const next = now.get(path)?.value
    if (old === undefined) return `+ ${path} = ${cut(next!)}`
    if (next === undefined) return `- ${path} (was ${cut(old)})`
    return `~ ${path}: ${cut(old)} → ${cut(next)}`
  })
  return { kind: 'keys', changed, keys, details, fields: ['details', 'keys', 'kind'] }
}

// Reach is a predicate over the plan, computed with the model's own leaf walk.
const DECLARED = [
  'reorder-only',
  'comment-only-edit',
  'config-edit-text-same',
  'added',
  'removed',
  'changed',
  'sort-needed',
  'nested-key',
  'quoted-key',
  'dotted-collision',
  'prototype-key',
  'grouped-quoted',
  'array-edit',
  'empty-object',
  'grouped',
  'six-changes',
  'at-limit',
  'over-limit-by-one',
  'truncated',
  'unknown',
  'text-fallback-equal',
  'no-snapshot',
  'one-config-missing',
] as const

function reachedStates(plan: Plan, expected: Expected): Array<string> {
  const states = new Set<string>()
  const { before, after } = plan
  if (!before || !after) states.add('no-snapshot')
  else if (before.config === undefined || after.config === undefined) {
    if (before.config !== undefined || after.config !== undefined) states.add('one-config-missing')
    states.add(expected.kind === 'none' ? 'text-fallback-equal' : 'unknown')
  } else {
    const was = leaves(before.config)
    const now = leaves(after.config)
    if (expected.kind === 'none') {
      if (JSON.stringify(before.config) !== JSON.stringify(after.config))
        states.add('reorder-only')
      if (before.text !== after.text) states.add('comment-only-edit')
    } else {
      if (before.text === after.text) states.add('config-edit-text-same')
      const insertion = [...new Set([...was.keys(), ...now.keys()])].filter((name) =>
        expected.changed.includes(name),
      )
      if (insertion.join('\n') !== expected.changed.join('\n')) states.add('sort-needed')
      if (expected.changed.length === 6) states.add('six-changes')
      if (expected.changed.length > 6 && expected.keys!.length < expected.changed.length)
        states.add('grouped')
      const changedSegs = expected.changed.map((name) => (was.get(name) ?? now.get(name))!.segs)
      const flat = changedSegs.map((segs) => segs.join('.'))
      if (flat.some((name, i) => flat.indexOf(name) !== i)) states.add('dotted-collision')
      if (
        expected.changed.length > 6 &&
        changedSegs.some((segs) => segs.slice(0, 2).some((seg) => show(seg) !== seg))
      )
        states.add('grouped-quoted')
      for (const segs of changedSegs)
        if (segs.some((seg) => ['toString', 'constructor', '__proto__'].includes(seg)))
          states.add('prototype-key')
      for (const path of expected.changed) {
        const old = was.get(path)?.value
        const next = now.get(path)?.value
        if ((was.get(path) ?? now.get(path))!.segs.length > 1) states.add('nested-key')
        if (path.includes('"')) states.add('quoted-key')
        if (old === undefined) states.add('added')
        else if (next === undefined) states.add('removed')
        else states.add('changed')
        for (const rendered of [old, next]) {
          if (rendered === undefined) continue
          if (rendered === '{}') states.add('empty-object')
          if (rendered.startsWith('[')) states.add('array-edit')
          if (rendered.length === 60) states.add('at-limit')
          if (rendered.length === 61) states.add('over-limit-by-one')
          if (rendered.length > 60) states.add('truncated')
        }
      }
    }
  }
  return [...states]
}

// ---------------------------------------------------------------- driver and check

type Result = {
  kind: unknown
  keys: unknown
  details: unknown
  fields: Array<string>
}

function drive(plan: Plan, observe: (checkpoint: string, value: unknown) => void): void {
  try {
    const result = diffConfig(structuredClone(plan.before), structuredClone(plan.after)) as {
      [field: string]: unknown
    }
    observe('result', {
      kind: result.kind,
      keys: result.keys ?? null,
      details: result.details ?? null,
      fields: Object.keys(result).sort(),
    })
  } catch (error) {
    observe('error', String(error))
  }
}

function resultOf(trace: ReadonlyArray<Observation>): Result | undefined {
  return trace.find((o) => o.checkpoint === 'result')?.value as Result | undefined
}

// Each law compares its own slice of the one recorded result at `result`.
function judge(
  law: string,
  applies: (expected: Expected, plan: Plan) => boolean,
  slice: (r: Result | Expected) => unknown,
) {
  return (plan: Plan, trace: ReadonlyArray<Observation>, expected: Expected): Verdict => {
    const error = trace.find((o) => o.checkpoint === 'error')
    if (error) return violation('error', `diffConfig threw: ${String(error.value)}`, law)
    const actual = resultOf(trace)
    if (!actual) return violation('result', 'no result was recorded', law)
    if (!applies(expected, plan)) return pass
    return differs('result', law, slice(actual), slice(expected)) ?? pass
  }
}

const bothLoaded = (plan: Plan): boolean =>
  !!plan.before && !!plan.after && plan.before.config !== undefined && plan.after.config !== undefined

const replaceResult = (
  trace: ReadonlyArray<Observation>,
  patch: (r: Result) => Partial<Result>,
): ReadonlyArray<Observation> =>
  trace.map((o) =>
    o.checkpoint === 'result' ? { ...o, value: { ...(o.value as Result), ...patch(o.value as Result) } } : o,
  )

// ---------------------------------------------------------------- constructed histories

const base = (over: Partial<History>): History => ({
  shape: 'both',
  before: {},
  edits: [],
  beforeText: 't0',
  afterText: 't0',
  ...over,
})
const s = (n: number): string => 's'.repeat(n)
const set = (path: Array<string>, value: Tree): Edit => ({ op: 'set', path, value })

const constructed = [
  {
    name: 'key reorder only',
    enters: ['reorder-only'],
    build: (_: History): History =>
      base({
        before: { a: 1, b: { c: 2, d: 3 }, e: 'x' },
        edits: [{ op: 'reorder', path: [] }, { op: 'reorder', path: ['b'] }],
      }),
  },
  {
    name: 'comment only edit',
    enters: ['comment-only-edit'],
    build: (b: History): History => base({ before: b.before, afterText: 't1' }),
  },
  {
    name: 'config edit text same',
    enters: ['config-edit-text-same'],
    build: (b: History): History =>
      base({ before: { a: 1 }, edits: [set(['a'], 2)], beforeText: b.beforeText, afterText: b.beforeText }),
  },
  {
    name: 'added removed changed unsorted',
    enters: ['added', 'removed', 'changed', 'sort-needed'],
    build: (_: History): History =>
      base({
        before: { c: 1, b: 2, a: 3 },
        edits: [set(['c'], 3), { op: 'remove', path: ['a'] }, set(['d'], 1)],
      }),
  },
  {
    name: 'nested and array edit',
    enters: ['nested-key', 'array-edit'],
    build: (_: History): History =>
      base({
        before: { a: { b: { c: 1 } }, d: [1, 2] },
        edits: [set(['a', 'b', 'c'], 2), set(['d'], [2, 1])],
      }),
  },
  {
    name: 'empty object leaf',
    enters: ['empty-object'],
    build: (_: History): History =>
      base({ before: { a: {}, b: { c: 1 } }, edits: [set(['a', 'd'], 1), set(['b'], {})] }),
  },
  {
    name: 'seven changes share prefixes',
    enters: ['grouped'],
    build: (_: History): History =>
      base({
        before: {},
        edits: [
          set(['a', 'b', 'c'], 1),
          set(['a', 'b', 'd'], 1),
          set(['a', 'e'], 1),
          set(['f'], 1),
          set(['g'], 1),
          set(['h'], 1),
          set(['b', 'c', 'd'], 1),
        ],
      }),
  },
  {
    name: 'six changes share prefixes',
    enters: ['six-changes'],
    build: (_: History): History =>
      base({
        before: {},
        edits: [
          set(['a', 'b', 'c'], 1),
          set(['a', 'b', 'd'], 1),
          set(['a', 'e'], 1),
          set(['f'], 1),
          set(['g'], 1),
          set(['b', 'c', 'd'], 1),
        ],
      }),
  },
  {
    name: 'value at the cut',
    enters: ['at-limit', 'over-limit-by-one', 'truncated'],
    build: (_: History): History =>
      base({ before: { a: s(58) }, edits: [set(['a'], s(59))] }),
  },
  {
    name: 'long values in every line kind',
    enters: ['truncated', 'added', 'removed', 'changed'],
    build: (_: History): History =>
      base({
        before: { a: s(60), b: s(60) },
        edits: [{ op: 'remove', path: ['a'] }, set(['c'], s(60)), set(['b'], s(61))],
      }),
  },
  {
    name: 'no config loaded, texts differ',
    enters: ['unknown'],
    build: (b: History): History => base({ shape: 'neither', before: b.before, afterText: 't1' }),
  },
  {
    name: 'no config loaded, texts equal',
    enters: ['text-fallback-equal'],
    build: (b: History): History => base({ shape: 'neither', before: b.before }),
  },
  {
    name: 'one config missing',
    enters: ['one-config-missing'],
    build: (b: History): History =>
      base({ shape: 'noBeforeConfig', before: b.before, edits: [set(['a'], 1)], afterText: 't1' }),
  },
  {
    name: 'snapshot missing',
    enters: ['no-snapshot'],
    build: (b: History): History => base({ shape: 'noBefore', before: b.before }),
  },
  {
    name: 'quoted and prototype keys',
    enters: ['quoted-key', 'prototype-key'],
    build: (_: History): History =>
      base({
        before: JSON.parse('{"toString":1,"constructor":{"a":1},"__proto__":1,"":1}'),
        edits: [
          set(['toString'], 2),
          set(['constructor', 'a'], 2),
          set(['__proto__'], 2),
          set([''], 2),
          set(['a b'], 1),
          { op: 'remove', path: ['constructor', 'b'] },
        ],
      }),
  },
  {
    name: 'dotted key beside nested path',
    enters: ['dotted-collision'],
    build: (_: History): History =>
      base({
        before: JSON.parse('{"a.b":1,"a":{"b":1}}'),
        edits: [set(['a.b'], 2), set(['a', 'b'], 2)],
      }),
  },
  {
    name: 'dotted key replaces nested path',
    enters: ['dotted-collision'],
    build: (_: History): History =>
      base({
        before: { a: { b: 1 } },
        edits: [{ op: 'remove', path: ['a'] }, set(['a.b'], 1)],
      }),
  },
  {
    name: 'grouped under quoted prefixes',
    enters: ['grouped', 'grouped-quoted'],
    build: (_: History): History =>
      base({
        before: {},
        edits: [
          set(['a.b', 'c', 'd'], 1),
          set(['a.b', 'c', 'e'], 1),
          set(['a b', 'c', 'd'], 1),
          set(['a b', 'c', 'e'], 1),
          set(['toString', 'c', 'd'], 1),
          set(['e'], 1),
          set(['f'], 1),
        ],
      }),
  },
]

const histories = {
  arbitrary: history,
  states: [...DECLARED],
  runs: 150,
  bases: 2,
  fixedSeeds: [1],
  constructed,
}

const AUTHORITY =
  'README.md, features: "When you edit `next.config`, the restart message names the config keys that changed, or says the edit was formatting only." Granularity, ordering and the text fallback are derived from src/dev/config-diff.js (session.js:354-361 shows what the message does with the result); the README does not state them.'

// ---------------------------------------------------------------- properties

oracleProperty({
  id: 'config-diff/formatting-only',
  law: {
    statement:
      'For every pair of snapshots that both hold a config, diffConfig reports kind "none" exactly when no key changed, and "keys" otherwise, whatever the text and the order of keys.',
    authority: AUTHORITY,
    limits:
      'Keys from a-h plus dotted, quoted, empty, integer-like and prototype names; scalars, arrays of scalars and empty objects as leaves; root is a plain object.',
  },
  histories,
  resolve,
  model: expectedDiff,
  reached: (plan, _trace, expected) => reachedStates(plan, expected),
  driver: drive,
  owns: ['src/dev/config-diff.js#diffConfig'],
  check: judge(
    'formatting-only',
    (_e, plan) => bothLoaded(plan),
    (r) => [r.kind, r.fields],
  ),
  calibrations: [
    {
      name: 'a key reorder is reported as a change',
      law: 'formatting-only',
      history: { constructed: 'key reorder only' },
      corrupt: (trace) =>
        replaceResult(trace, () => ({ kind: 'keys', keys: ['a'], details: ['~ a'], fields: ['details', 'keys', 'kind'] })),
    },
    {
      name: 'a changed key is reported as formatting only',
      law: 'formatting-only',
      history: { constructed: 'config edit text same' },
      corrupt: (trace) => replaceResult(trace, () => ({ kind: 'none', keys: null, details: null, fields: ['kind'] })),
    },
  ],
})

oracleProperty({
  id: 'config-diff/text-fallback',
  law: {
    statement:
      'For every pair of snapshots where a snapshot or its config is missing, diffConfig reports "none" when both texts are equal, and "unknown" otherwise or when a snapshot is missing.',
    authority: AUTHORITY,
    limits:
      'Texts are two fixed strings; the real text is normalized source, whose equality this law takes as given.',
  },
  histories,
  resolve,
  model: expectedDiff,
  reached: (plan, _trace, expected) => reachedStates(plan, expected),
  driver: drive,
  owns: ['src/dev/config-diff.js#diffConfig'],
  check: judge(
    'text-fallback',
    (_e, plan) => !bothLoaded(plan),
    (r) => [r.kind, r.fields],
  ),
  calibrations: [
    {
      name: 'differing texts are reported as formatting only',
      law: 'text-fallback',
      history: { constructed: 'no config loaded, texts differ' },
      corrupt: (trace) => replaceResult(trace, () => ({ kind: 'none' })),
    },
    {
      name: 'equal texts are reported as unknown',
      law: 'text-fallback',
      history: { constructed: 'no config loaded, texts equal' },
      corrupt: (trace) => replaceResult(trace, () => ({ kind: 'unknown' })),
    },
    {
      name: 'a missing snapshot is reported as formatting only',
      law: 'text-fallback',
      history: { constructed: 'snapshot missing' },
      corrupt: (trace) => replaceResult(trace, () => ({ kind: 'none' })),
    },
  ],
})

oracleProperty({
  id: 'config-diff/names-keys',
  law: {
    statement:
      'For every pair of loaded configs with one to six changed keys, diffConfig lists exactly the names of the changed keys in ascending code-unit order.',
    authority: AUTHORITY,
    limits:
      'An array is one key; ordering and the quoting of odd segments are derived from the code, not promised by the README.',
  },
  histories,
  resolve,
  model: expectedDiff,
  reached: (plan, _trace, expected) => reachedStates(plan, expected),
  driver: drive,
  owns: ['src/dev/config-diff.js#diffConfig'],
  check: judge(
    'names-keys',
    (e) => e.kind === 'keys' && e.changed.length <= 6,
    (r) => r.keys,
  ),
  calibrations: [
    {
      name: 'keys come back unsorted',
      law: 'names-keys',
      history: { constructed: 'added removed changed unsorted' },
      corrupt: (trace) => replaceResult(trace, (r) => ({ keys: [...(r.keys as Array<string>)].reverse() })),
    },
    {
      name: 'an unchanged key is listed',
      law: 'names-keys',
      history: { constructed: 'nested and array edit' },
      corrupt: (trace) => replaceResult(trace, (r) => ({ keys: [...(r.keys as Array<string>), 'z'] })),
    },
  ],
})

oracleProperty({
  id: 'config-diff/groups-keys',
  law: {
    statement:
      'For every pair of loaded configs with more than six changed keys, diffConfig lists the distinct first two segments of the changed keys, in order of first appearance in ascending key order.',
    authority: AUTHORITY,
    limits:
      'Six-versus-seven is the only threshold exercised; the order of groups is derived from the code.',
  },
  histories,
  resolve,
  model: expectedDiff,
  reached: (plan, _trace, expected) => reachedStates(plan, expected),
  driver: drive,
  owns: ['src/dev/config-diff.js#diffConfig'],
  check: judge(
    'groups-keys',
    (e) => e.kind === 'keys' && e.changed.length > 6,
    (r) => r.keys,
  ),
  calibrations: [
    {
      name: 'seven keys are not grouped',
      law: 'groups-keys',
      history: { constructed: 'seven changes share prefixes' },
      corrupt: (trace) =>
        replaceResult(trace, () => ({
          keys: ['a.b.c', 'a.b.d', 'a.e', 'b.c.d', 'f', 'g', 'h'],
        })),
    },
  ],
})

oracleProperty({
  id: 'config-diff/details',
  law: {
    statement:
      'For every pair of loaded configs with changed keys, diffConfig gives one detail line per changed key in key order: "+ key = new", "- key (was old)" or "~ key: old → new", each value as JSON text cut to 57 characters and an ellipsis when it is longer than 60.',
    authority: AUTHORITY,
    limits:
      'Detail text is derived from the code; the README promises only the key names. An empty object renders as {}.',
  },
  histories,
  resolve,
  model: expectedDiff,
  reached: (plan, _trace, expected) => reachedStates(plan, expected),
  driver: drive,
  owns: ['src/dev/config-diff.js#diffConfig'],
  check: judge(
    'details',
    (e) => e.kind === 'keys',
    (r) => r.details,
  ),
  calibrations: [
    {
      name: 'an added key is marked as changed',
      law: 'details',
      history: { constructed: 'added removed changed unsorted' },
      corrupt: (trace) =>
        replaceResult(trace, (r) => ({
          details: (r.details as Array<string>).map((line) => line.replace(/^\+ (\S+) = /, '~ $1: ')),
        })),
    },
    {
      name: 'a value at the cut is truncated',
      law: 'details',
      history: { constructed: 'value at the cut' },
      corrupt: (trace) =>
        replaceResult(trace, (r) => ({
          details: (r.details as Array<string>).map((line) => line.replace(/s{58}"/, 's{54}…')),
        })),
    },
  ],
})

// ---------------------------------------------------------------- findNextConfig

const NAMES = ['next.config.js', 'next.config.mjs', 'next.config.ts', 'next.config.mts', 'next.config.cjs']
type Present = { present: Array<string> }
// Every subset of the five names: bounded exhaustiveness, so no constructed history is needed.
const subsets: Array<Present> = Array.from({ length: 32 }, (_, mask) => ({
  present: NAMES.filter((_n, bit) => (mask >> bit) & 1),
}))

oracleProperty({
  id: 'find-next-config/priority',
  law: {
    statement:
      'For every set of existing next.config files in a directory, findNextConfig returns the path of the one that comes first in the order js, mjs, ts, mts, cjs, or null when none exists.',
    authority:
      'Next.js CONFIG_FILES (next/dist/shared/lib/constants): js, mjs, ts, then mts; cjs is kept last as a fallback.',
    limits: 'Regular files only (a directory named next.config.js is not generated); the cwd is a fresh temp directory.',
  },
  histories: { enumerated: subsets, states: ['no-config', 'one-config', 'several-configs'] },
  model: (plan: Present): string | null => NAMES.find((name) => plan.present.includes(name)) ?? null,
  reached: (plan) => [
    plan.present.length === 0 ? 'no-config' : plan.present.length === 1 ? 'one-config' : 'several-configs',
  ],
  driver: (plan, observe) => {
    const dir = mkdtempSync(join(tmpdir(), 'oracle-find-'))
    try {
      for (const name of plan.present) writeFileSync(join(dir, name), '')
      const found = findNextConfig(dir) as string | null
      observe('found', found === null ? null : relative(dir, found))
    } catch (error) {
      observe('error', String(error))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
  owns: ['src/dev/config-diff.js#findNextConfig'],
  check: (_plan, trace, expected) => {
    const error = trace.find((o) => o.checkpoint === 'error')
    if (error) return violation('error', `findNextConfig threw: ${String(error.value)}`, 'priority')
    return differs('found', 'priority', trace.find((o) => o.checkpoint === 'found')?.value, expected) ?? pass
  },
  calibrations: [
    {
      name: 'the lowest-priority file wins',
      law: 'priority',
      history: { enumerated: 31 },
      corrupt: (trace) => trace.map((o) => (o.checkpoint === 'found' ? { ...o, value: 'next.config.cjs' } : o)),
    },
  ],
})

// ---------------------------------------------------------------- loadConfigSnapshot
//
// Law: for every next.config module of a supported shape, `loadConfigSnapshot`
// resolves `config` as the module's config in the loader's JSON form (a function
// becomes `[fn name:length]`, a RegExp and a BigInt their text, `undefined`
// properties vanish; a function export is called with the dev-server phase and
// awaited; a lone `default` key is unwrapped), and `config` is absent when the
// module throws, does not parse or does not exist. `text` is the source with
// comments, whitespace, trailing separators before a closer and quote style
// removed, and '' for a missing file (README: `next.config.ts` keys need Node
// 22.6+, which is the strip-types flag the loader passes).
//
// The model never reads the written source. It reads the value spec that the
// driver rendered: expected config is the spec's JSON, expected text is the
// spec rendered in the one minimal style with its whitespace removed.

type Spec =
  | { t: 'n'; v: number }
  | { t: 's'; v: string }
  | { t: 'b'; v: boolean }
  | { t: 'null' }
  | { t: 'undef' }
  | { t: 'fn'; head: string; tail: string } // source is head + tail; a `;` may sit between
  | { t: 're'; src: string }
  | { t: 'big'; v: number }
  | { t: 'cwd' }
  | { t: 'env' }
  | { t: 'arr'; items: Array<Spec> }
  | { t: 'obj'; entries: Array<{ k: string; v: Spec }> }
type Form =
  | 'esm'
  | 'cjs'
  | 'cjs-js'
  | 'ts'
  | 'mts'
  | 'esm-fn'
  | 'esm-async-fn'
  | 'default-key'
  | 'default-sibling'
  | 'throws'
  | 'syntax-error'
  | 'unterminated-string'
  | 'never-settles'
  | 'slow'
  | 'missing'
type Style = {
  layout: 'compact' | 'indented'
  quote: 'single' | 'double' | 'backtick'
  trailing: boolean // a comma before each closer
  comments: boolean
  semi: boolean // a semicolon at the end of the file
  tail: 'none' | 'line' | 'block' // a comment at the end of the file
}
type LoadPlan = { name: string; form: Form; value: Spec; style: Style }

const FORMS: Array<Form> = ['esm', 'cjs', 'cjs-js', 'ts', 'mts', 'esm-fn', 'esm-async-fn', 'default-key', 'default-sibling', 'throws', 'syntax-error', 'unterminated-string', 'never-settles', 'slow', 'missing']
const EXT: Record<Form, string> = {
  esm: 'mjs', cjs: 'cjs', 'cjs-js': 'js', ts: 'ts', mts: 'mts', 'esm-fn': 'mjs',
  'esm-async-fn': 'mjs', 'default-key': 'mjs', 'default-sibling': 'mjs', throws: 'mjs', 'syntax-error': 'mjs', 'unterminated-string': 'mjs', 'never-settles': 'mjs', slow: 'mjs', missing: 'mjs',
}
const MINIMAL: Style = { layout: 'compact', quote: 'single', trailing: false, comments: false, semi: false, tail: 'none' }
const STYLES: Array<Style> = [
  MINIMAL,
  { layout: 'indented', quote: 'double', trailing: true, comments: true, semi: true, tail: 'line' },
  { layout: 'compact', quote: 'backtick', trailing: true, comments: false, semi: false, tail: 'block' },
]

// Strings that a scanner can get wrong: comment markers, whitespace, both quote
// characters, and backslashes (including one at the very end, before the closing quote).
const HAZARDS = ['https://a.com/x', '// not a comment', '/* not one */', 'a  b', ' edge ', "it's", 'say "hi"', 'back\\slash', 'ends\\', '`tick`']
const o = (...entries: Array<[string, Spec]>): Spec => ({ t: 'obj', entries: entries.map(([k, v]) => ({ k, v })) })
const RICH: Spec = o(
  ['a', { t: 'n', v: 1 }],
  ['b', { t: 's', v: 'x' }],
  ['c', { t: 'b', v: true }],
  ['d', { t: 'null' }],
  ['e', { t: 'undef' }],
  ['f', { t: 'fn', head: '() => 1', tail: '' }],
  ['g', { t: 'fn', head: 'function () { return 22', tail: ' }' }],
  ['h', { t: 're', src: '/x+/gi' }],
  ['i', { t: 'big', v: 12 }],
  ['j', { t: 'arr', items: [{ t: 'n', v: 2 }, { t: 'fn', head: '() => 3', tail: '' }, { t: 's', v: 'y' }] }],
  ['k', o(['l', { t: 'n', v: 3 }], ['m', o(['n', { t: 's', v: 'z' }])])],
  ['r', { t: 'arr', items: HAZARDS.map((v): Spec => ({ t: 's', v })) }],
  ['p', { t: 'cwd' }],
  ['q', { t: 'env' }],
)
const SIMPLE: Spec = o(['a', { t: 'n', v: 1 }])
const EMPTY: Spec = o()

const loadHistories: Array<LoadPlan> = [
  ...FORMS.filter((form) => form !== 'slow').flatMap((form) =>
    STYLES.map((style, i) => ({ name: `${form} style ${i}`, form, value: RICH, style })),
  ),
  { name: 'simple value', form: 'esm', value: SIMPLE, style: MINIMAL },
  { name: 'empty value', form: 'esm', value: EMPTY, style: MINIMAL },
]
// The slow module costs the loader's whole 8-second timeout, so it runs once. It sits at
// index 1 because the determinism test reruns every spacing-th history, from index 0.
loadHistories.splice(1, 0, { name: 'slow style 0', form: 'slow', value: RICH, style: MINIMAL })

// A source is a list of pieces: `code` is kept (minus whitespace), `fmt` is formatting that
// the text must forget (whitespace, comments, trailing separators), and `str` is a string
// literal whose inner text is kept as written. The model's expected text is the code and
// strings alone; no scanner is involved.
type Piece = { k: 'code' | 'fmt'; t: string } | { k: 'str'; inner: string; q: string; open?: boolean }
const code = (t: string): Piece => ({ k: 'code', t })
const fmt = (t: string): Piece => ({ k: 'fmt', t })

function literal(v: string, style: Style): Piece {
  const q = style.quote === 'single' ? "'" : style.quote === 'double' ? '"' : '`'
  return { k: 'str', q, inner: v.split('\\').join('\\\\').split(q).join('\\' + q) }
}

function render(spec: Spec, style: Style, depth = 0): Array<Piece> {
  const nl = style.layout === 'indented'
  const pad = (n: number): Piece => fmt(nl ? '\n' + '    '.repeat(n) : '')
  const sep = (parts: Array<Array<Piece>>, open: string, close: string, endComment: boolean): Array<Piece> => {
    if (parts.length === 0) return [code(open + close)]
    const out: Array<Piece> = [code(open)]
    if (style.comments) out.push(fmt(" /*/ it's c */ "))
    parts.forEach((part, i) => {
      if (i > 0) out.push(code(','))
      out.push(pad(depth + 1), ...part)
    })
    if (style.trailing) out.push(fmt(','))
    if (endComment && nl) out.push(fmt(' // end "x" it\'s\n'))
    out.push(pad(depth), code(close))
    return out
  }
  switch (spec.t) {
    case 'n': return [code(String(spec.v))]
    case 's': return [literal(spec.v, style)]
    case 'b': return [code(String(spec.v))]
    case 'null': return [code('null')]
    case 'undef': return [code('undefined')]
    case 'fn': return [code(spec.head), ...(style.trailing && spec.tail ? [fmt(';')] : []), code(spec.tail)]
    case 're': return [code(spec.src)]
    case 'big': return [code(`${spec.v}n`)]
    case 'cwd': return [code('process.cwd()')]
    case 'env': return [code('process.env.NODE_ENV')]
    case 'arr': return sep(spec.items.map((item) => render(item, style, depth + 1)), '[', ']', false)
    case 'obj':
      return sep(
        spec.entries.map(({ k, v }) => [code(`${k}:`), fmt(' '), ...render(v, style, depth + 1)]),
        '{',
        '}',
        true,
      )
  }
}

function pieces(plan: LoadPlan, style: Style): Array<Piece> {
  const v = render(plan.value, style)
  const wrap = (before: string, after = ''): Array<Piece> => [code(before), ...v, ...(after ? [code(after)] : [])]
  const fnTail = ', phase, ctx: ctx.defaultConfig })'
  let body: Array<Piece>
  switch (plan.form) {
    case 'esm': body = wrap('export default '); break
    case 'cjs':
    case 'cjs-js': body = wrap('module.exports = '); break
    case 'ts':
    case 'mts': body = wrap('const config: Record<string, unknown> = ', '\nexport default config'); break
    case 'esm-fn': body = wrap('export default (phase, ctx) => ({ ...', fnTail); break
    case 'esm-async-fn': body = wrap('export default async (phase, ctx) => ({ ...', fnTail); break
    case 'default-key': body = wrap('export default { default: ', ' }'); break
    case 'default-sibling': body = wrap('export default { default: ', ', extra: 1 }'); break
    case 'throws': body = wrap("throw new Error('boom')\nexport default "); break
    case 'syntax-error': body = wrap('export default ', ' }'); break
    // The scanner closes a string that runs to the end of the file; the file does not parse.
    case 'unterminated-string': return [code('export default {a: '), { k: 'str', q: "'", inner: 'oops', open: true }]
    case 'never-settles': body = wrap('await new Promise(() => {})\nexport default '); break
    case 'slow': body = wrap('await new Promise((resolve) => setTimeout(resolve, 9000))\nexport default '); break
    case 'missing': return []
  }
  if (style.semi) body.push(fmt(';;'))
  if (style.tail === 'line') body.push(fmt('\n// tail it\'s'))
  // An unterminated block comment is legal at the end of a file that does not parse anyway.
  if (style.tail === 'block') body.push(fmt(plan.form === 'syntax-error' ? '\n/* tail it\'s' : "\n/* tail it's */"))
  return body
}

const source = (plan: LoadPlan): string =>
  pieces(plan, plan.style).map((x) => (x.k === 'str' ? x.q + x.inner + (x.open ? '' : x.q) : x.t)).join('')

// The loader's JSON form of one spec. `name` is what a function takes from the
// property it is assigned to; inside an array it has none.
function jsonOf(spec: Spec, name: string, style: Style): unknown {
  switch (spec.t) {
    case 'n': case 's': case 'b': return spec.v
    case 'null': return null
    case 'undef': return undefined
    case 'fn': {
      const semi = style.trailing && spec.tail ? 1 : 0
      return `[fn ${name === '' ? 'anonymous' : name}:${spec.head.length + semi + spec.tail.length}]`
    }
    case 're': return spec.src
    case 'big': return String(spec.v)
    case 'cwd': return '<dir>'
    case 'env': return 'development'
    case 'arr': return spec.items.map((item) => jsonOf(item, '', style) ?? null)
    case 'obj': {
      const out: Record<string, unknown> = {}
      for (const { k, v } of spec.entries) {
        const j = jsonOf(v, k, style)
        if (j !== undefined) out[k] = j
      }
      return out
    }
  }
}

function expectedLoad(plan: LoadPlan): { config: unknown; text: string } {
  const text = pieces(plan, plan.style)
    .map((x) => (x.k === 'str' ? `'${x.inner}'` : x.k === 'code' ? x.t.replace(/\s+/g, '') : ''))
    .join('')
  const loaded = jsonOf(plan.value, '', plan.style) as Record<string, unknown>
  const config =
    ['throws', 'syntax-error', 'unterminated-string', 'never-settles', 'slow', 'missing'].includes(plan.form)
      ? null
      : plan.form === 'esm-fn' || plan.form === 'esm-async-fn'
        ? { ...loaded, phase: 'phase-development-server', ctx: {} }
        : plan.form === 'default-sibling'
          ? { default: loaded, extra: 1 }
          : loaded
  return { config, text }
}

const hasLeaf = (spec: Spec, t: Spec['t']): boolean =>
  spec.t === t ||
  (spec.t === 'arr' && spec.items.some((item) => hasLeaf(item, t))) ||
  (spec.t === 'obj' && spec.entries.some(({ v }) => hasLeaf(v, t)))

const loadStates = [
  ...FORMS.map((form) => `form:${form}`),
  'formatted-source',
  'function-value',
  'regexp-value',
  'bigint-value',
  'undefined-value',
  'process-state',
  'nested-object',
  'empty-config',
]

const loaderCommon = {
  reached: (plan: LoadPlan): Array<string> => [
    `form:${plan.form}`,
    ...(plan.style !== MINIMAL && plan.form !== 'missing' ? ['formatted-source'] : []),
    ...(hasLeaf(plan.value, 'fn') ? ['function-value'] : []),
    ...(hasLeaf(plan.value, 're') ? ['regexp-value'] : []),
    ...(hasLeaf(plan.value, 'big') ? ['bigint-value'] : []),
    ...(hasLeaf(plan.value, 'undef') ? ['undefined-value'] : []),
    ...(hasLeaf(plan.value, 'cwd') && hasLeaf(plan.value, 'env') ? ['process-state'] : []),
    ...(plan.value.t === 'obj' && plan.value.entries.some(({ v }) => v.t === 'obj') ? ['nested-object'] : []),
    ...(plan.value === EMPTY ? ['empty-config'] : []),
  ],
  model: expectedLoad,
  timeout: 20000,
  driver: async (plan: LoadPlan, observe: (checkpoint: string, value: unknown) => void) => {
    const dir = mkdtempSync(join(tmpdir(), 'oracle-load-'))
    try {
      const file = join(dir, `next.config.${EXT[plan.form]}`)
      if (plan.form !== 'missing') writeFileSync(file, source(plan))
      const snap = (await loadConfigSnapshot(file)) as { text: string; config?: unknown }
      // The child's cwd is the directory itself; the real path is not the plan's.
      const shown = JSON.stringify(snap.config ?? null).split(realpathSync(dir)).join('<dir>')
      observe('config', JSON.parse(shown))
      observe('text', snap.text)
    } catch (error) {
      observe('error', String(error))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
}

const loadCheck =
  (law: string, checkpoint: 'config' | 'text') =>
  (_plan: LoadPlan, trace: ReadonlyArray<Observation>, expected: { config: unknown; text: string }): Verdict => {
    const error = trace.find((x) => x.checkpoint === 'error')
    if (error) return violation('error', `loadConfigSnapshot threw: ${String(error.value)}`, law)
    const actual = trace.find((x) => x.checkpoint === checkpoint)?.value
    return differs(checkpoint, law, actual, expected[checkpoint]) ?? pass
  }
const at = (name: string): number => loadHistories.findIndex((h) => h.name === name)
const corruptAt = (checkpoint: string, value: unknown) => (trace: ReadonlyArray<Observation>) =>
  trace.map((x) => (x.checkpoint === checkpoint ? { ...x, value } : x))

oracleProperty({
  ...loaderCommon,
  histories: { enumerated: loadHistories, states: loadStates },
  owns: ['src/dev/config-diff.js#loadConfigSnapshot'],
  id: 'load-config-snapshot/config',
  law: {
    statement:
      'For every next.config module that loads, loadConfigSnapshot resolves its config in the loader JSON form (functions as [fn name:length], RegExp and BigInt as text, undefined properties dropped, a function export called with the dev-server phase, a lone default key unwrapped); when the module throws, fails to parse or is missing, config is absent.',
    authority:
      'README.md: "Node.js 22.6 or later is needed to show which next.config.ts keys changed." The JSON form is derived from the LOADER in src/dev/config-diff.js.',
    limits:
      'One rich value, a simple one and an empty one across eleven module shapes; the 8-second timeout, a config that never settles, and a CommonJS-only .js with a package.json type are not exercised.',
  },
  check: loadCheck('load-config', 'config'),
  calibrations: [
    {
      name: 'a function value is reported with the wrong length',
      law: 'load-config',
      history: { enumerated: at('esm style 0') },
      corrupt: corruptAt('config', { a: 1 }),
    },
    {
      name: 'a throwing module still yields a config',
      law: 'load-config',
      history: { enumerated: at('throws style 0') },
      corrupt: corruptAt('config', {}),
    },
  ],
})

oracleProperty({
  ...loaderCommon,
  // Without the slow module, which costs the loader's whole timeout and judges no text.
  histories: {
    enumerated: loadHistories.filter((h) => h.form !== 'slow'),
    states: loadStates.filter((state) => state !== 'form:slow'),
  },
  owns: ['src/dev/config-diff.js#loadConfigSnapshot'],
  id: 'load-config-snapshot/text',
  law: {
    statement:
      'For every next.config module, loadConfigSnapshot resolves text equal to the source with comments and whitespace outside strings removed, string delimiters turned into single quotes and their inner text kept as written, a separator before a closer and semicolons at the end of the file dropped, and the empty string when the file is missing.',
    authority:
      'README.md: "the restart message ... says the edit was formatting only". The normalization is derived from `normalize` in src/dev/config-diff.js.',
    limits:
      'Strings hold comment markers, whitespace, both quote characters and backslashes, but no `${}`; no `;` between statements; no regular expression holding quotes; the text only decides the outcome when no config loaded.',
  },
  check: loadCheck('load-text', 'text'),
  calibrations: [
    {
      name: 'a commented source keeps its comment in the text',
      law: 'load-text',
      history: { enumerated: at('esm style 1') },
      corrupt: (trace) =>
        trace.map((x) => (x.checkpoint === 'text' ? { ...x, value: `${String(x.value)}//end` } : x)),
    },
    {
      name: 'a missing file has text',
      law: 'load-text',
      history: { enumerated: at('missing style 0') },
      corrupt: corruptAt('text', 'x'),
    },
  ],
})
