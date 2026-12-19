import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Account, AppState, SystemStatus } from '../../preload'
import ActiveWork from './ActiveWork'
import { Icon } from './Bits'
import { NewProject, NewTask, Palette, Setup, type PaletteItem } from './Dialogs'
import Inbox from './Inbox'
import { routineOf } from './lib'
import ProjectPage from './ProjectPage'
import Settings, { type SettingsSection } from './Settings'
import TaskPage from './TaskDetails'

type View =
  | { name: 'inbox'; focus?: string }
  | { name: 'active' }
  | { name: 'project'; id: string }
  | { name: 'task'; id: string }
  | { name: 'settings'; section: SettingsSection }

const SETUP_KEY = 'cc.setupDone'

export default function App() {
  const [state, setState] = useState<AppState | null>(null)
  const [status, setStatus] = useState<SystemStatus | null>(null)
  const [account, setAccount] = useState<Account | null>(null)
  const [view, setView] = useState<View>({ name: 'inbox' })
  const [overlay, setOverlay] = useState<null | 'palette' | 'task' | 'project' | 'setup'>(null)
  const [taskProject, setTaskProject] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)

  const refreshAccount = useCallback(async () => {
    const a = await window.cc.account()
    setAccount(a)
    return a
  }, [])

  useEffect(() => {
    window.cc.getState().then((s) => {
      setState(s)
      if (!s.projects.some((p) => !p.isSample) && !localStorage.getItem(SETUP_KEY)) setOverlay('setup')
    })
    window.cc.status().then(setStatus)
    refreshAccount()
    return window.cc.onState(setState)
  }, [refreshAccount])

  // Keep "12 min ago" true.
  const [, tick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 60000)
    return () => clearInterval(t)
  }, [])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), Math.max(3400, toast.length * 55))
    return () => clearTimeout(t)
  }, [toast])

  const newTask = useCallback((projectId: string | null = null) => {
    setTaskProject(projectId ?? (view.name === 'project' ? view.id : null))
    setOverlay('task')
  }, [view])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && overlay && overlay !== 'setup') { setOverlay(null); return }
      if (!e.metaKey || e.shiftKey || e.altKey) return
      if (e.key === 'k') { e.preventDefault(); setOverlay((o) => (o === 'palette' ? null : 'palette')) }
      if (e.key === 'n') { e.preventDefault(); newTask() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [overlay, newTask])

  const commands = useMemo<PaletteItem[]>(() => [
    { label: 'New task', kind: 'Action', color: 'var(--accent)', run: () => newTask() },
    { label: 'New project', kind: 'Action', color: 'var(--accent)', run: () => setOverlay('project') },
    { label: 'Inbox', kind: 'Go to', run: () => setView({ name: 'inbox' }) },
    { label: 'Active work', kind: 'Go to', run: () => setView({ name: 'active' }) },
    { label: 'Account', kind: 'Settings', run: () => setView({ name: 'settings', section: 'account' }) },
    { label: 'Your AI models', kind: 'Settings', run: () => setView({ name: 'settings', section: 'models' }) },
    { label: 'How agents work', kind: 'Settings', run: () => setView({ name: 'settings', section: 'agents' }) }
  ], [newTask])

  if (!state) return null

  const needsSignIn = account && account.connection === 'claude-login' && !account.loggedIn
  const open = state.decisions.filter((d) => d.status === 'open')
  const inboxCount = open.length + state.tasks.filter((t) => routineOf(t, state.decisions).ready).length
  const active = state.tasks.filter((t) => routineOf(t, state.decisions).running || routineOf(t, state.decisions).needsYou)
  const running = state.tasks.filter((t) => t.status === 'running' && !open.some((d) => d.taskId === t.id)).length
  const queued = state.tasks.filter((t) => t.status === 'queued').length
  const agentLine = running ? `${running} agent${running > 1 ? 's' : ''} working${queued ? ` · ${queued} waiting` : ''}` : queued ? `${queued} waiting for an agent` : 'No agents working'
  const plan = account?.subscriptionType ? `Claude ${account.subscriptionType[0].toUpperCase()}${account.subscriptionType.slice(1)}` : account?.connection === 'api-key' ? 'API key' : null

  const openTask = (id: string) => { setOverlay(null); setView({ name: 'task', id }) }
  const openProject = (id: string) => { setOverlay(null); setView({ name: 'project', id }) }
  const currentProject = view.name === 'project' ? view.id : view.name === 'task' ? state.tasks.find((t) => t.id === view.id)?.projectId : null
  const closeSetup = () => { localStorage.setItem(SETUP_KEY, '1'); setOverlay(null) }

  const banner = (
    <>
      {status && !status.engine.ok && (
        <div className="banner bad" role="alert"><span>Claude Code isn't available: {status.engine.error}</span></div>
      )}
      {needsSignIn && (
        <div className="banner" role="status">
          <span>Sign in to Claude so agents can work. It takes a minute, in your browser.</span>
          <button className="btn pri" onClick={() => setView({ name: 'settings', section: 'account' })}>Sign in</button>
        </div>
      )}
    </>
  )

  return (
    <div className="shell">
      <nav className="side" aria-label="Main">
        <div className="side-drag" />
        <div className="brand"><span className="brand-mark" aria-hidden="true">C</span><span className="serif" style={{ fontSize: 19 }}>Command Center</span></div>
        <div className="side-group" style={{ gap: 8 }}>
          <button className="btn pri wide" onClick={() => newTask()}><span style={{ display: 'flex', alignItems: 'center', gap: 8 }}><Icon.plus />New task</span><kbd>⌘N</kbd></button>
          <button className="btn wide" style={{ fontWeight: 400, color: 'var(--muted)' }} onClick={() => setOverlay('palette')}><span style={{ display: 'flex', alignItems: 'center', gap: 8 }}><Icon.search />Jump to…</span><kbd>⌘K</kbd></button>
        </div>
        <div className="side-group">
          <button className={`nav ${view.name === 'inbox' ? 'on' : ''}`} aria-current={view.name === 'inbox' ? 'page' : undefined} onClick={() => setView({ name: 'inbox' })}>
            <span className="ico"><Icon.inbox /></span><span className="grow">Inbox</span>
            {inboxCount > 0 && <span className="count amber">{inboxCount}</span>}
          </button>
          <button className={`nav ${view.name === 'active' ? 'on' : ''}`} aria-current={view.name === 'active' ? 'page' : undefined} onClick={() => setView({ name: 'active' })}>
            <span className="ico"><Icon.pulse /></span><span className="grow">Active work</span>
            {active.length > 0 && <span className="count">{active.length}</span>}
          </button>
        </div>
        <div className="side-group">
          <div className="side-head">
            <span className="eyebrow">Projects</span>
            <button className="btn ghost small" aria-label="Add a project" onClick={() => setOverlay('project')}><Icon.plus /></button>
          </div>
          {state.projects.map((p) => {
            const n = state.tasks.filter((t) => t.projectId === p.id && t.status !== 'done').length
            return (
              <button key={p.id} className={`nav ${currentProject === p.id ? 'on' : ''}`} onClick={() => openProject(p.id)}>
                <span className="pdot" style={{ background: p.color, margin: '0 4px' }} />
                <span className="grow">{p.name}</span>
                {n > 0 && <span className="small muted">{n}</span>}
              </button>
            )
          })}
          {state.projects.length === 0 && <button className="nav muted" onClick={() => setOverlay('project')}>Add your first project</button>}
        </div>
        <div className="side-foot">
          <div className="agentline"><span className={`pdot ${running ? 'live' : ''}`} style={{ width: 7, height: 7, background: running ? 'var(--accent)' : 'var(--line)' }} />{agentLine}</div>
          <button className={`nav ${view.name === 'settings' ? 'on' : ''}`} aria-current={view.name === 'settings' ? 'page' : undefined} onClick={() => setView({ name: 'settings', section: 'account' })}>
            <span className="ico"><Icon.sliders /></span><span className="grow">Settings</span>
            {needsSignIn && <span className="pdot" style={{ background: 'var(--amber)' }} aria-label="Sign-in needed" />}
          </button>
          <button className="nav account" onClick={() => setView({ name: 'settings', section: 'account' })}>
            <span className="avatar">{(account?.email ?? '?').slice(0, 2).toUpperCase()}</span>
            <span style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.3, minWidth: 0 }}>
              <span className="grow" style={{ fontWeight: 500 }}>{account?.loggedIn ? account.email ?? 'Signed in' : 'Not signed in'}</span>
              <span className="small muted grow">{plan ? `${plan} · ${account?.agentsAtOnce === 1 ? '1 agent at a time' : `${account?.agentsAtOnce} at once`}` : 'Sign in to start'}</span>
            </span>
          </button>
        </div>
      </nav>

      <main className="content">
        <div className="content-drag" />
        {view.name === 'inbox' && <Inbox state={state} focus={view.focus ?? null} onOpenTask={openTask} onNewTask={() => newTask()} banner={banner} onToast={setToast} />}
        {view.name === 'active' && <ActiveWork state={state} onOpenTask={openTask} />}
        {view.name === 'project' && <ProjectPage state={state} projectId={view.id} onOpenTask={openTask} onNewTask={(id) => newTask(id)} />}
        {view.name === 'task' && (
          <TaskPage state={state} taskId={view.id} onOpenProject={openProject} onAnswer={(focus) => setView({ name: 'inbox', focus })} onToast={setToast} />
        )}
        {view.name === 'settings' && (
          <Settings
            state={state}
            status={status}
            section={view.section}
            onSection={(section) => setView({ name: 'settings', section })}
            onAccountChanged={refreshAccount}
            onReplaySetup={() => setOverlay('setup')}
          />
        )}
      </main>

      {overlay === 'palette' && <Palette state={state} commands={commands} onOpenProject={openProject} onOpenTask={openTask} onClose={() => setOverlay(null)} />}
      {overlay === 'task' && (
        <NewTask
          state={state}
          projectId={taskProject}
          onClose={() => setOverlay(null)}
          onAddProject={() => setOverlay('project')}
          onStarted={(id) => { openTask(id); setToast('Task started. An agent is reading the repo.') }}
        />
      )}
      {overlay === 'project' && <NewProject onClose={() => setOverlay(null)} onCreated={(id) => openProject(id)} />}
      {overlay === 'setup' && (
        <Setup
          state={state}
          account={account}
          onAccountChanged={refreshAccount}
          onClose={closeSetup}
          onStarted={(id) => { localStorage.setItem(SETUP_KEY, '1'); openTask(id); setToast('Task started. An agent is reading the repo.') }}
        />
      )}
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  )
}
