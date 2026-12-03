import { existsSync } from 'node:fs'
import { join } from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import { c, log, readPkg, pkgVersion, detectPM, buildDir, readLock, copyText, versionGte } from '../utils.js'

export const meta = {
  name: 'info',
  description: 'Show environment and project details',
  args: {
    rootDir: { type: 'positional', description: 'Project root' },
    json: { type: 'boolean', description: 'Output JSON' },
  },
}

function pmVersion(pm) {
  try { return execFileSync(pm, ['--version'], { stdio: ['ignore', 'pipe', 'ignore'], shell: process.platform === 'win32', timeout: 5000 }).toString().trim() } catch { return null }
}

function collect(cwd) {
  const pkg = readPkg(cwd) || {}
  const deps = { ...pkg.dependencies, ...pkg.devDependencies }
  const has = (...p) => p.some((x) => existsSync(join(cwd, x)))
  const routers = [has('app', 'src/app') && 'App Router', has('pages', 'src/pages') && 'Pages Router'].filter(Boolean)
  const next = pkgVersion(cwd, 'next')
  const pm = detectPM(cwd)
  const lock = readLock(cwd)
  const pmv = pmVersion(pm)
  return {
    os: `${os.type()} ${os.release()} (${os.arch()})`,
    node: process.version,
    packageManager: pmv ? `${pm}@${pmv}` : pm,
    next,
    react: pkgVersion(cwd, 'react'),
    reactDom: pkgVersion(cwd, 'react-dom'),
    typescript: pkgVersion(cwd, 'typescript'),
    bundler: !next ? null : versionGte(next, 16) ? 'Turbopack (default)' : 'webpack (default)',
    router: routers.join(' + ') || null,
    config: ['next.config.js', 'next.config.mjs', 'next.config.ts', 'next.config.cjs', 'next.config.mts'].find((f) => has(f)) || null,
    nextDependencies: Object.fromEntries(Object.keys(deps).filter((d) => /^(next-|@next\/|@vercel\/)/.test(d)).sort()
      .map((d) => [d, pkgVersion(cwd, d) || deps[d]])),
    buildDir: existsSync(buildDir(cwd)),
    devServer: lock ? { url: lock.url, pid: lock.pid } : null,
  }
}

export async function run({ cwd, flags }) {
  if (!readPkg(cwd)) log.warn(`No package.json in ${cwd}`)
  const info = collect(cwd)
  if (flags.json) return console.log(JSON.stringify(info, null, 2))
  const rows = [
    ['Operating system', info.os],
    ['Node.js', info.node],
    ['Package manager', info.packageManager],
    ['next', info.next],
    ['react', info.react],
    ['react-dom', info.reactDom],
    ['typescript', info.typescript],
    ['Bundler', info.bundler],
    ['Router', info.router],
    ['Config', info.config],
    ['Next dependencies', Object.entries(info.nextDependencies).map(([k, v]) => `${k}@${v}`).join(', ')],
    ['Build dir (.next)', info.buildDir ? 'yes' : 'no'],
    ['Dev server', info.devServer ? `${info.devServer.url} (pid ${info.devServer.pid})` : 'not running'],
  ].map(([k, v]) => [k, v || '-'])
  const w = Math.max(...rows.map((r) => r[0].length))
  log.info(`Project: ${c.gray(cwd)}\n`)
  for (const [k, v] of rows) console.log(`  ${c.cyan(k.padEnd(w))}  ${v}`)
  console.log()
  if (process.stdout.isTTY && process.stdin.isTTY) {
    const md = ['| | |', '| --- | --- |', ...rows.map(([k, v]) => `| **${k}** | ${v} |`)].join('\n')
    if (copyText(md)) log.success('Copied as a Markdown table to the clipboard.')
  }
}
