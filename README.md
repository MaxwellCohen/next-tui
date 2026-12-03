# next-tui

`next-tui` wraps `next dev` in an interactive terminal UI modeled on the Nuxt CLI v4 dev TUI. It also adds Nuxt-style project commands (`info`, `add`, `cleanup`, `upgrade`, and more) to any Next.js app.

It runs your project's own `next` binary, so it works with your existing config, scripts, and Next.js version. Nothing in your app changes.

![The next-tui dev screen: folded request logs and a TypeError with its code frame, above a status panel showing the Next.js version, URLs, request and error counts, and the config keys that triggered the last restart](docs/screenshots/main.png)

## What you get in `next dev`

- A status panel pinned to the bottom of the terminal shows the Next.js version, bundler, server status, URLs, startup time, request and error counts, and why the server last restarted.
- Logs fold: repeated requests collapse into one row with a count, and stack traces fold under their error.
- When you edit `next.config`, the restart message names the config keys that changed, or says the edit was formatting only.
- Single-key views let you browse log history, the last error, every served request with a timing breakdown, and your app's pages and route handlers.
- The info view shows versions, URLs, and a QR code for opening the app on your phone.
- A lock file stops you from starting a second dev server for the same project by accident. `--takeover` replaces the running one.

## Screenshots

These screenshots come from a demo store app running on Next.js 16.5.

While the server starts, a checklist shows each startup step and how long it took, with a QR code when you pass `--publicURL` or `--tunnel`:

![Startup card with checkmarks for spawning next dev, loading next.config, and starting the server, a spinner on waiting for the first request, and a QR code for the public URL](docs/screenshots/startup.png)

Press `n` to list every request the dev server handled, with status and duration:

![Request list with method, status, path, duration, and a bar for each request split into Next.js, proxy, and application-code time](docs/screenshots/requests.png)

Press `enter` on a request to see where its time went and the logs it printed:

![Request detail for POST /api/checkout, with a stacked bar and a waterfall splitting the time into Next.js, proxy, and application code, followed by the log line the handler printed](docs/screenshots/trace.png)

Press `p` to list your pages, route handlers and their HTTP methods, and proxy or middleware files:

![Routes view listing pages, a layout, API route handlers with GET and POST, dynamic segments, and the proxy file](docs/screenshots/routes.png)

Press `e` to see the last error in full, with the request that caused it:

![Last error view showing a TypeError, the GET /cart request that returned 500, and the source code frame](docs/screenshots/error.png)

Press `i` for versions, URLs, startup timings, and a QR code to open the app on your phone:

<img src="docs/screenshots/info.png" alt="Info view listing Next.js, React, and Node.js versions, local, network, and public URLs, session details, and a QR code for the public URL" width="720">

## Requirements

- Node.js 20 or later. Node.js 22.6 or later is needed to show which `next.config.ts` keys changed. Older versions report only that the file changed.
- A Next.js 16 project with `next` installed. Tested with the latest release of every Next.js 16 minor version (16.0 through 16.5), with both Turbopack and webpack. Next.js 15 and older may work, but some log lines may show as plain text.
- Optional: [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) for `--tunnel`.

## Add it to an existing project

next-tui isn't published to npm. Install it straight from GitHub as a dev dependency.

1. If you use npm 12 or later, allow GitHub dependencies for your project. npm 12 refuses to install them by default. From your project's root folder, run:

   ```sh
   echo "allow-git=root" >> .npmrc
   ```

   Commit the `.npmrc` file so teammates and CI can install too. pnpm, Yarn, Bun, and older npm versions don't need this step.

2. Install next-tui with your package manager:

   ```sh
   npm install --save-dev github:MaxwellCohen/next-tui
   # pnpm add -D github:MaxwellCohen/next-tui
   # yarn add -D github:MaxwellCohen/next-tui
   # bun add -d github:MaxwellCohen/next-tui
   ```

3. Change the `dev` script in your `package.json` to use it:

   ```json
   {
     "scripts": {
       "dev": "next-tui dev"
     }
   }
   ```

   Any flags you already pass to `next dev`, such as `--turbopack` or `-p 4000`, still work: `"dev": "next-tui dev -p 4000"`.

4. Start the dev server:

   ```sh
   npm run dev
   ```

You can also run the other commands with `npx`, for example `npx next-tui info`.

## Run it without changing package.json

You can run next-tui without adding it to your project. It downloads into a temporary cache and uses your project's own `next`. From your project's root folder, run the command for your package manager:

```sh
# pnpm
pnpm dlx github:MaxwellCohen/next-tui dev

# npm (--allow-git=root is only needed on npm 12 or later)
npx --allow-git=root github:MaxwellCohen/next-tui dev
```

Pass any `dev` flags after `dev`, for example `pnpm dlx github:MaxwellCohen/next-tui dev -p 4000`. Other commands work the same way, for example `pnpm dlx github:MaxwellCohen/next-tui info`.

To update to the latest commit later, run the install command from step 2 again. To pin a version, add a commit or tag to the spec, for example `github:MaxwellCohen/next-tui#v0.4.0`.

## Keyboard shortcuts

Press `?` in the TUI to see these at any time.

| Key | Action |
| --- | --- |
| `r` | Restart the dev server |
| `R` | Restart with a cleared `.next` cache |
| `o` | Open the app in the browser |
| `y` | Copy the server URL. In a list view, copy the selected row. |
| `Y` | In a list view, copy every row that matches the filter and search |
| `i` | Show versions, URLs, a QR code, and session info |
| `l` | Browse log history |
| `e` | Show the last error in full |
| `n` | Browse served requests. Press `enter` for a request's timing and logs. |
| `p` | Browse pages and route handlers. Press `enter` or `o` to open one. |
| `c` | Clear logs and requests |
| `T` | Show or hide timestamps |
| `t` | Take over when another `next dev` is already running for this project |
| `/` | Search the current view |
| `f` | Cycle the filter in the current view |
| `↑` `↓`, `j` `k` | Move the selection or scroll |
| `←` `→` | Previous or next item in a detail view |
| `esc` | Go back |
| `q` | Quit |

The mouse wheel and clicks work in the list views.

## Dev server options

`next-tui dev` passes any flag it doesn't recognize to `next dev`.

| Flag | What it does |
| --- | --- |
| `-p, --port` | Port to listen on |
| `-H, --host` | Hostname to bind |
| `-o, --open` | Open the browser when the server is ready. Add `--open.url=/some/path` to open a specific page. |
| `--clipboard` | Copy the URL to the clipboard when ready |
| `--public` | Listen on all network interfaces |
| `--publicURL=<url>` | URL to use for the QR code and clipboard |
| `--qr` | Show a QR code when ready. On by default when a public URL exists. |
| `--tunnel` | Expose the server through a Cloudflare quick tunnel. Requires `cloudflared`. |
| `--https` | Serve over HTTPS using Next's `--experimental-https`. Use `--https.cert`, `--https.key`, and `--https.ca` for your own certificate. |
| `--strictPort` | Exit instead of moving to another port when the port is busy |
| `--takeover` / `--no-takeover` | Replace, or never replace, a dev server that's already running for this project. Without either flag, you're asked. |
| `--no-tui` | Stream plain logs instead of the TUI |
| `--clear` | Clear the console on restart (plain mode) |
| `--profile` | Write V8 CPU profiles of the dev server to `./next-dev-profiles` |
| `--inspect[=host:port]` | Enable the Node.js inspector for server code |
| `--dotenv=<path>` | Load an extra `.env` file |

The TUI switches to plain logs when the output isn't a terminal, in CI, when a debugger is attached, or when the terminal is smaller than 40 by 10. Plain mode accepts typed shortcuts followed by `enter`: `r`, `o`, `u` (show URLs), `qr`, `copy`, `c`, `h`, and `q`.

These environment variables change the dev UI:

- `NEXT_TUI=plain` always uses plain logs. `NEXT_TUI=1` uses the TUI even in CI.
- `NEXT_TUI_THEME=light` adjusts colors for light terminal themes.
- `NEXT_TUI_IGNORE_UPDATE_CHECK=1` turns off the daily update check.

If you run `--tunnel`, add the tunnel host to `allowedDevOrigins` in `next.config`. Otherwise Next.js blocks the dev assets:

```js
const nextConfig = {
  allowedDevOrigins: ['*.trycloudflare.com'],
}
```

## Other commands

Run `next-tui <command> --help` for each command's options.

| Command | What it does |
| --- | --- |
| `dev` | Start the dev server with the TUI. This is the default when you give no command. |
| `build` | Run `next build` and report the total build time |
| `start` (`preview`) | Run `next start` after a build |
| `generate` (`export`) | Build a static export into `out/`. Requires `output: 'export'` in `next.config`. |
| `info` | Print versions, router type, config file, and dev server status. Supports `--json`. |
| `add <template> <name>` | Create a page, layout, loading, error, not-found, route handler, component, server action, proxy or middleware, or hook file. For example, `next-tui add page blog/[slug]`. |
| `cleanup` (`clean`) | Delete `.next` and build caches. Use `--dry-run` to list what would go. It refuses while a dev server is running unless you pass `--force`. |
| `upgrade` | Upgrade Next.js and React. Use `--channel canary` for canary releases, or `--codemod` for Next's official upgrade codemod. |
| `analyze` | Analyze the production bundle |
| `typecheck` | Generate route types and run `tsc --noEmit` |
| `lint` | Run ESLint or Biome |
| `prepare` (`typegen`) | Generate route types with `next typegen` |
| `test` | Run Vitest, Jest, Playwright, or Cypress, whichever the project uses |
| `curl <path>` | Send a request to the running dev server |
| `docs [query]` | Open or search the Next.js docs |
| `init` | Create a new app with `create-next-app` |
| `complete <shell>` | Print a completion script for zsh, bash, fish, or PowerShell |

## Known limitations

- next-tui reads the text that `next dev` prints. A Next.js release that changes its log format can make some lines show as plain text until the parser is updated.
- The request view matches logs to requests by the order they're printed, so it can misattribute logs when requests overlap.
- Next.js doesn't report per-plugin setup times or detailed server traces, so next-tui can't show the per-module timings that Nuxt does.
- `--tunnel`, `--https`, `upgrade`, `init`, `analyze`, and the fish and PowerShell completions haven't been tested end to end yet.
- It has been tested on macOS. Linux should work the same way. Windows support (process cleanup with `taskkill`) hasn't been tested.

## How it handles processes

next-tui starts `next dev` through a small guard process. The guard keeps stdout and stderr in order, and it stops `next dev` and its workers if next-tui exits for any reason, including a crash or `kill -9`. Pressing `q` or `Ctrl-C` stops the server gracefully, and a second `Ctrl-C` forces it. A server that ignores the stop signal is force-killed after 3 seconds.

A running dev server records itself in `.next/next-tui.lock`. next-tui checks that the recorded process is still a next-tui process before it offers to take over, so a stale lock never leads to stopping an unrelated process.

## Development

Run the fuzz tests with `npm run fuzz`. Pass an iteration count and a seed to reproduce a failure, for example `node test/fuzz.mjs 300 42`.

## License

MIT
