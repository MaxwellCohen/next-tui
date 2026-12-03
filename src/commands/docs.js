import { c, log, openUrl } from '../utils.js'

export const meta = {
  name: 'docs',
  description: 'Open or search the Next.js docs',
  args: {
    query: { type: 'positional', description: 'Search terms' },
    open: { type: 'boolean', default: true, description: 'Open the browser (--no-open prints the URL)' },
  },
}

export async function run({ flags, positionals, rest }) {
  const query = [...positionals, ...rest].join(' ').trim()
  const url = query
    ? `https://www.google.com/search?q=${encodeURIComponent(`site:nextjs.org/docs ${query}`)}`
    : 'https://nextjs.org/docs'
  if (!flags.open) return console.log(url)
  log.info(`Opening ${c.cyan(url)}`)
  openUrl(url)
}
