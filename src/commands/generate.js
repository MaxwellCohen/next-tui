import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { c, log, fmtMs, nextBin, run as exec, dotenvEnv } from '../utils.js'

export const meta = {
  name: 'generate',
  description: "Build a static export into out/ (requires output: 'export'; alias: export)",
  args: {
    rootDir: { type: 'positional', description: 'Project root' },
    dotenv: { type: 'string', description: 'Load an env file into the build' },
  },
}

const countFiles = (dir) => readdirSync(dir, { withFileTypes: true })
  .reduce((n, e) => n + (e.isDirectory() ? countFiles(join(dir, e.name)) : 1), 0)

export async function run({ cwd, flags, rest }) {
  const [bin, pre] = nextBin(cwd)
  const start = performance.now()
  const startedAt = Date.now()
  const code = await exec(bin, [...pre, 'build', ...rest], { cwd, env: dotenvEnv(cwd, flags.dotenv) })
  process.exitCode = code
  if (code) return log.error(`Build failed after ${fmtMs(performance.now() - start)}`)
  const out = join(cwd, 'out')
  if (existsSync(out) && statSync(out).mtimeMs >= startedAt - 1000) {
    log.success(`Exported ${c.bold(countFiles(out))} files to ${c.cyan('out/')} in ${fmtMs(performance.now() - start)}`)
    log.info(`Preview it with ${c.cyan('npx serve out')}`)
  } else {
    log.warn(`Build succeeded but no fresh ${c.cyan('out/')} was produced. Set ${c.cyan("output: 'export'")} in next.config.`)
  }
}
