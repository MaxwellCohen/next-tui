import { c, log, fmtMs, readLock } from '../utils.js'

export const meta = {
  name: 'curl',
  description: 'Send a request to the running dev server',
  args: {
    path: { type: 'positional', description: 'Request path' },
    method: { type: 'string', alias: 'X', description: 'HTTP method' },
    data: { type: 'string', alias: 'd', description: 'Request body' },
    include: { type: 'boolean', alias: 'i', description: 'Show response headers' },
  },
}

export async function run({ cwd, flags, positionals }) {
  const lock = readLock(cwd)
  const base = lock?.url || 'http://localhost:3000'
  const path = positionals[0] || '/'
  if (!lock && !/^https?:/.test(path)) log.warn(`No running dev server found; trying ${base}`)
  const url = /^https?:/.test(path) ? path : base.replace(/\/$/, '') + '/' + path.replace(/^\//, '')
  const data = typeof flags.data === 'string' ? flags.data : undefined
  const method = String(typeof flags.method === 'string' ? flags.method : data !== undefined ? 'POST' : 'GET').toUpperCase()
  const headers = {}
  if (data !== undefined) {
    try { JSON.parse(data); headers['content-type'] = 'application/json' } catch { headers['content-type'] = 'application/x-www-form-urlencoded' }
  }
  const start = performance.now()
  let res, body
  try {
    res = await fetch(url, { method, body: data, headers, redirect: 'manual' })
    body = await res.text()
  } catch (e) {
    log.error(`${method} ${url} failed: ${e.cause?.code || e.cause?.message || e.message}`)
    process.exitCode = 1
    return
  }
  const color = res.status >= 500 ? c.red : res.status >= 400 ? c.yellow : res.status >= 300 ? c.cyan : c.green
  console.log(`${color(`${res.status} ${res.statusText}`)} ${c.gray(`${method} ${url} (${fmtMs(performance.now() - start)})`)}`)
  if (flags.include) {
    for (const [k, v] of res.headers) console.log(`${c.cyan(k)}: ${v}`)
    console.log()
  }
  if (res.headers.get('content-type')?.includes('json')) {
    try { body = JSON.stringify(JSON.parse(body), null, 2) } catch {}
  }
  if (body) console.log(body)
}
