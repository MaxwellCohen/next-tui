import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { c } from './utils.js'

const DAY = 24 * 60 * 60 * 1000

function newer(a, b) {
  const x = a.split(/[.-]/).map(Number), y = b.split(/[.-]/).map(Number)
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]
  return false
}

export async function checkForUpdate() {
  try {
    const env = process.env
    if (env.CI || !process.stdout.isTTY || env.NEXT_TUI_IGNORE_UPDATE_CHECK === '1' || env.NO_UPDATE_NOTIFIER === '1') return
    const dir = join(homedir(), '.config', 'next-tui')
    const file = join(dir, 'state.json')
    let state = {}
    try { state = JSON.parse(readFileSync(file, 'utf8')) } catch {}
    if (Date.now() - (state.lastUpdateCheck || 0) < DAY) return
    mkdirSync(dir, { recursive: true })
    writeFileSync(file, JSON.stringify({ ...state, lastUpdateCheck: Date.now() }))
    const { name, version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    const res = await fetch(`https://registry.npmjs.org/${name.replace('/', '%2F')}/latest`, { signal: AbortSignal.timeout(1500) })
    if (!res.ok) return
    const { version: latest } = await res.json()
    if (latest && newer(latest, version)) {
      process.once('exit', () => console.error(`${c.yellow('⚠')} next-tui ${latest} is available (current ${version}): ${c.cyan(`npm i -D ${name}@latest`)}`))
    }
  } catch {}
}
