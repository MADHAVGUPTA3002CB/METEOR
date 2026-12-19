// Project profile: what the repo is and how to build, test and lint it, read from its own files.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Profile } from './shared'

const read = (root: string, f: string, max = 200_000): string | null => {
  try {
    const p = join(root, f)
    if (!existsSync(p)) return null
    return readFileSync(p, 'utf8').slice(0, max)
  } catch {
    return null
  }
}

const has = (root: string, f: string) => existsSync(join(root, f))

export function detectProfile(root: string, langCounts: Map<string, number>): Profile {
  const commands: Profile['commands'] = {}
  const frameworks = new Set<string>()
  const tools = new Set<string>()
  const set = (k: keyof Profile['commands'], v: string) => {
    if (!commands[k]) commands[k] = v
  }
  let rootFiles: string[] = []
  try {
    rootFiles = readdirSync(root)
  } catch {
    /* unreadable */
  }

  // JavaScript / TypeScript
  const pkgText = read(root, 'package.json')
  if (pkgText) {
    try {
      const pkg = JSON.parse(pkgText)
      const pm = has(root, 'pnpm-lock.yaml') ? 'pnpm' : has(root, 'yarn.lock') ? 'yarn' : has(root, 'bun.lockb') || has(root, 'bun.lock') ? 'bun' : 'npm'
      tools.add(pm)
      const runner = pm === 'npm' ? 'npm run' : pm
      const scripts: Record<string, string> = pkg.scripts ?? {}
      set('install', `${pm} install`)
      if (scripts.build) set('build', `${runner} build`)
      if (scripts.test && !/no test specified/.test(scripts.test)) set('test', pm === 'npm' ? 'npm test' : `${pm} test`)
      if (scripts.lint) set('lint', `${runner} lint`)
      for (const k of ['typecheck', 'type-check', 'tsc', 'check-types']) if (scripts[k]) set('typecheck', `${runner} ${k}`)
      if (!commands.typecheck && has(root, 'tsconfig.json')) set('typecheck', 'npx tsc --noEmit')
      if (scripts.format) set('format', `${runner} format`)
      if (scripts.dev) set('run', `${runner} dev`)
      else if (scripts.start) set('run', pm === 'npm' ? 'npm start' : `${pm} start`)
      const deps = { ...pkg.dependencies, ...pkg.devDependencies }
      const known: Record<string, string> = {
        react: 'React', next: 'Next.js', vue: 'Vue', svelte: 'Svelte', '@angular/core': 'Angular', express: 'Express',
        fastify: 'Fastify', '@nestjs/core': 'NestJS', electron: 'Electron', 'react-native': 'React Native', expo: 'Expo',
        prisma: 'Prisma', typeorm: 'TypeORM', sequelize: 'Sequelize', jest: 'Jest', vitest: 'Vitest', mocha: 'Mocha',
        '@playwright/test': 'Playwright', cypress: 'Cypress', tailwindcss: 'Tailwind', graphql: 'GraphQL', redux: 'Redux',
        '@reduxjs/toolkit': 'Redux Toolkit', 'react-query': 'React Query', '@tanstack/react-query': 'TanStack Query', zod: 'Zod'
      }
      for (const [d, name] of Object.entries(known)) if (deps[d]) frameworks.add(name)
    } catch {
      /* bad package.json */
    }
  }

  // Rust
  const cargo = read(root, 'Cargo.toml')
  if (cargo) {
    tools.add('cargo')
    set('build', 'cargo build')
    set('test', 'cargo test')
    set('lint', 'cargo clippy')
    set('format', 'cargo fmt')
    for (const [d, name] of Object.entries({ 'actix-web': 'Actix Web', axum: 'Axum', tokio: 'Tokio', diesel: 'Diesel', sqlx: 'SQLx', serde: 'Serde', rocket: 'Rocket', '[workspace]': 'Cargo workspace' }))
      if (cargo.includes(d)) frameworks.add(name)
  }

  // Go
  const gomod = read(root, 'go.mod')
  if (gomod) {
    tools.add('go')
    set('build', 'go build ./...')
    set('test', 'go test ./...')
    set('lint', 'go vet ./...')
    set('format', 'gofmt -l .')
    for (const [d, name] of Object.entries({ 'gin-gonic/gin': 'Gin', 'labstack/echo': 'Echo', 'gofiber/fiber': 'Fiber', 'gorm.io': 'GORM' }))
      if (gomod.includes(d)) frameworks.add(name)
  }

  // Haskell
  const cabalFile = rootFiles.find((f) => f.endsWith('.cabal'))
  if (has(root, 'stack.yaml')) {
    tools.add('stack')
    set('build', 'stack build')
    set('test', 'stack test')
  } else if (cabalFile || has(root, 'cabal.project')) {
    tools.add('cabal')
    set('build', 'cabal build all')
    set('test', 'cabal test all')
  }
  const cabalText = (cabalFile ? read(root, cabalFile) : '') + (read(root, 'package.yaml') ?? '')
  for (const [d, name] of Object.entries({ servant: 'Servant', warp: 'Warp', persistent: 'Persistent', beam: 'Beam', aeson: 'Aeson', lens: 'lens', mtl: 'mtl', hspec: 'Hspec' }))
    if (new RegExp(`\\b${d}\\b`).test(cabalText)) frameworks.add(name)

  // PureScript
  if (has(root, 'spago.dhall') || has(root, 'spago.yaml')) {
    tools.add('spago')
    set('build', 'spago build')
    set('test', 'spago test')
  }

  // Python
  const pyproject = read(root, 'pyproject.toml') ?? ''
  const reqs = read(root, 'requirements.txt') ?? ''
  if (pyproject || reqs || has(root, 'setup.py')) {
    tools.add('python3')
    const pyRun = has(root, 'uv.lock') ? 'uv run ' : has(root, 'poetry.lock') ? 'poetry run ' : ''
    if (has(root, 'uv.lock')) tools.add('uv')
    if (has(root, 'poetry.lock')) tools.add('poetry')
    const py = pyproject + reqs
    if (/pytest/.test(py) || has(root, 'pytest.ini') || has(root, 'conftest.py')) {
      tools.add('pytest')
      set('test', `${pyRun}pytest`)
    }
    if (/ruff/.test(py)) set('lint', `${pyRun}ruff check .`)
    if (/mypy/.test(py)) set('typecheck', `${pyRun}mypy .`)
    for (const [d, name] of Object.entries({ django: 'Django', flask: 'Flask', fastapi: 'FastAPI', sqlalchemy: 'SQLAlchemy', pydantic: 'Pydantic', celery: 'Celery' }))
      if (new RegExp(`\\b${d}\\b`, 'i').test(py)) frameworks.add(name)
  }

  // JVM
  if (has(root, 'pom.xml')) {
    tools.add('mvn')
    set('build', 'mvn -q package -DskipTests')
    set('test', 'mvn -q test')
    if (/spring-boot/.test(read(root, 'pom.xml') ?? '')) frameworks.add('Spring Boot')
  }
  const gradle = read(root, 'build.gradle') ?? read(root, 'build.gradle.kts')
  if (gradle !== null) {
    const g = has(root, 'gradlew') ? './gradlew' : 'gradle'
    tools.add(g)
    set('build', `${g} build -x test`)
    set('test', `${g} test`)
    if (/spring/.test(gradle)) frameworks.add('Spring Boot')
    if (/android/.test(gradle)) frameworks.add('Android')
  }

  // Ruby, PHP, Elixir
  const gemfile = read(root, 'Gemfile')
  if (gemfile) {
    tools.add('bundle')
    if (/rspec/.test(gemfile)) set('test', 'bundle exec rspec')
    else tools.add('rake')
    if (/rails/.test(gemfile)) frameworks.add('Rails')
  }
  const composer = read(root, 'composer.json')
  if (composer) {
    tools.add('composer')
    if (/phpunit/.test(composer)) set('test', 'vendor/bin/phpunit')
    if (/laravel/.test(composer)) frameworks.add('Laravel')
  }
  if (has(root, 'mix.exs')) {
    tools.add('mix')
    set('build', 'mix compile')
    set('test', 'mix test')
  }

  // Generic
  const makefile = read(root, 'Makefile')
  if (makefile) {
    tools.add('make')
    for (const k of ['build', 'test', 'lint'] as const) if (new RegExp(`^${k}:`, 'm').test(makefile)) set(k, `make ${k}`)
  }
  if (has(root, 'flake.nix')) frameworks.add('Nix flake')
  if (has(root, 'Dockerfile') || has(root, 'docker-compose.yml') || has(root, 'compose.yaml')) frameworks.add('Docker')

  const docCandidates = ['CLAUDE.md', 'AGENTS.md', 'CONTRIBUTING.md', 'ARCHITECTURE.md', 'docs/ARCHITECTURE.md', '.cursorrules', '.github/copilot-instructions.md']
  const agentDocs = docCandidates.filter((f) => has(root, f))

  const readmeName = rootFiles.find((f) => /^readme(\.md|\.markdown|\.rst|\.txt)?$/i.test(f))
  let readme: string | null = null
  if (readmeName) {
    const text = read(root, readmeName, 20000) ?? ''
    readme =
      text
        .split('\n')
        .filter((l) => l.trim() && !/^\s*(<|\[!\[|!\[|-->)/.test(l))
        .slice(0, 10)
        .join('\n')
        .slice(0, 700) || null
  }

  const languages = [...langCounts.entries()].sort((a, b) => b[1] - a[1]).map(([name, files]) => ({ name, files }))
  return { languages, frameworks: [...frameworks], commands, tools: [...tools], agentDocs, readme }
}

// Shell permissions for the project's own tools, so agents can build and test without being blocked.
const TOOL_PATTERNS: Record<string, string[]> = {
  npm: ['Bash(npm *)', 'Bash(npx *)'], pnpm: ['Bash(pnpm *)'], yarn: ['Bash(yarn *)'], bun: ['Bash(bun *)', 'Bash(bunx *)'],
  cargo: ['Bash(cargo *)'], go: ['Bash(go *)', 'Bash(gofmt *)'], stack: ['Bash(stack *)'], cabal: ['Bash(cabal *)'],
  spago: ['Bash(spago *)', 'Bash(npx spago *)'], python3: ['Bash(python3 *)', 'Bash(python *)'], pytest: ['Bash(pytest *)'],
  uv: ['Bash(uv *)'], poetry: ['Bash(poetry *)'], mvn: ['Bash(mvn *)'], gradle: ['Bash(gradle *)'], './gradlew': ['Bash(./gradlew *)'],
  bundle: ['Bash(bundle *)'], rake: ['Bash(rake *)'], composer: ['Bash(composer *)', 'Bash(vendor/bin/phpunit *)'],
  mix: ['Bash(mix *)'], make: ['Bash(make *)']
}

export function allowedForTools(tools: string[]): string[] {
  return [...new Set(tools.flatMap((t) => TOOL_PATTERNS[t] ?? []))]
}
