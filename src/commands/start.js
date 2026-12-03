import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { c, log, nextBin, buildDir, readLock, removeLock, stopProcess, dotenvEnv } from '../utils.js'

export const meta = {
  name: 'start',
  description: 'Start the production server (next start; alias: preview, serve)',
  args: {
    rootDir: { type: 'positional', description: 'Project root' },
    port: { type: 'string', alias: 'p', description: 'Port (default: $PORT or 3000)' },
    host: { type: 'string', alias: 'H', optionalValue: true, description: 'Hostname to bind' },
    takeover: { type: 'boolean', description: 'Stop the next-tui server holding the port first' },
    dotenv: { type: 'string', description: 'Load an env file into the server' },
  },
}


export async function run({ cwd, flags, rest }) {
  if (!existsSync(join(buildDir(cwd), 'BUILD_ID'))) {
    log.error(`No production build found. Run ${c.cyan('next-tui build')} first.`)
    process.exitCode = 1
    return
  }
  const env = dotenvEnv(cwd, flags.dotenv)
  const port = Number(flags.port || env.PORT || 3000)
  const lock = readLock(cwd)
  if (lock && Number(lock.port) === port) {
    if (!lock.verified) { log.error(`Port ${port} is held by pid ${lock.pid}, which doesn't look like next-tui; stop it yourself.`); process.exitCode = 1; return }
    if (!flags.takeover) {
      log.error(`Port ${port} is used by a running server (pid ${lock.pid}). Pass ${c.cyan('--takeover')} to replace it.`)
      process.exitCode = 1
      return
    }
    log.step(`Stopping server ${c.gray(`(pid ${lock.pid})`)}`)
    if (!(await stopProcess(lock.pid))) { log.error(`Process ${lock.pid} did not exit.`); process.exitCode = 1; return }
    removeLock(cwd, lock.pid)
  } else if (flags.takeover) log.info(`Nothing to take over on port ${port}.`)

  const args = ['start']
  if (flags.port) args.push('--port', String(flags.port))
  if (typeof flags.host === 'string') args.push('--hostname', flags.host)
  else if (flags.host) args.push('--hostname', '0.0.0.0')
  const [bin, pre] = nextBin(cwd)
  const child = spawn(bin, [...pre, ...args, ...rest], { cwd, env, stdio: 'inherit', shell: process.platform === 'win32' })
  const forward = (sig) => child.kill(sig)
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, forward)
  process.exitCode = await new Promise((resolve) => {
    child.on('exit', (code, sig) => resolve(code ?? (sig === 'SIGINT' || sig === 'SIGTERM' ? 0 : 1)))
    child.on('error', (e) => { log.error(e.message); resolve(127) })
  })
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.off(sig, forward)
}
