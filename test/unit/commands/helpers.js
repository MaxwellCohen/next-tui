import { realpathSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { vi } from 'vitest'

const dirs = []

/** Create a temp project from a { relPath: content } map. Objects are JSON-encoded. */
export function mkProject(files = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'next-tui-cmd-')))
  dirs.push(dir)
  for (const [p, content] of Object.entries(files)) {
    const full = join(dir, p)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, typeof content === 'string' ? content : JSON.stringify(content))
  }
  return dir
}

export function cleanupProjects() {
  while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true })
}

/** Files that make `next` resolvable (with a JS entry) at the given version. */
export function nextFiles(version = '15.0.0') {
  return {
    'node_modules/next/package.json': { name: 'next', version },
    'node_modules/next/dist/bin/next': '',
  }
}

/** Absolute path to the next JS entry for a project from mkProject(nextFiles()). */
export const nextJs = (dir) => join(dir, 'node_modules', 'next', 'dist', 'bin', 'next')

/** Fake an executable in node_modules/.bin. */
export const binFiles = (...names) => Object.fromEntries(names.map((n) => [`node_modules/.bin/${n}`, '']))

/** Capture console + stdout output (ANSI stripped). */
export function capture() {
  const lines = []
  const raw = []
  const push = (...a) => lines.push(a.map(String).join(' ').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, ''))
  vi.spyOn(console, 'log').mockImplementation(push)
  vi.spyOn(console, 'warn').mockImplementation(push)
  vi.spyOn(console, 'error').mockImplementation(push)
  vi.spyOn(process.stdout, 'write').mockImplementation((s) => { raw.push(String(s)); push(s); return true })
  return { lines, raw, text: () => lines.join('\n') }
}

export function setTTY(stream, value, extra = {}) {
  const prev = {}
  for (const [k, v] of Object.entries({ isTTY: value, ...extra })) {
    prev[k] = Object.getOwnPropertyDescriptor(stream, k)
    Object.defineProperty(stream, k, { value: v, configurable: true, writable: true })
  }
  return () => {
    for (const [k, d] of Object.entries(prev)) {
      if (d) Object.defineProperty(stream, k, d)
      else delete stream[k]
    }
  }
}
