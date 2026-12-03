import { lstatSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { c, log, readPkg, readLock } from '../utils.js'

export const meta = {
  name: 'cleanup',
  description: 'Remove build output and caches (alias: clean)',
  args: {
    rootDir: { type: 'positional', description: 'Project root' },
    all: { type: 'boolean', description: 'Also remove out/' },
    'dry-run': { type: 'boolean', description: 'Only list what would be removed' },
  },
}

function size(path) {
  try {
    const s = lstatSync(path)
    if (!s.isDirectory()) return s.size
    return readdirSync(path).reduce((n, e) => n + size(join(path, e)), 0)
  } catch { return 0 }
}

function fmtBytes(n) {
  const units = ['B', 'KB', 'MB', 'GB']
  let i = 0
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++ }
  return `${i ? n.toFixed(1) : n} ${units[i]}`
}

const exists = (p) => { try { lstatSync(p); return true } catch { return false } }

export async function run({ cwd, flags }) {
  if (!readPkg(cwd)) { log.error(`No package.json in ${cwd}`); process.exitCode = 1; return }
  const dry = flags['dry-run']
  const lock = readLock(cwd)
  if (lock && !dry) log.warn(`A dev server is running (pid ${lock.pid}); restart it after cleanup.`)
  const targets = ['.next', ...(flags.all ? ['out'] : []), 'node_modules/.cache', 'tsconfig.tsbuildinfo']
  let total = 0, count = 0
  for (const t of targets) {
    const path = join(cwd, t)
    if (!exists(path)) continue
    const n = size(path)
    if (!dry) {
      try { rmSync(path, { recursive: true, force: true }) } catch (e) { log.error(`${t}: ${e.message}`); process.exitCode = 1; continue }
    }
    total += n; count++
    log.step(`${dry ? 'Would remove' : 'Removed'} ${c.cyan(t)} ${c.gray(fmtBytes(n))}`)
  }
  if (!count) log.info('Nothing to clean.')
  else log.success(`${dry ? 'Would free' : 'Freed'} ${c.bold(fmtBytes(total))}`)
}
