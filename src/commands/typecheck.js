import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { c, log, fmtMs, nextBin, localBin, run as exec, detectPM, installArgs } from '../utils.js'

export const meta = {
  name: 'typecheck',
  description: 'Generate route types and run tsc --noEmit',
  args: {
    rootDir: { type: 'positional', description: 'Project root' },
    watch: { type: 'boolean', description: 'Watch mode' },
  },
}

export async function run({ cwd, flags, rest }) {
  const fail = (msg) => { log.error(msg); process.exitCode = 1 }
  const tsc = localBin(cwd, 'tsc')
  if (!tsc) {
    const pm = detectPM(cwd)
    return fail(`TypeScript is not installed. Run ${c.cyan(`${pm} ${installArgs(pm, ['typescript', '@types/react', '@types/node'], { dev: true }).join(' ')}`)}`)
  }
  if (!existsSync(join(cwd, 'tsconfig.json'))) return fail('No tsconfig.json found.')
  const [bin, pre] = nextBin(cwd)
  log.step('next typegen')
  if (await exec(bin, [...pre, 'typegen'], { cwd })) log.warn('next typegen failed (needs Next 15.5+); continuing.')
  log.step('tsc --noEmit')
  const start = performance.now()
  process.exitCode = await exec(tsc, ['--noEmit', ...(flags.watch ? ['--watch'] : []), ...rest], { cwd })
  if (process.exitCode) log.error('Type check failed.')
  else log.success(`No type errors (${fmtMs(performance.now() - start)})`)
}
