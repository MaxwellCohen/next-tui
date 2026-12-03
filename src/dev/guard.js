// Process guard for `next dev`. next-tui spawns this as the leader of a new process group:
//   node guard.js <cmd> [...args]
// - runs the command with stdout AND stderr on our stdout pipe, so their order is preserved
// - if next-tui goes away (its end of our stdin pipe closes — even after SIGKILL), it kills the whole group
// - SIGTERM/SIGINT reach next through the process group; the guard waits for next to exit and mirrors its exit
import { spawn, execFileSync } from 'node:child_process'

const [cmd, ...args] = process.argv.slice(2)
const env = { ...process.env }
// options meant for next only (e.g. --cpu-prof) shouldn't apply to this guard
if (env.NEXT_TUI_CHILD_NODE_OPTIONS !== undefined) { env.NODE_OPTIONS = env.NEXT_TUI_CHILD_NODE_OPTIONS; delete env.NEXT_TUI_CHILD_NODE_OPTIONS }

const child = spawn(cmd, args, { stdio: ['ignore', 1, 1], env })
child.on('error', (e) => { process.stdout.write(`⨯ failed to start next: ${e.message}\n`); process.exit(127) })
child.on('exit', (code, sig) => {
  // next dev can exit while its workers (or anything they started) are still running, e.g. a worker that
  // ignores SIGTERM — take the rest of our process group down with us so nothing keeps the port
  killGroupMembers()
  process.exit(code ?? (sig ? 128 + ({ SIGHUP: 1, SIGINT: 2, SIGKILL: 9, SIGTERM: 15 }[sig] || 0) : 1))
})

function killGroupMembers() {
  if (process.platform === 'win32') return // taskkill /T already covers the tree
  try {
    const out = execFileSync('ps', ['-A', '-o', 'pid=,pgid='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    for (const row of out.trim().split('\n')) {
      const [pid, pgid] = row.trim().split(/\s+/).map(Number)
      if (pgid === process.pid && pid !== process.pid) { try { process.kill(pid, 'SIGKILL') } catch {} }
    }
  } catch {}
}

// signals arrive for the whole group; next handles them, we just wait for it
for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => {})

let orphaned = false
function killTree(sig) {
  if (process.platform === 'win32') { try { execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }) } catch {} return }
  try { process.kill(-process.pid, sig) } catch { try { child.kill(sig) } catch {} }
}
function onParentGone() {
  if (orphaned) return
  orphaned = true
  killTree('SIGTERM')
  setTimeout(() => { killTree('SIGKILL'); process.exit(1) }, 3000).unref()
}
process.stdin.on('end', onParentGone)
process.stdin.on('close', onParentGone)
process.stdin.on('error', onParentGone)
process.stdin.resume()
