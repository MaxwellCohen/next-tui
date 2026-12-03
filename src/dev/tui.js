// Full-screen dev TUI: folded logs above, status panel pinned at the bottom,
// single-key shortcuts and browsable views (logs, error, requests, routes, info, help).
import { renderUnicodeCompact } from 'uqr'
import { openUrl, copyText, strip } from '../utils.js'
import { scanRoutes } from './routes.js'

const theme = (process.env.NEXT_TUI_THEME || '').toLowerCase() === 'light' ? 'light' : 'dark'
const sgr = (n) => (s) => `\x1b[${n}m${s}\x1b[0m`
const c = {
  dim: sgr(theme === 'light' ? 90 : 2), bold: sgr(1), inv: sgr(7), under: sgr(4),
  red: sgr(31), green: sgr(32), yellow: sgr(theme === 'light' ? 33 : 33), blue: sgr(34), magenta: sgr(35),
  cyan: sgr(theme === 'light' ? 34 : 36), gray: sgr(90), sel: (s) => { const bg = `\x1b[48;5;${theme === 'light' ? 254 : 236}m`; return bg + s.replaceAll('\x1b[0m', '\x1b[0m' + bg) + '\x1b[49m' },
}

// ---------- width-aware string helpers ----------
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/y
const isWide = (cp) => (cp >= 0x1100 && (cp <= 0x115f || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1faff) || (cp >= 0x20000 && cp <= 0x3fffd)))
const vlen = (s) => { let n = 0; for (const ch of strip(s)) n += isWide(ch.codePointAt(0)) ? 2 : 1; return n }
function trunc(s, w) {
  if (w <= 0) return ''
  if (vlen(s) <= w) return s
  let out = '', n = 0, i = 0
  while (i < s.length) {
    ANSI_RE.lastIndex = i
    const m = ANSI_RE.exec(s)
    if (m) { out += m[0]; i += m[0].length; continue }
    const ch = String.fromCodePoint(s.codePointAt(i))
    const cw = isWide(ch.codePointAt(0)) ? 2 : 1
    if (n + cw > w - 1) { out += '…'; break }
    out += ch; n += cw; i += ch.length
  }
  return out + '\x1b[0m'
}
const padR = (s, w) => s + ' '.repeat(Math.max(0, w - vlen(s)))
function wrap(text, w) {
  if (w < 8) return [text]
  const out = []
  for (const line of String(text).split('\n')) {
    let cur = '', n = 0
    for (const ch of line) {
      const cw = isWide(ch.codePointAt(0)) ? 2 : 1
      if (n + cw > w) { out.push(cur); cur = ''; n = 0 }
      cur += ch; n += cw
    }
    out.push(cur)
  }
  return out
}
const hhmmss = (d) => d.toTimeString().slice(0, 8)
const fmt = (ms) => (ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : ms >= 10 ? `${Math.round(ms)}ms` : `${ms.toFixed(1)}ms`)
const FRAMEWORK = /node_modules|next\/dist|node:internal|<anonymous>|webpack-internal:\/\/\/\(rsc\)\/\.\/node_modules|\[turbopack\]/

const ICON = {
  ready: (s) => c.green('✓ ') + s, compiled: (s) => c.green('✓ ') + c.dim(s), compile: (s) => c.cyan('○ ') + c.dim(s),
  req: (s) => c.gray('→ ') + s, 'req-warn': (s) => c.yellow('→ ' + s), 'req-error': (s) => c.red('→ ' + s),
  warn: (s) => c.yellow('⚠ ' + s), error: (s) => c.red('⨯ ' + s), restart: (s) => c.magenta(s), info: (s) => s, notice: (s) => c.cyan('◆ ') + s,
}
const SPIN = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
const LOG_FILTERS = ['all', 'warnings+', 'errors']
const REQ_FILTERS = ['all', '4xx/5xx', '5xx']

export function runTui(session, opts = {}) {
  const S = session.s
  const out = process.stdout
  const ui = {
    view: 'main', stack: [], timestamps: true, mainScroll: 0, flash: '', flashT: null,
    v: {}, // per-view state: { sel, top, query, searching, filter, scroll, showFramework }
    rowMap: [], // y -> item index (for mouse)
    routes: null, tick: 0, small: false,
  }
  const vs = (name = ui.view) => (ui.v[name] ||= { sel: -1, top: 0, query: '', searching: false, filter: 0, scroll: 0, showFramework: false })

  // ---------- data selectors ----------
  const logItems = () => {
    const st = vs('logs'), q = st.query.toLowerCase()
    return session.entries.filter((e) => {
      if (st.filter === 1 && !/warn|error/.test(e.kind)) return false
      if (st.filter === 2 && !/error/.test(e.kind)) return false
      return !q || (e.text + '\n' + e.extra.join('\n')).toLowerCase().includes(q)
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
  const routeItems = () => {
    ui.routes ||= scanRoutes(session.cwd)
    const q = vs('routes').query.toLowerCase()
    return ui.routes.filter((r) => !q || `${r.type} ${r.path} ${r.file}`.toLowerCase().includes(q))
  }

  // ---------- row builders ----------
  const timeCol = (d, prev) => {
    if (!ui.timestamps) return ''
    const t = hhmmss(d)
    return (prev === t ? ' '.repeat(8) : c.gray(t)) + '  '
  }
  function entryRow(e, w, prevTime, { expanded = false, maxExtra = Infinity } = {}) {
    const tc = timeCol(e.time, prevTime)
    const suffix = (e.count > 1 ? ` ×${e.count}` : '') + (e.extra.length && !expanded ? `  +${e.extra.length}` : '')
    const iw = w - vlen(tc)
    const rows = [tc + trunc(ICON[e.kind](e.text) + c.gray(suffix), iw)]
    if (expanded) {
      const indent = ' '.repeat(Math.max(2, vlen(tc) + 2))
      let lines = e.extra
      let folded = 0
      if (!vs('error').showFramework && e.kind.includes('error')) {
        const keep = []
        for (const l of lines) { if (/^\s*at /.test(l) && FRAMEWORK.test(l)) folded++; else keep.push(l) }
        lines = keep
      }
      const wrapped = lines.flatMap((l) => wrap(l, w - indent.length))
      for (const l of wrapped.slice(0, maxExtra)) rows.push(indent + c.dim(l))
      if (wrapped.length > maxExtra) rows.push(indent + c.gray(`… ${wrapped.length - maxExtra} more lines  (e: full error)`))
      if (folded) rows.push(indent + c.gray(`… ${folded} framework frames folded`))
    }
    return rows
  }

  // ---------- views ----------
  function mainBody(w, h) {
    const lastErr = session.entries.findLast((e) => e.kind === 'error' && e.extra.length)
    const rows = [], heads = []
    let prev = ''
    for (const e of session.entries) {
      const r = entryRow(e, w, prev, { expanded: e === lastErr, maxExtra: 8 })
      heads[rows.length] = e
      rows.push(...r)
      prev = hhmmss(e.time)
    }
    if (!rows.length) rows.push(c.gray(S.status === 'starting' ? '  waiting for next dev…' : '  no logs'))
    ui.mainScroll = Math.min(ui.mainScroll, Math.max(0, rows.length - h))
    const end = rows.length - ui.mainScroll, start = Math.max(0, end - h)
    const view = rows.slice(start, end)
    // the first visible entry always shows its timestamp, even if the row above scrolled away
    if (heads[start]) view[0] = entryRow(heads[start], w, '', { expanded: heads[start] === lastErr, maxExtra: 8 })[0]
    return { rows: view, title: ui.mainScroll ? `↑ ${ui.mainScroll} lines` : '' }
  }

  function listBody(w, h, items, renderItem, name) {
    const st = vs(name)
    if (st.sel < 0 || st.sel >= items.length) st.sel = items.length - 1
    const rows = [], owner = []
    items.forEach((it, i) => { const r = renderItem(it, i, i === st.sel, items[i - 1]); for (const x of r) { rows.push(i === st.sel ? c.sel(padR(x, w)) : x); owner.push(i) } })
    const first = owner.indexOf(st.sel), last = owner.lastIndexOf(st.sel)
    if (first < st.top) st.top = first
    if (last >= st.top + h) st.top = Math.min(first, last - h + 1)
    st.top = Math.max(0, Math.min(st.top, Math.max(0, rows.length - h)))
    ui.rowMap = owner.slice(st.top, st.top + h)
    return rows.slice(st.top, st.top + h)
  }

  function logsBody(w, h) {
    const items = logItems()
    const rows = items.length ? listBody(w, h, items, (e, i, sel, prev) => entryRow(e, w, prev && hhmmss(prev.time), { expanded: sel }), 'logs') : [c.gray('  no matching logs')]
    return { rows, title: `logs · ${items.length}${filterTitle('logs', LOG_FILTERS)}` }
  }

  function detailBody(w, h, lines, name) {
    const st = vs(name)
    st.scroll = Math.max(0, Math.min(st.scroll, Math.max(0, lines.length - h)))
    return lines.slice(st.scroll, st.scroll + h)
  }

  function logDetail(w, h) {
    const items = logItems(), st = vs('logs')
    const e = items[st.sel]
    if (!e) return { rows: [c.gray('  nothing selected')], title: 'log' }
    const lines = [ICON[e.kind](c.bold(e.text)), c.gray(`${e.time.toLocaleString()}${e.count > 1 ? ` · repeated ×${e.count}` : ''}${e.reqId ? ` · during request #${e.reqId}` : ''}`), '',
      ...e.extra.flatMap((l) => wrap(l, w - 2)).map((l) => '  ' + l)]
    return { rows: detailBody(w, h, lines, 'log'), title: `log ${st.sel + 1}/${items.length}  ←/→ prev/next` }
  }

  function errorBody(w, h) {
    const e = session.lastError()
    if (!e) return { rows: ['', c.green('  ✓ no errors so far')], title: 'last error' }
    const st = vs('error')
    let folded = 0
    const lines = []
    for (const l of e.extra) {
      if (!st.showFramework && /^\s*at /.test(l) && FRAMEWORK.test(l)) { folded++; continue }
      const style = /^\s*>\s*\d+\s*\|/.test(l) || /^\s*\|\s*\^/.test(l) ? c.red : /^\s*\d+\s*\|/.test(l) ? c.dim : /^\s*at /.test(l) ? c.gray : (x) => x
      lines.push(...wrap(l, w - 2).map((x) => '  ' + style(x)))
    }
    const req = e.reqId && session.requests.find((r) => r.id === e.reqId)
    const head = [c.red(c.bold('⨯ ' + e.text)), c.gray(`${e.time.toLocaleString()}${e.count > 1 ? ` · ×${e.count}` : ''}${req ? ` · ${req.method} ${req.path} → ${req.status}` : ''}`), '']
    const tail = folded ? ['', c.gray(`  … ${folded} framework frames folded (a: show)`)] : []
    return { rows: detailBody(w, h, [...head, ...lines, ...tail], 'error'), title: 'last error  y copy · a framework frames' }
  }

  function reqRow(r, w, maxMs, sel) {
    const sc = r.status >= 500 ? c.red : r.status >= 400 ? c.yellow : r.status >= 300 ? c.cyan : c.green
    const barW = Math.max(0, Math.min(20, w - 60))
    const bar = barW ? c.blue('▇'.repeat(Math.max(1, Math.round((r.totalMs / (maxMs || 1)) * barW)))) : ''
    const tc = ui.timestamps ? c.gray(hhmmss(r.time)) + '  ' : ''
    return [tc + padR(c.bold(r.method), 7) + ' ' + sc(r.status) + ' ' + padR(trunc(r.path, Math.max(10, w - 40 - barW)), Math.max(10, w - 40 - barW)) + ' ' + padR(r.total, 8) + ' ' + bar]
  }
  function requestsBody(w, h) {
    const items = reqItems()
    const maxMs = Math.max(1, ...items.map((r) => r.totalMs))
    const rows = items.length ? listBody(w, h, items, (r, i, sel) => reqRow(r, w, maxMs, sel), 'requests') : [c.gray('  no requests yet — open ' + (S.local || 'the app'))]
    return { rows, title: `requests · ${items.length}${filterTitle('requests', REQ_FILTERS)}` }
  }
  function requestDetail(w, h) {
    const items = reqItems(), st = vs('requests')
    const r = items[st.sel]
    if (!r) return { rows: [c.gray('  nothing selected')], title: 'request' }
    const sc = r.status >= 500 ? c.red : r.status >= 400 ? c.yellow : c.green
    const lines = [`${c.bold(r.method)} ${r.path}  ${sc(r.status)}  ${c.bold(r.total)}`, c.gray(`${r.time.toLocaleString()} · request #${r.id}`), '', c.bold('Timeline')]
    const barW = Math.max(10, w - 40)
    const segs = r.timings.length ? r.timings : [{ label: 'total', ms: r.totalMs }]
    let offset = 0
    for (const t of segs) {
      const start = Math.round((offset / (r.totalMs || 1)) * barW), len = Math.max(1, Math.round((t.ms / (r.totalMs || 1)) * barW))
      lines.push('  ' + padR(t.label, 18) + ' ' + ' '.repeat(Math.min(start, barW)) + c.blue('█'.repeat(Math.min(len, barW))) + ' ' + c.gray(fmt(t.ms)))
      offset += t.ms
    }
    const logs = r.logIds.map((id) => session.entries.find((e) => e.id === id)).filter(Boolean)
    const compiles = logs.filter((e) => e.kind === 'compile' || e.kind === 'compiled')
    if (compiles.length) { lines.push('', c.bold('Compilation')); for (const e of compiles) lines.push('  ' + ICON[e.kind](e.text)) }
    lines.push('', c.bold(`Logs during this request ${c.gray('(attributed by order)')}`))
    const other = logs.filter((e) => !compiles.includes(e))
    if (!other.length) lines.push(c.gray('  none'))
    for (const e of other) { lines.push('  ' + ICON[e.kind](e.text)); for (const x of e.extra) lines.push('      ' + c.dim(x)) }
    return { rows: detailBody(w, h, lines, 'request'), title: `request ${st.sel + 1}/${items.length}  ←/→ prev/next · o open` }
  }

  function routesBody(w, h) {
    const items = routeItems()
    const badge = { page: c.green('page'), api: c.magenta('api '), layout: c.gray('lyt '), proxy: c.cyan('prxy'), middleware: c.cyan('mdlw'), instrumentation: c.gray('inst') }
    const pw = Math.min(48, Math.max(12, ...items.map((r) => r.path.length)) + 2)
    const rows = items.length ? listBody(w, h, items, (r) => [
      '  ' + (badge[r.type] || r.type) + '  ' + padR(r.dynamic ? r.path.replace(/(\[[^\]]+\])/g, (m) => c.yellow(m)) : r.path, pw) + ' ' +
      trunc(c.gray(r.file) + (r.methods.length ? '  ' + c.magenta(r.methods.join(' ')) : '') + (r.slot ? c.gray(' ' + r.slot) : '') + (r.intercept ? c.gray(' (intercepting)') : ''), w - pw - 10),
    ], 'routes') : [c.gray('  no app/ or pages/ directory found')]
    const pages = items.filter((r) => r.type === 'page').length, apis = items.filter((r) => r.type === 'api').length
    return { rows, title: `routes · ${pages} pages · ${apis} handlers  enter/o open · ctrl-r rescan` }
  }

  function infoLines(w) {
    const pub = session.publicURL()
    const qrTarget = pub || S.network || S.local
    const kv = (k, v) => '  ' + c.gray(padR(k, 14)) + v
    const up = Math.round((Date.now() - S.sessionStartedAt) / 1000)
    const lines = [c.bold('Versions'),
      kv('Next.js', S.version || '?'), kv('Bundler', S.bundler || '?'), kv('React', opts.versions?.react || '?'), kv('Node', process.version), kv('Package mgr', opts.versions?.pm || '?'),
      '', c.bold('URLs'), kv('Local', S.local || '…'), kv('Network', S.network || c.gray('not exposed (use --public)')),
      kv('Public', pub || c.gray('none (use --tunnel or --publicURL)')),
      '', c.bold('Session'), kv('App', S.appName), kv('Directory', session.cwd), kv('TUI pid', String(process.pid)), kv('next pid', String(session.child?.pid ?? '-')),
      kv('Uptime', `${Math.floor(up / 60)}m ${up % 60}s`), kv('Restarts', String(S.restarts)),
      kv('Startup', [S.configMs && `config ${S.configMs}`, S.readyIn && `ready ${S.readyIn}`, S.firstCompile && `first page ${S.firstCompile.replace(/^.*in /, '')}`].filter(Boolean).join(' · ') || '…'),
      ...(S.envFiles ? [kv('Env files', S.envFiles)] : []), ...(S.experiments.length ? [kv('Experiments', S.experiments.join(', '))] : []),
      ...(opts.extraInfo || []).map(([k, v]) => kv(k, v)),
    ]
    if (qrTarget) {
      lines.push('', c.bold('Scan to open ') + c.gray(qrTarget))
      try { for (const l of renderUnicodeCompact(qrTarget, { border: 1 }).split('\n')) lines.push('  ' + l) } catch {}
      if (!pub && !S.network) lines.push(c.gray('  (local URL only works on this machine — use --public or --tunnel for phones)'))
    }
    return lines
  }
  const infoText = () => {
    const rows = [['Next.js', S.version], ['Bundler', S.bundler], ['React', opts.versions?.react], ['Node', process.version], ['Package manager', opts.versions?.pm],
      ['Local', S.local], ['Network', S.network], ['Public', session.publicURL()], ['Directory', session.cwd]].filter(([, v]) => v)
    return '| Name | Value |\n| --- | --- |\n' + rows.map(([k, v]) => `| ${k} | ${v} |`).join('\n')
  }

  const HELP = [
    ['r', 'restart the dev server'], ['R', 'restart with a cleared .next cache'], ['o', 'open the app in the browser'], ['y', 'copy server URL (in views: copy selected row)'],
    ['Y', 'in views: copy every row matching filter/search'], ['i', 'versions, URLs, QR code, session info'], ['l', 'browse log history'], ['e', 'show the last error in full'],
    ['n', 'browse served requests (enter: trace)'], ['p', 'browse pages and route handlers'], ['c', 'clear logs, requests and the console'], ['T', 'toggle timestamps'],
    ['t', 'take over when another next dev is running'], ['/', 'search (in views)'], ['f', 'cycle filter (in views)'], ['↑↓ j k', 'move / scroll'], ['enter', 'open selected item'],
    ['← →', 'previous / next item in detail views'], ['esc', 'back'], ['?', 'toggle this help'], ['q', 'quit'],
  ]
  const helpLines = () => ['', c.bold('  Keyboard shortcuts'), '', ...HELP.map(([k, d]) => '  ' + c.cyan(padR(k, 10)) + d)]

  function filterTitle(name, names) {
    const st = vs(name)
    return (st.filter ? ` · ${names[st.filter]}` : '') + (st.query || st.searching ? ` · /${st.query}${st.searching ? '▌' : ''}` : '')
  }

  // ---------- panel ----------
  function panel(w) {
    ui.tick++
    const badge = {
      starting: c.yellow(`${SPIN[ui.tick % SPIN.length]} Starting`), ready: c.green('● Ready'), compiling: c.cyan(`${SPIN[ui.tick % SPIN.length]} Compiling`),
      error: c.red('✖ Error'), restarting: c.magenta(`${SPIN[ui.tick % SPIN.length]} Restarting`), exited: c.gray('■ Stopped'),
    }[S.status]
    const elapsed = ((Date.now() - S.startedAt) / 1000).toFixed(1)
    const stage = S.status === 'starting' || S.status === 'restarting' ? c.gray(` ${S.stage} · ${elapsed}s`)
      : S.stage && S.status === 'ready' ? c.gray(` · ${S.stage}`) : S.stage && S.status === 'compiling' ? c.gray(` ${S.stage}`) : ''
    const left = ` ${c.bold('▲ Next.js')}${S.version ? ' ' + c.gray(S.version) : ''}${S.bundler ? c.gray(' · ' + S.bundler) : ''}   ${badge}${stage}`
    const title = trunc(left, w - vlen(S.appName) - 2)
    const l1 = title + ' '.repeat(Math.max(1, w - vlen(title) - vlen(S.appName) - 1)) + c.gray(S.appName)
    const pub = session.publicURL()
    const l2 = trunc(` ${c.cyan('➜')} ${c.gray('Local')} ${S.local ? c.bold(c.cyan(S.local)) : c.gray('…')}` + (S.network ? `  ${c.gray('Network')} ${S.network}` : '') + (pub ? `  ${c.gray('Public')} ${c.green(pub)}` : ''), w)
    const stats = [
      S.readyIn ? `ready ${S.readyIn}` : null, S.firstCompile ? `first page ${S.firstCompile.replace(/^.*in /, '')}` : null,
      `${S.reqs} req`, S.warns ? c.yellow(`${S.warns} warn`) : null, S.errs ? c.red(`${S.errs} err`) : null,
    ].filter(Boolean).join(c.gray(' · '))
    const rs = S.restart ? `   ${c.magenta('↻')} ${c.magenta(S.restart.reason)} ${c.gray(hhmmss(S.restart.time))}` : ''
    const l3 = trunc(` ${c.gray('⏱')} ${stats}${rs}`, w)
    return [l1, l2, l3, ui.flash ? ' ' + c.green(ui.flash) : keysLine(w)]
  }
  function keysLine(w) {
    const k = (key, d) => c.inv(` ${key} `) + ' ' + c.gray(d)
    const sets = {
      main: [['r', 'restart'], ['o', 'open'], ['y', 'copy url'], ['i', 'info'], ['l', 'logs'], ['e', 'error'], ['n', 'requests'], ['p', 'routes'], ['c', 'clear'], ['?', 'help'], ['q', 'quit']],
      list: [['esc', 'back'], ['↑↓', 'select'], ['enter', 'open'], ['/', 'search'], ['f', 'filter'], ['y', 'copy'], ['Y', 'copy all'], ['?', 'help']],
      detail: [['esc', 'back'], ['←→', 'prev/next'], ['↑↓', 'scroll'], ['y', 'copy'], ['?', 'help']],
      other: [['esc', 'back'], ['↑↓', 'scroll'], ['y', 'copy'], ['Y', 'copy all'], ['q', 'quit']],
    }
    const set = ui.view === 'main' ? sets.main : ['logs', 'requests', 'routes'].includes(ui.view) ? sets.list : ['log', 'request'].includes(ui.view) ? sets.detail : sets.other
    if (S.conflictPid && ui.view === 'main') set.unshift(['t', `take over pid ${S.conflictPid}`])
    let line = ''
    for (const [a, b] of set) { const add = (line ? '  ' : ' ') + k(a, b); if (vlen(line + add) > w) break; line += add }
    return line
  }

  // ---------- frame ----------
  function render() {
    const w = out.columns || 80, h = out.rows || 24
    if (w < 40 || h < 10) { out.write('\x1b[H\x1b[2J' + c.yellow('terminal too small for next-tui') + '\n' + c.gray(`${w}x${h} — need 40x10, q to quit`)); return }
    const p = panel(w)
    const bodyH = h - p.length - 1
    const body = {
      main: () => mainBody(w, bodyH), logs: () => logsBody(w, bodyH), log: () => logDetail(w, bodyH), error: () => errorBody(w, bodyH),
      requests: () => requestsBody(w, bodyH), request: () => requestDetail(w, bodyH), routes: () => routesBody(w, bodyH),
      info: () => ({ rows: detailBody(w, bodyH, infoLines(w), 'info'), title: 'info  y copy url · Y copy info table' }),
      help: () => ({ rows: detailBody(w, bodyH, helpLines(), 'help'), title: 'help' }),
    }[ui.view]()
    if (!['logs', 'requests', 'routes'].includes(ui.view)) ui.rowMap = []
    const rows = body.rows.slice(0, bodyH)
    // main view: logs sit just above the panel (bottom-aligned); views: top-aligned
    const pad = Array(Math.max(0, bodyH - rows.length)).fill('')
    const content = ui.view === 'main' ? [...pad, ...rows] : [...rows, ...pad]
    ui.bodyOffset = ui.view === 'main' ? pad.length : 0
    const t = body.title ? ` ${body.title} ` : ''
    const rule = c.gray('─'.repeat(2)) + (t ? c.bold(trunc(t, w - 4)) : '') + c.gray('─'.repeat(Math.max(0, w - 2 - vlen(t))))
    const frame = [...content.map((r) => trunc(r, w)), rule, ...p].map((l) => l + '\x1b[0m\x1b[K').join('\r\n')
    out.write('\x1b[?2026h\x1b[H' + frame + '\x1b[J\x1b[?2026l')
  }
  let pending = null
  const schedule = () => { if (!pending) pending = setTimeout(() => { pending = null; render() }, 24) }
  session.on('change', schedule)

  function flash(msg) { ui.flash = msg; clearTimeout(ui.flashT); ui.flashT = setTimeout(() => { ui.flash = ''; schedule() }, 1800); schedule() }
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
    if (!text) return flash('nothing to copy')
    const limit = 64 * 1024
    let t = text
    if (t.length > limit) { t = t.slice(-limit); t = t.slice(t.indexOf('\n') + 1); what += ' (newest rows only)' }
    flash(copyText(t) ? `copied ${what}` : 'clipboard unavailable')
  }
  const entryText = (e) => [`${hhmmss(e.time)} ${e.text}${e.count > 1 ? ` ×${e.count}` : ''}`, ...e.extra].join('\n')
  const reqText = (r) => `${hhmmss(r.time)} ${r.method} ${r.path} ${r.status} ${r.total}${r.raw ? ` (${r.raw})` : ''}`

  // ---------- input ----------
  function listMove(name, items, d) {
    const st = vs(name)
    st.sel = Math.max(0, Math.min(items.length - 1, st.sel + d))
  }
  function onKey(k) {
    const view = ui.view
    const st = vs(view === 'log' ? 'logs' : view === 'request' ? 'requests' : view)
    // search typing
    if (['logs', 'requests', 'routes'].includes(view) && st.searching) {
      if (k === '\r' || k === '\x1b') st.searching = false
      else if (k === '\x7f' || k === '\b') st.query = st.query.slice(0, -1)
      else if (k.length === 1 && k >= ' ') st.query += k
      st.sel = -1; st.top = 0
      return schedule()
    }
    if (k === '\u0003' || k === 'q') return opts.onQuit?.()
    const items = view === 'logs' || view === 'log' ? logItems() : view === 'requests' || view === 'request' ? reqItems() : view === 'routes' ? routeItems() : []
    const h = (out.rows || 24) - 6
    switch (k) {
      case 'r': session.restart('manual'); return flash('restarting…')
      case 'R': session.restart('manual, cache cleared', { clean: true }); return flash('restarting with a clean .next cache…')
      case 'o':
        if (view === 'routes' || view === 'request') {
          const it = items[st.sel]
          if (it && S.local) { if (it.dynamic) return flash('dynamic route — open a concrete URL'); openUrl(S.local.replace(/\/$/, '') + it.path); return flash(`opening ${it.path}`) }
        }
        openUrl(session.publicURL() || S.local || 'http://localhost:3000'); return flash(`opening ${S.local}`)
      case 'y': {
        if (view === 'logs' || view === 'log') { const e = items[st.sel]; return e ? copy(entryText(e), 'log entry') : flash('nothing selected') }
        if (view === 'requests' || view === 'request') { const r = items[st.sel]; return r ? copy(reqText(r), 'request') : flash('nothing selected') }
        if (view === 'routes') { const r = items[st.sel]; return r ? copy(S.local.replace(/\/$/, '') + r.path, 'route URL') : flash('nothing selected') }
        if (view === 'error') { const e = session.lastError(); return e ? copy(entryText(e), 'error') : flash('no error') }
        return copy(session.publicURL() || S.local, 'URL')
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
      case 'c': session.clear(); ui.mainScroll = 0; for (const v of Object.values(ui.v)) Object.assign(v, { sel: -1, top: 0, scroll: 0 }); out.write('\x1b[2J'); return flash('cleared')
      case 't':
        if (!S.conflictPid) return
        try { process.kill(S.conflictPid, 'SIGTERM') } catch {}
        flash(`stopped pid ${S.conflictPid}, taking over…`)
        S.conflictPid = 0
        return setTimeout(() => session.restart('took over existing dev server'), 800)
      case 'a': if (view === 'error') { vs('error').showFramework = !vs('error').showFramework; return schedule() } return
      case '\x12': if (view === 'routes') { ui.routes = null; flash('routes rescanned') } return schedule()
      case '/': if (['logs', 'requests', 'routes'].includes(view)) { st.searching = true; st.query = ''; return schedule() } return
      case 'f':
        if (view === 'logs') st.filter = (st.filter + 1) % LOG_FILTERS.length
        else if (view === 'requests') st.filter = (st.filter + 1) % REQ_FILTERS.length
        st.sel = -1; st.top = 0
        return schedule()
      case '\x1b': case '\x7f': return view === 'main' ? (ui.mainScroll = 0, schedule()) : back()
      case '\r':
        if (view === 'logs' && items[st.sel]) { vs('log').scroll = 0; return go('log') }
        if (view === 'requests' && items[st.sel]) { vs('request').scroll = 0; return go('request') }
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
    // mouse (SGR): \x1b[<b;x;yM
    const m = k.match(/^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/)
    if (m) {
      const [b, , y, type] = [+m[1], +m[2], +m[3], m[4]]
      if (b === 64) return onKey(['logs', 'requests', 'routes', 'main'].includes(view) ? '\x1b[A' : 'k')
      if (b === 65) return onKey('\x1b[B')
      if (b === 0 && type === 'M' && ui.rowMap.length) {
        const idx = ui.rowMap[y - 1 - (ui.bodyOffset || 0)]
        if (idx !== undefined) { if (st.sel === idx) return onKey('\r'); st.sel = idx; return schedule() }
      }
    }
  }

  // ---------- terminal setup ----------
  out.write('\x1b[?1049h\x1b[?25l\x1b[H\x1b[2J')
  process.stdin.setRawMode(true)
  process.stdin.setEncoding('utf8')
  process.stdin.resume()
  process.stdin.on('data', (d) => { for (const k of d.match(/\x1b\[<\d+;\d+;\d+[Mm]|\x1b\[[0-9;]*[~A-Za-z]|\x1b[^[]|[\s\S]/gu) || []) onKey(k) })
  out.on('resize', () => { out.write('\x1b[2J'); schedule() })
  const spinner = setInterval(() => { if (/starting|compiling|restarting/.test(S.status)) schedule() }, 100)
  spinner.unref()
  render()

  return {
    restore() {
      clearInterval(spinner)
      setMouse(false)
      try { process.stdin.setRawMode(false) } catch {}
      out.write('\x1b[?25h\x1b[?1049l')
    },
    flash,
  }
}

export { ICON, hhmmss }
