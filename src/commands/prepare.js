import { log, nextBin, run as exec } from '../utils.js'

export const meta = {
  name: 'prepare',
  description: 'Generate route types (next typegen; alias: typegen)',
  args: { rootDir: { type: 'positional', description: 'Project root' } },
}

export async function run({ cwd, rest }) {
  const [bin, pre] = nextBin(cwd)
  process.exitCode = await exec(bin, [...pre, 'typegen', ...rest], { cwd })
  if (process.exitCode) log.error('next typegen failed. It requires Next 15.5+.')
  else log.success('Types generated')
}
