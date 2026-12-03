import { c, log, fmtMs, nextBin, run as exec, dotenvEnv } from '../utils.js'

export const meta = {
  name: 'build',
  description: 'Build the app for production (next build)',
  args: {
    rootDir: { type: 'positional', description: 'Project root' },
    profile: { type: 'boolean', description: 'Enable React production profiling' },
    debug: { type: 'boolean', description: 'Verbose build output' },
    dotenv: { type: 'string', description: 'Load an env file into the build' },
    logLevel: { type: 'string', description: 'silent | info | verbose', values: ['silent', 'info', 'verbose'] },
    prerender: { type: 'boolean', description: "Static export: use `generate` with output: 'export'" },
  },
}

export async function run({ cwd, flags, rest }) {
  if (flags.prerender) log.warn(`--prerender: set ${c.cyan("output: 'export'")} in next.config and run ${c.cyan('next-tui generate')}.`)
  const silent = flags.logLevel === 'silent'
  const args = ['build']
  if (flags.profile) args.push('--profile')
  if (flags.debug || flags.logLevel === 'verbose') args.push('--debug')
  const env = dotenvEnv(cwd, flags.dotenv)
  const [bin, pre] = nextBin(cwd)
  const start = performance.now()
  const code = await exec(bin, [...pre, ...args, ...rest], { cwd, env, ...(silent && { stdio: ['inherit', 'ignore', 'inherit'] }) })
  const time = fmtMs(performance.now() - start)
  if (code) log.error(`Build failed after ${time}`)
  else if (!silent) log.success(`Build completed in ${c.bold(time)}`)
  process.exitCode = code
}
