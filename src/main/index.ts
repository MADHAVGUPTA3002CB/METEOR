import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, Notification, powerSaveBlocker, shell, Tray } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { accountStatus, ApiKeyStore, openSignIn } from './account'
import { CATALOG, Extensions } from './extensions'
import { HostTokens, previewShip, ship } from './ship'
import { bridgeSocketPath, startBridge, type Bridge } from './bridge'
import { ContextManager } from './context/manager'
import { changedLines, readDiff, reviewPrompt, REVIEWER_RULES, runChecks } from './routine'
import { Models } from './models'
import { toActivity } from './activity'
import { openDatabase, tableCounts, type DB } from './db'
import { checkClaude, ClaudeCliEngine, findClaude, loginShellPath } from './engine/claudeCli'
import { Orchestrator, realTaskId } from './orchestrator'
import { AGENT_RULES } from './rules'
import { getExistingSession, listExistingSessions } from './sessions'
import { Store, type AppState } from './store'

// Headless end-to-end test: CC_AUTOTEST_REPO=<folder> runs one real task, answers its
// decisions with the recommended option, prints a summary and quits. Separate data folder.
const AUTOTEST = process.env.CC_AUTOTEST_REPO
if (AUTOTEST) app.setPath('userData', process.env.CC_AUTOTEST_DATA ?? join(app.getPath('temp'), 'cc-autotest'))
// Visual check: CC_SNAPSHOT=<folder> loads sample data in a temporary data folder,
// saves screenshots of each screen and quits.
const SNAPSHOT = process.env.CC_SNAPSHOT
if (SNAPSHOT) app.setPath('userData', join(SNAPSHOT, 'data'))

// 'claude-login': this Mac's Claude Code sign-in (your claude.ai plan; personal use).
// 'api-key': an Anthropic API key, billed per use (what to use when sharing the app).
type Connection = 'claude-login' | 'api-key'

interface Settings {
  connection: Connection
  // 'risky': small, low-risk plans go ahead on their own. 'all': every plan waits for you.
  planApproval: 'risky' | 'all'
  // Extensions (official plugin ids) on for every project. Per-project ones live on the project.
  extensions: string[]
}

// How many agents run at once is decided by the plan, not by a setting:
// Pro limits are small, so one at a time; bigger plans and API keys get more.
let planAgents = 1
function agentsFor(a: { loggedIn: boolean; subscriptionType?: string }): number {
  if (settings.connection === 'api-key') return 3
  if (!a.loggedIn) return 1
  const plan = (a.subscriptionType ?? '').toLowerCase()
  if (plan.includes('max') || plan.includes('ultra')) return 3
  if (plan.includes('team') || plan.includes('enterprise')) return 2
  return 1
}
async function refreshAccount() {
  const a = await accountStatus(claudeBinary)
  planAgents = agentsFor(a)
  orchestrator?.pump()
  return a
}

let db: DB
let store: Store
let orchestrator: Orchestrator | null = null
let engineError: string | null = null
let win: BrowserWindow | null = null
let tray: Tray | null = null
let keepAwakeId: number | null = null
let settings: Settings = { connection: 'claude-login', planApproval: 'risky', extensions: [] }
let extensions: Extensions | null = null
let hostTokens: HostTokens
let shellPathCache = process.env.PATH ?? ''
let claudeBinary: string | undefined
let apiKeys: ApiKeyStore
let models: Models
let bridge: Bridge | null = null
let context: ContextManager
const notified = new Set<string>()

const userData = () => app.getPath('userData')
const settingsFile = () => join(userData(), 'settings.json')

function loadSettings(): void {
  try {
    settings = { ...settings, ...JSON.parse(readFileSync(settingsFile(), 'utf8')) }
  } catch {
    /* defaults */
  }
  if (settings.connection !== 'api-key') settings.connection = 'claude-login'
  if (settings.planApproval !== 'all') settings.planApproval = 'risky'
  if (!Array.isArray(settings.extensions)) settings.extensions = []
}

function saveSettings(): void {
  writeFileSync(settingsFile(), JSON.stringify(settings, null, 2))
}

function showWindow(): void {
  if (!win || win.isDestroyed()) createWindow()
  else {
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    title: 'Command Center',
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#F7F6F3',
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  win.once('ready-to-show', () => win?.show())
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url)
    return { action: 'deny' }
  })
  if (process.env['ELECTRON_RENDERER_URL']) win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  else win.loadFile(join(__dirname, '../renderer/index.html'))
}

// Menu bar: a count of decisions waiting on you.
function updateAttention(state: AppState): void {
  const open = state.decisions.filter((d) => d.status === 'open')
  const n = open.length
  app.dock?.setBadge(n ? String(n) : '')
  if (tray) {
    tray.setTitle(n ? `◆ ${n}` : '◇')
    tray.setToolTip(n ? `${n} decision${n > 1 ? 's' : ''} waiting` : 'Command Center')
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: n ? `${n} decision${n > 1 ? 's' : ''} waiting on you` : 'Nothing needs you', enabled: false },
        { label: `${orchestrator?.runningCount ?? 0} agent(s) working`, enabled: false },
        { type: 'separator' },
        { label: 'Open Command Center', click: showWindow },
        { type: 'separator' },
        { label: 'Quit', role: 'quit' }
      ])
    )
  }
  for (const d of open) {
    if (notified.has(d.id)) continue
    notified.add(d.id)
    if (d.id.startsWith('sample-') || AUTOTEST || !Notification.isSupported()) continue
    const task = state.tasks.find((t) => t.id === d.taskId)
    const n2 = new Notification({ title: 'A decision needs you', subtitle: task?.title, body: d.question })
    n2.on('click', showWindow)
    n2.show()
  }
}

function setKeepAwake(running: number): void {
  if (running > 0 && keepAwakeId === null) keepAwakeId = powerSaveBlocker.start('prevent-app-suspension')
  if (running === 0 && keepAwakeId !== null) {
    powerSaveBlocker.stop(keepAwakeId)
    keepAwakeId = null
  }
}

let pushTimer: NodeJS.Timeout | null = null
function onStoreChange(): void {
  if (pushTimer) return
  pushTimer = setTimeout(() => {
    pushTimer = null
    const state = store.getState()
    updateAttention(state)
    if (win && !win.isDestroyed()) win.webContents.send('state:changed', state)
    if (AUTOTEST) autotestTick(state)
  }, 60)
}

async function initEngine(dbFile: string): Promise<void> {
  const binary = await findClaude()
  claudeBinary = binary
  if (!binary) {
    engineError = 'Claude Code was not found on this Mac.'
    return
  }
  const mcpScript = join(__dirname, 'cc-mcp.js')
  const baseAllowed = [
    'mcp__cc__request_decision',
    'mcp__cc__report_progress',
    'mcp__cc__delegate_to_model',
    'mcp__cc__submit_plan',
    'mcp__cc__finish_task',
    'mcp__cc__repo_map',
    'mcp__cc__find_symbol',
    'mcp__cc__related_files',
    'mcp__cc__recent_changes',
    'WebSearch',
    'WebFetch',
    'Bash(npm *)', 'Bash(npx *)', 'Bash(pnpm *)', 'Bash(yarn *)', 'Bash(node *)',
    'Bash(python3 *)', 'Bash(pip *)', 'Bash(make *)',
    'Bash(git add *)', 'Bash(git commit *)', 'Bash(git status *)', 'Bash(git diff *)', 'Bash(git log *)',
    'Bash(git branch *)', 'Bash(git show *)', 'Bash(git blame *)',
    'Bash(ls *)', 'Bash(mkdir *)', 'Bash(cat *)', 'Bash(grep *)', 'Bash(rg *)', 'Bash(find *)'
  ]
  const baseDisallowed = [
    'Bash(git push *)', 'Bash(git push)', 'Bash(git checkout main*)', 'Bash(git switch main*)',
    'Bash(git reset --hard *)', 'Bash(rm -rf *)', 'Bash(sudo *)'
  ]
  const shellPath = await loginShellPath()
  shellPathCache = shellPath
  extensions = new Extensions(binary, shellPath)
  const engine = new ClaudeCliEngine({
    binary,
    path: shellPath,
    settingsFor: (engineId) => {
      const t = store.getTask(realTaskId(engineId))
      const p = t ? store.getProject(t.projectId) : undefined
      return extensions!.settingsJson([...settings.extensions, ...(p?.extensions ?? [])])
    },
    promptFileFor: (engineId) => {
      if (engineId !== realTaskId(engineId)) {
        const f = context.promptFileFor(engineId.replace('::', '-'))
        writeFileSync(f, REVIEWER_RULES)
        return f
      }
      const f = context.promptFileFor(engineId)
      if (!existsSync(f)) writeFileSync(f, AGENT_RULES) // e.g. a task resumed before it was ever prepared
      return f
    },
    allowedToolsFor: (engineId) => {
      const task = store.getTask(realTaskId(engineId))
      const projectTools = task ? context.allowedToolsFor(task) : []
      if (engineId !== realTaskId(engineId)) {
        // Reviewers read and run checks; they cannot change anything.
        return [
          'mcp__cc__report_review', 'mcp__cc__repo_map', 'mcp__cc__find_symbol', 'mcp__cc__related_files', 'mcp__cc__recent_changes',
          'Bash(git diff *)', 'Bash(git log *)', 'Bash(git show *)', 'Bash(git status *)', 'Bash(git blame *)',
          'Bash(ls *)', 'Bash(cat *)', 'Bash(grep *)', 'Bash(rg *)', 'Bash(find *)',
          ...projectTools
        ]
      }
      return [...new Set([...baseAllowed, ...projectTools])]
    },
    disallowedToolsFor: (engineId) =>
      engineId !== realTaskId(engineId)
        ? [...baseDisallowed, 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash(git commit *)', 'Bash(git add *)', 'Bash(git stash *)', 'Bash(git checkout *)']
        : baseDisallowed,
    mcpConfigFor: (engineId) => {
      const taskId = realTaskId(engineId)
      return JSON.stringify({
        mcpServers: {
          cc: {
            type: 'stdio',
            command: process.execPath,
            args: [mcpScript],
            env: {
              ELECTRON_RUN_AS_NODE: '1',
              CC_DB: dbFile,
              CC_TASK_ID: taskId,
              CC_ROLE: engineId === taskId ? 'worker' : 'reviewer',
              CC_PLAN_APPROVAL: settings.planApproval,
              CC_TASK_CWD: store.getTask(taskId)?.worktree ?? '',
              CC_CONTEXT: (() => {
                const t = store.getTask(taskId)
                return t ? context.fileFor(t.projectId) : ''
              })(),
              ...(bridge ? { CC_BRIDGE: bridge.socket, CC_BRIDGE_TOKEN: bridge.token } : {})
            }
          }
        }
      })
    },
    buildEnv: (base) => {
      const env = { ...base }
      // Never let a stray key in the environment silently switch billing.
      delete env.ANTHROPIC_API_KEY
      if (settings.connection === 'api-key') {
        const key = apiKeys.get()
        if (key) env.ANTHROPIC_API_KEY = key
      }
      return env
    }
  })
  orchestrator = new Orchestrator(store, engine, {
    workRoot: join(userData(), 'work'),
    maxAgents: () => planAgents,
    beforeLaunch: (task) => context.prepareTask(task),
    runChecks: (task) => {
      const ix = context.load(task.projectId)
      return runChecks(task, ix?.profile.commands ?? {}, shellPath)
    },
    reviewPrompt: (task) => reviewPrompt(task, store.getProject(task.projectId) ?? null),
    changedLines: (task) => changedLines(task),
    onActivityChange: (running) => {
      setKeepAwake(running)
      onStoreChange()
    }
  })
}

function requireEngine(): Orchestrator {
  if (!orchestrator) throw new Error(engineError ?? 'The agent engine is not ready yet.')
  return orchestrator
}

async function ensureConnected(): Promise<void> {
  if (settings.connection === 'api-key') {
    if (!apiKeys.get()) throw new Error('Add your Anthropic API key in Settings first.')
    return
  }
  const a = await refreshAccount()
  if (!a.loggedIn) throw new Error('Sign in to Claude first (Settings → Sign in).')
}

function registerIpc(dbFile: string): void {
  ipcMain.handle('system:status', async () => ({
    app: { version: app.getVersion(), electron: process.versions.electron },
    db: { file: dbFile, counts: tableCounts(db) },
    engine: await checkClaude()
  }))
  ipcMain.handle('state:get', () => store.getState())
  ipcMain.handle('settings:get', () => settings)
  ipcMain.handle('settings:set', (_e, next: Partial<Settings>) => {
    if (next.connection === 'api-key' || next.connection === 'claude-login') settings.connection = next.connection
    if (next.planApproval === 'risky' || next.planApproval === 'all') settings.planApproval = next.planApproval
    saveSettings()
    orchestrator?.pump()
    return settings
  })

  ipcMain.handle('account:status', async () => ({
    ...(await refreshAccount()),
    agentsAtOnce: planAgents,
    connection: settings.connection,
    hasApiKey: apiKeys.has()
  }))
  ipcMain.handle('account:signIn', () => {
    if (!claudeBinary) throw new Error('Claude Code is not installed.')
    openSignIn(claudeBinary, app.getPath('temp'))
  })
  ipcMain.handle('apiKey:set', (_e, key: string) => apiKeys.set(key))
  ipcMain.handle('apiKey:clear', () => {
    apiKeys.clear()
    if (settings.connection === 'api-key') {
      settings.connection = 'claude-login'
      saveSettings()
    }
  })

  // ---- Phase 8: shipping (only ever started by the person) ----
  const shipInput = (taskId: string) => {
    const t = store.getTask(taskId)
    if (!t) throw new Error('That task no longer exists.')
    const p = store.getProject(t.projectId)
    if (!t.worktree || !t.branch || !p?.repoPath) throw new Error('This task has no branch to ship.')
    return { t, input: { worktree: t.worktree, branch: t.branch, repoPath: p.repoPath, path: shellPathCache } }
  }
  ipcMain.handle('task:shipPreview', async (_e, taskId: string) => {
    try {
      return await previewShip(shipInput(taskId).input, hostTokens)
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : String(e) }
    }
  })
  ipcMain.handle('task:ship', async (_e, taskId: string) => {
    const { t, input } = shipInput(taskId)
    if (t.status !== 'done') throw new Error('Only finished tasks can be shipped.')
    const title = t.handover?.prTitle || t.title
    const body = t.handover?.prDescription || t.handover?.summary || t.title
    const r = await ship(input, { title, body }, hostTokens)
    if (!r.prUrl && r.openUrl) clipboard.writeText(body)
    if (r.openUrl && !AUTOTEST && !SNAPSHOT) shell.openExternal(r.openUrl)
    store.updateTask(taskId, {
      shipped: { state: 'shipped', at: new Date().toISOString(), branch: t.branch!, target: r.target, provider: r.provider, prUrl: r.prUrl, openedInBrowser: !r.prUrl && !!r.openUrl },
      note: r.prUrl ? `Shipped: pull request open into ${r.target}` : `Shipped: ${t.branch} pushed`
    })
    store.logEvent(taskId, JSON.stringify({ type: 'cc_marker', text: r.message }))
    return r
  })
  ipcMain.handle('task:keepLocal', (_e, taskId: string) => {
    store.updateTask(taskId, { shipped: { state: 'kept', at: new Date().toISOString() } })
  })
  ipcMain.handle('task:openPr', (_e, taskId: string) => {
    const url = store.getTask(taskId)?.shipped?.prUrl
    if (url && /^https?:\/\//.test(url)) shell.openExternal(url)
  })
  ipcMain.handle('hosts:list', () => hostTokens.list())
  ipcMain.handle('hosts:set', (_e, t: { host: string; username?: string; token: string }) => hostTokens.set(t))
  ipcMain.handle('hosts:remove', (_e, host: string) => hostTokens.remove(host))

  // ---- Phase 9: extensions ----
  ipcMain.handle('extensions:list', async () => {
    const installed = extensions ? await extensions.refresh() : new Map<string, boolean>()
    return Promise.all(CATALOG.map(async (e) => ({
      ...e,
      installed: installed.has(e.id),
      onForAll: settings.extensions.includes(e.id),
      missing: e.needs && extensions ? !(await extensions.hasCommand(e.needs.command)) : false
    })))
  })
  const turnOn = async (id: string) => {
    if (!CATALOG.some((e) => e.id === id)) throw new Error('Unknown extension.')
    if (!extensions) throw new Error('Claude Code is not available.')
    await extensions.ensureInstalled(id)
  }
  ipcMain.handle('extensions:setAll', async (_e, id: string, on: boolean) => {
    if (on) await turnOn(id)
    settings.extensions = on ? [...new Set([...settings.extensions, id])] : settings.extensions.filter((x) => x !== id)
    saveSettings()
  })
  ipcMain.handle('extensions:setProject', async (_e, projectId: string, id: string, on: boolean) => {
    const p = store.getProject(projectId)
    if (!p) throw new Error('That project no longer exists.')
    if (on) await turnOn(id)
    store.setProjectExtensions(projectId, on ? [...p.extensions, id] : p.extensions.filter((x) => x !== id))
  })

  ipcMain.handle('models:list', () => models.list())
  ipcMain.handle('models:add', (_e, input: { name?: string; url: string; key?: string }) => models.add(input))
  ipcMain.handle('models:remove', (_e, id: string) => models.remove(id))
  ipcMain.handle('models:check', async () => {
    await models.checkAll()
    return models.list()
  })
  ipcMain.handle('models:setHidden', (_e, id: string, model: string, hidden: boolean) => models.setHidden(id, model, hidden))

  ipcMain.handle('sessions:list', async () => {
    const imported = new Set(store.getState().tasks.map((t) => t.sessionId).filter(Boolean))
    return (await listExistingSessions(40)).map((x) => ({ ...x, imported: imported.has(x.sessionId) }))
  })
  ipcMain.handle('sessions:import', async (_e, sessionId: string) => {
    const x = await getExistingSession(sessionId)
    if (!x) throw new Error('That session no longer exists.')
    if (store.getState().tasks.some((t) => t.sessionId === sessionId)) throw new Error('Already picked up.')
    const state = store.getState()
    const project =
      state.projects.find((p) => x.cwd && p.repoPath === x.cwd) ??
      store.createProject({ name: x.cwd ? basename(x.cwd) : 'Picked-up work', repoPath: x.cwd, goal: null })
    const task = store.createTask({ projectId: project.id, title: x.title, prompt: x.firstPrompt ?? x.title })
    // Runs in the session's own folder (not a new worktree), on its current branch.
    store.updateTask(task.id, {
      sessionId: x.sessionId,
      worktree: x.cwd,
      branch: x.gitBranch,
      status: 'stopped',
      note: 'Picked up from Claude Code. Resume to continue. Close it in your terminal first.'
    })
    return task
  })

  ipcMain.handle('sample:load', () => store.loadSample())
  ipcMain.handle('sample:clear', () => store.clearSample())

  ipcMain.handle('project:pickFolder', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: 'Choose the project folder',
      message: 'Pick a local repository (or any folder) for this project',
      properties: ['openDirectory']
    })
    return r.canceled ? null : r.filePaths[0]
  })
  ipcMain.handle('project:create', (_e, input: { name?: string; repoPath: string | null; goal?: string }) => {
    const name = input.name?.trim() || (input.repoPath ? basename(input.repoPath) : 'New project')
    const project = store.createProject({ name, repoPath: input.repoPath, goal: input.goal?.trim() || null })
    context.ensure(project).catch(() => {}) // start reading the repo right away
    return project
  })
  ipcMain.handle('task:diff', (_e, taskId: string) => {
    const t = store.getTask(taskId)
    return t ? readDiff(t) : null
  })
  ipcMain.handle('project:context', (_e, projectId: string) => context.summary(projectId))
  ipcMain.handle('project:refreshContext', async (_e, projectId: string) => {
    const project = store.getProject(projectId)
    if (project) await context.ensure(project, true)
    return context.summary(projectId)
  })

  ipcMain.handle('task:create', async (_e, input: { projectId: string; text: string }) => {
    const text = input.text.trim()
    if (!text) throw new Error('Describe the task first.')
    const orch = requireEngine()
    await ensureConnected()
    const title = text.length > 90 ? text.slice(0, 89) + '…' : text
    const task = store.createTask({ projectId: input.projectId, title, prompt: text })
    orch.startTask(task.id)
    return task
  })
  ipcMain.handle('task:stop', (_e, taskId: string) => requireEngine().stopTask(taskId))
  ipcMain.handle('task:resume', async (_e, taskId: string, note?: string) => {
    await ensureConnected()
    const text = (note ?? '').trim()
    const done = store.getTask(taskId)?.status === 'done'
    requireEngine().resumeTask(
      taskId,
      done && text
        ? `The person reviewed your handover and asks for changes:\n${text}\n\nMake them, prove them with tests, commit, and call finish_task again.`
        : `Continue the task from where you left off.${text ? `\nA note from the person: ${text}` : ''}`
    )
  })
  ipcMain.handle('task:activity', (_e, taskId: string) => toActivity(store.recentEvents(taskId, 400)))
  ipcMain.handle('task:openFolder', (_e, taskId: string) => {
    const t = store.getTask(taskId)
    if (t?.worktree && existsSync(t.worktree)) shell.openPath(t.worktree)
  })

  ipcMain.handle('decision:decide', (_e, id: string, choice: number, note?: string) => {
    const d = store.decide(id, choice, note)
    if (d.id.startsWith('sample-')) {
      if (!store.openDecisionsFor(d.taskId).length) {
        store.markDelivered([d.id])
        store.updateTask(d.taskId, { status: 'running', note: 'Resumed after your decision' })
      }
    } else {
      requireEngine().deliverAnswers(d.taskId)
    }
    return d
  })
}

// ---- headless end-to-end test ----
let autotestTaskId: string | null = null
const autotestAnswered = new Set<string>()
function autotestTick(state: AppState): void {
  if (!autotestTaskId) return
  for (const d of state.decisions.filter((x) => x.taskId === autotestTaskId && x.status === 'open' && !autotestAnswered.has(x.id))) {
    autotestAnswered.add(d.id)
    if (d.kind === 'plan') {
      const t = store.getTask(d.taskId)
      console.log(`[autotest] plan (${t?.plan?.size}, ${t?.plan?.risk} risk, areas: ${t?.plan?.areas.join(',')}): ${t?.plan?.summary}`)
    }
    console.log(`[autotest] decision: ${d.question} -> ${d.options[d.recommended ?? 0].label}`)
    setTimeout(() => {
      store.decide(d.id, d.recommended ?? 0)
      orchestrator?.deliverAnswers(d.taskId)
    }, 500)
  }
  const t = state.tasks.find((x) => x.id === autotestTaskId)
  if (t && (t.status === 'done' || t.status === 'failed' || t.status === 'stopped')) {
    const activity = toActivity(store.recentEvents(t.id, 400))
    console.log('[autotest] activity:\n' + activity.map((a) => `  ${a.kind.padEnd(8)} ${a.text}`).join('\n'))
    console.log('[autotest] ROUTINE ' + JSON.stringify({ risk: t.risk, plan: t.plan && { size: t.plan.size, risk: t.plan.risk, auto: t.plan.autoApproved }, checks: t.checks?.map((c) => `${c.name}:${c.ok ? 'ok' : 'FAIL'}`), review: t.review && { verdict: t.review.verdict, findings: t.review.findings.map((f) => `${f.severity}: ${f.issue.slice(0, 120)}`) }, fixRounds: t.fixRounds, handover: t.handover && { summary: t.handover.summary.slice(0, 200), prTitle: t.handover.prTitle, howToTest: t.handover.howToTest.slice(0, 160) } }, null, 1))
    console.log('[autotest] RESULT ' + JSON.stringify({ status: t.status, note: t.note, percent: t.percent, branch: t.branch, worktree: t.worktree, decisions: state.decisions.filter((x) => x.taskId === t.id).map((x) => ({ q: x.question, choice: x.choice, delivered: x.delivered })) }))
    autotestTaskId = null
    setTimeout(() => app.quit(), 300)
  }
}

function startAutotest(): void {
  const orch = requireEngine()
  const project = store.createProject({ name: 'Autotest', repoPath: AUTOTEST!, goal: null })
  const task = store.createTask({
    projectId: project.id,
    title: 'Autotest task',
    prompt: process.env.CC_AUTOTEST_PROMPT ?? 'Add a one-line README.md describing this repo, then commit it.'
  })
  autotestTaskId = task.id
  console.log(`[autotest] started task ${task.id} in ${AUTOTEST}`)
  orch.startTask(task.id)
  setTimeout(() => {
    console.log('[autotest] TIMEOUT')
    orchestrator?.stopAll()
    setTimeout(() => app.quit(), 3000)
  }, Number(process.env.CC_AUTOTEST_TIMEOUT_MS ?? 600000))
}

// Screenshots for checking the screens. CC_SNAPSHOT_REAL uses an autotest's data folder (copied into CC_SNAPSHOT/data).
async function takeSnapshots(): Promise<void> {
  const real = !!process.env.CC_SNAPSHOT_REAL
  if (!real) store.loadSample()
  createWindow()
  const w = win!
  await new Promise<void>((r) => w.webContents.once('did-finish-load', () => r()))
  w.setSize(1360, 900)
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
  const js = (code: string) => w.webContents.executeJavaScript(code)
  const click = (sel: string, text: string) =>
    js(`[...document.querySelectorAll(${JSON.stringify(sel)})].find(b => b.textContent.includes(${JSON.stringify(text)}))?.click()`)
  const shot = async (name: string) => {
    await wait(900)
    const img = await w.webContents.capturePage()
    writeFileSync(join(SNAPSHOT!, `${name}.png`), img.toPNG())
  }
  if (process.env.CC_SNAPSHOT_THEME) nativeTheme.themeSource = process.env.CC_SNAPSHOT_THEME as 'light' | 'dark'
  await wait(1500)
  if (!real) {
    await shot('0-setup')
    await click('button', "I'll do this later")
  }
  await shot('1-inbox')
  await js("document.querySelector('.option')?.click()")
  await shot('2-inbox-picked')
  await click('.nav', 'Active work')
  await shot('3-active')
  await js("document.querySelector('.trow')?.click()")
  await wait(800)
  await shot('4-task')
  await click('.tab', 'Changes')
  await wait(1200)
  await shot('5-task-changes')
  await click('.tab', 'Activity')
  await shot('6-task-activity')
  await js("document.querySelector('.side .nav .pdot')?.closest('button')?.click()")
  await shot('7-project')
  await js("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true }))")
  await shot('8-palette')
  await js("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))")
  await js("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', metaKey: true }))")
  await shot('9-new-task')
  await js("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))")
  await click('.nav', 'Settings')
  await wait(1500)
  await shot('10-settings')
  await click('.settings .nav', 'How agents work')
  await shot('11-settings-agents')
  await click('.settings .nav', 'Extensions')
  await wait(4000)
  await shot('15-settings-extensions')
  await click('.settings .nav', 'Shipping')
  await shot('16-settings-shipping')
  // Phase 8: a ship card in the Inbox, and the ship sheet on a task page.
  await click('.nav', 'Inbox')
  await wait(500)
  for (let i = 0; i < 8; i++) {
    const kicker = String(await js("document.querySelector('.focus .kicker')?.textContent ?? ''"))
    if (kicker.startsWith('Ready to ship') || !kicker) break
    await js("[...document.querySelectorAll('.focus button')].find(b => b.textContent.includes('Next') || b.getAttribute('aria-label') === 'Next')?.click()")
    await wait(300)
  }
  await wait(2500)
  await shot('17-inbox-ship')
  await click('.focus button', 'See the handover')
  await click('.actions button', 'Ship it')
  await wait(2500)
  await shot('18-task-ship')
  await js("document.querySelector('.side .nav .pdot')?.closest('button')?.click()")
  await click('.sec-head', 'Extensions for this project')
  await wait(4000)
  await js("document.querySelector('.content')?.scrollTo(0, 99999); document.querySelector('.page')?.parentElement?.scrollTo(0, 99999)")
  await shot('19-project-extensions')
  nativeTheme.themeSource = nativeTheme.shouldUseDarkColors ? 'light' : 'dark'
  await click('.nav', 'Inbox')
  await shot('12-other-theme-inbox')
  await click('.nav', 'Active work')
  await js("document.querySelector('.trow')?.click()")
  await shot('13-other-theme-task')
  nativeTheme.themeSource = (process.env.CC_SNAPSHOT_THEME as 'light' | 'dark') ?? 'system'
  w.setSize(620, 900)
  await click('.nav', 'Inbox')
  await shot('14-narrow')
  app.quit()
}

app.whenReady().then(async () => {
  mkdirSync(userData(), { recursive: true })
  loadSettings()
  apiKeys = new ApiKeyStore(join(userData(), 'api-key.bin'))
  hostTokens = new HostTokens(join(userData(), 'git-hosts.bin'))
  const dbFile = join(userData(), 'command-center.db')
  db = openDatabase(dbFile)
  store = new Store(db)
  store.recoverInterrupted()
  store.onChange(onStoreChange)
  context = new ContextManager({
    dir: join(userData(), 'context'),
    promptsDir: join(userData(), 'prompts'),
    indexerScript: join(__dirname, 'cc-index.js'),
    rules: () => AGENT_RULES,
    store,
    onChange: () => win?.webContents.send('context:changed')
  })
  models = new Models(join(userData(), 'models.json'))
  models.onChange(() => win?.webContents.send('models:changed'))
  try {
    bridge = await startBridge({ socketPath: bridgeSocketPath(app.getPath('temp')), models, store })
  } catch (err) {
    console.error('Helper-model bridge failed to start:', err)
  }
  // Test hook: comma-separated server addresses to add (only in autotest/snapshot runs, which use their own data).
  if (process.env.CC_AUTOTEST_MODEL_URL && (AUTOTEST || SNAPSHOT)) {
    for (const [i, url] of process.env.CC_AUTOTEST_MODEL_URL.split(',').entries()) {
      await models
        .add({ name: i === 0 ? 'Test models' : `Office models`, url, key: process.env.CC_AUTOTEST_MODEL_KEY })
        .catch((e) => console.error(e))
    }
  }
  // Agents only see models whose server answers; check now and every 5 minutes.
  models.checkAll().catch(() => {})
  setInterval(() => models.checkAll().catch(() => {}), 5 * 60 * 1000).unref()
  await initEngine(dbFile)
  refreshAccount().catch(() => {})
  registerIpc(dbFile)

  if (AUTOTEST) return startAutotest()
  if (SNAPSHOT) return takeSnapshots()

  tray = new Tray(nativeImage.createEmpty())
  tray.on('click', () => tray?.popUpContextMenu())
  updateAttention(store.getState())
  createWindow()
  app.on('activate', showWindow)
})

app.on('window-all-closed', () => {
  // Stay in the menu bar on macOS so agents keep running.
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => orchestrator?.stopAll())
app.on('will-quit', () => {
  bridge?.close()
  db?.close()
})
