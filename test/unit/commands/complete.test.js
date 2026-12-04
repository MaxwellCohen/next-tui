import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { capture, setTTY } from './helpers.js'

vi.mock('../../../src/cli.js', () => {
  const fakeMeta = (name, description, args) => () => Promise.resolve({ meta: { name, description, args } })
  return {
  commands: {
    dev: fakeMeta('dev', 'Start: dev', {
      rootDir: { type: 'positional', description: 'Root' },
      port: { type: 'string', alias: 'p', description: 'Port' },
      host: { type: 'string', alias: ['H', 'hn'] },
      open: { type: 'boolean', alias: 'o', description: 'Open' },
    }),
    upgrade: fakeMeta('upgrade', 'Upgrade', { channel: { type: 'string', alias: 'ch', description: 'Channel' } }),
    add: fakeMeta('add', "Add it's", { template: { type: 'positional', values: ['page', "it's"] }, name: { type: 'string', description: "it's \\ here" } }),
    start: fakeMeta('start', 'Start prod', {}),
    preview: fakeMeta('start', 'Start prod', {}),
    broken: () => { throw new Error('nope') },
  },
  aliases: { serve: 'start', ghost: 'does-not-exist', preview: 'start' },
  }
})
import { run, meta } from '../../../src/commands/complete.js'

let out
beforeEach(() => { vi.clearAllMocks(); out = capture() })
afterEach(() => { process.exitCode = undefined })

const gen = async (shell) => { out.lines.length = 0; await run({ positionals: [shell] }); return out.text() }

describe('complete', () => {
  it('has meta listing shells', () => {
    expect(meta.args.shell.values).toEqual(['zsh', 'bash', 'fish', 'powershell'])
  })

  it('rejects unknown/missing shells', async () => {
    await run({ positionals: ['tcsh'] })
    expect(out.text()).toMatch(/Usage: next-tui complete <zsh\|bash\|fish\|powershell>/)
    expect(process.exitCode).toBe(1)
    process.exitCode = undefined
    await run({ positionals: [] })
    expect(process.exitCode).toBe(1)
  })

  it('bash: command list incl. aliases, valued flags, value overrides', async () => {
    const s = await gen('bash')
    expect(s).toMatch(/^# next-tui bash completion/)
    expect(s).toContain("opts='dev upgrade add start preview serve broken'")
    // dev: port gets VALUES, host takes a file/free value, aliases expanded
    expect(s).toContain("--port|-p) opts='3000 3001 8080' ;;")
    expect(s).toContain("--host|-H|-hn) opts='localhost 0.0.0.0' ;;")
    expect(s).toContain("--cwd) files=1 ;;")
    // upgrade: channel values merged with existing arg
    expect(s).toContain("--channel|-ch) opts='stable canary rc' ;;")
    // flag listing includes boolean flags and --help
    expect(s).toContain("--open -o")
    expect(s).toContain("--help -h")
    // positional words
    expect(s).toContain("opts='page it'\\''s'")
    // positional-less commands fall back to files
    expect(s).toMatch(/start\|preview\|serve\)/)
    expect(s).toContain('else files=1; fi')
    expect(s).toContain('complete -o filenames -F _next_tui next-tui')
  })

  it('zsh: described command list with escaping', async () => {
    const s = await gen('zsh')
    expect(s).toMatch(/^#compdef next-tui/)
    expect(s).toContain("'dev:Start\\: dev'")
    expect(s).toContain("'serve:Start prod'")
    expect(s).toContain("'add:Add it'\\''s'")
    expect(s).toContain('compdef _next_tui next-tui')
    expect(s).toContain('case "$cmd" in')
  })

  it('fish: -s for single-letter aliases, -o for longer, -x with values, -r for free values', async () => {
    const s = await gen('fish')
    expect(s).toContain("complete -c next-tui -n __fish_use_subcommand -f -a dev -d 'Start: dev'")
    expect(s).toContain("complete -c next-tui -n __fish_use_subcommand -f -a serve -d 'Start prod'")
    expect(s).toContain("-n '__fish_seen_subcommand_from dev'")
    expect(s).toContain("-l port -s p -x -a '3000 3001 8080' -d 'Port'")
    expect(s).toContain("-l host -s H -o hn -x -a 'localhost 0.0.0.0' -d 'host'")
    expect(s).toContain("-l cwd -r -d 'Project root'")
    expect(s).toContain("-l open -s o -d 'Open'")
    expect(s).toContain("-l channel -o ch -x -a 'stable canary rc' -d 'Channel'")
    expect(s).toContain("-f -a 'page it\\'s'")
    expect(s).toContain("-d 'it\\'s \\\\ here'")
    expect(s.endsWith('\n')).toBe(true)
  })

  it('powershell: spec table with escaped values', async () => {
    const s = await gen('powershell')
    expect(s).toContain('Register-ArgumentCompleter -Native -CommandName next-tui')
    expect(s).toContain("'dev' = @{ flags = @('--port', '-p', '--host'")
    expect(s).toContain("'--port' = @('3000', '3001', '8080')")
    expect(s).toContain("words = @('page', 'it''s')")
    expect(s).toContain("'serve' = @{")
    expect(s).toContain('values = @{  }')
  })

  it('prints install hint to stderr only on a TTY', async () => {
    await gen('zsh')
    expect(out.text()).not.toMatch(/Install:/)
    const restore = setTTY(process.stdout, true)
    try {
      expect(await gen('zsh')).toMatch(/Install: next-tui complete zsh >> ~\/\.zshrc/)
      expect(await gen('powershell')).toMatch(/Install: .*\$PROFILE/)
    } finally { restore() }
  })
})
