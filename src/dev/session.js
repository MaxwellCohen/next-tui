// Dev session: spawns `next dev`, parses its output into structured state
// (status, URLs, log entries, requests, restarts, timings) and emits 'change'.
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { rmSync, watch, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { strip, nextBin, writeLock, removeLock, readPkg } from '../utils.js'
import { findNextConfig, loadConfigSnapshot, diffConfig } from './config-diff.js'

const METHOD = '(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)'
const MARKED = new RegExp(`^\\s*([✓○⚠⨯▲]|- (Local|Network|Environments?|Experiments?):|${METHOD} )`)

export class DevSession extends EventEmitter {
  constructor({ cwd, nextArgs, env = {}, strictPort = false }) {
    super()
    Object.assign(this, { cwd, nextArgs, extraEnv: env, strictPort })
    const pkg = readPkg(cwd)
    this.s = {
      appName: pkg?.name || cwd.split('/').pop(),
      version: '', bundler: '', local: '', network: '', publicURL: '', tunnel: '', envFiles: '', experiments: [],
      status: 'starting', stage: 'spawning next dev',
      startedAt: Date.now(), sessionStartedAt: Date.now(), firstOutputAt: 0, configMs: '', readyIn: '', readyAt: 0,
      firstCompile: '', lastCompile: '', restart: null, restarts: 0,
      reqs: 0, warns: 0, errs: 0, conflictPid: 0, exitCode: null,
    }
    this.entries = []   // { id, kind, text, extra[], count, time, reqId? }
    this.requests = []  // { id, method, path, status, total, timings[{label,ms}], raw, time, logIds[], count }
    this.pending = []   // entry ids not yet attributed to a request
    this.nextId = 1
    this.child = null
    this.cont = null    // entry that continuation lines attach to
    this.configFile = findNextConfig(cwd)
    this.configSnap = null
    this.quitting = false
    this.manualRestart = null
  }

  // ---------- lifecycle ----------
  start() {
    const s = this.s
    Object.assign(s, { status: 'starting', stage: 'spawning next dev', startedAt: Date.now(), firstOutputAt: 0, readyIn: '', configMs: '', exitCode: null, conflictPid: 0 })
    this.cont = null
    const [bin, pre] = nextBin(this.cwd)
    this.child = spawn(bin, [...pre, 'dev', ...this.nextArgs], {
      cwd: this.cwd, detached: process.platform !== 'win32', shell: process.platform === 'win32',
      env: { ...process.env, FORCE_COLOR: '0', NEXT_TELEMETRY_DISABLED: process.env.NEXT_TELEMETRY_DISABLED ?? '1', ...this.extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const me = this.child
    for (const st of [me.stdout, me.stderr]) this.#lines(st, (l) => me === this.child && this.ingest(l))
    me.on('error', (e) => this.#push('error', `failed to spawn next: ${e.message}`))
    me.on('exit', (code, sig) => {
      if (me !== this.child) return
      if (this.quitting) return this.emit('exit')
      if (this.manualRestart) { const why = this.manualRestart; this.manualRestart = null; this.#markRestart(why); return this.start() }
      s.status = 'exited'; s.exitCode = sig || code
      if (!s.conflictPid) this.#push(code ? 'error' : 'info', `next dev exited (${sig || code}). Press r to restart.`)
      this.changed()
    })
    if (!this.configSnap && this.configFile) loadConfigSnapshot(this.configFile).then((snap) => { this.configSnap = snap })
    this.#watchDeps()
    this.changed()
  }

  restart(reason = 'manual', { clean = false } = {}) {
    this.s.status = 'restarting'
    this.manualRestart = reason
    if (clean) this.cleanAfterKill = true
    if (!this.kill()) { this.manualRestart = null; this.#markRestart(reason); this.#clean(); this.start() }
    this.changed()
  }

  #clean() {
    if (!this.cleanAfterKill) return
    this.cleanAfterKill = false
    for (const p of ['.next/dev', '.next/cache', '.next/server', '.next/static']) rmSync(join(this.cwd, p), { recursive: true, force: true })
    this.#push('restart', '↻ cleared .next cache')
  }

  kill(sig = 'SIGTERM') {
    const ch = this.child
    if (!ch || ch.exitCode !== null || ch.signalCode) return false
    try { process.platform === 'win32' ? ch.kill(sig) : process.kill(-ch.pid, sig) } catch { try { ch.kill(sig) } catch {} }
    if (this.cleanAfterKill) ch.once('exit', () => this.#clean())
    return true
  }

  stop() {
    this.quitting = true
    this.depWatcher?.close()
    removeLock(this.cwd)
    return new Promise((resolve) => {
      if (!this.kill()) return resolve()
      const t = setTimeout(() => { this.kill('SIGKILL'); resolve() }, 3000)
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
          if (this.s.status === 'exited') return
          this.#push('restart', `↻ dependencies changed (${f}), restarting`)
          this.restart(`dependencies changed (${f})`)
        }, 1500)
      })
    } catch {}
  }

  // ---------- output parsing ----------
  #lines(stream, fn) {
    let buf = ''
    stream.setEncoding('utf8')
    stream.on('data', (d) => { buf += d; const parts = buf.split('\n'); buf = parts.pop(); parts.forEach(fn) })
    stream.on('end', () => { if (buf) fn(buf); buf = '' })
  }

  #push(kind, text, extra = {}) {
    const prev = this.entries[this.entries.length - 1]
    const key = extra.key || text
    if (prev && prev.key === key && prev.kind === kind && !prev.extra.length && kind !== 'req') {
      prev.count++; prev.time = new Date(); prev.text = text
      this.changed(); return prev
    }
    const e = { id: this.nextId++, kind, text, key, extra: [], count: 1, time: new Date(), ...extra }
    this.entries.push(e)
    if (this.entries.length > 5000) this.entries.splice(0, 1000)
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
    const line = strip(raw).replace(/\r/g, '').replace(/\s+$/, '')
    if (!s.firstOutputAt) s.firstOutputAt = Date.now()
    if (!line.trim()) { this.cont = null; return }
    const last = this.entries[this.entries.length - 1]
    if (/^\s*https:\/\/nextjs\.org\/docs\//.test(line) && last && /error|warn/.test(last.kind)) { last.extra.push(line.trim()); return this.changed() }
    const indented = /^\s{2,}\S/.test(line) && !MARKED.test(line)
    if (this.cont && (indented || (/error|warn/.test(this.cont.kind) && !MARKED.test(line)))) {
      // Next prints the error object after the code frame: `  2 | {` / `  digest: '…'` / `}` — keep the digest, drop the noise
      const dg = line.match(/^\s*digest: '([^']*)'/)
      if (dg) { this.cont.digest = dg[1]; return this.changed() }
      if (/^\s*\}\s*$/.test(line) && this.cont.digest !== undefined) return
      this.cont.extra.push(line.replace(/^(\s*\d+\s*\|.*?)\s*\{$/, '$1')); return this.changed()
    }
    const e = this.#classify(line.trim())
    this.cont = e && ['error', 'warn', 'info'].includes(e.kind) ? e : null
  }

  #classify(t) {
    const s = this.s
    let m
    if ((m = t.match(/^▲ Next\.js ([\w.-]+)(?: \((.+)\))?/))) { s.version = m[1]; s.bundler = m[2] || 'webpack'; s.stage = 'loading next.config'; return this.changed() }
    if ((m = t.match(/^- Local:\s+(\S+)/))) { s.local = m[1]; this.#lock(); return this.changed() }
    if ((m = t.match(/^- Network:\s+(\S+)/))) { s.network = m[1]; return this.changed() }
    if ((m = t.match(/^- Environments?:\s+(.+)/))) { s.envFiles = m[1]; return this.changed() }
    if ((m = t.match(/^- Experiments.*?:\s*(.*)/))) { if (m[1]) s.experiments.push(m[1]); return this.changed() }
    if (/^· /.test(t)) { s.experiments.push(t.slice(2)); return this.changed() }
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
    if (/^⨯ Another next dev server is already running/.test(t)) { s.errs++; return this.#push('error', 'Another next dev server is already running — press t to take over') }
    if ((m = t.match(/^- PID:\s+(\d+)/))) { s.conflictPid = +m[1]; return this.changed() }
    // other ✓ / ○ notices (e.g. "✓ Generated AGENTS.md" in 16.3+) are status lines, not app logs
    if (/^✓ /.test(t)) return this.#push('compiled', t.slice(2))
    if (/^○ /.test(t)) return this.#push('compile', t.slice(2))
    if (/^⚠/.test(t)) { s.warns++; return this.#push('warn', t.replace(/^⚠\s*/, '')) }
    if (/^(⨯|✗|\[?Error\]?:|TypeError:|ReferenceError:|SyntaxError:|RangeError:|Module not found|Unhandled Rejection|uncaughtException)/.test(t)) {
      s.errs++; s.status = 'error'
      return this.#push('error', t.replace(/^(⨯|✗)\s*/, ''))
    }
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
    if (status >= 500) { s.errs++ } else if (s.status === 'error' && status < 400) s.status = 'ready'
    const timings = []
    if (rest) for (const part of rest.split(/,\s*/)) { const mm = part.match(/^([\w.\- ]+):\s*([\d.]+)(ms|s|µs)/); if (mm) timings.push({ label: mm[1], ms: +mm[2] * (mm[3] === 's' ? 1000 : mm[3] === 'µs' ? 0.001 : 1) }) }
    const req = {
      id: this.requests.length + 1, method, path, status, total, totalMs: toMs(total), timings, raw: rest || '',
      time: new Date(), logIds: this.pending.splice(0),
    }
    this.requests.push(req)
    if (this.requests.length > 2000) this.requests.shift()
    for (const id of req.logIds) { const e = this.entries.find((x) => x.id === id); if (e) e.reqId = req.id }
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
    const port = +(this.s.local.match(/:(\d+)/)?.[1] || 0)
    writeLock(this.cwd, { pid: process.pid, childPid: this.child?.pid, url: this.s.local, port, cwd: this.cwd, startedAt: this.s.sessionStartedAt, tui: true })
  }

  publicURL() { return this.s.publicURL || this.s.tunnel || (this.s.network && this.s.networkPublic ? this.s.network : '') }

  /** Add a notice entry from outside (tunnel, profile, etc). */
  note(kind, text, lines = []) { const e = this.#push(kind, text); if (e) { e.extra.push(...lines); this.emit('note', e); this.changed() } return e }

  clear() {
    this.entries = []; this.requests = []; this.pending = []
    Object.assign(this.s, { reqs: 0, warns: 0, errs: 0 })
    if (this.s.status === 'error') this.s.status = 'ready'
    this.changed()
  }

  lastError() { return this.entries.findLast((e) => e.kind === 'error') || this.entries.findLast((e) => e.kind === 'req-error') }

  changed() { this.emit('change'); return null }
}

function toMs(s) {
  const m = String(s).match(/([\d.]+)(ms|s|µs)/)
  if (!m) return 0
  return +m[1] * (m[2] === 's' ? 1000 : m[2] === 'µs' ? 0.001 : 1)
}

