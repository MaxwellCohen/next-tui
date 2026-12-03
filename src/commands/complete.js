import { commands, aliases } from '../cli.js'
import { c, log } from '../utils.js'

const SHELLS = ['zsh', 'bash', 'fish', 'powershell']

export const meta = {
  name: 'complete',
  description: 'Print a shell completion script',
  args: { shell: { type: 'positional', description: SHELLS.join(' | '), values: SHELLS } },
}

const VALUES = {
  dev: { port: ['3000', '3001', '8080'], host: ['localhost', '0.0.0.0'] },
  upgrade: { channel: ['stable', 'canary', 'rc'] },
}

/** [{ names, description, flags: [{ name, alias[], description, takesValue, values }], words }] */
async function spec() {
  const out = new Map()
  for (const [name, load] of Object.entries(commands)) {
    let m
    try { m = (await load()).meta } catch { m = { name, description: name, args: {} } }
    if (out.has(m.name)) { if (name !== m.name) out.get(m.name).names.push(name); continue }
    const args = { ...m.args }
    for (const [k, values] of Object.entries(VALUES[m.name] || {})) args[k] = { type: 'string', ...args[k], values }
    args.cwd = { type: 'string', description: 'Project root' }
    args.help = { type: 'boolean', alias: 'h', description: 'Show help' }
    const flags = Object.entries(args).filter(([, v]) => v.type !== 'positional').map(([k, v]) => ({
      name: k, alias: [].concat(v.alias || []), description: v.description || k, takesValue: v.type === 'string', values: v.values || [],
    }))
    const first = Object.values(args).find((v) => v.type === 'positional')
    out.set(m.name, { names: [m.name], description: m.description, flags, words: first?.values || [] })
  }
  for (const [alias, target] of Object.entries(aliases)) {
    const cmd = [...out.values()].find((x) => x.names.includes(target))
    if (cmd && !cmd.names.includes(alias)) cmd.names.push(alias)
  }
  return [...out.values()]
}

const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`
const flagWords = (f) => [`--${f.name}`, ...f.alias.map((a) => `-${a}`)]

function posix(cmds, current, prev) {
  return cmds.map((cmd) => {
    const valued = cmd.flags.filter((f) => f.takesValue)
    const cases = valued.map((f) => `          ${flagWords(f).join('|')}) ${f.values.length ? `opts=${q(f.values.join(' '))}` : 'files=1'} ;;`)
    return `    ${cmd.names.join('|')})
      case "${prev}" in
${cases.join('\n')}
          *) if [[ "${current}" == -* ]]; then opts=${q(cmd.flags.flatMap(flagWords).join(' '))}; else ${cmd.words.length ? `opts=${q(cmd.words.join(' '))}` : 'files=1'}; fi ;;
      esac ;;`
  }).join('\n')
}

const scripts = {
  bash: (cmds) => `# next-tui bash completion
_next_tui() {
  local cur="\${COMP_WORDS[COMP_CWORD]}" prev="\${COMP_WORDS[COMP_CWORD-1]}" opts="" files=""
  COMPREPLY=()
  if [[ $COMP_CWORD -eq 1 ]]; then
    opts=${q(cmds.flatMap((x) => x.names).join(' '))}
  else
    case "\${COMP_WORDS[1]}" in
${posix(cmds, '$cur', '$prev')}
    esac
  fi
  if [[ -n "$files" ]]; then
    local IFS=$'\\n'
    COMPREPLY=($(compgen -f -- "$cur"))
  else
    COMPREPLY=($(compgen -W "$opts" -- "$cur"))
  fi
}
complete -o filenames -F _next_tui next-tui
`,
  zsh: (cmds) => `#compdef next-tui
# next-tui zsh completion
_next_tui() {
  local cur="\${words[CURRENT]}" prev="\${words[CURRENT-1]}" files=""
  local cmd="\${words[2]}"
  if (( CURRENT == 2 )); then
    local -a list
    list=(
${cmds.flatMap((x) => x.names.map((n) => `      ${q(`${n}:${x.description.replace(/:/g, '\\:')}`)}`)).join('\n')}
    )
    _describe 'command' list
    return
  fi
  local opts=""
  case "$cmd" in
${posix(cmds, '$cur', '$prev')}
  esac
  if [[ -n "$files" ]]; then _files; else compadd -- \${=opts}; fi
}
if [[ "$funcstack[1]" == "_next_tui" ]]; then _next_tui "$@"; else compdef _next_tui next-tui; fi
`,
  fish: (cmds) => {
    const lines = ['# next-tui fish completion']
    for (const x of cmds) for (const n of x.names) lines.push(`complete -c next-tui -n __fish_use_subcommand -f -a ${n} -d ${q2(x.description)}`)
    for (const x of cmds) {
      const cond = `-n '__fish_seen_subcommand_from ${x.names.join(' ')}'`
      if (x.words.length) lines.push(`complete -c next-tui ${cond} -f -a ${q2(x.words.join(' '))}`)
      for (const f of x.flags) {
        const short = f.alias.map((a) => (a.length === 1 ? `-s ${a}` : `-o ${a}`)).join(' ')
        const value = f.values.length ? ` -x -a ${q2(f.values.join(' '))}` : f.takesValue ? ' -r' : ''
        lines.push(`complete -c next-tui ${cond} -l ${f.name}${short ? ` ${short}` : ''}${value} -d ${q2(f.description)}`)
      }
    }
    return lines.join('\n') + '\n'
  },
  powershell: (cmds) => {
    const ps = (list) => `@(${list.map((s) => `'${String(s).replace(/'/g, "''")}'`).join(', ')})`
    const table = cmds.flatMap((x) => x.names.map((n) => {
      const values = x.flags.filter((f) => f.values.length).flatMap((f) => flagWords(f).map((w) => `'${w}' = ${ps(f.values)}`))
      return `    '${n}' = @{ flags = ${ps(x.flags.flatMap(flagWords))}; words = ${ps(x.words)}; values = @{ ${values.join('; ')} } }`
    }))
    return `# next-tui PowerShell completion
Register-ArgumentCompleter -Native -CommandName next-tui -ScriptBlock {
  param($wordToComplete, $commandAst, $cursorPosition)
  $spec = @{
${table.join('\n')}
  }
  $tokens = @($commandAst.CommandElements | ForEach-Object { $_.ToString() })
  if ($wordToComplete) { $tokens = @($tokens | Select-Object -SkipLast 1) }
  if ($tokens.Count -le 1) { $list = $spec.Keys | Sort-Object }
  else {
    $cmd = $spec[$tokens[1]]
    if (-not $cmd) { return }
    $prev = $tokens[-1]
    if ($cmd.values.ContainsKey($prev)) { $list = $cmd.values[$prev] }
    elseif ($wordToComplete -like '-*') { $list = $cmd.flags }
    else { $list = $cmd.words }
  }
  $list | Where-Object { $_ -like "$wordToComplete*" } | ForEach-Object {
    [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_)
  }
}
`
  },
}

// fish single-quoted strings escape with backslashes
function q2(s) { return `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'` }

const INSTALL = {
  zsh: 'next-tui complete zsh >> ~/.zshrc   (after compinit)',
  bash: 'next-tui complete bash >> ~/.bashrc',
  fish: 'next-tui complete fish > ~/.config/fish/completions/next-tui.fish',
  powershell: 'next-tui complete powershell >> $PROFILE',
}

export async function run({ positionals }) {
  const shell = positionals[0]
  if (!scripts[shell]) {
    log.error(`Usage: next-tui complete <${SHELLS.join('|')}>`)
    process.exitCode = 1
    return
  }
  process.stdout.write(scripts[shell](await spec()))
  if (process.stdout.isTTY) console.error(`\n${c.cyan('ℹ')} Install: ${INSTALL[shell]}`)
}
