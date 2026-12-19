// Builds a repo index in its own process (so the app never freezes on a big repo).
// Usage: ELECTRON_RUN_AS_NODE=1 <electron> cc-index.js <repoRoot> <outFile>
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { detectProfile } from './profile'
import { extOf, IGNORED_DIRS, LANG_BY_EXT, scanSource, stemOf, type FileInfo, type RepoIndex } from './shared'

const MAX_PATHS = 60_000
const MAX_SCANNED = 15_000
const MAX_FILE_BYTES = 1_000_000
const TIME_BUDGET_MS = 25_000

function git(root: string, args: string[], max = 64 * 1024 * 1024): string | null {
  try {
    return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: max, stdio: ['ignore', 'pipe', 'ignore'] })
  } catch {
    return null
  }
}

function listFiles(root: string): { paths: string[]; truncated: boolean } {
  const out = git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
  let paths: string[]
  if (out !== null) {
    paths = out.split('\0').filter(Boolean)
  } else {
    paths = []
    const walk = (dir: string, rel: string) => {
      if (paths.length >= MAX_PATHS) return
      let entries: import('node:fs').Dirent[]
      try {
        entries = readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const e of entries) {
        if (e.name.startsWith('.') && e.name !== '.github') continue
        const r = rel ? `${rel}/${e.name}` : e.name
        if (e.isDirectory()) {
          if (!IGNORED_DIRS.has(e.name)) walk(join(dir, e.name), r)
        } else if (e.isFile()) paths.push(r)
        if (paths.length >= MAX_PATHS) return
      }
    }
    walk(root, '')
  }
  paths = paths.filter((p) => !p.split('/').some((seg) => IGNORED_DIRS.has(seg)))
  const truncated = paths.length > MAX_PATHS
  return { paths: paths.slice(0, MAX_PATHS), truncated }
}

export function buildIndex(root: string): RepoIndex {
  const started = Date.now()
  const head = git(root, ['rev-parse', 'HEAD'])?.trim() || null
  const { paths, truncated: tooMany } = listFiles(root)

  // Folder sizes, two levels deep.
  const dirCount = new Map<string, number>()
  for (const p of paths) {
    const seg = p.split('/')
    if (seg.length > 1) dirCount.set(seg[0], (dirCount.get(seg[0]) ?? 0) + 1)
    if (seg.length > 2) dirCount.set(`${seg[0]}/${seg[1]}`, (dirCount.get(`${seg[0]}/${seg[1]}`) ?? 0) + 1)
  }
  const dirs = [...dirCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([path, files]) => ({ path, files })).sort((a, b) => a.path.localeCompare(b.path))

  // Scan source files for symbols and imports.
  const langCounts = new Map<string, number>()
  const files: FileInfo[] = []
  let scanned = 0
  let truncated = tooMany
  for (const p of paths) {
    const lang = LANG_BY_EXT[extOf(p)] ?? null
    if (lang) langCounts.set(lang, (langCounts.get(lang) ?? 0) + 1)
    const info: FileInfo = { path: p, lang, size: 0, symbols: [], imports: [], score: 0, importedBy: [] }
    if (lang && scanned < MAX_SCANNED && Date.now() - started < TIME_BUDGET_MS) {
      try {
        const st = statSync(join(root, p))
        info.size = st.size
        if (st.size <= MAX_FILE_BYTES) {
          const r = scanSource(lang, readFileSync(join(root, p), 'utf8'))
          info.symbols = r.symbols
          info.imports = r.imports
          scanned++
        }
      } catch {
        /* vanished or unreadable */
      }
    } else if (lang) truncated = true
    if (lang) files.push(info) // the index keeps source files only; the tree above covers the rest
  }

  // Who imports whom (by file stem, refined by module path when ambiguous).
  const byStem = new Map<string, number[]>()
  files.forEach((f, i) => {
    const s = stemOf(f.path).toLowerCase()
    const key = s === 'index' || s === 'mod' || s === '__init__' ? (f.path.split('/').slice(-2, -1)[0] ?? s).toLowerCase() : s
    for (const k of new Set([s, key])) byStem.set(k, [...(byStem.get(k) ?? []), i])
  })
  const pathKeys = files.map((f) => f.path.replace(/\.[^.]+$/, '').toLowerCase())
  const keyIndex = new Map<string, number>()
  pathKeys.forEach((k, i) => keyIndex.set(k, i))
  const dirOf = (p: string) => p.split('/').slice(0, -1).join('/')
  const normalize = (p: string) => {
    const out: string[] = []
    for (const seg of p.split('/')) {
      if (seg === '..') out.pop()
      else if (seg && seg !== '.') out.push(seg)
    }
    return out.join('/')
  }

  const resolveImport = (from: number, target: string): number[] => {
    const fromPath = files[from].path
    // Relative paths (JS/TS, Dart, C includes, Ruby require_relative): resolve exactly.
    if (target.startsWith('.')) {
      const base = normalize(`${dirOf(fromPath)}/${target}`).replace(/\.(js|ts|tsx|jsx|mjs|cjs)$/, '').toLowerCase()
      for (const k of [base, `${base}/index`, `${base}/mod`, `${base}/__init__`]) {
        const hit = keyIndex.get(k)
        if (hit !== undefined) return [hit]
      }
      return []
    }
    // Module paths: try the full path, then without the last part (Rust/Python/Java often import an item).
    const parts = target.replace(/::/g, '/').replace(/\./g, '/').split('/').filter(Boolean)
    for (const cut of [0, 1]) {
      const segs = parts.slice(0, parts.length - cut).filter((x) => !['crate', 'super', 'self'].includes(x))
      if (!segs.length) continue
      const stem = segs[segs.length - 1].toLowerCase()
      const key = segs.join('/').toLowerCase()
      const cands = byStem.get(stem)
      if (!cands) continue
      let hits = cands.filter((c) => pathKeys[c].endsWith(key) || pathKeys[c].endsWith(key + '/index') || pathKeys[c].endsWith(key + '/mod'))
      if (hits.length > 1) {
        // Prefer the one next to the importing file (Rust `mod x;`, Python sibling modules, Go packages).
        const here = dirOf(fromPath).toLowerCase()
        const own = fromPath.replace(/\.[^.]+$/, '').toLowerCase() // foo.rs owns foo/x.rs
        const near = hits.filter((c) => dirOf(pathKeys[c]) === here || dirOf(pathKeys[c]) === own || pathKeys[c] === `${here}/${stem}/mod`)
        hits = near.length ? near : segs.length >= 2 && hits.length <= 3 ? hits : []
      } else if (!hits.length && cands.length === 1 && segs.length >= 2) hits = cands
      if (hits.length) return hits
    }
    return []
  }

  files.forEach((f, i) => {
    const targets = new Set<number>()
    for (const t of f.imports) for (const c of resolveImport(i, t)) if (c !== i) targets.add(c)
    for (const c of targets) files[c].importedBy.push(i)
  })

  // How often each file changed in the last year.
  const churn = new Map<string, number>()
  const log = git(root, ['log', '--since=12.months', '--name-only', '--format=', '-n', '3000'])
  if (log) for (const l of log.split('\n')) if (l) churn.set(l, (churn.get(l) ?? 0) + 1)

  for (const f of files) {
    const stem = stemOf(f.path).toLowerCase()
    const depth = f.path.split('/').length
    const entry = ['main', 'index', 'app', 'server', 'lib', 'mod', 'program', 'application'].includes(stem) && depth <= 4 ? 1.5 : 0
    const isTest = /(^|\/)[^/]*(test|spec|fixture|mock|e2e|cypress)[^/]*(\/|$)|[._-](test|spec)\.|Spec\.(hs|purs)$|_test\.go$/i.test(f.path) ? -4 : 0
    f.score = +(2 * Math.log2(1 + f.importedBy.length) + 1.2 * Math.log2(1 + (churn.get(f.path) ?? 0)) + entry + isTest + Math.min(1, f.symbols.length / 15)).toFixed(3)
  }

  return {
    version: 1,
    root,
    head,
    builtAt: Date.now(),
    fileCount: paths.length,
    truncated,
    profile: detectProfile(root, langCounts),
    dirs,
    files
  }
}

// Run as a child process.
const [root, outFile] = process.argv.slice(2)
if (root && outFile) {
  try {
    const ix = buildIndex(root)
    writeFileSync(outFile + '.tmp', JSON.stringify(ix))
    renameSync(outFile + '.tmp', outFile)
    process.stdout.write(JSON.stringify({ ok: true, files: ix.fileCount, sources: ix.files.length }) + '\n')
  } catch (err) {
    process.stdout.write(JSON.stringify({ ok: false, error: String(err) }) + '\n')
    process.exitCode = 1
  }
}
