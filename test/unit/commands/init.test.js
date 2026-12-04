import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../../../src/utils.js', async (orig) => ({ ...(await orig()), run: vi.fn() }))
import { run as exec } from '../../../src/utils.js'
import { run, meta } from '../../../src/commands/init.js'

beforeEach(() => { vi.clearAllMocks(); exec.mockResolvedValue(0) })
afterEach(() => { process.exitCode = undefined })

describe('init', () => {
  it('has meta', () => expect(meta.name).toBe('init'))

  it('runs create-next-app@latest', async () => {
    await run({ cwd: '/x', flags: {}, positionals: ['my-app'], rest: ['--ts'] })
    expect(exec).toHaveBeenCalledWith('npx', ['--yes', 'create-next-app@latest', 'my-app', '--ts'], { cwd: '/x' })
  })

  it('uses canary and propagates the exit code', async () => {
    exec.mockResolvedValue(3)
    await run({ cwd: '/x', flags: { canary: true }, positionals: [], rest: [] })
    expect(exec).toHaveBeenCalledWith('npx', ['--yes', 'create-next-app@canary'], { cwd: '/x' })
    expect(process.exitCode).toBe(3)
  })
})
