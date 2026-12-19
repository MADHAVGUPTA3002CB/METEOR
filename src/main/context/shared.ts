// Repo context: shared by the indexer (background process), the agents' tool server, and the app.
// Plain text parsing on purpose: no native parsers, works on any repo, fast enough for big ones.

export interface SymbolInfo {
  name: string
  kind: string
  line: number
}

export interface FileInfo {
  path: string
  lang: string | null
  size: number
  symbols: SymbolInfo[]
  imports: string[] // raw import targets as written
  score: number
  importedBy: number[] // indexes into files
}

export interface Profile {
  languages: { name: string; files: number }[]
  frameworks: string[]
  commands: Partial<Record<'install' | 'build' | 'test' | 'lint' | 'typecheck' | 'format' | 'run', string>>
  tools: string[] // command-line tools the project uses (npm, cargo, cabal…)
  agentDocs: string[] // CLAUDE.md, AGENTS.md, CONTRIBUTING.md… found at the root
  readme: string | null // first lines of the README
}

export interface RepoIndex {
  version: 1
  root: string
  head: string | null
  builtAt: number
  fileCount: number
  truncated: boolean
  profile: Profile
  dirs: { path: string; files: number }[]
  files: FileInfo[]
}

export const LANG_BY_EXT: Record<string, string> = {
  ts: 'TypeScript', tsx: 'TypeScript', mts: 'TypeScript', cts: 'TypeScript',
  js: 'JavaScript', jsx: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript',
  py: 'Python', go: 'Go', rs: 'Rust', java: 'Java', kt: 'Kotlin', kts: 'Kotlin', scala: 'Scala',
  hs: 'Haskell', purs: 'PureScript', rb: 'Ruby', php: 'PHP', cs: 'C#', swift: 'Swift',
  c: 'C', h: 'C', cc: 'C++', cpp: 'C++', hpp: 'C++', ex: 'Elixir', exs: 'Elixir', erl: 'Erlang',
  clj: 'Clojure', dart: 'Dart', lua: 'Lua', sql: 'SQL', sh: 'Shell', nix: 'Nix', dhall: 'Dhall',
  vue: 'Vue', svelte: 'Svelte'
}

export const IGNORED_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', 'out', 'target', 'vendor', '.next', '.nuxt', 'coverage',
  '__pycache__', '.venv', 'venv', '.stack-work', 'dist-newstyle', '.spago', 'output', 'bower_components',
  '.gradle', '.idea', '.vscode', 'Pods', '.terraform'
])

export const extOf = (p: string) => {
  const m = /\.([A-Za-z0-9]+)$/.exec(p)
  return m ? m[1].toLowerCase() : ''
}
export const stemOf = (p: string) => (p.split('/').pop() ?? p).replace(/\.[^.]+$/, '')

type Rule = [RegExp, string, number?] // pattern, kind, capture group (default 1)

const RULES: Record<string, Rule[]> = {
  TypeScript: [
    [/^export\s+(?:default\s+)?(?:declare\s+)?(?:async\s+)?(function\*?|class|interface|type|enum|const|let|abstract class)\s+([A-Za-z_$][\w$]*)/, 'export', 2],
    [/^(?:async\s+)?function\*?\s+([A-Za-z_$][\w$]*)/, 'function'],
    [/^class\s+([A-Za-z_$][\w$]*)/, 'class']
  ],
  Python: [
    [/^class\s+([A-Za-z_]\w*)/, 'class'],
    [/^(?:async\s+)?def\s+([A-Za-z_]\w*)/, 'def'],
    [/^ {4}(?:async\s+)?def\s+([A-Za-z_]\w*)/, 'method']
  ],
  Go: [
    [/^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/, 'func'],
    [/^type\s+([A-Za-z_]\w*)/, 'type']
  ],
  Rust: [
    [/^\s*pub(?:\([^)]*\))?\s+(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_]\w*)/, 'pub fn'],
    [/^\s*(?:pub(?:\([^)]*\))?\s+)?(struct|enum|trait|type)\s+([A-Za-z_]\w*)/, 'type', 2],
    [/^impl(?:<[^>]*>)?\s+(?:([\w:]+)\s+for\s+)?([\w:]+)/, 'impl', 2],
    [/^fn\s+([A-Za-z_]\w*)/, 'fn']
  ],
  Haskell: [
    [/^([a-z_][\w']*)\s*::/, 'function'],
    [/^(?:data|newtype|type(?: family)?|class)\s+(?:\([^)]*\)\s*=>\s*)?([A-Z][\w']*)/, 'type'],
    [/^instance\s+(?:\([^)]*\)\s*=>\s*)?([A-Z][\w']*(?:\s+[\w'()]+)?)/, 'instance']
  ],
  Java: [
    [/^\s*(?:public|protected|private)?\s*(?:abstract\s+|final\s+|static\s+|sealed\s+)*(class|interface|enum|record)\s+([A-Za-z_]\w*)/, 'type', 2],
    [/^\s+(?:public|protected)\s+(?:static\s+|final\s+|abstract\s+|synchronized\s+)*[\w<>[\],.? ]+\s+([a-z_]\w*)\s*\(/, 'method']
  ],
  Kotlin: [
    [/^\s*(?:(?:public|internal|private|data|sealed|abstract|open|enum)\s+)*(class|interface|object)\s+([A-Za-z_]\w*)/, 'type', 2],
    [/^\s*(?:(?:public|internal|override|suspend|inline)\s+)*fun\s+(?:<[^>]*>\s*)?(?:[\w.]+\.)?([A-Za-z_]\w*)/, 'fun']
  ],
  Scala: [
    [/^\s*(?:case\s+|sealed\s+|abstract\s+|final\s+)*(class|trait|object)\s+([A-Za-z_]\w*)/, 'type', 2],
    [/^\s*def\s+([A-Za-z_]\w*)/, 'def']
  ],
  Ruby: [
    [/^\s*(class|module)\s+([A-Z][\w:]*)/, 'type', 2],
    [/^\s*def\s+(?:self\.)?([a-z_]\w*[?!=]?)/, 'def']
  ],
  PHP: [
    [/^\s*(?:final\s+|abstract\s+)?(class|interface|trait|enum)\s+([A-Za-z_]\w*)/, 'type', 2],
    [/^\s*(?:public\s+|protected\s+|static\s+)*function\s+([A-Za-z_]\w*)/, 'function']
  ],
  'C#': [
    [/^\s*(?:public|internal)\s+(?:static\s+|sealed\s+|abstract\s+|partial\s+)*(class|interface|struct|enum|record)\s+([A-Za-z_]\w*)/, 'type', 2],
    [/^\s+public\s+(?:static\s+|async\s+|override\s+|virtual\s+)*[\w<>[\],.? ]+\s+([A-Z]\w*)\s*\(/, 'method']
  ],
  Swift: [
    [/^\s*(?:public\s+|open\s+|final\s+)*(class|struct|enum|protocol|extension)\s+([A-Za-z_]\w*)/, 'type', 2],
    [/^\s*(?:public\s+|open\s+)?(?:static\s+)?func\s+([A-Za-z_]\w*)/, 'func']
  ],
  Elixir: [
    [/^\s*defmodule\s+([\w.]+)/, 'module'],
    [/^\s*def\s+([a-z_]\w*[?!]?)/, 'def']
  ],
  Dart: [
    [/^\s*(?:abstract\s+)?(class|mixin|enum|extension)\s+([A-Za-z_]\w*)/, 'type', 2]
  ]
}
RULES.JavaScript = RULES.TypeScript
RULES.PureScript = RULES.Haskell
RULES.Vue = RULES.TypeScript
RULES.Svelte = RULES.TypeScript

const IMPORT_RULES: Record<string, RegExp[]> = {
  TypeScript: [/^\s*import\s.*?from\s+['"]([^'"]+)['"]/, /^\s*import\s+['"]([^'"]+)['"]/, /require\(\s*['"]([^'"]+)['"]\s*\)/, /^\s*export\s.*?from\s+['"]([^'"]+)['"]/],
  Python: [/^\s*from\s+([\w.]+)\s+import/, /^\s*import\s+([\w.]+)/],
  Go: [/^\s*(?:import\s+)?(?:\w+\s+)?"([\w./-]+)"\s*$/],
  Rust: [/^\s*(?:pub\s+)?use\s+([\w:]+)/, /^\s*(?:pub\s+)?mod\s+(\w+)\s*;/],
  Haskell: [/^import\s+(?:qualified\s+)?([A-Z][\w.]*)/],
  Java: [/^\s*import\s+(?:static\s+)?([\w.]+)/],
  Kotlin: [/^\s*import\s+([\w.]+)/],
  Scala: [/^\s*import\s+([\w.]+)/],
  Ruby: [/^\s*require(?:_relative)?\s+['"]([^'"]+)['"]/],
  PHP: [/^\s*use\s+([\w\\]+)/, /(?:require|include)(?:_once)?\s*\(?\s*['"]([^'"]+)['"]/],
  'C#': [/^\s*using\s+([\w.]+)\s*;/],
  Swift: [/^\s*import\s+(\w+)/],
  Elixir: [/^\s*(?:alias|import|use)\s+([\w.]+)/],
  Dart: [/^\s*import\s+['"]([^'"]+)['"]/],
  C: [/^\s*#include\s+"([^"]+)"/]
}
IMPORT_RULES.JavaScript = IMPORT_RULES.TypeScript
IMPORT_RULES.Vue = IMPORT_RULES.TypeScript
IMPORT_RULES.Svelte = IMPORT_RULES.TypeScript
IMPORT_RULES.PureScript = IMPORT_RULES.Haskell
IMPORT_RULES['C++'] = IMPORT_RULES.C

export function scanSource(lang: string, text: string): { symbols: SymbolInfo[]; imports: string[] } {
  const rules = RULES[lang] ?? []
  const imp = IMPORT_RULES[lang] ?? []
  const symbols: SymbolInfo[] = []
  const imports: string[] = []
  const lines = text.split('\n')
  for (let i = 0; i < lines.length && i < 20000; i++) {
    const line = lines[i]
    if (line.length > 400) continue
    for (const re of imp) {
      // Several imports can share a line (e.g. two require calls), so collect them all.
      const all = [...line.matchAll(new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g'))]
      if (all.length) {
        for (const m of all) imports.push(m[1])
        break
      }
    }
    if (symbols.length >= 60) continue
    for (const [re, kind, g] of rules) {
      const m = re.exec(line)
      if (m) {
        const name = m[g ?? 1]
        if (name && !['if', 'for', 'while', 'switch', 'return', 'new'].includes(name)) symbols.push({ name, kind: g === 2 && m[1] && kind === 'type' ? m[1] : kind, line: i + 1 })
        break
      }
    }
  }
  return { symbols, imports }
}

// The last meaningful segment of an import target: "./lib/store" -> "store", "Data.Map.Strict" -> "Strict".
export function importStem(target: string): string {
  const t = target.replace(/\\/g, '/').replace(/::/g, '/').replace(/\.(js|ts|tsx|jsx|mjs|cjs|py|rb|php|h|hpp)$/, '')
  const seg = t.includes('/') ? t.split('/') : t.split('.')
  return (seg.filter(Boolean).pop() ?? t).toLowerCase()
}

// Module-path form, to match "Data.Map.Strict" with "src/Data/Map/Strict.hs".
export function importPathKey(target: string): string {
  return target.replace(/\\/g, '/').replace(/::/g, '/').replace(/^\.\/|^\.\.\//g, '').replace(/\.(js|ts|tsx|jsx|mjs|cjs)$/, '').replace(/\./g, '/').toLowerCase()
}

// ---- Rendering for agents ----

export function renderOverview(ix: RepoIndex, maxChars = 7000): string {
  const p = ix.profile
  const out: string[] = []
  const langs = p.languages.slice(0, 5).map((l) => `${l.name} (${l.files})`).join(', ')
  out.push(`Repository: ${ix.fileCount} files${ix.truncated ? ' (large repo; index covers part of it)' : ''}. Languages: ${langs || 'unknown'}.`)
  if (p.frameworks.length) out.push(`Frameworks and libraries: ${p.frameworks.join(', ')}.`)
  const cmds = Object.entries(p.commands)
  if (cmds.length) out.push('Commands this project uses:\n' + cmds.map(([k, v]) => `- ${k}: \`${v}\``).join('\n'))
  if (p.agentDocs.length) out.push(`Project guides at the root: ${p.agentDocs.join(', ')}. Read them before changing code; they hold the team's conventions.`)
  if (p.readme) out.push(`README starts:\n> ${p.readme.split('\n').slice(0, 6).join('\n> ')}`)
  out.push('Main folders:\n' + ix.dirs.slice(0, 18).map((d) => `- ${d.path}/ (${d.files})`).join('\n'))
  const head = out.join('\n\n')
  const map = renderMap(ix, { limit: 40, maxChars: Math.max(1500, maxChars - head.length - 200) })
  return `${head}\n\nMost central files (most imported and most changed), with key symbols:\n${map}`
}

export function renderMap(ix: RepoIndex, opts: { prefix?: string; limit?: number; maxChars?: number } = {}): string {
  const prefix = opts.prefix?.replace(/^\.\//, '').replace(/\/$/, '')
  const files = ix.files
    .filter((f) => f.lang && (!prefix || f.path === prefix || f.path.startsWith(prefix + '/')))
    .sort((a, b) => b.score - a.score)
    .slice(0, opts.limit ?? 60)
  const max = opts.maxChars ?? 12000
  let s = ''
  for (const f of files) {
    const syms = [...new Set(f.symbols.map((x) => x.name))].slice(0, 8).join(', ')
    const line = `- ${f.path}${f.importedBy.length ? ` (used by ${f.importedBy.length})` : ''}${syms ? `: ${syms}` : ''}\n`
    if (s.length + line.length > max) break
    s += line
  }
  return s || '(no source files found here)\n'
}

export function findSymbols(ix: RepoIndex, name: string, limit = 30): string {
  const q = name.toLowerCase()
  const exact: string[] = []
  const partial: string[] = []
  for (const f of ix.files) {
    for (const s of f.symbols) {
      const n = s.name.toLowerCase()
      if (n === q) exact.push(`${f.path}:${s.line}  ${s.kind} ${s.name}`)
      else if (n.includes(q) && partial.length < limit) partial.push(`${f.path}:${s.line}  ${s.kind} ${s.name}`)
    }
  }
  if (!exact.length && !partial.length) return `No definition named like "${name}" in the index. Try a text search (grep) instead.`
  return [exact.length ? `Definitions of ${name}:\n${exact.slice(0, limit).join('\n')}` : '', partial.length ? `Similar names:\n${partial.slice(0, limit).join('\n')}` : '']
    .filter(Boolean)
    .join('\n\n')
}
