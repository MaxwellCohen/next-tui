// Full-screen dev TUI: folded logs above, status panel pinned at the bottom,
// single-key shortcuts and browsable views (logs, error, requests, routes, info, help).
import { renderUnicodeCompact } from 'uqr'
import { openUrl, copyText, strip } from '../utils.js'
import { scanRoutes } from './routes.js'

// ---------- palette (256-color, tuned per theme) ----------
const light = (process.env.NEXT_TUI_THEME || '').toLowerCase() === 'light'
const P = light
  ? { fg: 235, accent: 31, green: 28, yellow: 136, red: 160, magenta: 127, blue: 25, orange: 166, gray: 243, dim: 248, rule: 250, sel: 254, key: 253, pillFg: 255 }
  : { fg: 252, accent: 81, green: 114, yellow: 221, red: 203, magenta: 176, blue: 75, orange: 215, gray: 245, dim: 240, rule: 238, sel: 236, key: 237, pillFg: 234 }
const fg = (n) => (s) => `\x1b[38;5;${n}m${s}\x1b[39m`
const bg = (n) => (s) => `\x1b[48;5;${n}m${s}\x1b[49m`
const c = {
  bold: (s) => `\x1b[1m${s}\x1b[22m`, italic: (s) => `\x1b[3m${s}\x1b[23m`,
  fg: fg(P.fg), accent: fg(P.accent), green: fg(P.green), yellow: fg(P.yellow), red: fg(P.red), magenta: fg(P.magenta),
  blue: fg(P.blue), orange: fg(P.orange), gray: fg(P.gray), dim: fg(P.dim), rule: fg(P.rule),
  pill: (color, s) => `\x1b[48;5;${color}m\x1b[38;5;${P.pillFg}m\x1b[1m ${s} \x1b[22m\x1b[39m\x1b[49m`,
  key: (s) => `\x1b[48;5;${P.key}m\x1b[38;5;${P.fg}m\x1b[1m ${s} \x1b[22m\x1b[39m\x1b[49m`,
  sel: (s) => { const b = `\x1b[48;5;${P.sel}m`; return b + s.replaceAll('\x1b[0m', '\x1b[0m' + b).replaceAll('\x1b[49m', b) + '\x1b[49m' },
}
const METHOD_COLOR = { GET: c.blue, POST: c.green, PUT: c.orange, PATCH: c.orange, DELETE: c.red, HEAD: c.gray, OPTIONS: c.gray }
const statusColor = (n) => (n >= 500 ? c.red : n >= 400 ? c.yellow : n >= 300 ? c.accent : c.green)
const speedColor = (ms) => (ms >= 1500 ? c.red : ms >= 500 ? c.yellow : ms >= 100 ? c.fg : c.gray)

// ---------- width-aware string helpers ----------
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/y
const isWide = (cp) => (cp >= 0x1100 && (cp <= 0x115f || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1faff) || (cp >= 0x20000 && cp <= 0x3fffd)))
const EMOJI = /\p{Emoji_Presentation}/u
// terminal cell width of one code point: 0 for combining/zero-width, 2 for wide CJK and emoji, else 1
function cw(ch) {
  const cp = ch.codePointAt(0)
  if (cp < 0x300) return 1
  if ((cp <= 0x36f) || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0xfe00 && cp <= 0xfe0f) || cp === 0x20e3 || (cp >= 0xe0100 && cp <= 0xe01ef)) return 0
  return isWide(cp) || (cp >= 0x2300 && EMOJI.test(ch)) ? 2 : 1
}
const vlen = (s) => { let n = 0; for (const ch of strip(s)) n += cw(ch); return n }
function trunc(s, w) {
  if (w <= 0) return ''
  if (vlen(s) <= w) return s
  let out = '', n = 0, i = 0
  while (i < s.length) {
    ANSI_RE.lastIndex = i
    const m = ANSI_RE.exec(s)
    if (m) { out += m[0]; i += m[0].length; continue }
    const ch = String.fromCodePoint(s.codePointAt(i))
    const chw = cw(ch)
    if (n + chw > w - 1) { out += '…'; break }
    out += ch; n += chw; i += ch.length
  }
  return out + '\x1b[0m'
}
const padR = (s, w) => s + ' '.repeat(Math.max(0, w - vlen(s)))
const padL = (s, w) => ' '.repeat(Math.max(0, w - vlen(s))) + s
function wrap(text, w) {
  if (w < 8) return [text]
  const out = []
  for (const line of String(text).split('\n')) {
    let cur = '', n = 0
    for (const ch of line) {
      const chw = cw(ch)
      if (n + chw > w) { out.push(cur); cur = ''; n = 0 }
      cur += ch; n += chw
    }
    out.push(cur)
  }
  return out
}
const hhmmss = (d) => d.toTimeString().slice(0, 8)
const fmt = (ms) => (ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : ms >= 10 ? `${Math.round(ms)}ms` : `${ms.toFixed(1)}ms`)
const ago = (d) => { const s = Math.round((Date.now() - d) / 1000); return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : `${Math.floor(s / 3600)}h ago` }
const FRAMEWORK = /node_modules|next\/dist|node:internal|<anonymous>|\[turbopack\]/
const isFrame = (l) => /^\s*at /.test(l)
function dedent(lines) {
  const ind = Math.min(...lines.filter((l) => l.trim()).map((l) => l.match(/^\s*/)[0].length))
  return Number.isFinite(ind) && ind > 0 ? lines.map((l) => l.slice(ind)) : lines
}
const isCode = (l) => /^\s*>?\s*\d+\s*\|/.test(l) || /^\s*\|/.test(l)

// icons + styles per entry kind (also used for the exit summary)
const ICON = {
  ready: (s) => c.green('✓ ') + c.green(s), compiled: (s) => c.green('✓ ') + c.gray(s), compile: (s) => c.accent('◌ ') + c.gray(s),
  req: (s) => c.dim('→ ') + s, 'req-warn': (s) => c.yellow('→ ') + s, 'req-error': (s) => c.red('→ ') + s,
  warn: (s) => c.yellow('▲ ') + c.yellow(s), error: (s) => c.red('✖ ') + c.bold(c.red(s)), restart: (s) => c.magenta('↻ ') + c.magenta(s.replace(/^↻\s*/, '')),
  info: (s) => c.dim('› ') + s, notice: (s) => c.accent('◆ ') + s,
}
const SPIN = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
const LOG_FILTERS = ['all', 'warnings+', 'errors']
const REQ_FILTERS = ['all', '4xx + 5xx', '5xx']
const SEG_COLORS = [P.blue, P.magenta, P.green, P.orange, P.accent, P.yellow]
const TIPS = [
  ['n', 'see every request and where its time went'], ['p', 'browse your pages and route handlers'], ['i', 'show a QR code for opening the app on your phone'],
  ['e', 'jump to the last error'], ['/', 'search inside any list view'], ['R', 'restart with a clean .next cache'], ['y', 'copy the app URL'],
]

export function runTui(session, opts = {}) {
  const S = session.s
  // injectable for tests/fuzzing
  const out = opts.out || process.stdout
  const input = opts.input || process.stdin
  const sys = { openUrl: opts.openUrl || openUrl, copyText: opts.copyText || copyText, kill: opts.kill || ((pid, sig) => process.kill(pid, sig)) }
  const ui = {
    view: 'main', stack: [], timestamps: true, mainScroll: 0, flash: null, flashT: null,
    v: {}, rowMap: [], routes: null, tick: 0, tip: Math.floor(Math.random() * TIPS.length),
  }
  const vs = (name = ui.view) => (ui.v[name] ||= { sel: -1, topItem: 0, query: '', searching: false, filter: 0, scroll: 0, showFramework: false })
  const reqById = () => { const m = new Map(); for (const r of session.requests) m.set(r.id, r); return m }

  // ---------- data selectors ----------
  const logItems = () => {
    const st = vs('logs'), q = st.query.toLowerCase()
    return session.entries.filter((e) => {
      if (st.filter === 1 && !/warn|error/.test(e.kind)) return false
      if (st.filter === 2 && !/error/.test(e.kind)) return false
      if (!q) return true
      // cache the lowercased text; extra lines only ever get appended
      const sig = e.text.length + ':' + e.extra.length
      if (e._lcSig !== sig) { e._lc = (e.text + '\n' + e.extra.join('\n')).toLowerCase(); e._lcSig = sig }
      return e._lc.includes(q)
    })
  }
  const reqItems = () => {
    const st = vs('requests'), q = st.query.toLowerCase()
    return session.requests.filter((r) => {
      if (st.filter === 1 && r.status < 400) return false
      if (st.filter === 2 && r.status < 500) return false
      return !q || `${r.method} ${r.path} ${r.status}`.toLowerCase().includes(q)
    })
  }
  const ROUTE_GROUPS = [['page', 'Pages'], ['api', 'Route handlers'], ['layout', 'Layouts'], ['proxy', 'Proxy'], ['middleware', 'Middleware'], ['instrumentation', 'Instrumentation']]
  const routeItems = () => {
    ui.routes ||= scanRoutes(session.cwd)
    const q = vs('routes').query.toLowerCase()
    const items = ui.routes.filter((r) => !q || `${r.type} ${r.path} ${r.file}`.toLowerCase().includes(q))
    const order = Object.fromEntries(ROUTE_GROUPS.map(([k], i) => [k, i]))
    return items.sort((a, b) => (order[a.type] ?? 9) - (order[b.type] ?? 9) || a.path.localeCompare(b.path))
  }

  // ---------- row builders ----------
  const TIME_W = 10
  const timeCol = (d, prev) => {
    if (!ui.timestamps) return ''
    const t = hhmmss(d)
    return prev === t ? ' '.repeat(TIME_W) : c.dim(t) + '  '
  }
  // mini stacked bar of the request's timing segments (next.js / proxy / app code)
  function miniBar(r, width) {
    const segs = r.timings.length ? r.timings : [{ ms: r.totalMs }]
    const total = segs.reduce((a, s) => a + s.ms, 0) || 1
    let out = '', used = 0
    segs.forEach((s, i) => {
      const n = i === segs.length - 1 ? width - used : Math.round((s.ms / total) * width)
      if (n > 0) { out += fg(SEG_COLORS[i % SEG_COLORS.length])('▬'.repeat(n)); used += n }
    })
    return out
  }
  function reqLine(e, r, w, pathW) {
    // aligned columns: → GET    200  /path        123ms  ▬▬▬▬▬▬▬▬ ×3
    const m = (METHOD_COLOR[r.method] || c.fg)(padR(r.method, 6))
    const st = statusColor(r.status)(String(r.status))
    const count = e.count > 1 ? c.dim(` ×${e.count}`) : ''
    const dur = speedColor(r.totalMs)(padL(r.total, 7))
    const pw = Math.min(pathW, Math.max(8, w - 2 - 7 - 5 - 8 - 14))
    const icon = r.status >= 500 ? c.red('→ ') : r.status >= 400 ? c.yellow('→ ') : c.dim('→ ')
    const bar = w - 2 - 7 - 5 - pw - 8 >= 14 ? '  ' + miniBar(r, 10) : ''
    return icon + m + ' ' + st + '  ' + padR(trunc(r.path, pw), pw) + dur + bar + count
  }
  function entryRows(e, w, prevTime, { expanded = false, maxExtra = Infinity, reqs } = {}) {
    const tc = timeCol(e.time, prevTime)
    const iw = w - vlen(tc)
    // restart: a full-width divider so server sessions are easy to tell apart
    if (e.kind === 'restart') {
      const label = ` ↻ ${e.text.replace(/^↻\s*/, '')} `
      const line = c.magenta('──') + c.bold(c.magenta(trunc(label, iw - 6))) + c.rule('─'.repeat(Math.max(0, iw - 2 - vlen(trunc(label, iw - 6)))))
      const rows = [tc + line]
      for (const d of e.extra.slice(0, 4)) rows.push(' '.repeat(vlen(tc) + 2) + c.gray(trunc(d, iw - 2)))
      if (e.extra.length > 4) rows.push(' '.repeat(vlen(tc) + 2) + c.dim(`… ${e.extra.length - 4} more`))
      return rows
    }
    const r = e.reqId && e.kind.startsWith('req') && reqs?.get(e.reqId)
    if (r) return [tc + reqLine(e, r, iw, ui.pathW || 30)]
    if (e.kind === 'notice') return [tc + trunc(ICON.notice(e.text), iw), ...e.extra.map((x) => ' '.repeat(vlen(tc) + 2) + x)]
    const suffix = (e.count > 1 ? ` ×${e.count}` : '') + (e.extra.length && !expanded ? `  +${e.extra.length} lines` : '')
    const rows = [tc + trunc(ICON[e.kind](e.text) + c.dim(suffix), iw)]
    if (expanded && e.extra.length) {
      const gutterColor = e.kind === 'error' ? c.red : e.kind === 'warn' ? c.yellow : c.dim
      const indent = ' '.repeat(vlen(tc)) + gutterColor('│ ')
      let lines = dedent(e.extra), folded = 0
      while (lines.length && /^\s*\d+\s*\|\s*$/.test(lines[lines.length - 1])) lines = lines.slice(0, -1)
      if (!vs('error').showFramework && /error/.test(e.kind)) {
        const keep = []
        for (const l of lines) { if (isFrame(l) && FRAMEWORK.test(l)) folded++; else keep.push(l) }
        lines = keep
      }
      const wrapped = lines.flatMap((l) => (isCode(l) ? [trunc(l, iw - 2)] : wrap(l, iw - 2)).map((x) => [x, l]))
      for (const [x, src] of wrapped.slice(0, maxExtra)) rows.push(indent + (isCode(src) ? (/^\s*>/.test(src) || /\^/.test(src) ? c.red(x) : c.gray(x)) : isFrame(src) ? c.dim(x) : x))
      if (wrapped.length > maxExtra) rows.push(indent + c.dim(`… ${wrapped.length - maxExtra} more lines · press e for the full error`))
      if (folded) rows.push(indent + c.dim(`… ${folded} framework frames folded`))
    }
    return rows
  }

  // ---------- views ----------
  function startupCard(w, qr = null) {
    const step = (done, active, label, val) => {
      const icon = done ? c.green('✓') : active ? c.accent(SPIN[ui.tick % SPIN.length]) : c.dim('○')
      const text = done ? label : active ? c.bold(label) : c.dim(label)
      return `${icon}  ${padR(text, 26)}${val ? c.gray(val) : ''}`
    }
    const spawned = !!S.firstOutputAt, config = !!S.configMs || !!S.readyIn, ready = !!S.readyIn, first = S.reqs > 0
    const lines = [
      c.bold('▲ ') + c.bold('next-tui') + c.dim('  ·  ') + c.gray(S.appName), '',
      step(spawned, !spawned, 'Spawning next dev', spawned ? fmt(S.firstOutputAt - S.startedAt) : ''),
      step(config, spawned && !config, 'Loading next.config', S.configMs),
      step(ready, config && !ready, 'Starting server', S.readyIn),
      step(first, ready && !first, 'Waiting for first request', ''), '',
      ready ? `${c.gray('Open')} ${c.bold(c.accent(S.local))} ${c.gray('to compile your first page.')}` : c.dim('Hang tight…'),
      c.gray('Press ') + c.key('?') + c.gray(' for shortcuts.'),
    ]
    // a QR code for the public URL sits to the right of the steps when there's room
    let body = lines
    const lw = Math.max(...lines.map(vlen))
    if (qr && w >= lw + vlen(qr.lines[0] || '') + 14) {
      const right = [c.gray('Scan to open'), ...qr.lines]
      const n = Math.max(lines.length, right.length), off = Math.max(0, Math.floor((n - lines.length) / 2))
      body = Array.from({ length: n }, (_, i) => padR(lines[i - off] ?? '', lw + 4) + (right[i] ?? ''))
    }
    const bw = Math.max(...body.map(vlen)) + 6
    const left = ' '.repeat(Math.max(2, Math.floor((w - bw) / 2)))
    return [c.rule('╭' + '─'.repeat(bw - 2) + '╮'), ...body.map((l) => c.rule('│') + '  ' + padR(l, bw - 4) + c.rule('│')), c.rule('╰' + '─'.repeat(bw - 2) + '╯')].map((l) => left + l)
  }

  function mainBody(w, h) {
    const lastErr = session.entries.findLast((e) => e.kind === 'error' && e.extra.length)
    const reqs = reqById()
    ui.pathW = Math.min(48, Math.max(16, ...session.requests.slice(-200).map((r) => vlen(r.path) + 2)))
    const showCard = S.reqs === 0 && !session.requests.length && S.status !== 'exited'
    const qrNote = showCard && session.entries.findLast((e) => e.kind === 'notice' && /^scan to open/.test(e.text))
    const entries = showCard ? session.entries.filter((e) => !['ready', 'compiled', 'compile'].includes(e.kind) && e !== qrNote) : session.entries
    // build rows from the newest entry backwards, only as many as the viewport (plus scroll) needs
    const need = h + ui.mainScroll + 1
    const chunks = []
    let count = 0
    for (let i = entries.length - 1; i >= 0 && count < need; i--) {
      const e = entries[i]
      const r = entryRows(e, w, i > 0 ? hhmmss(entries[i - 1].time) : '', { expanded: e === lastErr, maxExtra: 8, reqs })
      chunks.push([e, r]); count += r.length
    }
    const rows = [], heads = []
    for (let j = chunks.length - 1; j >= 0; j--) { heads[rows.length] = chunks[j][0]; rows.push(...chunks[j][1]) }
    const more = chunks.length < entries.length
    if (showCard) {
      const card = startupCard(w, qrNote && { lines: qrNote.extra })
      const room = Math.max(0, h - rows.length - card.length)
      return { rows: [...Array(Math.floor(room / 2)).fill(''), ...card, ...Array(Math.ceil(room / 2)).fill(''), ...rows].slice(-h), title: '' }
    }
    if (!rows.length) rows.push(c.dim('  no logs yet'))
    ui.mainScroll = Math.min(ui.mainScroll, Math.max(0, rows.length - h + (more ? 1 : 0)))
    const end = rows.length - ui.mainScroll, start = Math.max(0, end - h)
    const view = rows.slice(start, end)
    if (heads[start]) view[0] = entryRows(heads[start], w, '', { expanded: heads[start] === lastErr, maxExtra: 8, reqs })[0]
    return { rows: view, title: ui.mainScroll ? `↑ ${ui.mainScroll} lines` : '', hint: ui.mainScroll ? 'esc to follow' : '' }
  }

  // list rows may be strings (part of the item) or { text, header: true } (not selectable)
  // list rows may be strings (part of the item) or { text } (a group header, not selectable).
  // Only the items around the viewport are rendered, so long lists stay cheap.
  function listBody(w, h, items, renderItem, name) {
    const st = vs(name)
    if (st.trims !== session.trims) { st.trims = session.trims; st.sel = -1; st.topItem = 0 } // old items were dropped
    if (!items.length) { ui.rowMap = []; return [] }
    if (st.sel < 0 || st.sel >= items.length) st.sel = items.length - 1
    const cache = new Map()
    const rowsOf = (i) => { if (!cache.has(i)) cache.set(i, renderItem(items[i], i, i === st.sel, items[i - 1])); return cache.get(i) }
    let top = Math.max(0, Math.min(st.topItem ?? 0, st.sel))
    // scroll down just enough that the selected item fits
    let acc = rowsOf(st.sel).length, k = st.sel
    while (k > top && acc + rowsOf(k - 1).length <= h) { k--; acc += rowsOf(k).length }
    if (k > top) top = k
    // at the end of the list, pull earlier items in to fill the viewport
    let fill = 0
    for (let i = top; i < items.length && fill < h; i++) fill += rowsOf(i).length
    while (top > 0 && fill + rowsOf(top - 1).length <= h) { top--; fill += rowsOf(top).length }
    st.topItem = top
    const rows = [], owner = []
    for (let i = top; i < items.length && rows.length < h; i++) {
      for (const x of rowsOf(i)) {
        if (typeof x === 'object') { rows.push(x.text); owner.push(-1); continue }
        rows.push(i === st.sel ? c.sel(padR(c.accent('▌') + x.slice(1), w)) : x); owner.push(i)
      }
    }
    ui.rowMap = owner.slice(0, h)
    return rows.slice(0, h)
  }


  function filterTitle(name, names) {
    const st = vs(name)
    return (st.filter ? ` · ${c.yellow(names[st.filter])}` : '') + (st.query || st.searching ? ` · ${c.accent('/' + st.query)}${st.searching ? c.accent('▌') : ''}` : '')
  }
  const empty = (msg, sub) => ['', '  ' + c.gray(msg), ...(sub ? ['  ' + c.dim(sub)] : [])]

  function logsBody(w, h) {
    const items = logItems()
    const reqs = reqById()
    const rows = items.length ? listBody(w, h, items, (e, i, sel, prev) => entryRows(e, w - 1, prev && hhmmss(prev.time), { expanded: sel, reqs }).map((r) => ' ' + r), 'logs')
      : empty('No matching logs.', vs('logs').query ? 'Press / to change the search.' : '')
    return { rows, title: `Logs ${c.dim(items.length)}${filterTitle('logs', LOG_FILTERS)}`, hint: 'enter details · f filter · / search' }
  }

  function detailBody(h, lines, name) {
    const st = vs(name)
    st.scroll = Math.max(0, Math.min(st.scroll, Math.max(0, lines.length - h)))
    return lines.slice(st.scroll, st.scroll + h)
  }
  const kv = (k, v, kw = 14) => '  ' + c.gray(padR(k, kw)) + v

  function logDetail(w, h) {
    const items = logItems(), st = vs('logs')
    syncSel(st, items)
    const e = items[st.sel]
    if (!e) return { rows: empty('That entry is no longer in the log.'), title: 'Log' }
    const r = e.reqId && session.requests.find((x) => x.id === e.reqId)
    const lines = ['', '  ' + ICON[e.kind](c.bold(e.text)), '',
      kv('Time', `${e.time.toLocaleTimeString()} ${c.dim('· ' + ago(e.time))}`),
      ...(e.count > 1 ? [kv('Repeated', `×${e.count}`)] : []),
      ...(r ? [kv('Request', `${r.method} ${r.path} ${statusColor(r.status)(r.status)}`)] : []),
      ...(e.extra.length ? ['', ...e.extra.flatMap((l) => wrap(l, w - 4)).map((l) => '  ' + c.dim('│ ') + l)] : [])]
    return { rows: detailBody(h, lines, 'log'), title: `Log ${c.dim(`${st.sel + 1}/${items.length}`)}`, hint: '←/→ previous/next · y copy' }
  }

  function errorBody(w, h) {
    const e = session.lastError()
    if (!e) return { rows: ['', '', `  ${c.green('✓')} ${c.bold('No errors so far.')}`, '', '  ' + c.gray('Errors from the server and your code show up here with their code frame and stack.')], title: 'Last error' }
    const st = vs('error')
    const req = e.reqId && session.requests.find((r) => r.id === e.reqId)
    const msg = [], code = [], stack = []
    let folded = 0
    for (const l of dedent(e.extra)) {
      if (isCode(l)) code.push(l)
      else if (isFrame(l)) { if (!st.showFramework && FRAMEWORK.test(l)) folded++; else stack.push(l.trim()) }
      else if (!/^https:\/\/nextjs\.org/.test(l) && l.trim()) msg.push(l)
    }
    while (code.length && /^\s*\d+\s*\|\s*$/.test(code[code.length - 1])) code.pop()
    const codeIndent = Math.min(...code.filter((l) => l.trim()).map((l) => l.match(/^\s*/)[0].length))
    if (Number.isFinite(codeIndent)) code.forEach((l, i) => { code[i] = l.slice(codeIndent) })
    const docs = e.extra.find((l) => /^https:\/\/nextjs\.org/.test(l))
    const loc = (stack[0]?.match(/\(([^)]+:\d+:\d+)\)/) || e.text.match(/(\.\/\S+:\d+:\d+)/) || [])[1]
    const lines = ['', '  ' + c.pill(P.red, 'ERROR') + '  ' + c.bold(trunc(e.text, w - 12)),
      '  ' + c.gray([req && `${req.method} ${req.path} → ${req.status}`, e.time.toLocaleTimeString(), ago(e.time), e.count > 1 && `×${e.count}`, e.digest && `digest ${e.digest}`].filter(Boolean).join(c.dim(' · '))), '']
    for (const m of msg) lines.push(...wrap(m.trim(), w - 4).map((x) => '  ' + x))
    if (code.length) {
      const bw = Math.min(w - 4, Math.max(40, ...code.map((l) => vlen(l) + 4)))
      const title = loc ? ` ${loc} ` : ''
      if (msg.length) lines.push('')
      lines.push('  ' + c.rule('╭─') + c.accent(title) + c.rule('─'.repeat(Math.max(0, bw - 3 - vlen(title))) + '╮'))
      for (const l of code) {
        const hot = /^\s*>/.test(l) || /^\s*\|\s*\^/.test(l)
        const x = trunc(l, bw - 4)
        lines.push('  ' + c.rule('│ ') + padR(hot ? c.red(x) : c.gray(x), bw - 4) + c.rule(' │'))
      }
      lines.push('  ' + c.rule('╰' + '─'.repeat(bw - 2) + '╯'))
    }
    if (stack.length || folded) {
      lines.push('', '  ' + c.bold('Stack'))
      for (const s of stack) lines.push('  ' + c.dim('│ ') + trunc(s.replace(/^at /, c.dim('at ')).replace(/\(([^)]+)\)/, (_, p) => c.accent(`(${p})`)), w - 6))
      if (folded) lines.push('  ' + c.dim(`│ … ${folded} framework frames hidden · press a to show`))
    }
    if (docs) lines.push('', '  ' + c.gray('Docs ') + c.accent(docs))
    return { rows: detailBody(h, lines, 'error'), title: 'Last error', hint: 'y copy · a framework frames' }
  }

  function reqRow(r, w, maxMs, header = false) {
    const tw = ui.timestamps ? TIME_W : 0
    const need = ui.reqPathW || 24
    const pathW = Math.max(10, Math.min(need, w - tw - 7 - 6 - 9 - 14))
    const barW = Math.max(0, Math.min(40, w - tw - 7 - 6 - 1 - pathW - 9 - 4))
    if (header) return c.dim(' ' + (tw ? padR('TIME', tw) : '') + padR('METHOD', 7) + padR('STATUS', 6) + ' ' + padR('PATH', pathW) + padL('DURATION', 9) + '  ' + (barW ? 'TIME SPENT' : ''))
    const bar = barW ? miniBar(r, Math.max(1, Math.round((r.totalMs / (maxMs || 1)) * barW))) : ''
    return ' ' + (tw ? c.dim(padR(hhmmss(r.time), tw)) : '') + (METHOD_COLOR[r.method] || c.fg)(padR(r.method, 7)) + statusColor(r.status)(padR(String(r.status), 6)) + ' ' +
      padR(trunc(r.path, pathW), pathW) + speedColor(r.totalMs)(padL(r.total, 9)) + '  ' + bar
  }
  function requestsBody(w, h) {
    const items = reqItems()
    const maxMs = Math.max(1, ...items.map((r) => r.totalMs))
    ui.reqPathW = Math.max(16, ...items.map((r) => vlen(r.path) + 3))
    if (!items.length) return { rows: empty(session.requests.length ? 'No requests match.' : 'No requests yet.', session.requests.length ? '' : `Open ${S.local || 'the app'} and they'll show up here.`), title: `Requests ${c.dim(0)}${filterTitle('requests', REQ_FILTERS)}` }
    const rows = [reqRow(null, w, 0, true), ...listBody(w, h - 1, items, (r) => [reqRow(r, w, maxMs)], 'requests')]
    ui.rowMap = [-1, ...ui.rowMap]
    const slow = items.filter((r) => r.totalMs >= 500).length, errs = items.filter((r) => r.status >= 400).length
    return { rows, title: `Requests ${c.dim(items.length)}${filterTitle('requests', REQ_FILTERS)}`, hint: [errs && c.yellow(`${errs} failed`), slow && c.yellow(`${slow} slow`), 'enter trace'].filter(Boolean).join(c.dim(' · ')) }
  }

  function requestDetail(w, h) {
    const items = reqItems(), st = vs('requests')
    syncSel(st, items)
    const r = items[st.sel]
    if (!r) return { rows: empty('That request is no longer in the list.'), title: 'Request' }
    const lines = ['', '  ' + c.pill(r.status >= 500 ? P.red : r.status >= 400 ? P.yellow : P.green, r.status) + '  ' + c.bold((METHOD_COLOR[r.method] || c.fg)(r.method) + ' ' + r.path) + '  ' + speedColor(r.totalMs)(c.bold(r.total)),
      '  ' + c.gray(`${r.time.toLocaleTimeString()} · ${ago(r.time)} · request #${r.id}`), '']
    const segs = r.timings.length ? r.timings : [{ label: 'total', ms: r.totalMs }]
    const total = r.totalMs || segs.reduce((a, s) => a + s.ms, 0) || 1
    const lw = Math.max(...segs.map((s) => s.label.length), 5) + 2
    const barW = Math.max(10, Math.min(60, w - lw - 16))
    // stacked overview bar
    let stacked = ''
    segs.forEach((s, i) => { stacked += fg(SEG_COLORS[i % SEG_COLORS.length])('█'.repeat(Math.max(1, Math.round((s.ms / total) * barW)))) })
    lines.push('  ' + c.bold('Where the time went'), '', '  ' + padR('', lw + 2) + padR(stacked, barW + 1) + ' ' + c.bold(padL(r.total, 7)), '')
    // waterfall
    let offset = 0
    segs.forEach((s, i) => {
      const start = Math.round((offset / total) * barW), len = Math.max(1, Math.round((s.ms / total) * barW))
      const pct = Math.round((s.ms / total) * 100)
      const track = c.rule('·'.repeat(Math.min(start, barW))) + fg(SEG_COLORS[i % SEG_COLORS.length])('█'.repeat(Math.min(len, barW - Math.min(start, barW) || 1)))
      lines.push('  ' + fg(SEG_COLORS[i % SEG_COLORS.length])('■ ') + padR(s.label, lw) + padR(track, barW + 1) + ' ' + c.fg(padL(fmt(s.ms), 7)) + c.dim(padL(`${pct}%`, 5)))
      offset += s.ms
    })
    lines.push('  ' + padR('', lw + 2) + c.dim('0' + padL(r.total, barW - 1)))
    const logs = r.logIds.map((id) => session.entries.find((e) => e.id === id)).filter(Boolean)
    const compiles = logs.filter((e) => e.kind === 'compile' || e.kind === 'compiled')
    if (compiles.length) { lines.push('', '  ' + c.bold('Compilation')); for (const e of compiles) lines.push('  ' + c.dim('│ ') + ICON[e.kind](e.text)) }
    const other = logs.filter((e) => !compiles.includes(e))
    lines.push('', '  ' + c.bold('Logs') + c.dim(' printed while handling this request'))
    if (!other.length) lines.push('  ' + c.dim('│ none'))
    for (const e of other) { lines.push('  ' + c.dim('│ ') + ICON[e.kind](e.text)); for (const x of e.extra.slice(0, 12)) lines.push('  ' + c.dim('│   ') + c.gray(x)) }
    return { rows: detailBody(h, lines, 'request'), title: `Request ${c.dim(`${st.sel + 1}/${items.length}`)}`, hint: '←/→ previous/next · o open · y copy' }
  }

  function routesBody(w, h) {
    const items = routeItems()
    if (!items.length) return { rows: empty('No app/ or pages/ directory found.'), title: 'Routes' }
    const pw = Math.min(44, Math.max(12, ...items.map((r) => r.path.length)) + 3)
    const counts = Object.fromEntries(ROUTE_GROUPS.map(([k]) => [k, items.filter((r) => r.type === k).length]))
    const methodPill = (m) => (METHOD_COLOR[m] || c.fg)(m)
    const hasMethods = items.some((r) => r.methods.length)
    const rows = listBody(w, h, items, (r, i, sel, prev) => {
      const out = []
      if (!prev || prev.type !== r.type) {
        const label = (ROUTE_GROUPS.find(([k]) => k === r.type) || [, r.type])[1]
        if (prev) out.push({ text: '' })
        out.push({ text: '  ' + c.bold(label) + ' ' + c.dim(counts[r.type] ?? '') })
      }
      const path = r.path.replace(/(\[[^\]]+\])/g, (m) => c.yellow(m))
      const tags = [r.methods.map(methodPill).join(' '), r.slot && c.gray(r.slot), r.intercept && c.gray('intercepting'), r.router === 'pages' && r.type !== 'api' && c.dim('pages router')].filter(Boolean).join('  ')
      out.push('    ' + padR(path, pw) + (hasMethods ? padR(tags, 14) : tags ? tags + '  ' : '') + c.dim(r.file))
      return out
    }, 'routes')
    return { rows, title: `Routes ${c.dim(`${counts.page} pages · ${counts.api} handlers`)}`, hint: 'enter/o open in browser · y copy URL · ctrl-r rescan' }
  }

  function infoBody(w, h) {
    const pub = session.publicURL()
    const qrTarget = pub || S.network || S.local
    const up = Math.round((Date.now() - S.sessionStartedAt) / 1000)
    const section = (t) => '  ' + c.bold(t)
    const left = [
      '', section('Versions'), kv('Next.js', c.bold(S.version || '?')), kv('Bundler', S.bundler || '?'), kv('React', opts.versions?.react || '?'), kv('Node.js', process.version), kv('Package mgr', opts.versions?.pm || '?'),
      '', section('URLs'), kv('Local', c.accent(S.local || '…')), kv('Network', S.network || c.dim('not exposed · use --public')), kv('Public', pub ? c.green(pub) : c.dim('none · use --tunnel')),
      '', section('Session'), kv('App', S.appName), kv('Directory', trunc(session.cwd.replace(process.env.HOME || '\0', '~'), 48)),
      kv('Processes', `next-tui ${process.pid} · next ${session.child?.pid ?? '–'}`), kv('Uptime', `${Math.floor(up / 60)}m ${up % 60}s`), kv('Restarts', String(S.restarts)),
      kv('Startup', [S.configMs && `config ${S.configMs}`, S.readyIn && `ready ${S.readyIn}`, S.firstCompile && `first page ${S.firstCompile.replace(/^.*in /, '')}`].filter(Boolean).join(c.dim(' · ')) || '…'),
      ...(S.envFiles ? [kv('Env files', S.envFiles)] : []), ...(S.experiments.length ? [kv('Experiments', S.experiments.join(', '))] : []),
      ...(opts.extraInfo || []).map(([k, v]) => kv(k, v)),
    ]
    let qr = []
    if (qrTarget) {
      try { qr = renderUnicodeCompact(qrTarget, { border: 1 }).split('\n') } catch {}
      qr = ['', '  ' + c.bold('Scan to open'), '  ' + c.dim(trunc(qrTarget, 40)), '', ...qr.map((l) => '  ' + l)]
      if (!pub && !S.network) qr.push('', '  ' + c.dim('Local URL only works on this machine.'), '  ' + c.dim('Use --public or --tunnel for phones.'))
    }
    const lw = 66
    let lines
    if (qr.length && w >= lw + 34) {
      lines = []
      for (let i = 0; i < Math.max(left.length, qr.length); i++) lines.push(padR(left[i] || '', lw) + (qr[i] || ''))
    } else lines = [...left, ...qr]
    return { rows: detailBody(h, lines, 'info'), title: 'Info', hint: 'y copy URL · Y copy as table' }
  }
  const infoText = () => {
    const rows = [['Next.js', S.version], ['Bundler', S.bundler], ['React', opts.versions?.react], ['Node', process.version], ['Package manager', opts.versions?.pm],
      ['Local', S.local], ['Network', S.network], ['Public', session.publicURL()], ['Directory', session.cwd]].filter(([, v]) => v)
    return '| Name | Value |\n| --- | --- |\n' + rows.map(([k, v]) => `| ${k} | ${v} |`).join('\n')
  }

  const HELP = [
    ['Server', [['r', 'restart'], ['R', 'restart with clean cache'], ['o', 'open in browser'], ['y', 'copy URL'], ['c', 'clear logs + requests'], ['t', 'take over other next dev']]],
    ['Views', [['i', 'info + QR code'], ['l', 'log history'], ['e', 'last error'], ['n', 'requests + timings'], ['p', 'pages + routes'], ['?', 'this help']]],
    ['In a view', [['↑ ↓', 'move'], ['enter', 'open'], ['← →', 'previous / next'], ['/', 'search'], ['f', 'filter'], ['y Y', 'copy row / all'], ['esc', 'back']]],
    ['Anywhere', [['T', 'toggle timestamps'], ['g G', 'top / bottom'], ['PgUp PgDn', 'page'], ['q', 'quit']]],
  ]
  function helpBody(w, h) {
    const card = ([title, keys]) => { const kw = Math.max(...keys.map(([k]) => k.length)) + 3; return [c.bold(c.accent(title)), '', ...keys.map(([k, d]) => padR(c.key(k), kw) + ' ' + c.gray(d))] }
    const cards = HELP.map(card)
    const colW = 40, cols = Math.max(1, Math.min(2, Math.floor((w - 4) / colW)))
    const lines = ['']
    for (let i = 0; i < cards.length; i += cols) {
      const group = cards.slice(i, i + cols)
      const n = Math.max(...group.map((g) => g.length))
      for (let j = 0; j < n; j++) lines.push('  ' + group.map((g) => padR(g[j] || '', colW)).join(''))
      lines.push('')
    }
    lines.push('  ' + c.dim('Mouse: scroll and click to select in list views.'))
    return { rows: detailBody(h, lines, 'help'), title: 'Keyboard shortcuts' }
  }

  // ---------- panel ----------
  function panel(w) {
    ui.tick++
    const spin = SPIN[ui.tick % SPIN.length]
    const pill = {
      starting: c.pill(P.yellow, `${spin} STARTING`), ready: c.pill(P.green, '● READY'), compiling: c.pill(P.accent, `${spin} COMPILING`),
      error: c.pill(P.red, '✖ ERROR'), restarting: c.pill(P.magenta, `${spin} RESTARTING`), exited: c.pill(P.gray, '■ STOPPED'),
    }[S.status]
    const elapsed = ((Date.now() - S.startedAt) / 1000).toFixed(1)
    const stage = /starting|restarting|compiling/.test(S.status) && S.stage ? ' ' + c.gray(`${S.stage}${S.status === 'compiling' ? '' : ` · ${elapsed}s`}`) : ''
    const left = ` ${c.bold('▲ Next.js')} ${c.gray(S.version || '')}${S.bundler ? c.dim(' · ') + c.gray(S.bundler) : ''}  ${pill}${stage}`
    const stats = [
      S.readyIn && c.gray('ready ') + c.fg(S.readyIn), `${c.fg(S.reqs)} ${c.gray('req')}`,
      S.warns ? c.yellow(`${S.warns} warn`) : null, S.errs ? c.red(`${S.errs} err`) : null,
    ].filter(Boolean).join(c.dim(' · '))
    const right = stats + '  ' + c.dim(S.appName) + ' '
    const l1 = vlen(left) + vlen(right) + 1 <= w ? left + ' '.repeat(w - vlen(left) - vlen(right)) + right : trunc(left, w)
    const pub = session.publicURL()
    const l2 = trunc(` ${c.accent('➜')} ${c.gray('Local')}   ${S.local ? c.bold(c.accent(S.local)) : c.dim('…')}` + (S.network ? `   ${c.gray('Network')} ${c.fg(S.network)}` : '') + (pub ? `   ${c.gray('Public')} ${c.green(pub)}` : ''), w)
    const tip = TIPS[ui.tip % TIPS.length]
    const l3 = trunc(S.restart
      ? ` ${c.magenta('↻')} ${c.gray('restarted ' + ago(S.restart.time))} ${c.dim('·')} ${c.magenta(S.restart.reason)}`
      : ` ${c.dim('✦')} ${c.dim('tip: press')} ${c.gray(tip[0])} ${c.dim('to ' + tip[1])}`, w)
    return [l1, l2, l3, ui.flash ? toastLine(w) : keysLine(w)]
  }
  function toastLine(w) {
    const { msg, kind } = ui.flash
    return trunc(' ' + c.pill(kind === 'error' ? P.red : kind === 'info' ? P.accent : P.green, (kind === 'error' ? '✖ ' : kind === 'info' ? '◆ ' : '✓ ') + msg), w)
  }
  function keysLine(w) {
    const sets = {
      main: [['r', 'restart'], ['o', 'open'], ['y', 'copy'], ['i', 'info'], ['l', 'logs'], ['e', 'error'], ['n', 'requests'], ['p', 'routes'], ['c', 'clear'], ['?', 'help'], ['q', 'quit']],
      list: [['esc', 'back'], ['↑↓', 'select'], ['enter', 'open'], ['/', 'search'], ['f', 'filter'], ['y', 'copy'], ['Y', 'copy all'], ['?', 'help']],
      detail: [['esc', 'back'], ['←→', 'prev/next'], ['↑↓', 'scroll'], ['y', 'copy'], ['?', 'help']],
      other: [['esc', 'back'], ['↑↓', 'scroll'], ['y', 'copy'], ['q', 'quit']],
    }
    const set = [...(ui.view === 'main' ? sets.main : ['logs', 'requests', 'routes'].includes(ui.view) ? sets.list : ['log', 'request'].includes(ui.view) ? sets.detail : sets.other)]
    if (ui.view === 'routes') set.splice(1, 1)
    if (S.conflictPid && ui.view === 'main') set.unshift(['t', `take over pid ${S.conflictPid}`])
    if (S.errs && ui.view === 'main') { const i = set.findIndex(([k]) => k === 'e'); if (i > 0) set.splice(i, 1, ['e', c.red('error')]) }
    let line = ''
    for (const [a, b] of set) { const add = (line ? '  ' : ' ') + c.key(a) + ' ' + (strip(b) === b ? c.gray(b) : b); if (vlen(line + add) > w) break; line += add }
    return line
  }

  // ---------- frame ----------
  function render() {
    const w = out.columns || 80, h = out.rows || 24
    if (w < 40 || h < 10) { out.write('\x1b[H\x1b[2J' + c.yellow('Terminal too small for next-tui') + '\r\n' + c.gray(`${w}×${h} — needs at least 40×10. q quits.`)); return }
    const p = panel(w)
    const bodyH = h - p.length - 1
    const body = {
      main: () => mainBody(w, bodyH), logs: () => logsBody(w, bodyH), log: () => logDetail(w, bodyH), error: () => errorBody(w, bodyH),
      requests: () => requestsBody(w, bodyH), request: () => requestDetail(w, bodyH), routes: () => routesBody(w, bodyH),
      info: () => infoBody(w, bodyH), help: () => helpBody(w, bodyH),
    }[ui.view]()
    if (!['logs', 'requests', 'routes'].includes(ui.view)) ui.rowMap = []
    const rows = body.rows.slice(0, bodyH)
    const pad = Array(Math.max(0, bodyH - rows.length)).fill('')
    const content = ui.view === 'main' ? [...pad, ...rows] : [...rows, ...pad]
    ui.bodyOffset = ui.view === 'main' ? pad.length : 0
    // rule between body and panel: view title on the left, contextual hint on the right
    const t = body.title ? ` ${body.title} ` : ''
    const hint = body.hint ? ` ${body.hint} ` : ''
    const tw = vlen(t), hw = vlen(hint)
    const rule = tw + hw + 6 <= w
      ? c.rule('──') + c.bold(t) + c.rule('─'.repeat(w - 4 - tw - hw)) + c.gray(hint) + c.rule('──')
      : c.rule('──') + c.bold(trunc(t, w - 4)) + c.rule('─'.repeat(Math.max(0, w - 2 - Math.min(tw, w - 4))))
    const frame = [...content.map((r) => trunc(r, w)), rule, ...p].map((l) => l + '\x1b[0m\x1b[K').join('\r\n')
    out.write('\x1b[?2026h\x1b[H' + frame + '\x1b[J\x1b[?2026l')
  }
  let pending = null
  const schedule = () => { if (!pending) pending = setTimeout(() => { pending = null; render() }, 24) }
  session.on('change', schedule)

  function flash(msg, kind = 'ok') { ui.flash = { msg, kind }; clearTimeout(ui.flashT); ui.flashT = setTimeout(() => { ui.flash = null; schedule() }, 1800); schedule() }
  function go(view) {
    if (view === ui.view) return back()
    if (view === 'routes') ui.routes = null
    ui.stack.push(ui.view); ui.view = view
    if (view === 'error') vs('error').scroll = 0
    setMouse(view !== 'main')
    schedule()
  }
  function back() { ui.view = ui.stack.pop() || 'main'; if (ui.view === 'main') ui.stack = []; setMouse(ui.view !== 'main'); schedule() }
  let mouseOn = false
  function setMouse(on) { if (on === mouseOn) return; mouseOn = on; out.write(on ? '\x1b[?1000h\x1b[?1006h' : '\x1b[?1000l\x1b[?1006l') }

  function copy(text, what) {
    if (!text) return flash('nothing to copy', 'error')
    const limit = 64 * 1024
    let t = text
    if (t.length > limit) { t = t.slice(-limit); t = t.slice(t.indexOf('\n') + 1); what += ' (newest rows only)' }
    sys.copyText(t) ? flash(`copied ${what}`) : flash('clipboard unavailable', 'error')
  }
  const entryText = (e) => [`${hhmmss(e.time)} ${e.text}${e.count > 1 ? ` ×${e.count}` : ''}`, ...e.extra].join('\n')
  const reqText = (r) => `${hhmmss(r.time)} ${r.method} ${r.path} ${r.status} ${r.total}${r.raw ? ` (${r.raw})` : ''}`

  // ---------- input ----------
  function listMove(name, items, d) {
    const st = vs(name)
    st.sel = Math.max(0, Math.min(items.length - 1, st.sel + d))
    st.selId = items[st.sel]?.id
  }
  // detail views follow the selected item by id, so trimming old items can't swap what's shown
  function syncSel(st, items) {
    if (st.selId === undefined) { st.selId = items[st.sel]?.id; return }
    const i = items.findIndex((x) => x.id === st.selId)
    st.sel = i >= 0 ? i : -1
  }
  function onKey(k) {
    const view = ui.view
    const st = vs(view === 'log' ? 'logs' : view === 'request' ? 'requests' : view)
    if (k === '\u0003') return opts.onQuit?.()
    if (['logs', 'requests', 'routes'].includes(view) && st.searching) {
      if (k === '\r' || k === '\x1b') st.searching = false
      else if (k === '\x7f' || k === '\b') st.query = st.query.slice(0, -1)
      else if (k.length === 1 && k >= ' ') st.query += k
      st.sel = -1; st.topItem = 0
      return schedule()
    }
    if (k === '\u0003' || k === 'q') return opts.onQuit?.()
    const items = view === 'logs' || view === 'log' ? logItems() : view === 'requests' || view === 'request' ? reqItems() : view === 'routes' ? routeItems() : []
    const h = (out.rows || 24) - 6
    switch (k) {
      case 'r': session.restart('manual'); return flash('restarting…', 'info')
      case 'R': session.restart('manual, cache cleared', { clean: true }); return flash('restarting with a clean .next cache…', 'info')
      case 'o':
        if (view === 'routes' || view === 'request') {
          const it = items[st.sel]
          if (it && S.local) { if (it.dynamic) return flash('dynamic route: open a concrete URL instead', 'error'); sys.openUrl(S.local.replace(/\/$/, '') + it.path); return flash(`opening ${it.path}`, 'info') }
        }
        sys.openUrl(session.publicURL() || S.local || 'http://localhost:3000'); return flash(`opening ${session.publicURL() || S.local}`, 'info')
      case 'y': {
        if (view === 'logs' || view === 'log') { const e = items[st.sel]; return e ? copy(entryText(e), 'log entry') : flash('nothing selected', 'error') }
        if (view === 'requests' || view === 'request') { const r = items[st.sel]; return r ? copy(reqText(r), 'request') : flash('nothing selected', 'error') }
        if (view === 'routes') { const r = items[st.sel]; return r ? copy(S.local.replace(/\/$/, '') + r.path, 'route URL') : flash('nothing selected', 'error') }
        if (view === 'error') { const e = session.lastError(); return e ? copy(entryText(e), 'error') : flash('no error to copy', 'error') }
        return copy(session.publicURL() || S.local, session.publicURL() || S.local)
      }
      case 'Y':
        if (view === 'logs') return copy(items.map(entryText).join('\n'), `${items.length} log entries`)
        if (view === 'requests') return copy(items.map(reqText).join('\n'), `${items.length} requests`)
        if (view === 'routes') return copy(items.map((r) => `${r.type}\t${r.path}\t${r.file}`).join('\n'), `${items.length} routes`)
        if (view === 'info') return copy(infoText(), 'info table')
        return
      case 'i': return go('info')
      case 'l': return go('logs')
      case 'e': return go('error')
      case 'n': return go('requests')
      case 'p': return go('routes')
      case '?': case 'h': return go('help')
      case 'T': ui.timestamps = !ui.timestamps; return schedule()
      case 'c': session.clear(); ui.mainScroll = 0; ui.tip++; for (const v of Object.values(ui.v)) Object.assign(v, { sel: -1, topItem: 0, scroll: 0 }); out.write('\x1b[2J'); return flash('cleared')
      case 't':
        if (!S.conflictPid) return
        try { sys.kill(S.conflictPid, 'SIGTERM') } catch {}
        flash(`stopped pid ${S.conflictPid}, taking over…`, 'info')
        S.conflictPid = 0
        return setTimeout(() => session.restart('took over existing dev server'), 800)
      case 'a': if (view === 'error') { vs('error').showFramework = !vs('error').showFramework; return schedule() } return
      case '\x12': if (view === 'routes') { ui.routes = null; flash('routes rescanned') } return schedule()
      case '/': if (['logs', 'requests', 'routes'].includes(view)) { st.searching = true; st.query = ''; return schedule() } return
      case 'f':
        if (view === 'logs') st.filter = (st.filter + 1) % LOG_FILTERS.length
        else if (view === 'requests') st.filter = (st.filter + 1) % REQ_FILTERS.length
        st.sel = -1; st.topItem = 0
        return schedule()
      case '\x1b': case '\x7f': return view === 'main' ? (ui.mainScroll = 0, schedule()) : back()
      case '\r':
        if (view === 'logs' && items[st.sel]) { st.selId = items[st.sel].id; vs('log').scroll = 0; return go('log') }
        if (view === 'requests' && items[st.sel]) { st.selId = items[st.sel].id; vs('request').scroll = 0; return go('request') }
        if (view === 'routes') return onKey('o')
        return
      case '\x1b[D': case '\x1b[C': {
        const d = k === '\x1b[C' ? 1 : -1
        if (view === 'log' || view === 'request') { listMove(view === 'log' ? 'logs' : 'requests', items, d); vs(view).scroll = 0; return schedule() }
        return
      }
      case '\x1b[A': case 'k': case '\x1b[B': case 'j': case '\x1b[5~': case '\x1b[6~': case 'g': case 'G': {
        const d = { '\x1b[A': -1, k: -1, '\x1b[B': 1, j: 1, '\x1b[5~': -h, '\x1b[6~': h, g: -1e9, G: 1e9 }[k]
        if (view === 'main') ui.mainScroll = Math.max(0, ui.mainScroll - d)
        else if (['logs', 'requests', 'routes'].includes(view)) listMove(view, items, d)
        else { const sv = vs(view); sv.scroll = Math.max(0, sv.scroll + d) }
        return schedule()
      }
    }
    const m = k.match(/^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/)
    if (m) {
      const [b, , y, type] = [+m[1], +m[2], +m[3], m[4]]
      if (b === 64) return onKey('\x1b[A')
      if (b === 65) return onKey('\x1b[B')
      if (b === 0 && type === 'M' && ui.rowMap.length) {
        const idx = ui.rowMap[y - 1 - (ui.bodyOffset || 0)]
        if (idx !== undefined && idx >= 0) { if (st.sel === idx) return onKey('\r'); st.sel = idx; return schedule() }
      }
    }
  }

  // ---------- terminal setup ----------
  out.write('\x1b[?1049h\x1b[?25l\x1b[?2004h\x1b[H\x1b[2J')
  input.setRawMode(true)
  input.setEncoding('utf8')
  input.resume()
  const tokenize = (str) => (str.match(/\x1b\[<\d+;\d+;\d+[Mm]|\x1b\[[0-9;]*[~A-Za-z]|\x1bO[A-D]|\x1b[^[]|[\s\S]/gu) || [])
    .map((k) => (/^\x1bO[A-D]$/.test(k) ? '\x1b[' + k[2] : k)) // application-cursor-mode arrows
  let held = '', heldTimer = null
  const onPaste = (text) => {
    // pasted text is never treated as shortcuts; it only goes into an active search box
    const st = vs(ui.view)
    if (['logs', 'requests', 'routes'].includes(ui.view) && st.searching) { st.query += text.replace(/[\r\n\x00-\x1f]+/g, ' ').slice(0, 200); st.sel = -1; st.topItem = 0; schedule() }
  }
  input.on('data', (d) => {
    let str = held + d
    held = ''
    clearTimeout(heldTimer)
    str = str.replace(/\x1b\[200~([\s\S]*?)\x1b\[201~/g, (_, text) => { onPaste(text); return '' })
    const open = str.indexOf('\x1b[200~')
    if (open >= 0) {
      // paste still arriving; if its end marker never comes, treat what we have as the paste
      held = str.slice(open).slice(0, 1e6); str = str.slice(0, open)
      heldTimer = setTimeout(() => { const h = held; held = ''; onPaste(h.replace('\x1b[200~', '')) }, 800)
    }
    else {
      // an escape sequence split across reads: hold it briefly instead of treating ESC as "back"
      const partial = str.match(/\x1b(\[[0-9;<]*|O)?$/)
      if (partial) {
        held = partial[0]; str = str.slice(0, partial.index)
        heldTimer = setTimeout(() => { const h = held; held = ''; for (const k of tokenize(h)) onKey(k) }, 40)
      }
    }
    for (const k of tokenize(str)) onKey(k)
  })
  out.on('resize', () => { out.write('\x1b[2J'); schedule() })
  const spinner = setInterval(() => { if (/starting|compiling|restarting/.test(S.status) || (S.reqs === 0 && ui.view === 'main')) schedule() }, 100)
  spinner.unref()
  const tipTimer = setInterval(() => { ui.tip++; schedule() }, 12000)
  tipTimer.unref()
  render()

  return {
    restore() {
      clearInterval(spinner); clearInterval(tipTimer)
      setMouse(false)
      try { input.setRawMode(false) } catch {}
      clearTimeout(heldTimer)
      out.write('\x1b[?2004l\x1b[?25h\x1b[?1049l')
    },
    flash,
    _render: render,
    _onKey: onKey,
  }
}

export { ICON, hhmmss }
export const __test = { trunc, vlen, wrap, padR, padL }
