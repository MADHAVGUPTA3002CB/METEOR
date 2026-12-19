import { useEffect, useState } from 'react'
import type { AppState, SystemStatus } from '../../preload'
import AskBar from './AskBar'
import { countWord, greeting } from './lib'
import Projects from './Projects'
import Today from './Today'

type View = 'today' | 'projects'

export default function App() {
  const [state, setState] = useState<AppState | null>(null)
  const [status, setStatus] = useState<SystemStatus | null>(null)
  const [view, setView] = useState<View>('today')
  const [openProjectId, setOpenProjectId] = useState<string | null>(null)
  const [openTaskId, setOpenTaskId] = useState<string | null>(null)
  const [showNewProject, setShowNewProject] = useState(false)

  useEffect(() => {
    window.cc.getState().then(setState)
    window.cc.status().then(setStatus)
    return window.cc.onState(setState)
  }, [])

  // Re-render every minute so "12 min ago" stays true.
  const [, tick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 60000)
    return () => clearInterval(t)
  }, [])

  if (!state) return null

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
          <span className="agents">
            <span className="pdot" style={{ background: working ? '#2F8A5E' : '#CFCAC0' }} />
            {working ? `${working} agent${working > 1 ? 's' : ''} working` : 'No agents working'}
          </span>
        </div>
      </header>

      <main className="main">
        {status && !status.engine.ok && (
          <p className="err" role="alert">Claude Code isn't available: {status.engine.error}</p>
        )}

        {view === 'today' && (
          <>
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
