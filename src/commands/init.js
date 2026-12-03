import { run as exec } from '../utils.js'

export const meta = {
  name: 'init',
  description: 'Create a new app with create-next-app',
  args: {
    name: { type: 'positional', description: 'Project directory' },
    canary: { type: 'boolean', description: 'Use create-next-app@canary' },
  },
}

export async function run({ cwd, flags, positionals, rest }) {
  const pkg = `create-next-app@${flags.canary ? 'canary' : 'latest'}`
  process.exitCode = await exec('npx', ['--yes', pkg, ...positionals, ...rest], { cwd })
}
