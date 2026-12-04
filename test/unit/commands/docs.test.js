import { describe, it, expect, vi, beforeEach } from 'vitest'
import { capture } from './helpers.js'

vi.mock('../../../src/utils.js', async (orig) => ({ ...(await orig()), openUrl: vi.fn() }))
import { openUrl } from '../../../src/utils.js'
import { run, meta } from '../../../src/commands/docs.js'

let out
beforeEach(() => { vi.clearAllMocks(); out = capture() })

describe('docs', () => {
  it('has meta', () => expect(meta.name).toBe('docs'))

  it('opens the docs root', async () => {
    await run({ flags: { open: true }, positionals: [], rest: [] })
    expect(openUrl).toHaveBeenCalledWith('https://nextjs.org/docs')
  })

  it('opens a search for positionals + rest', async () => {
    await run({ flags: { open: true }, positionals: ['app', 'router'], rest: ['a&b'] })
    expect(openUrl).toHaveBeenCalledWith(`https://www.google.com/search?q=${encodeURIComponent('site:nextjs.org/docs app router a&b')}`)
  })

  it('--no-open prints the URL only', async () => {
    await run({ flags: { open: false }, positionals: [], rest: [] })
    expect(openUrl).not.toHaveBeenCalled()
    expect(out.text()).toBe('https://nextjs.org/docs')
  })
})
