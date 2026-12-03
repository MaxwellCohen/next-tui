import { c, log, readPkg, localBin, run as exec, detectPM, installArgs } from '../utils.js'

export const meta = {
  name: 'test',
  description: 'Run tests (Vitest, Jest, Playwright or Cypress)',
  args: {
    watch: { type: 'boolean', description: 'Watch mode' },
    e2e: { type: 'boolean', description: 'Run end-to-end tests (Playwright/Cypress)' },
  },
}

const RUNNERS = [
  { dep: 'vitest', bin: 'vitest', args: (w) => (w ? ['watch'] : ['run']) },
  { dep: 'jest', bin: 'jest', args: (w) => (w ? ['--watch'] : []) },
  { dep: '@playwright/test', bin: 'playwright', args: (w) => (w ? ['test', '--ui'] : ['test']), e2e: true },
  { dep: 'cypress', bin: 'cypress', args: (w) => (w ? ['open'] : ['run']), e2e: true },
]

export async function run({ cwd, flags, positionals, rest }) {
  const fail = (msg) => { log.error(msg); process.exitCode = 1 }
  const pkg = readPkg(cwd)
  const deps = { ...pkg?.dependencies, ...pkg?.devDependencies }
  const runner = RUNNERS.find((r) => deps[r.dep] && (!flags.e2e || r.e2e))
  if (!runner) {
    const pm = detectPM(cwd)
    const dep = flags.e2e ? '@playwright/test' : 'vitest'
    return fail(`No ${flags.e2e ? 'e2e ' : ''}test runner found. Try ${c.cyan(`${pm} ${installArgs(pm, [dep], { dev: true }).join(' ')}`)}`)
  }
  const bin = localBin(cwd, runner.bin)
  if (!bin) return fail(`${runner.dep} is listed in package.json but not installed.`)
  const args = [...runner.args(flags.watch), ...positionals, ...rest]
  log.step(`${runner.bin} ${args.join(' ')}`)
  process.exitCode = await exec(bin, args, { cwd })
}
