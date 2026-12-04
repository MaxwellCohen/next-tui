// @types/node is not installed in this repo; declare only what the oracles use.
declare module 'node:fs' {
  export function realpathSync(path: string): string
  export function mkdtempSync(prefix: string): string
  export function writeFileSync(path: string, data: string): void
  export function rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void
}
declare module 'node:os' {
  export function tmpdir(): string
}
declare module 'node:path' {
  export function join(...parts: Array<string>): string
  export function relative(from: string, to: string): string
}
