import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, realpathSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const h = vi.hoisted(() => ({
  checkForUpdate: vi.fn(), confirm: vi.fn(), nextBin: vi.fn(), run: vi.fn(),
  info: vi.fn(), dev: vi.fn(), docs: vi.fn(),
}))
vi.mock('../../src/update-check.js', () => ({ checkForUpdate: h.checkForUpdate }))
vi.mock('../../src/utils.js', async (orig) => ({ ...(await orig()), confirm: h.confirm, nextBin: h.nextBin, run: h.run }))
vi.mock('../../src/commands/info.js', () => ({
  meta: { name: 'info', description: 'Show info', args: { json: { type: 'boolean', description: 'JSON out' }, rootDir: { type: 'positional', description: 'root' } } },
  run: h.info,
}))
vi.mock('../../src/commands/dev.js', () => ({
  meta: { name: 'dev', description: 'Dev server', args: { port: { type: 'string', alias: 'p', description: 'Port', default: '3000' }, tui: { type: 'boolean', default: true, description: 'TUI' }, inspect: { type: 'string', optionalValue: true, description: 'inspect' } } },
  run: h.dev,
}))
vi.mock('../../src/commands/docs.js', () => ({ meta: { name: 'docs', description: 'Docs' }, run: h.docs }))

const { parseArgs, printHelp, main, commands, aliases } = await import('../../src/cli.js')
const pkgVersion = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version

const spec = {
  port: { type: 'string', alias: 'p', default: '3000', description: 'Port' },
  open: { type: 'boolean', alias: 'o', description: 'Open' },
  tui: { type: 'boolean', default: true, description: 'TUI' },
  inspect: { type: 'string', optionalValue: true },
  root: { type: 'positional' },
}

describe('parseArgs', () => {
  it('applies defaults and global flags', () => {
    const r = parseArgs([], spec)
    expect(r.flags).toEqual({ port: '3000', tui: true })
    expect(r.spec.cwd).toBeDefined()
    expect(r.spec.help).toBeDefined()
  })
  it('parses --flag value, --flag=value and short alias forms', () => {
    expect(parseArgs(['--port', '4000'], spec).flags.port).toBe('4000')
    expect(parseArgs(['--port=5000'], spec).flags.port).toBe('5000')
    expect(parseArgs(['-p', '6000'], spec).flags.port).toBe('6000')
    expect(parseArgs(['-p=7000'], spec).flags.port).toBe('7000')
    expect(parseArgs(['-p8000'], spec).flags.port).toBe('8000')
  })
  it('boolean flags: bare, =value, separate true/false, --no- negation, alias', () => {
    expect(parseArgs(['--open'], spec).flags.open).toBe(true)
    expect(parseArgs(['-o'], spec).flags.open).toBe(true)
    expect(parseArgs(['--open=false'], spec).flags.open).toBe(false)
    expect(parseArgs(['--open=0'], spec).flags.open).toBe(false)
    expect(parseArgs(['--open=NO'], spec).flags.open).toBe(false)
    expect(parseArgs(['--open=yes'], spec).flags.open).toBe(true)
    expect(parseArgs(['--tui', 'false'], spec).flags.tui).toBe(false)
    expect(parseArgs(['--open', 'true'], spec).flags.open).toBe(true)
    expect(parseArgs(['--no-tui'], spec).flags.tui).toBe(false)
    expect(parseArgs(['--no-open'], spec).flags.open).toBe(false)
  })
  it('boolean does not swallow a following non-boolean word', () => {
    const r = parseArgs(['--open', 'dir'], spec)
    expect(r.flags.open).toBe(true)
    expect(r.positionals).toEqual(['dir'])
  })
  it('collects positionals incl. "-", negative numbers', () => {
    const r = parseArgs(['a', '-', '-5', 'b'], spec)
    expect(r.positionals).toEqual(['a', '-', '-5', 'b'])
    expect(r.errors).toEqual([])
  })
  it('`--` passes the remainder to rest verbatim', () => {
    const r = parseArgs(['--open', '--', '--port', '1', 'x'], spec)
    expect(r.rest).toEqual(['--port', '1', 'x'])
    expect(r.flags.port).toBe('3000')
  })
  it('string flag without value errors; optionalValue gives true', () => {
    expect(parseArgs(['--port'], spec).errors).toEqual(['--port needs a value'])
    expect(parseArgs(['--port', '--open'], spec).errors).toEqual(['--port needs a value'])
    const r = parseArgs(['--inspect'], spec)
    expect(r.errors).toEqual([])
    expect(r.flags.inspect).toBe(true)
    expect(parseArgs(['--inspect', '9229'], spec).flags.inspect).toBe('9229')
  })
  it('--cwd and --help global flags', () => {
    const r = parseArgs(['--cwd', '/x', '-h'], spec)
    expect(r.flags.cwd).toBe('/x')
    expect(r.flags.help).toBe(true)
  })
  it('unknown flags go to unknown + rest', () => {
    const r = parseArgs(['--turbopack', '--foo=bar', '-z'], spec)
    expect(r.unknown).toEqual(['turbopack', 'foo', 'z'])
    expect(r.rest).toEqual(['--turbopack', '--foo=bar', '-z'])
  })
  it('unknown boolean-like flags do not swallow the directory', () => {
    const r = parseArgs(['--turbopack', './app'], spec)
    expect(r.rest).toEqual(['--turbopack'])
    expect(r.positionals).toEqual(['./app'])
  })
  it('known next value flags take their separate value', () => {
    const r = parseArgs(['--hostname', '0.0.0.0', '--experimental-https-key', 'k.pem', './app'], spec)
    expect(r.rest).toEqual(['--hostname', '0.0.0.0', '--experimental-https-key', 'k.pem'])
    expect(r.positionals).toEqual(['./app'])
  })
  it('next value flag followed by another flag, or at the end, takes nothing', () => {
    expect(parseArgs(['--hostname', '--open'], spec).rest).toEqual(['--hostname'])
    expect(parseArgs(['--hostname'], spec).rest).toEqual(['--hostname'])
    expect(parseArgs(['--hostname=x', 'y'], spec).rest).toEqual(['--hostname=x'])
  })
  it('optional-value next flags only take the exact allowed words', () => {
    expect(parseArgs(['--internal-trace', 'all'], spec).rest).toEqual(['--internal-trace', 'all'])
    expect(parseArgs(['--internal-trace', 'overview'], spec).rest).toEqual(['--internal-trace', 'overview'])
    const r = parseArgs(['--internal-trace', './app'], spec)
    expect(r.rest).toEqual(['--internal-trace'])
    expect(r.positionals).toEqual(['./app'])
  })
  it('does not treat no-x as negation unless x is known', () => {
    const r = parseArgs(['--no-such'], spec)
    expect(r.unknown).toEqual(['no-such'])
  })
  it('short flag matching a non-string alias with trailing chars is not expanded', () => {
    // -oabc: alias o is boolean so stays as a short flag name "oabc" → unknown
    expect(parseArgs(['-oabc'], spec).unknown).toEqual(['oabc'])
  })
  it('alias arrays are supported', () => {
    const r = parseArgs(['-x', '-y'], { thing: { type: 'boolean', alias: ['x', 'y'] } })
    expect(r.flags.thing).toBe(true)
    expect(r.unknown).toEqual([])
  })
  it('later flag wins', () => {
    expect(parseArgs(['--port', '1', '--port', '2'], spec).flags.port).toBe('2')
  })
  it('value flag accepts an empty =', () => {
    expect(parseArgs(['--port='], spec).flags.port).toBe('')
  })
})

describe('printHelp', () => {
  it('prints usage with positionals, options, aliases, defaults', () => {
    const l = vi.spyOn(console, 'log').mockImplementation(() => {})
    printHelp({ name: 'dev', description: 'Dev server', args: { rootDir: { type: 'positional' }, port: { type: 'string', alias: 'p', default: '3000', description: 'Port' }, open: { type: 'boolean', alias: ['o', 'O'], description: 'Open' } } })
    const out = l.mock.calls.map((c) => c.join(' ')).join('\n')
    expect(out).toContain('next-tui dev')
    expect(out).toContain('Dev server')
    expect(out).toContain('next-tui dev [ROOTDIR] [OPTIONS]')
    expect(out).toContain('-p, --port=<value>')
    expect(out).toContain('(default: 3000)')
    expect(out).toContain('-o, -O, --open')
    expect(out).toContain('--cwd=<value>')
    expect(out).toContain('-h, --help')
    expect(out).not.toMatch(/--rootDir/)
  })
  it('works for commands with no args and missing descriptions', () => {
    const l = vi.spyOn(console, 'log').mockImplementation(() => {})
    printHelp({ name: 'x', description: 'X', args: { a: { type: 'boolean' } } })
    printHelp({ name: 'y', description: 'Y' })
    expect(l.mock.calls.map((c) => c.join(' ')).join('\n')).toContain('--a')
  })
})

describe('main', () => {
  let dir, logSpy, errSpy, warnSpy, exitSpy, savedExitCode, stdinTTY
  beforeEach(() => {
    dir = mkdtempSync(join(realpathSync(tmpdir()), 'cli-'))
    writeFileSync(join(dir, 'package.json'), '{}')
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((c) => { throw new Error(`exit:${c}`) })
    savedExitCode = process.exitCode
    stdinTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
    Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true })
    for (const f of Object.values(h)) f.mockReset()
    h.checkForUpdate.mockResolvedValue(undefined)
    h.nextBin.mockReturnValue(['/bin/next', ['pre']])
    h.run.mockResolvedValue(0)
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
    process.exitCode = savedExitCode
    if (stdinTTY) Object.defineProperty(process.stdin, 'isTTY', stdinTTY); else delete process.stdin.isTTY
  })
  const out = (spy) => spy.mock.calls.map((c) => c.join(' ')).join('\n')

  it('prints the version for --version and -v', async () => {
    await main(['--version'])
    await main(['-v'])
    expect(logSpy.mock.calls).toEqual([[pkgVersion], [pkgVersion]])
  })
  it('main help for --help, -h, and `help`', async () => {
    await main(['--help'])
    expect(out(logSpy)).toContain('COMMANDS')
    expect(out(logSpy)).toContain('Show info')
    // preview and start share a module: listed once
    expect(out(logSpy).match(/^\s+start\s/gm)).toHaveLength(1)
    expect(out(logSpy)).not.toMatch(/^\s+preview\s/m)
    logSpy.mockClear(); await main(['-h']); expect(out(logSpy)).toContain('COMMANDS')
    logSpy.mockClear(); await main(['help']); expect(out(logSpy)).toContain('COMMANDS')
    expect(h.info).not.toHaveBeenCalled()
  })
  it('defaults to dev with no args, passing flags/defaults', async () => {
    await main(['--cwd', dir])
    expect(h.dev).toHaveBeenCalledTimes(1)
    const ctx = h.dev.mock.calls[0][0]
    expect(ctx.cwd).toBe(dir)
    expect(ctx.flags.port).toBe('3000')
    expect(ctx.rest).toEqual([])
  })
  it('flags-first argv runs dev', async () => {
    await main(['--port', '4000', '--cwd', dir])
    expect(h.dev.mock.calls[0][0].flags.port).toBe('4000')
  })
  it('runs a named command and checks for updates', async () => {
    await main(['info', '--cwd', dir, '--json', '--', '--extra'])
    expect(h.checkForUpdate).toHaveBeenCalledTimes(1)
    const ctx = h.info.mock.calls[0][0]
    expect(ctx).toEqual({ cwd: dir, flags: expect.objectContaining({ json: true, cwd: dir }), positionals: [], rest: ['--extra'] })
  })
  it('ignores update-check rejection', async () => {
    h.checkForUpdate.mockRejectedValue(new Error('x'))
    await main(['info', '--cwd', dir])
    await new Promise((r) => setImmediate(r))
    expect(h.info).toHaveBeenCalled()
  })
  it('resolves aliases', async () => {
    expect(aliases.clean).toBe('cleanup')
    await main(['export', '--help'])
    expect(out(logSpy)).toContain('next-tui generate')
  })
  it('uses the first positional as root dir when the command declares rootDir', async () => {
    await main(['info', dir])
    expect(h.info.mock.calls[0][0].cwd).toBe(dir)
    expect(h.info.mock.calls[0][0].positionals).toEqual([dir])
  })
  it('--cwd beats positional; positional ignored when command has no rootDir', async () => {
    await main(['dev', '/nonexistent-zzz', '--cwd', dir])
    expect(h.dev.mock.calls[0][0].cwd).toBe(dir)
  })
  it('--help prints command help and does not run', async () => {
    await main(['info', '--help'])
    expect(out(logSpy)).toContain('next-tui info')
    expect(h.info).not.toHaveBeenCalled()
    expect(h.checkForUpdate).not.toHaveBeenCalled()
  })
  it('reports parse errors and sets exitCode 1', async () => {
    await main(['dev', '--port', '--cwd', dir])
    expect(out(errSpy)).toContain('--port needs a value')
    expect(process.exitCode).toBe(1)
    expect(h.dev).not.toHaveBeenCalled()
  })
  it('warns about near-miss unknown flags and still passes them on', async () => {
    await main(['dev', '--cwd', dir, '--prot=1', '--turbopack'])
    expect(out(warnSpy)).toContain('--prot')
    expect(out(warnSpy)).toContain('--port')
    expect(out(warnSpy)).not.toContain('turbopack')
    expect(h.dev.mock.calls[0][0].rest).toEqual(['--prot=1', '--turbopack'])
  })
  it('errors when there is no package.json', async () => {
    const empty = mkdtempSync(join(realpathSync(tmpdir()), 'cli-empty-'))
    try {
      await main(['dev', '--cwd', empty])
      expect(out(errSpy)).toContain('No package.json')
      expect(process.exitCode).toBe(1)
      expect(h.dev).not.toHaveBeenCalled()
    } finally { rmSync(empty, { recursive: true, force: true }) }
  })
  it('NO_PROJECT commands run without a package.json', async () => {
    const empty = mkdtempSync(join(realpathSync(tmpdir()), 'cli-empty-'))
    try {
      await main(['docs', '--cwd', empty])
      expect(h.docs).toHaveBeenCalledTimes(1)
    } finally { rmSync(empty, { recursive: true, force: true }) }
  })
  it('skips the update check for `complete`', async () => {
    await main(['complete', '--cwd', dir])
    expect(h.checkForUpdate).not.toHaveBeenCalled()
  })

  describe('unknown commands', () => {
    it('non-TTY: errors with a suggestion and exits 1', async () => {
      await expect(main(['biuld'])).rejects.toThrow('exit:1')
      expect(out(errSpy)).toContain('Unknown command')
      expect(out(errSpy)).toContain('build')
      expect(out(errSpy)).toContain('Did you mean')
    })
    it('non-TTY: no suggestion when nothing is close', async () => {
      await expect(main(['zzzzzzzzzz'])).rejects.toThrow('exit:1')
      expect(out(errSpy)).not.toContain('Did you mean')
    })
    it('passes next telemetry etc. through to next', async () => {
      h.run.mockResolvedValue(3)
      await expect(main(['telemetry', 'disable'])).rejects.toThrow('exit:3')
      expect(h.run).toHaveBeenCalledWith('/bin/next', ['pre', 'telemetry', 'disable'])
    })
    it('TTY: confirmed suggestion runs the suggested command', async () => {
      Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true })
      h.confirm.mockResolvedValue(true)
      await main(['inf', '--cwd', dir])
      expect(h.confirm).toHaveBeenCalledTimes(1)
      expect(h.info).toHaveBeenCalledTimes(1)
    })
    it('TTY: suggestion that is an alias is resolved', async () => {
      Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true })
      h.confirm.mockResolvedValue(true)
      await main(['claen', '--help'])
      expect(out(logSpy)).toContain('next-tui cleanup')
    })
    it('TTY: declined suggestion exits 1', async () => {
      Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true })
      h.confirm.mockResolvedValue(false)
      await expect(main(['inf'])).rejects.toThrow('exit:1')
      expect(h.info).not.toHaveBeenCalled()
    })
  })
})

describe('commands table', () => {
  it('preview and start share a module, every alias target exists', () => {
    for (const t of Object.values(aliases)) expect(commands[t]).toBeTypeOf('function')
    expect(Object.keys(commands)).toEqual(expect.arrayContaining(['dev', 'build', 'start', 'preview']))
  })
})
