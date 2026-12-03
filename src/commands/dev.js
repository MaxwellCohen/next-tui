import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import { renderUnicodeCompact } from 'uqr'
import { c, log, strip, readLock, removeLock, stopProcess, lockPath, openUrl, copyText, hasBin, confirm, pkgVersion, detectPM, dotenvEnv } from '../utils.js'
import { DevSession } from '../dev/session.js'

export const meta = {
  name: 'dev',
  description: 'Start the dev server with an interactive terminal UI',
  args: {
    rootDir: { type: 'positional', description: 'Project root' },
    port: { type: 'string', alias: 'p', description: 'Port (env: PORT)' },
    host: { type: 'string', alias: 'H', description: 'Hostname to bind' },
    open: { type: 'boolean', alias: 'o', description: 'Open in the browser when ready' },
    'open.url': { type: 'string', description: 'URL or path to open with --open' },
    clipboard: { type: 'boolean', description: 'Copy the URL to the clipboard when ready' },
    qr: { type: 'boolean', description: 'Print a QR code for the public URL (default: on when a public URL exists)' },
    tunnel: { type: 'boolean', description: 'Expose via a Cloudflare quick tunnel (needs cloudflared)' },
    public: { type: 'boolean', description: 'Listen on all interfaces' },
    publicURL: { type: 'string', description: 'URL to show for QR code and clipboard' },
    https: { type: 'boolean', description: 'Serve over HTTPS (self-signed / mkcert via Next)' },
    'https.cert': { type: 'string', description: 'TLS certificate path' },
    'https.key': { type: 'string', description: 'TLS key path' },
    'https.ca': { type: 'string', description: 'TLS CA path' },
    strictPort: { type: 'boolean', default: false, description: 'Exit instead of picking another port' },
    takeover: { type: 'boolean', description: 'Stop a running next-tui dev server for this project and start here (--no-takeover: never)' },
    tui: { type: 'boolean', default: true, description: 'Interactive terminal UI (--no-tui streams plain logs; env NEXT_TUI=plain|1)' },
    clear: { type: 'boolean', default: false, description: 'Clear the console on restart (plain mode)' },
    profile: { type: 'boolean', description: 'Write V8 CPU profiles of the dev server to ./next-dev-profiles on exit' },
    inspect: { type: 'string', optionalValue: true, description: 'Enable the Node inspector for the server ([host:]port)' },
    dotenv: { type: 'string', description: 'Load an extra .env file into the server environment' },
  },
}

export async function run({ cwd, flags, rest }) {
  // ---------- existing server / takeover ----------
  const lock = readLock(cwd)
  if (lock && !lock.verified) log.warn(`${lockPath(cwd)} names pid ${lock.pid}, which doesn't look like next-tui. Ignoring it.`)
  if (lock && lock.verified && lock.pid !== process.pid) {
    let takeover = flags.takeover
    if (takeover === undefined && process.stdin.isTTY) {
      log.warn(`A dev server for this project is already running at ${c.cyan(lock.url)} ${c.gray(`(pid ${lock.pid})`)}`)
      takeover = await confirm('Stop it and start a new one here?', !flags.open)
    }
    if (!takeover) {
      log.info(`Dev server already running at ${c.cyan(lock.url)}`)
      if (flags.open) openUrl(lock.url)
      return
    }
    if (!(await stopProcess(lock.pid))) { log.error(`Could not stop the running dev server (pid ${lock.pid}).`); process.exitCode = 1; return }
    log.success(`Stopped previous dev server (pid ${lock.pid})`)
  }

  // ---------- next dev args ----------
  const args = []
  if (flags.port) args.push('-p', String(flags.port))
  if (flags.host) args.push('-H', flags.host)
  else if (flags.public) args.push('-H', '0.0.0.0')
  if (flags.https || flags['https.cert']) args.push('--experimental-https')
  if (flags['https.cert']) args.push('--experimental-https-cert', flags['https.cert'])
  if (flags['https.key']) args.push('--experimental-https-key', flags['https.key'])
  if (flags['https.ca']) args.push('--experimental-https-ca', flags['https.ca'])
  if (flags.inspect) args.push(flags.inspect === true ? '--inspect' : `--inspect=${flags.inspect}`)
  args.push(...rest)

  const env = flags.dotenv ? dotenvEnv(cwd, flags.dotenv) : {}
  const profileDir = join(cwd, 'next-dev-profiles')
  // quoted: NODE_OPTIONS splits on spaces, and project paths can contain them
  if (flags.profile) env.NODE_OPTIONS = `${process.env.NODE_OPTIONS || ''} --cpu-prof --cpu-prof-dir=${JSON.stringify(profileDir)}`.trim()

  // ---------- mode ----------
  const forced = process.env.NEXT_TUI
  const tty = process.stdout.isTTY && process.stdin.isTTY
  const debuggerAttached = process.execArgv.some((a) => a.startsWith('--inspect')) || /--inspect/.test(process.env.NODE_OPTIONS || '')
  const big = (process.stdout.columns || 0) >= 40 && (process.stdout.rows || 0) >= 10
  const useTui = tty && flags.tui !== false && forced !== 'plain' && (forced === '1' || (!process.env.CI && !debuggerAttached && big))
  if (!useTui && tty) env.FORCE_COLOR = '1'

  const session = new DevSession({ cwd, nextArgs: args, env, strictPort: flags.strictPort })
  const S = session.s
  if (flags.publicURL) S.publicURL = flags.publicURL
  if (flags.public) S.networkPublic = true

  // ---------- post-ready actions (once) ----------
  let didReady = false, tunnelProc = null
  session.on('change', () => {
    if (flags.tunnel && !tunnelProc && S.local) tunnelProc = startTunnel(session)
    if (didReady || S.status !== 'ready' || !S.local) return
    didReady = true
    const url = S.local
    const pub = session.publicURL()
    if (flags.open) openUrl(flags['open.url'] ? new URL(flags['open.url'], url).href : url)
    if (flags.clipboard) copyText(pub || url) && session.note('notice', `copied ${pub || url} to the clipboard`)
    if (flags.qr ?? !!pub) showQr(session, pub || S.network || url, useTui)
  })

  const versions = { react: pkgVersion(cwd, 'react'), pm: detectPM(cwd) }
  let tui = null
  let quitting = false
  // last-resort exit: restore the terminal, kill everything we started, drop our lock
  let hardExiting = false
  const hardExit = (code, err) => {
    if (hardExiting) return
    hardExiting = true
    try { tui?.restore() } catch {}
    try { session.kill('SIGKILL') } catch {}
    try { tunnelProc?.kill('SIGKILL') } catch {}
    removeLock(cwd)
    if (err) console.error(err)
    process.exit(code)
  }
  const quit = async () => {
    if (quitting) return hardExit(130) // second Ctrl-C / q while stopping: don't wait for next
    quitting = true
    tui?.flash('stopping…')
    tunnelProc?.kill()
    await session.stop()
    tui?.restore()
    if (tui) {
      const tail = session.entries.slice(-12)
      if (tail.length) {
        const { ICON, hhmmss } = await import('../dev/tui.js')
        console.log(c.gray('next-tui · last logs'))
        for (const e of tail) console.log(`${c.gray(hhmmss(e.time))}  ${ICON[e.kind](e.text)}${e.count > 1 ? c.gray(` ×${e.count}`) : ''}`)
      }
    }
    if (flags.profile) log.info(`CPU profiles written to ${c.cyan(profileDir)} ${c.gray('(open in Chrome DevTools → Performance)')}`)
    process.exit(0)
  }
  process.on('SIGINT', quit)
  process.on('SIGTERM', quit)
  process.on('SIGHUP', () => hardExit(129))
  process.on('uncaughtException', (err) => hardExit(1, err))
  process.on('unhandledRejection', (err) => hardExit(1, err))
  process.on('exit', () => { try { session.kill('SIGKILL') } catch {} try { tunnelProc?.kill('SIGKILL') } catch {} removeLock(cwd) })

  if (useTui) {
    const { runTui } = await import('../dev/tui.js')
    const extraInfo = []
    if (flags.profile) extraInfo.push(['CPU profile', profileDir])
    if (flags.inspect) extraInfo.push(['Inspector', flags.inspect === true ? '127.0.0.1:9229' : flags.inspect])
    if (args.includes('--experimental-https')) extraInfo.push(['HTTPS', flags['https.cert'] ? 'custom certificate' : 'self-signed (Next/mkcert)'])
    tui = runTui(session, { onQuit: quit, versions, extraInfo })
    session.start()
  } else {
    runPlain(session, { quit, clear: flags.clear })
  }
}

// ---------- plain mode ----------
function runPlain(session, { quit, clear }) {
  const S = session.s
  session.on('line', (raw) => process.stdout.write((process.stdout.isTTY ? raw : strip(raw)) + '\n'))
  session.on('restart', () => clear && process.stdout.write('\x1b[2J\x1b[H'))
  session.on('note', (e) => console.log(`${c.cyan('◆')} ${e.text}${e.extra.length ? '\n' + e.extra.join('\n') : ''}`))
  if (process.stdin.isTTY) {
    const help = () => console.log(c.gray('shortcuts: ') + [['r', 'restart'], ['o', 'open'], ['u', 'urls'], ['qr', 'qr code'], ['copy', 'copy url'], ['c', 'clear'], ['h', 'help'], ['q', 'quit']].map(([k, d]) => `${c.bold(k)} ${c.gray(d)}`).join('  ') + c.gray('  (type + enter)'))
    const rl = createInterface({ input: process.stdin })
    rl.on('line', (l) => {
      const cmd = l.trim()
      if (cmd === 'r') session.restart('manual')
      else if (cmd === 'o') openUrl(session.publicURL() || S.local)
      else if (cmd === 'u') console.log(`  Local:   ${S.local}\n  Network: ${S.network || '-'}\n  Public:  ${session.publicURL() || '-'}`)
      else if (cmd === 'qr') console.log(renderUnicodeCompact(session.publicURL() || S.network || S.local, { border: 1 }))
      else if (cmd === 'copy') console.log(copyText(session.publicURL() || S.local) ? c.green('copied') : 'clipboard unavailable')
      else if (cmd === 'c') process.stdout.write('\x1b[2J\x1b[H')
      else if (cmd === 'h' || cmd === '?') help()
      else if (cmd === 'q') quit()
    })
    session.once('change', help)
  }
  session.on('exit', () => {})
  session.start()
}

function showQr(session, url, tui) {
  const qr = renderUnicodeCompact(url, { border: 1 }).split('\n')
  session.note('notice', `scan to open ${url}`, qr)
}

function startTunnel(session) {
  if (!hasBin('cloudflared')) {
    session.note('error', '--tunnel needs cloudflared: brew install cloudflared (or see developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads)')
    return { kill() {} }
  }
  const target = session.s.local.replace('0.0.0.0', 'localhost')
  session.note('notice', `starting Cloudflare quick tunnel → ${target}`)
  const p = spawn('cloudflared', ['tunnel', '--no-autoupdate', '--url', target, ...(target.startsWith('https') ? ['--no-tls-verify'] : [])], { stdio: ['ignore', 'pipe', 'pipe'] })
  const onData = (d) => {
    const m = String(d).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/)
    if (m && !session.s.tunnel) {
      session.s.tunnel = m[0]
      session.note('notice', `tunnel ready: ${m[0]}`, [
        "Next blocks cross-origin dev assets by default — add to next.config:",
        "  allowedDevOrigins: ['*.trycloudflare.com']",
      ])
      const qr = renderUnicodeCompact(m[0], { border: 1 }).split('\n')
      session.note('notice', `scan to open ${m[0]}`, qr)
    }
  }
  p.stdout.on('data', onData); p.stderr.on('data', onData)
  p.on('exit', (code) => { if (!session.quitting) session.note('warn', `tunnel exited (${code})`) })
  return p
}
