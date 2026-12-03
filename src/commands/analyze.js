import { c, log, nextBin, pkgVersion, run as exec, versionGte, detectPM, installArgs } from '../utils.js'

export const meta = {
  name: 'analyze',
  description: 'Analyze the production bundle',
  args: {
    rootDir: { type: 'positional', description: 'Project root' },
    json: { type: 'boolean', description: 'JSON output (if supported)' },
  },
}

export async function run({ cwd, flags, rest }) {
  const [bin, pre] = nextBin(cwd)
  const next = pkgVersion(cwd, 'next')
  // Next 16.1–16.3 ship `next experimental-analyze`; 16.4 renamed it to `next analyze`
  const sub = versionGte(next, 16, 4) ? 'analyze' : 'experimental-analyze'
  if (flags.json) log.warn(`--json is not supported by the analyzer; ignoring.${versionGte(next, 16, 1) ? ` Try ${c.cyan(`next ${sub} export`)}.` : ''}`)
  if (versionGte(next, 16, 1)) {
    process.exitCode = await exec(bin, [...pre, sub, ...rest], { cwd })
  } else if (pkgVersion(cwd, '@next/bundle-analyzer')) {
    log.info('Using @next/bundle-analyzer (it must wrap your next.config).')
    process.exitCode = await exec(bin, [...pre, 'build', ...rest], { cwd, env: { ...process.env, ANALYZE: 'true' } })
  } else {
    const pm = detectPM(cwd)
    log.error(`Bundle analysis needs Next 16.1+ or @next/bundle-analyzer (found next ${next || 'none'}).`)
    log.info(`Install: ${c.cyan(`${pm} ${installArgs(pm, ['@next/bundle-analyzer'], { dev: true }).join(' ')}`)}`)
    log.info(`Then wrap next.config: ${c.cyan("require('@next/bundle-analyzer')({ enabled: process.env.ANALYZE === 'true' })")}`)
    process.exitCode = 1
  }
}
