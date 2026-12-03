// Command router: `next-tui <command> [flags]`. Each command module in ./commands exports
//   meta = { name, description, args: { flagName: { type: 'boolean'|'string'|'positional', alias?, default?, description, values? } } }
//   run(ctx)  ctx = { cwd, flags, positionals, rest }   (rest = unknown flags + anything after `--`, passed to `next`)
import { resolve } from 'node:path'
import { c, suggest, log } from './utils.js'
import { checkForUpdate } from './update-check.js'

export const commands = {
  dev: () => import('./commands/dev.js'),
  build: () => import('./commands/build.js'),
  start: () => import('./commands/start.js'),
  preview: () => import('./commands/start.js'),
  generate: () => import('./commands/generate.js'),
  info: () => import('./commands/info.js'),
  upgrade: () => import('./commands/upgrade.js'),
  cleanup: () => import('./commands/cleanup.js'),
  add: () => import('./commands/add.js'),
  analyze: () => import('./commands/analyze.js'),
  typecheck: () => import('./commands/typecheck.js'),
  lint: () => import('./commands/lint.js'),
  prepare: () => import('./commands/prepare.js'),
  test: () => import('./commands/test.js'),
  curl: () => import('./commands/curl.js'),
  docs: () => import('./commands/docs.js'),
  init: () => import('./commands/init.js'),
  complete: () => import('./commands/complete.js'),
}
const NEXT_PASSTHROUGH = ['telemetry', 'experimental-analyze', 'experimental-test', 'experimental-compile', 'experimental-generate']
// commands that work outside a project
const NO_PROJECT = ['init', 'docs', 'complete']
export const aliases = { clean: 'cleanup', 'add-template': 'add', typegen: 'prepare', export: 'generate', serve: 'start' }

const globalArgs = {
  cwd: { type: 'string', description: 'Project root (default: current directory)' },
  help: { type: 'boolean', alias: 'h', description: 'Show help' },
}

// `next` flags that take a separate value; any other unknown flag is treated as boolean so it can't
// swallow the project directory (e.g. `next-tui dev --turbopack ./app`)
const NEXT_VALUE_FLAGS = new Set(['--experimental-https-key', '--experimental-https-cert', '--experimental-https-ca', '--experimental-upload-trace',
  '--keepAliveTimeout', '--hostname', '--port', '--experimental-build-mode', '--debug-build-paths', '--experimental-debug-memory-usage'])

// `next` flags whose value is optional: only these exact words are taken as the value
const NEXT_OPTIONAL_VALUES = { '--internal-trace': ['all', 'overview'] }

export function parseArgs(argv, spec) {
  const all = { ...globalArgs, ...spec }
  const byAlias = {}
  for (const [k, v] of Object.entries(all)) for (const a of [].concat(v.alias || [])) byAlias[a] = k
  const flags = {}, positionals = [], rest = [], unknown = [], errors = []
  for (const [k, v] of Object.entries(all)) if (v.default !== undefined) flags[k] = v.default
  for (let i = 0; i < argv.length; i++) {
    let tok = argv[i]
    if (tok === '--') { rest.push(...argv.slice(i + 1)); break }
    // `-p3000` → `-p 3000` for known single-letter aliases of value flags
    const sm = tok.match(/^-([a-zA-Z])(.+)$/)
    if (sm && byAlias[sm[1]] && all[byAlias[sm[1]]].type === 'string' && !sm[2].startsWith('=')) tok = `-${sm[1]}=${sm[2]}`
    const m = tok.match(/^--?([^=]+)(?:=(.*))?$/)
    if (!m || tok === '-' || /^-\d/.test(tok)) { positionals.push(tok); continue }
    let [, name, val] = m
    const short = !tok.startsWith('--')
    if (short) name = byAlias[name] ?? name
    let neg = false
    if (!all[name] && name.startsWith('no-') && all[name.slice(3)]) { name = name.slice(3); neg = true }
    const def = all[name]
    if (!def) {
      unknown.push(name); rest.push(tok)
      if (val === undefined && NEXT_VALUE_FLAGS.has(tok) && argv[i + 1] !== undefined && !argv[i + 1].startsWith('-')) rest.push(argv[++i])
      else if (val === undefined && NEXT_OPTIONAL_VALUES[tok]?.includes(argv[i + 1])) rest.push(argv[++i])
      continue
    }
    const next = argv[i + 1]
    if (def.type === 'boolean') {
      if (val === undefined && /^(true|false)$/.test(next ?? '')) val = argv[++i] // `--tui false`
      flags[name] = neg ? false : val === undefined ? true : !/^(false|0|no)$/i.test(val)
    } else if (val !== undefined) flags[name] = val
    else if (next !== undefined && !next.startsWith('-')) flags[name] = argv[++i]
    else if (def.optionalValue) flags[name] = true // e.g. bare `--inspect`
    else errors.push(`--${name} needs a value`)
  }
  return { flags, positionals, rest, unknown, errors, spec: all }
}

export function printHelp(meta) {
  const args = { ...meta.args, ...globalArgs }
  console.log(`\n${c.bold(`next-tui ${meta.name}`)} ${c.gray('—')} ${meta.description}\n`)
  const pos = Object.entries(args).filter(([, v]) => v.type === 'positional')
  console.log(`${c.bold('USAGE')} next-tui ${meta.name}${pos.map(([k]) => ` [${k.toUpperCase()}]`).join('')} [OPTIONS]\n`)
  const rows = Object.entries(args).filter(([, v]) => v.type !== 'positional').map(([k, v]) => [
    `${[].concat(v.alias || []).map((a) => `-${a}, `).join('')}--${k}${v.type === 'string' ? '=<value>' : ''}`,
    `${v.description || ''}${v.default !== undefined ? c.gray(` (default: ${v.default})`) : ''}`,
  ])
  const w = Math.max(...rows.map((r) => r[0].length)) + 2
  console.log(c.bold('OPTIONS'))
  for (const [a, d] of rows) console.log('  ' + c.cyan(a.padEnd(w)) + d)
  console.log()
}

async function mainHelp() {
  console.log(`\n${c.bold('▲ next-tui')} ${c.gray('— a Nuxt-style CLI for Next.js')}\n`)
  console.log(`${c.bold('USAGE')} next-tui <command> [OPTIONS]   ${c.gray('(no command = dev)')}\n\n${c.bold('COMMANDS')}`)
  const names = Object.keys(commands)
  const metas = await Promise.all(names.map(async (n) => (await commands[n]()).meta))
  const seen = new Set()
  for (const m of metas) { if (seen.has(m.name)) continue; seen.add(m.name); console.log('  ' + c.cyan(m.name.padEnd(12)) + m.description) }
  console.log(`\nRun ${c.cyan('next-tui <command> --help')} for command options.\n`)
}

export async function main(argv = process.argv.slice(2)) {
  if (argv[0] === '--version' || argv[0] === '-v') {
    const { readFileSync } = await import('node:fs')
    console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version); return
  }
  let name = argv[0] && !argv[0].startsWith('-') ? argv[0] : null
  if (!name && (argv.includes('--help') || argv.includes('-h'))) return mainHelp()
  if (name === 'help') return mainHelp()
  let rest = name ? argv.slice(1) : argv
  name = aliases[name] || name || 'dev'
  if (!commands[name]) {
    const s = suggest(name, [...Object.keys(commands), ...Object.keys(aliases)])
    if (s && process.stdin.isTTY) {
      const { confirm } = await import('./utils.js')
      if (await confirm(`Unknown command ${c.bold(name)}. Did you mean ${c.cyan(s)}?`)) { name = aliases[s] || s }
      else process.exit(1)
    } else if (NEXT_PASSTHROUGH.includes(name)) {
      // next's own subcommands we don't wrap (e.g. `next telemetry`) run as-is
      const { nextBin, run } = await import('./utils.js')
      const [bin, pre] = nextBin(process.cwd())
      process.exit(await run(bin, [...pre, name, ...rest]))
    } else {
      log.error(`Unknown command ${c.bold(name)}.${s ? ` Did you mean ${c.cyan(s)}?` : ''} Run ${c.cyan('next-tui --help')} for the list.`)
      process.exit(1)
    }
  }
  const mod = await commands[name]()
  const parsed = parseArgs(rest, mod.meta.args || {})
  if (parsed.errors.length) { for (const e of parsed.errors) log.error(e); process.exitCode = 1; return }
  if (parsed.flags.help) return printHelp(mod.meta)
  for (const u of parsed.unknown) {
    const s = suggest(u, Object.keys(parsed.spec))
    if (s) log.warn(`Unknown flag ${c.bold('--' + u)}, did you mean ${c.cyan('--' + s)}? (passing it to next)`)
  }
  const cwd = resolve(parsed.flags.cwd || parsed.positionals.find((p, i) => i === 0 && mod.meta.args?.rootDir) || '.')
  if (!NO_PROJECT.includes(name)) {
    const { existsSync } = await import('node:fs')
    if (!existsSync(resolve(cwd, 'package.json'))) {
      log.error(`No package.json in ${c.bold(cwd)}. Run this inside a Next.js project, or pass ${c.cyan('--cwd <dir>')}.`)
      process.exitCode = 1
      return
    }
  }
  if (name !== 'complete') checkForUpdate().catch(() => {})
  await mod.run({ cwd, flags: parsed.flags, positionals: parsed.positionals, rest: parsed.rest })
}
