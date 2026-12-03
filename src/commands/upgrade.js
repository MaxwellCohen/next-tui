import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { c, log, readPkg, pkgVersion, detectPM, installArgs, run as exec, buildDir, confirm } from '../utils.js'

export const meta = {
  name: 'upgrade',
  description: 'Upgrade Next.js and React',
  args: {
    rootDir: { type: 'positional', description: 'Project root' },
    channel: { type: 'string', alias: 'ch', default: 'stable', description: 'stable | canary | rc', values: ['stable', 'canary', 'rc'] },
    force: { type: 'boolean', alias: 'f', description: 'Remove node_modules and lockfile first' },
    dedupe: { type: 'boolean', description: 'Dedupe dependencies afterwards' },
    codemod: { type: 'boolean', description: 'Use the official `@next/codemod upgrade` flow' },
  },
}

const LOCKFILES = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb']

export async function run({ cwd, flags, rest }) {
  const fail = (msg) => { log.error(msg); process.exitCode = 1 }
  const tag = { stable: 'latest', canary: 'canary', rc: 'rc' }[flags.channel]
  if (!tag) return fail(`Unknown channel "${flags.channel}" (stable, canary, rc).`)
  if (!readPkg(cwd)) return fail(`No package.json in ${cwd}`)
  const before = pkgVersion(cwd, 'next')

  if (flags.codemod) {
    log.step('Running the official Next.js upgrade codemod')
    process.exitCode = await exec('npx', ['--yes', '@next/codemod@latest', 'upgrade', tag, ...rest], { cwd })
    if (process.exitCode) return
  } else {
    log.info(`Tip: ${c.cyan('next-tui upgrade --codemod')} runs Next's official upgrade flow, including code migrations.`)
    const pm = detectPM(cwd) // before lockfiles are removed
    if (flags.force) {
      if (!(await confirm('Remove node_modules and lockfile?', false))) return fail('Aborted.')
      for (const f of ['node_modules', ...LOCKFILES]) {
        if (existsSync(join(cwd, f))) { rmSync(join(cwd, f), { recursive: true, force: true }); log.step(`Removed ${f}`) }
      }
    }
    const args = installArgs(pm, [`next@${tag}`, 'react@latest', 'react-dom@latest'])
    log.step(`${pm} ${args.join(' ')}`)
    process.exitCode = await exec(pm, [...args, ...rest], { cwd })
    if (process.exitCode) return log.error('Install failed.')
    if (flags.dedupe) {
      if (pm === 'yarn') log.warn('Skipping --dedupe: not supported for yarn.')
      else process.exitCode = await exec(pm, ['dedupe'], { cwd })
    }
  }

  log.success(`next ${c.gray(before || 'none')} → ${c.green(pkgVersion(cwd, 'next') || 'unknown')}`)
  if (existsSync(buildDir(cwd))) { rmSync(buildDir(cwd), { recursive: true, force: true }); log.step('Removed .next cache') }
}
