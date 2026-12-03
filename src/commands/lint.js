import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { log, readPkg, localBin, run as exec } from '../utils.js'

export const meta = {
  name: 'lint',
  description: 'Lint with ESLint or Biome',
  args: {
    rootDir: { type: 'positional', description: 'Project root' },
    fix: { type: 'boolean', description: 'Apply fixes' },
  },
}

const ESLINT_CONFIGS = [
  ...['js', 'mjs', 'cjs', 'ts', 'mts', 'cts'].map((e) => `eslint.config.${e}`),
  ...['', '.js', '.cjs', '.json', '.yml', '.yaml'].map((e) => `.eslintrc${e}`),
]

export async function run({ cwd, flags, rest }) {
  const fail = (msg) => { log.error(msg); process.exitCode = 1 }
  const has = (f) => existsSync(join(cwd, f))
  let tool, args
  if (ESLINT_CONFIGS.some(has) || readPkg(cwd)?.eslintConfig) [tool, args] = ['eslint', ['.', ...(flags.fix ? ['--fix'] : [])]]
  else if (has('biome.json') || has('biome.jsonc')) [tool, args] = ['biome', ['lint', ...(flags.fix ? ['--write'] : []), '.']]
  else return fail('No ESLint config or biome.json found.')
  const bin = localBin(cwd, tool)
  if (!bin) return fail(`${tool} is configured but not installed.`)
  process.exitCode = await exec(bin, [...args, ...rest], { cwd })
  if (!process.exitCode) log.success('Lint passed')
}
