import { useEffect, useState } from 'react'
import type { Account, AppState, SystemStatus } from '../../preload'
import AskBar from './AskBar'
import { countWord, greeting } from './lib'
import Projects from './Projects'
import Settings from './Settings'
import Today from './Today'

type View = 'today' | 'projects' | 'settings'

export default function App() {
  const [state, setState] = useState<AppState | null>(null)
  const [status, setStatus] = useState<SystemStatus | null>(null)
  const [view, setView] = useState<View>('today')
  const [openProjectId, setOpenProjectId] = useState<string | null>(null)
  const [openTaskId, setOpenTaskId] = useState<string | null>(null)
  const [showNewProject, setShowNewProject] = useState(false)
  const [account, setAccount] = useState<Account | null>(null)

  useEffect(() => {
    window.cc.getState().then(setState)
    window.cc.status().then(setStatus)
    window.cc.account().then(setAccount)
    return window.cc.onState(setState)
  }, [])

  // Re-render every minute so "12 min ago" stays true.
  const [, tick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 60000)
    return () => clearInterval(t)
  }, [])

  // Re-check sign-in whenever you come back to Today.
  useEffect(() => {
    if (view === 'today') window.cc.account().then(setAccount)
  }, [view])

  if (!state) return null
  const needsSignIn = account && account.connection === 'claude-login' && !account.loggedIn

  const open = state.decisions.filter((d) => d.status === 'open').length
  const working = state.tasks.filter((t) => t.status === 'running').length

  const openTask = (taskId: string) => {
    const t = state.tasks.find((x) => x.id === taskId)
    if (!t) return
    setView('projects')
    setOpenProjectId(t.projectId)
    setOpenTaskId(taskId)
    setTimeout(() => document.getElementById(`task-${taskId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50)
  }

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <span className="wordmark">Command Center</span>
          <nav className="seg" aria-label="Main">
            <button aria-current={view === 'today' ? 'page' : undefined} onClick={() => setView('today')}>
              Today {open > 0 && <span className="badge">{open}</span>}
            </button>
            <button aria-current={view === 'projects' ? 'page' : undefined} onClick={() => setView('projects')}>
              Projects
            </button>
          </nav>
          <span style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <span className="agents">
              <span className="pdot" style={{ background: working ? '#2F8A5E' : '#CFCAC0' }} />
              {working ? `${working} agent${working > 1 ? 's' : ''} working` : 'No agents working'}
            </span>
            <button
              className="iconbtn"
              aria-label="Settings"
              aria-current={view === 'settings' ? 'page' : undefined}
              onClick={() => setView('settings')}
              style={{ WebkitAppRegion: 'no-drag', background: view === 'settings' ? '#EFEDE8' : undefined } as React.CSSProperties}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                <circle cx="8" cy="8" r="2.2" fill="none" stroke="#45433F" strokeWidth="1.4" />
                <path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4" stroke="#45433F" strokeWidth="1.4" strokeLinecap="round" />
              </svg>
            </button>
          </span>
        </div>
      </header>

      <main className="main">
        {status && !status.engine.ok && (
          <p className="err" role="alert">Claude Code isn't available: {status.engine.error}</p>
        )}

        {view === 'today' && (
          <>
            {needsSignIn && (
              <div className="ask" style={{ padding: '14px 18px', justifyContent: 'space-between', borderColor: '#E9C994', background: '#FDF7EC' }} role="status">
                <span>Sign in to Claude so agents can work. It takes a minute, in your browser.</span>
                <button className="primary" onClick={() => setView('settings')}>Sign in</button>
              </div>
            )}
            <div>
              <h1 className="serif" style={{ margin: 0, fontSize: 52, lineHeight: 1.05, letterSpacing: '-0.015em' }}>{greeting()}</h1>
              <p className="muted" style={{ margin: '6px 0 0', fontSize: 17 }}>
                {open
                  ? `${countWord(open)} decision${open > 1 ? 's need' : ' needs'} you. Everything else is moving.`
                  : working
                    ? 'Nothing needs you. Agents are working.'
                    : 'Nothing needs you right now.'}
              </p>
            </div>
            <AskBar projects={state.projects} onNeedProject={() => { setView('projects'); setShowNewProject(true) }} />
            <Today state={state} onOpenTask={openTask} />
          </>
        )}

        {view === 'settings' && <Settings state={state} status={status} />}

        {view === 'projects' && (
          <Projects
            state={state}
            openProjectId={openProjectId}
            setOpenProjectId={setOpenProjectId}
            openTaskId={openTaskId}
            setOpenTaskId={setOpenTaskId}
            showNewProject={showNewProject}
            setShowNewProject={setShowNewProject}
          />
        )}
      </main>
    </>
  )
}
