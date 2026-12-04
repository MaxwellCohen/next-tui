import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { capture } from './helpers.js'

vi.mock('../../../src/utils.js', async (orig) => ({ ...(await orig()), readLock: vi.fn() }))
import { readLock } from '../../../src/utils.js'
import { run, meta } from '../../../src/commands/curl.js'

let out, fetchMock
const resp = (body, { status = 200, statusText = 'OK', headers = {} } = {}) =>
  new Response(body, { status, statusText, headers })
beforeEach(() => {
  vi.clearAllMocks()
  out = capture()
  readLock.mockReturnValue({ url: 'http://localhost:4000/', pid: 1 })
  fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => resp('hello'))
})
afterEach(() => { process.exitCode = undefined })

const go = (positionals = [], flags = {}) => run({ cwd: '/x', flags, positionals })

describe('curl', () => {
  it('has meta', () => expect(meta.name).toBe('curl'))

  it('GETs / on the dev server url', async () => {
    await go()
    expect(fetchMock).toHaveBeenCalledWith('http://localhost:4000/', { method: 'GET', body: undefined, headers: {}, redirect: 'manual' })
    expect(out.text()).toMatch(/200 OK GET http:\/\/localhost:4000\/ \(/)
    expect(out.text()).toMatch(/hello/)
  })

  it('normalizes the path join', async () => {
    await go(['/api/x'])
    expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:4000/api/x')
    await go(['y'])
    expect(fetchMock.mock.calls[1][0]).toBe('http://localhost:4000/y')
  })

  it('falls back to localhost:3000 with a warning when no server', async () => {
    readLock.mockReturnValue(null)
    await go(['/a'])
    expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:3000/a')
    expect(out.text()).toMatch(/No running dev server found; trying http:\/\/localhost:3000/)
  })

  it('absolute URLs bypass the server and the warning', async () => {
    readLock.mockReturnValue(null)
    await go(['https://example.com/z'])
    expect(fetchMock.mock.calls[0][0]).toBe('https://example.com/z')
    expect(out.text()).not.toMatch(/No running dev server/)
  })

  it('--data defaults to POST with JSON content-type', async () => {
    await go(['/a'], { data: '{"a":1}' })
    expect(fetchMock.mock.calls[0][1]).toEqual({ method: 'POST', body: '{"a":1}', headers: { 'content-type': 'application/json' }, redirect: 'manual' })
  })

  it('non-JSON data is form-encoded; explicit method upper-cased', async () => {
    await go(['/a'], { data: 'a=1', method: 'put' })
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'PUT', headers: { 'content-type': 'application/x-www-form-urlencoded' } })
  })

  it('--include prints headers', async () => {
    fetchMock.mockImplementation(async () => resp('b', { headers: { 'x-foo': 'bar' } }))
    await go([], { include: true })
    expect(out.text()).toMatch(/x-foo: bar/)
  })

  it('pretty-prints JSON bodies, tolerates invalid JSON', async () => {
    fetchMock.mockImplementationOnce(async () => resp('{"a":1}', { headers: { 'content-type': 'application/json' } }))
    await go()
    expect(out.text()).toContain('{\n  "a": 1\n}')
    fetchMock.mockImplementationOnce(async () => resp('not json', { headers: { 'content-type': 'application/json' } }))
    await go()
    expect(out.text()).toContain('not json')
  })

  it('skips empty bodies', async () => {
    fetchMock.mockImplementation(async () => resp(null, { status: 204, statusText: 'No Content' }))
    await go()
    expect(out.lines).toHaveLength(1)
  })

  it.each([[302, 'Found'], [404, 'Not Found'], [500, 'Err']])('prints status %s', async (status, statusText) => {
    fetchMock.mockImplementation(async () => resp('x', { status, statusText }))
    await go()
    expect(out.text()).toContain(`${status} ${statusText}`)
  })

  it('reports fetch errors using cause code, cause message or message', async () => {
    fetchMock.mockRejectedValueOnce(Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } }))
    await go()
    expect(out.text()).toMatch(/GET http:\/\/localhost:4000\/ failed: ECONNREFUSED/)
    expect(process.exitCode).toBe(1)
    fetchMock.mockRejectedValueOnce(Object.assign(new Error('x'), { cause: { message: 'cm' } }))
    await go()
    expect(out.text()).toMatch(/failed: cm/)
    fetchMock.mockRejectedValueOnce(new Error('plain'))
    await go()
    expect(out.text()).toMatch(/failed: plain/)
  })
})
