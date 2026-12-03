// Shared helpers for all next-tui commands. Keep dependency-free.
import { spawn, execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { createRequire } from 'node:module'

// ---------- colors ----------
const useColor = process.stdout.isTTY && !process.env.NO_COLOR
const esc = (n) => (s) => (useColor ? `\x1b[${n}m${s}\x1b[0m` : String(s))
export const c = {
  dim: esc(2), bold: esc(1), italic: esc(3), under: esc(4), inv: esc(7),
  red: esc(31), green: esc(32), yellow: esc(33), blue: esc(34), magenta: esc(35), cyan: esc(36), gray: esc(90),
}
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g
export const strip = (s) => String(s).replace(ANSI, '')

// ---------- logging (nuxt/consola-like) ----------
export const log = {
  info: (...a) => console.log(c.cyan('ℹ'), ...a),
  success: (...a) => console.log(c.green('✔'), ...a),
  warn: (...a) => console.warn(c.yellow('⚠'), ...a),
  error: (...a) => console.error(c.red('✖'), ...a),
  step: (...a) => console.log(c.magenta('◆'), ...a),
  box: (title, lines) => {
    const body = [title, ...lines]
    const w = Math.max(...body.map((l) => strip(l).length)) + 2
    console.log(c.gray('╭' + '─'.repeat(w) + '╮'))
    for (const l of body) console.log(c.gray('│ ') + l + ' '.repeat(w - strip(l).length - 1) + c.gray('│'))
    console.log(c.gray('╰' + '─'.repeat(w) + '╯'))
  },
}

// ---------- time ----------
export const fmtMs = (n) => (n >= 1000 ? `${(n / 1000).toFixed(2)}s` : `${Math.round(n)}ms`)

// ---------- project ----------
export function readPkg(cwd) {
  try { return JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')) } catch { return null }
}

/** Resolve the project's `next` binary. Returns [cmd, prefixArgs]. */
export function nextBin(cwd) {
  const bin = join(cwd, 'node_modules', '.bin', process.platform === 'win32' ? 'next.cmd' : 'next')
  if (existsSync(bin)) return [bin, []]
  return ['npx', ['--yes', 'next']]
}

/** Installed version of a package in the project, or null. */
export function pkgVersion(cwd, name) {
  try {
    const req = createRequire(join(cwd, 'package.json'))
    return JSON.parse(readFileSync(req.resolve(`${name}/package.json`), 'utf8')).version
  } catch { return null }
}

/** Detect package manager from lockfiles / packageManager field. */
export function detectPM(cwd) {
  const pkg = readPkg(cwd)
  if (pkg?.packageManager) return pkg.packageManager.split('@')[0]
  for (let d = cwd; ; d = dirname(d)) {
    if (existsSync(join(d, 'pnpm-lock.yaml'))) return 'pnpm'
    if (existsSync(join(d, 'bun.lock')) || existsSync(join(d, 'bun.lockb'))) return 'bun'
    if (existsSync(join(d, 'yarn.lock'))) return 'yarn'
    if (existsSync(join(d, 'package-lock.json'))) return 'npm'
    if (dirname(d) === d) return 'npm'
  }
}

/** Args for installing packages with a package manager. */
export function installArgs(pm, pkgs, { dev = false } = {}) {
  const add = pm === 'npm' ? 'install' : 'add'
  const devFlag = dev ? (pm === 'npm' ? '--save-dev' : '-D') : null
  return [add, ...(devFlag ? [devFlag] : []), ...pkgs]
}

/** Spawn and inherit stdio; resolves with exit code. */
export function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { stdio: 'inherit', shell: process.platform === 'win32', ...opts })
    p.on('exit', (code, sig) => resolve(code ?? (sig ? 1 : 0)))
    p.on('error', (e) => { log.error(e.message); resolve(127) })
  })
}

/** Path to the project's Next build dir (respects distDir only by default name). */
export const buildDir = (cwd) => join(cwd, '.next')

// ---------- dev-server lock file (like nuxt.lock) ----------
// Written by `next-tui dev` to .next/next-tui.lock: { pid, url, port, cwd, startedAt, tui }
export const lockPath = (cwd) => join(buildDir(cwd), 'next-tui.lock')
export function readLock(cwd) {
  try {
    const l = JSON.parse(readFileSync(lockPath(cwd), 'utf8'))
    process.kill(l.pid, 0) // throws if not alive
    return l
  } catch { return null }
}
export function writeLock(cwd, data) {
  try { mkdirSync(buildDir(cwd), { recursive: true }); writeFileSync(lockPath(cwd), JSON.stringify(data, null, 2)) } catch {}
}
export function removeLock(cwd) { try { rmSync(lockPath(cwd)) } catch {} }

// ---------- system ----------
export function openUrl(url) {
  const [bin, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]]
  try { spawn(bin, args, { stdio: 'ignore', detached: true }).unref(); return true } catch { return false }
}

/** Copy text: native clipboard tool, else OSC 52 through the terminal. */
export function copyText(text) {
  const tools = process.platform === 'darwin' ? [['pbcopy', []]]
    : process.platform === 'win32' ? [['clip', []]]
    : [['wl-copy', []], ['xclip', ['-selection', 'clipboard']], ['xsel', ['-ib']]]
  for (const [bin, args] of tools) {
    try { execFileSync(bin, args, { input: text, stdio: ['pipe', 'ignore', 'ignore'] }); return true } catch {}
  }
  if (process.stdout.isTTY) { process.stdout.write(`\x1b]52;c;${Buffer.from(text).toString('base64')}\x07`); return true }
  return false
}

export function hasBin(name) {
  try { execFileSync(process.platform === 'win32' ? 'where' : 'which', [name], { stdio: 'ignore' }); return true } catch { return false }
}

// ---------- fuzzy suggestions ----------
export function levenshtein(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
  return d[a.length][b.length]
}
export function suggest(input, candidates) {
  let best = null, score = Infinity
  for (const cand of candidates) { const s = levenshtein(input, cand); if (s < score) { score = s; best = cand } }
  return score <= Math.max(2, Math.floor(input.length / 3)) ? best : null
}

// ---------- prompts ----------
export async function confirm(question, def = true) {
  if (!process.stdin.isTTY) return def
  const { createInterface } = await import('node:readline/promises')
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  const a = (await rl.question(`${c.cyan('?')} ${question} ${c.gray(def ? '(Y/n)' : '(y/N)')} `)).trim().toLowerCase()
  rl.close()
  return a ? a.startsWith('y') : def
}

// ---------- versions / binaries / env ----------
/** True if version string `v` is >= major.minor (false when unknown). */
export function versionGte(v, major, minor = 0) {
  if (!v) return false
  const [a, b] = v.split('.').map((n) => parseInt(n, 10))
  return a > major || (a === major && b >= minor)
}

/** Path to a node_modules/.bin executable, searching up from cwd; null if absent. */
export function localBin(cwd, name) {
  const file = process.platform === 'win32' ? `${name}.cmd` : name
  for (let d = cwd; ; d = dirname(d)) {
    const p = join(d, 'node_modules', '.bin', file)
    if (existsSync(p)) return p
    if (dirname(d) === d) return null
  }
}

/** Child env with a dotenv file loaded; variables already in process.env win. */
export function dotenvEnv(cwd, file) {
  if (!file) return process.env
  if (file === true) throw new Error('--dotenv requires a file path')
  const vars = {}
  for (const line of readFileSync(resolve(cwd, file), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([\w.-]+)\s*=\s*(.*)$/)
    if (!m) continue
    const q = m[2].match(/^(["'`])([\s\S]*?)\1/)
    vars[m[1]] = q ? (q[1] === '"' ? q[2].replace(/\\n/g, '\n') : q[2]) : m[2].replace(/\s+#.*$/, '').trim()
  }
  return { ...vars, ...process.env }
}
