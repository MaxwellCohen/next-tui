// Dev session: spawns `next dev`, parses its output into structured state
// (status, URLs, log entries, requests, restarts, timings) and emits 'change'.
import { spawn, execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { rmSync, watch, readFileSync } from 'node:fs'
import { join, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { strip, nextBin, writeLock, removeLock, readPkg } from '../utils.js'
import { findNextConfig, loadConfigSnapshot, diffConfig } from './config-diff.js'

const GUARD = fileURLToPath(new URL('./guard.js', import.meta.url))
const IS_WIN = process.platform === 'win32'
const METHOD = '(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)'
const MARKED = new RegExp(`^\\s*([✓○⚠⨯▲]|- (Local|Network|Environments?|Experiments?):|${METHOD} )`)
const MAX_LINE = 4000        // longer lines are truncated (one huge console.log shouldn't eat memory or frame time)
const MAX_EXTRA = 500        // continuation lines per entry
const MAX_ENTRIES = 5000
const MAX_REQUESTS = 2000
const CONT_WINDOW = 400      // ms: continuation lines arrive in the same burst as their head line
const KILL_TIMEOUT = 3000

export class DevSession extends EventEmitter {
  constructor({ cwd, nextArgs, env = {}, strictPort = false }) {
    super()
    Object.assign(this, { cwd, nextArgs, extraEnv: env, strictPort })
    const pkg = readPkg(cwd)
    this.s = {
      appName: pkg?.name || basename(cwd),
      version: '', bundler: '', local: '', network: '', publicURL: '', tunnel: '', envFiles: '', experiments: [],
      status: 'starting', stage: 'spawning next dev',
      startedAt: Date.now(), sessionStartedAt: Date.now(), firstOutputAt: 0, configMs: '', readyIn: '', readyAt: 0,
      firstCompile: '', lastCompile: '', restart: null, restarts: 0,
      reqs: 0, warns: 0, errs: 0, conflictPid: 0, exitCode: null,
    }
    this.entries = []   // { id, kind, text, extra[], count, time, reqId? }
    this.requests = []  // { id, method, path, status, total, timings[{label,ms}], raw, time, logIds[] }
    this.pending = []   // entry ids not yet attributed to a request
    this.nextId = 1
    this.nextReqId = 1
    this.trims = 0      // bumps whenever old entries/requests are dropped (list views reset their selection)
    this.child = null
    this.cont = null    // entry that continuation lines attach to
    this.contAt = 0
    this.configFile = findNextConfig(cwd)
    this.configSnap = null
    this.quitting = false
    this.manualRestart = null
  }

  // ---------- lifecycle ----------
  start() {
    const s = this.s
    Object.assign(s, { status: 'starting', stage: 'spawning next dev', startedAt: Date.now(), firstOutputAt: 0, readyIn: '', configMs: '', exitCode: null, conflictPid: 0, experiments: [] })
    this.cont = null
    this.inExperiments = false
    this.conflict = null
    const [bin, pre] = nextBin(this.cwd)
    const { NODE_OPTIONS: childNodeOptions, ...extraEnv } = this.extraEnv
    // the guard leads a new process group and kills it if we disappear (see guard.js)
    this.child = spawn(process.execPath, [GUARD, bin, ...pre, 'dev', ...this.nextArgs], {
      cwd: this.cwd, detached: !IS_WIN, windowsHide: true,
      env: {
        ...process.env, FORCE_COLOR: '0', NEXT_TELEMETRY_DISABLED: process.env.NEXT_TELEMETRY_DISABLED ?? '1', ...extraEnv,
        ...(childNodeOptions !== undefined ? { NEXT_TUI_CHILD_NODE_OPTIONS: childNodeOptions } : {}),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const me = this.child
    me.stdin.on('error', () => {})
    for (const st of [me.stdout, me.stderr]) this.#lines(st, (l) => me === this.child && this.ingest(l))
    me.on('error', (e) => this.#push('error', `failed to start next: ${e.message}`))
    me.on('exit', (code, sig) => {
      clearTimeout(me.killTimer)
      if (me !== this.child) return
      if (this.quitting) return this.emit('exit')
      if (this.manualRestart) { const why = this.manualRestart; this.manualRestart = null; this.#markRestart(why); this.#clean(); return this.start() }
      s.status = 'exited'; s.exitCode = sig || code
      removeLock(this.cwd) // the server is gone; don't let `next-tui dev` elsewhere think it's running
      if (!s.conflictPid) this.#push(code || sig ? 'error' : 'info', `next dev exited (${sig || code}). Press r to restart.`)
      this.changed()
    })
    if (!this.configSnap && this.configFile) loadConfigSnapshot(this.configFile).then((snap) => { this.configSnap = snap })
    this.#watchDeps()
    this.changed()
  }

  restart(reason = 'manual', { clean = false } = {}) {
    this.s.status = 'restarting'
    if (clean) this.cleanAfterKill = true
    if (this.alive()) {
      this.manualRestart = reason
      this.kill()
    } else { this.manualRestart = null; this.#markRestart(reason); this.#clean(); this.start() }
    this.changed()
  }

  #clean() {
    if (!this.cleanAfterKill) return
    this.cleanAfterKill = false
    const failed = []
    for (const p of ['.next/dev', '.next/cache', '.next/server', '.next/static']) {
      try { rmSync(join(this.cwd, p), { recursive: true, force: true, maxRetries: 3 }) } catch { failed.push(p) }
    }
    if (failed.length) this.#push('warn', `could not clear ${failed.join(', ')} (files in use?)`)
    else this.#push('restart', '↻ cleared .next cache')
  }

  alive() { const ch = this.child; return !!ch && ch.exitCode === null && ch.signalCode === null }

  /** Signal next dev's whole process tree; escalates to SIGKILL if it doesn't exit in time. */
  kill(sig = 'SIGTERM') {
    const ch = this.child
    if (!this.alive()) return false
    if (IS_WIN) {
      // console processes can't be asked to exit nicely by taskkill; closing the guard's stdin makes the
      // guard run `taskkill /T /F` on next's tree, and SIGKILL does it directly
      if (sig === 'SIGKILL') { try { execFileSync('taskkill', ['/pid', String(ch.pid), '/T', '/F'], { stdio: 'ignore' }) } catch { try { ch.kill() } catch {} } }
      else { try { ch.stdin.end() } catch {} }
    } else {
      try { process.kill(-ch.pid, sig) } catch { try { ch.kill(sig) } catch {} }
    }
    if (sig !== 'SIGKILL' && !ch.killTimer) {
      ch.killTimer = setTimeout(() => { if (ch === this.child && this.alive()) this.kill('SIGKILL') }, KILL_TIMEOUT)
      ch.killTimer.unref?.()
    }
    return true
  }

  stop() {
    this.quitting = true
    this.depWatcher?.close()
    clearTimeout(this.compileTimer)
    removeLock(this.cwd)
    return new Promise((resolve) => {
      if (!this.kill()) return resolve()
      const t = setTimeout(resolve, KILL_TIMEOUT + 500)
      this.child.once('exit', () => { clearTimeout(t); resolve() })
    })
  }

  #markRestart(reason) {
    this.s.restarts++
    this.s.restart = { reason, time: new Date() }
    this.emit('restart', reason)
  }

  // ---------- dependency watching (restart on install, like nuxt) ----------
  #watchDeps() {
    if (this.depWatcher) return
    const files = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb']
    const read = () => { try { const p = JSON.parse(readFileSync(join(this.cwd, 'package.json'), 'utf8')); return JSON.stringify([p.dependencies, p.devDependencies]) } catch { return '' } }
    let deps = read(), timer
    try {
      this.depWatcher = watch(this.cwd, (_, f) => {
        if (!f || (f !== 'package.json' && !files.includes(f))) return
        clearTimeout(timer)
        timer = setTimeout(() => {
          const now = read()
          if (f === 'package.json' && now === deps) return
          deps = now
          if (this.s.status === 'exited' || this.quitting) return
          this.#push('restart', `↻ dependencies changed (${f}), restarting`)
          this.restart(`dependencies changed (${f})`)
        }, 1500)
        timer.unref?.()
      })
      this.depWatcher.on('error', () => {})
    } catch {}
  }

  // ---------- output parsing ----------
  #lines(stream, fn) {
    let buf = ''
    stream.setEncoding('utf8')
    stream.on('data', (d) => {
      buf += d
      const parts = buf.split('\n'); buf = parts.pop()
      // a single unterminated line can't grow without bound
      if (buf.length > MAX_LINE * 4) { parts.push(buf); buf = '' }
      parts.forEach(fn)
    })
    stream.on('end', () => { if (buf) fn(buf); buf = '' })
  }

  #push(kind, text, extra = {}) {
    const prev = this.entries[this.entries.length - 1]
    const key = extra.key || text
    if (prev && prev.key === key && prev.kind === kind && !prev.extra.length && !kind.startsWith('req')) {
      prev.count++; prev.time = new Date(); prev.text = text
      this.changed(); return prev
    }
    const e = { id: this.nextId++, kind, text, key, extra: [], count: 1, time: new Date(), ...extra }
    this.entries.push(e)
    if (this.entries.length > MAX_ENTRIES) { this.entries.splice(0, 1000); this.trims++ }
    // a restart starts a fresh request window; server lifecycle lines never belong to a request
    if (kind === 'restart' || kind === 'ready') this.pending = []
    else if (!kind.startsWith('req') && !/^next\.config\S* loaded/.test(text)) this.pending.push(e.id)
    if (this.pending.length > 200) this.pending.shift()
    this.changed()
    return e
  }

  ingest(raw) {
    this.emit('line', raw.replace(/\r$/, ''))
    const s = this.s
    let line = strip(raw)
      .replace(/^.*\r(?=.)/s, '')                       // progress output: keep only what's after the last \r
      .replace(/\r/g, '').replace(/\t/g, '    ')
      .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')          // stray control characters would corrupt the screen
      .replace(/\s+$/, '')
    if (line.length > MAX_LINE) line = line.slice(0, MAX_LINE) + ` … (${line.length - MAX_LINE} more characters)`
    if (!s.firstOutputAt) s.firstOutputAt = Date.now()
    if (!line.trim()) {
      this.inExperiments = false
      // Next puts one blank line before an error's code frame and import trace: keep the error open across a
      // single blank line inside its burst; a second blank line (or the window running out) closes it
      if (this.cont && /error|warn/.test(this.cont.kind) && !this.contBlank && Date.now() - this.contAt <= CONT_WINDOW) { this.contBlank = true; return }
      this.cont = null; return
    }
    const now = Date.now()
    const last = this.entries[this.entries.length - 1]
    if (/^\s*https:\/\/nextjs\.org\/docs\//.test(line) && last && /error|warn/.test(last.kind)) { last.extra.push(line.trim()); return this.changed() }
    if (this.cont && now - this.contAt > CONT_WINDOW) this.cont = null
    if (this.cont && this.cont.extra.length >= MAX_EXTRA) this.cont = null
    // the banner's "- Experiments" block lists flags as `✓ name` (on), `⨯ name` (off) or `· name`: not compiles or errors
    if (this.inExperiments) {
      const ex = line.match(/^\s{2,}([✓⨯·?])\s+(.+)$/)
      if (ex) { if (s.experiments.length < 50) s.experiments.push(ex[1] === '⨯' ? `${ex[2]} (off)` : ex[1] === '?' ? `${ex[2]} (unknown)` : ex[2]); return this.changed() }
      this.inExperiments = false
    }
    // Next 16 prints server actions / fetches under the request they belong to: `└─ ƒ addItem() …`, ` │ GET https://…`
    if (/^\s*[│├└]/.test(line) && last?.kind.startsWith('req')) { last.extra.push(line.trim()); return this.changed() }
    // Next's "already running" block lists the *other* server (PID, Dir, Local URL) — sometimes after a blank line.
    // Keep all of it inside the conflict entry so its URL never replaces ours.
    if (this.conflict && /^\s*▲ Next\.js/.test(line)) this.conflict = null // a new boot ends the block
    if (this.conflict && now - this.conflictAt < 2000 && (/^\s*- \w+:/.test(line) || /^\s*(You can access|or run|Run `?kill)/i.test(line))) {
      const pid = line.match(/^\s*- PID:\s+(\d+)/)
      if (pid && !s.conflictPid) s.conflictPid = +pid[1] // first PID only
      this.conflict.extra.push(line.trim()); return this.changed()
    }
    const indented = /^\s{2,}\S/.test(line) && !MARKED.test(line)
    // unindented lines only continue an error if they look like part of it (code frame, stack, error object, import trace…)
    const errorish = /^\s*(>?\s*\d+\s*\||\||at |digest:|[{}]|Import trace|\.{1,2}\/|\[?\w[\w ]*error\]?:|Caused by|Module not found|Did you mean|Learn more|Read more|https?:\/\/)/i.test(line)
    // Next's own errors (⨯ …, compile errors with a file header) keep every unmarked line of their burst;
    // an app's console.error only keeps lines that look like error detail
    if (this.cont && (indented || (/error|warn/.test(this.cont.kind) && !MARKED.test(line) && (errorish || this.cont.counted)))) {
      this.contAt = now
      this.contBlank = false
      // Next prints the error object after the code frame: `  2 | {` / `  digest: '…'` / `}` — keep the digest, drop the noise
      const dg = line.match(/^\s*digest: '([^']*)'/)
      if (dg) { this.cont.digest = dg[1]; return this.changed() }
      if (/^\s*\}\s*$/.test(line) && this.cont.digest !== undefined) return
      // Next 16 compile errors: `⨯ ./src/app/page.tsx:4:1` (or just the path) then `Error: Module not found: …` — the second line is the headline
      if (this.cont.counted && !this.cont.extra.length && /^(\.{0,2}\/|[A-Za-z]:\\)\S+$/.test(this.cont.text) && !indented && !/^\s*(>?\s*\d+\s*\||\||at |Import trace|https?:\/\/)/.test(line)) {
        this.cont.text = this.cont.key = `${line.trim().replace(/^Error:\s*/, '')} · ${this.cont.text}`
        return this.changed()
      }
      this.cont.extra.push(line.replace(/^(\s*\d+\s*\|.*?)\s*\{$/, '$1')); return this.changed()
    }
    const e = this.#classify(line.trim())
    this.cont = e && ['error', 'warn', 'info'].includes(e.kind) ? e : null
    this.contAt = now
    this.contBlank = false
  }

  #classify(t) {
    const s = this.s
    const booting = s.status === 'starting' || s.status === 'restarting' || s.status === 'exited'
    let m
    if ((m = t.match(/^▲ Next\.js ([\w.-]+)(?: \((.+)\))?/))) { s.version = m[1]; s.bundler = m[2] || 'webpack'; s.stage = 'loading next.config'; return this.changed() }
    // the banner's URLs only count while our server is booting (not when they're quoted later in the log)
    if ((m = t.match(/^- Local:\s+(\S+)/)) && (booting || !s.local)) { s.local = m[1]; this.#lock(); return this.changed() }
    if ((m = t.match(/^- Network:\s+(\S+)/)) && (booting || !s.network)) { s.network = m[1]; return this.changed() }
    if ((m = t.match(/^- Environments?:\s+(.+)/))) { s.envFiles = m[1]; return this.changed() }
    if ((m = t.match(/^- Experiments.*?:\s*(.*)/))) { if (m[1]) s.experiments.push(m[1]); this.inExperiments = true; return this.changed() }
    if (/^· /.test(t)) { if (s.experiments.length < 50) s.experiments.push(t.slice(2)); return this.changed() }
    if (/^✓ Starting/.test(t)) { s.stage = 'starting server'; return this.changed() }
    if ((m = t.match(/^✓ Running (next\.config\S*) took (\S+)/))) { s.configMs = m[2]; return this.#push('compiled', `${m[1]} loaded in ${m[2]}`) }
    if ((m = t.match(/^✓ Ready in (.+)/))) {
      Object.assign(s, { status: 'ready', readyIn: m[1], readyAt: Date.now(), stage: s.firstCompile ? '' : 'waiting for first request' })
      return this.#push('ready', `Ready in ${m[1]}`)
    }
    if ((m = t.match(/^○ Compiling (.+?)(?: \.\.\.)?$/))) {
      s.status = 'compiling'; s.stage = `compiling ${m[1]}`
      // webpack (e.g. `Compiling /_error`) doesn't always print a matching "Compiled" line
      clearTimeout(this.compileTimer)
      this.compileTimer = setTimeout(() => { if (s.status === 'compiling') { s.status = 'ready'; s.stage = ''; this.changed() } }, 10000)
      this.compileTimer.unref?.()
      return this.#push('compile', `Compiling ${m[1]}…`)
    }
    if ((m = t.match(/^✓ Compiled(.*)/))) {
      s.status = 'ready' // a successful compile means the code error is gone
      clearTimeout(this.compileTimer)
      s.lastCompile = m[1].trim(); if (!s.firstCompile) s.firstCompile = s.lastCompile
      s.stage = ''
      return this.#push('compiled', `Compiled ${m[1].trim()}`)
    }
    if ((m = t.match(new RegExp(`^${METHOD} (\\S+) (\\d{3}) in (\\S+)(?: \\((.+)\\))?`)))) return this.#request(m)
    if ((m = t.match(/Found a change in (.+?)\. Restarting/))) {
      s.status = 'restarting'
      const file = m[1]
      const e = this.#push('restart', `↻ ${file} changed, restarting`)
      this.#markRestart(`${file} changed`)
      if (/next\.config/.test(file) && this.configFile) this.#explainConfigChange(e, file)
      return e
    }
    if ((m = t.match(/^Reload env: (.+)/))) { this.#markRestart(`env reloaded (${m[1]})`); return this.#push('restart', `↻ env reloaded: ${m[1]}`) }
    if ((m = t.match(/using available port (\d+)/))) {
      if (s.local) s.local = s.local.replace(/:\d+(?=\/?$)/, ':' + m[1])
      if (this.strictPort) { this.#push('error', `port is in use and --strictPort is set (next wanted ${m[1]})`); this.kill() }
    }
    if (/^⨯ Another next dev server is already running/.test(t)) { s.errs++; const e = this.#push('error', 'Another next dev server is already running — press t to take over'); e.conflict = true; this.conflict = e; this.conflictAt = Date.now(); return e }
    // other ✓ / ○ notices (e.g. "✓ Generated AGENTS.md" in 16.3+) are status lines, not app logs
    if (/^✓ /.test(t)) return this.#push('compiled', t.slice(2))
    if (/^○ /.test(t)) return this.#push('compile', t.slice(2))
    if (/^⚠/.test(t)) { s.warns++; return this.#push('warn', t.replace(/^⚠\s*/, '')) }
    // Next's own error lines put the server into the error state and count as errors
    if (/^(⨯|✗|Module not found|Unhandled Rejection|uncaughtException)/.test(t)) {
      s.errs++; s.status = 'error'
      return this.#push('error', t.replace(/^(⨯|✗)\s*/, ''), { counted: true })
    }
    // an app's console.error("TypeError: …") is shown as an error but doesn't flip the server status
    if (/^(\[?Error\]?:|TypeError:|ReferenceError:|SyntaxError:|RangeError:)/.test(t)) return this.#push('error', t)
    return this.#push('info', t)
  }

  #request(m) {
    const s = this.s
    const [, method, path, code, total, rest] = m
    const status = +code
    s.reqs++
    if (!s.firstCompile) s.firstCompile = `${path} in ${total}`
    if (s.stage === 'waiting for first request') s.stage = ''
    if (s.status === 'compiling') { s.status = 'ready'; s.stage = '' }
    const timings = []
    if (rest) for (const part of rest.split(/,\s*/)) { const mm = part.match(/^([\w.\- ]+):\s*([\d.]+(?:µs|ms|min|s|m|h))\b/); if (mm) timings.push({ label: mm[1], ms: toMs(mm[2]) }) }
    const req = {
      id: this.nextReqId++, method, path, status, total, totalMs: toMs(total), timings, raw: rest || '',
      time: new Date(), logIds: this.pending.splice(0),
    }
    this.requests.push(req)
    if (this.requests.length > MAX_REQUESTS) { this.requests.splice(0, 200); this.trims++ }
    const ids = new Set(req.logIds)
    let errorLogged = false
    // pending entries are always the most recent ones, so scan from the end
    for (let i = this.entries.length - 1; i >= 0 && ids.size; i--) {
      const e = this.entries[i]
      if (ids.delete(e.id)) { e.reqId = req.id; if (e.counted) errorLogged = true }
    }
    // a 500 counts as one failure, even when Next also printed the error itself
    if (status >= 500) { if (!errorLogged) s.errs++ } else if (s.status === 'error' && status < 400) s.status = 'ready'
    const kind = status >= 500 ? 'req-error' : status >= 400 ? 'req-warn' : 'req'
    return this.#push(kind, `${method} ${path} ${status} in ${total}${rest ? ` (${rest})` : ''}`, { key: `${method} ${path} ${status}`, reqId: req.id })
  }

  async #explainConfigChange(entry, file) {
    const before = this.configSnap
    const after = await loadConfigSnapshot(this.configFile)
    this.configSnap = after
    const d = diffConfig(before, after)
    const why = d.kind === 'keys' ? `${file} changed: ${d.keys.slice(0, 6).join(', ')}${d.keys.length > 6 ? ` +${d.keys.length - 6}` : ''}`
      : d.kind === 'none' ? `${file} changed (formatting only, no config keys differ)`
      : `${file} changed`
    if (this.s.restart) this.s.restart.reason = why
    entry.text = `↻ ${why}`
    if (d.kind === 'keys') entry.extra.push(...d.details)
    this.changed()
  }

  #lock() {
    // parse the port from the end so IPv6 hosts like http://[::1]:3000 work
    const port = +(this.s.local.match(/:(\d+)\/?$/)?.[1] || 0)
    writeLock(this.cwd, { pid: process.pid, childPid: this.child?.pid, url: this.s.local, port, cwd: this.cwd, startedAt: this.s.sessionStartedAt, tui: true })
  }

  publicURL() { return this.s.publicURL || this.s.tunnel || (this.s.network && this.s.networkPublic ? this.s.network : '') }

  /** Add a notice entry from outside (tunnel, profile, etc). */
  note(kind, text, lines = []) { const e = this.#push(kind, text); if (e) { e.extra.push(...lines); this.emit('note', e); this.changed() } return e }

  clear() {
    this.entries = []; this.requests = []; this.pending = []; this.cont = null
    this.trims++
    Object.assign(this.s, { reqs: 0, warns: 0, errs: 0 })
    if (this.s.status === 'error') this.s.status = 'ready'
    this.changed()
  }

  lastError() { return this.entries.findLast((e) => e.kind === 'error') || this.entries.findLast((e) => e.kind === 'req-error') }

  changed() { this.emit('change'); return null }
}

const UNIT = { µs: 0.001, ms: 1, s: 1000, min: 60000, m: 60000, h: 3600000 }
function toMs(s) {
  const m = String(s).match(/([\d.]+)(µs|ms|min|s|m|h)\b/)
  return m ? +m[1] * UNIT[m[2]] : 0
}
