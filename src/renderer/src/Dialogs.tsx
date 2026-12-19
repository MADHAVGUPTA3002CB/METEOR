import { useEffect, useMemo, useRef, useState } from 'react'
import type { Account, AppState } from '../../preload'
import { Icon } from './Bits'
import { cleanError, routineOf } from './lib'

function Dialog({ label, onClose, children, width = 640 }: { label: string; onClose: () => void; children: React.ReactNode; width?: number }) {
  return (
    <div className="overlay">
      <button className="scrim" aria-label="Close" onClick={onClose} tabIndex={-1} />
      <div className="dialog" role="dialog" aria-modal="true" aria-label={label} style={{ width }}>{children}</div>
    </div>
  )
}

export interface PaletteItem { label: string; kind: string; color?: string; run: () => void }

// ⌘K: jump to any project or task, or run a command.
export function Palette({ state, commands, onOpenProject, onOpenTask, onClose }: {
  state: AppState
  commands: PaletteItem[]
  onOpenProject: (id: string) => void
  onOpenTask: (id: string) => void
  onClose: () => void
}) {
  const [q, setQ] = useState('')
  const [sel, setSel] = useState(0)
  const items = useMemo<PaletteItem[]>(() => {
    const all: PaletteItem[] = [
      ...state.projects.map((p) => ({ label: p.name, kind: 'Project', color: p.color, run: () => onOpenProject(p.id) })),
      ...state.tasks.slice().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map((t) => ({
        label: t.title,
        kind: routineOf(t, state.decisions).status.label,
        color: state.projects.find((p) => p.id === t.projectId)?.color,
        run: () => onOpenTask(t.id)
      })),
      ...commands
    ]
    const s = q.trim().toLowerCase()
    return all.filter((x) => !s || x.label.toLowerCase().includes(s) || x.kind.toLowerCase().includes(s)).slice(0, 10)
  }, [q, state, commands])
  useEffect(() => setSel(0), [q])

  const run = (x: PaletteItem | undefined) => { if (!x) return; onClose(); x.run() }
  return (
    <Dialog label="Jump to" onClose={onClose}>
      <div className="palette-input">
        <span className="muted" style={{ display: 'flex' }}><Icon.search /></span>
        <input
          autoFocus
          aria-label="Search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(items.length - 1, s + 1)) }
            if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(0, s - 1)) }
            if (e.key === 'Enter') run(items[sel])
          }}
          placeholder="Jump to a project or task, or type a command"
        />
        <kbd>esc</kbd>
      </div>
      <div className="palette-list" role="listbox" aria-label="Results">
        {items.map((x, i) => (
          <button key={i} role="option" aria-selected={i === sel} className="nav" style={{ padding: '10px 12px' }} onMouseEnter={() => setSel(i)} onClick={() => run(x)}>
            <span className="pdot" style={{ background: x.color ?? 'var(--line)' }} />
            <span className="grow">{x.label}</span>
            <span className="small muted">{x.kind}</span>
          </button>
        ))}
        {items.length === 0 && <p className="muted" style={{ margin: 0, padding: 18 }}>Nothing matches.</p>}
      </div>
    </Dialog>
  )
}

// ⌘N: describe a task; an agent plans it first.
export function NewTask({ state, projectId, onClose, onStarted, onAddProject }: {
  state: AppState
  projectId: string | null
  onClose: () => void
  onStarted: (taskId: string) => void
  onAddProject: () => void
}) {
  const real = state.projects.filter((p) => !p.isSample)
  const [pid, setPid] = useState(projectId && real.some((p) => p.id === projectId) ? projectId : real[0]?.id ?? '')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const start = async () => {
    if (!text.trim() || !pid || busy) return
    setBusy(true)
    setError(null)
    try {
      const t = await window.cc.createTask({ projectId: pid, text })
      onStarted(t.id)
    } catch (e) {
      setError(cleanError(e))
      setBusy(false)
    }
  }

  return (
    <Dialog label="New task" onClose={onClose} width={620}>
      <div style={{ padding: '24px 28px' }}>
        <h2 className="h2" style={{ fontSize: 28 }}>New task</h2>
        {real.length === 0 ? (
          <>
            <p className="muted">Add a project first: a local repo, or a folder for research work.</p>
            <div className="actions" style={{ justifyContent: 'flex-end' }}>
              <button className="btn ghost" onClick={onClose}>Cancel</button>
              <button className="btn pri" onClick={onAddProject}>Add a project</button>
            </div>
          </>
        ) : (
          <>
            <div role="group" aria-label="Project" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 18 }}>
              {real.map((p) => (
                <button key={p.id} className="option" aria-pressed={pid === p.id} onClick={() => setPid(p.id)} style={{ width: 'auto', padding: '7px 14px', alignItems: 'center', borderRadius: 99 }}>
                  <span className="pdot" style={{ background: p.color }} />{p.name}
                </button>
              ))}
            </div>
            <label htmlFor="new-task" style={{ display: 'block', marginTop: 18, fontWeight: 500 }}>What should get done?</label>
            <textarea
              id="new-task"
              className="field"
              rows={4}
              autoFocus
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) start() }}
              placeholder="Describe the outcome you want, the way you'd brief a colleague."
              style={{ marginTop: 8, fontSize: 15 }}
            />
            <p className="small muted" style={{ margin: '10px 0 0' }}>
              An agent reads the repo and writes a plan first. Small, safe plans go ahead on their own; anything risky comes to your Inbox.
            </p>
            {error && <p className="err" style={{ marginTop: 10 }}>{error}</p>}
            <div className="actions" style={{ justifyContent: 'flex-end', marginTop: 20 }}>
              <button className="btn ghost" onClick={onClose}>Cancel</button>
              <button className="btn pri" onClick={start} disabled={!text.trim() || busy}>{busy ? 'Starting…' : 'Start task'} <kbd>⌘↵</kbd></button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  )
}

export function NewProject({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  return (
    <Dialog label="New project" onClose={onClose} width={560}>
      <div style={{ padding: '24px 28px' }}>
        <h2 className="h2" style={{ fontSize: 28, marginBottom: 16 }}>New project</h2>
        <ProjectForm onCreated={onCreated} onCancel={onClose} />
      </div>
    </Dialog>
  )
}

function ProjectForm({ onCreated, onCancel, compact }: { onCreated: (id: string) => void; onCancel?: () => void; compact?: boolean }) {
  const [name, setName] = useState('')
  const [repoPath, setRepoPath] = useState<string | null>(null)
  const [goal, setGoal] = useState('')
  const [error, setError] = useState<string | null>(null)
  const choose = async () => {
    const f = await window.cc.pickFolder()
    if (f) { setRepoPath(f); if (!name) setName(f.split('/').pop() ?? '') }
  }
  const create = async () => {
    setError(null)
    try {
      const p = await window.cc.createProject({ name, repoPath, goal })
      onCreated(p.id)
    } catch (e) {
      setError(cleanError(e))
    }
  }
  return (
    <div className="form">
      <label>
        Folder: a local repo, or none for research-only work
        <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <button className={`btn ${repoPath ? '' : 'pri'}`} onClick={choose}>Choose a folder…</button>
          <span className="mono muted" style={{ overflowWrap: 'anywhere', fontWeight: 400 }}>{repoPath ? repoPath.replace(/^\/Users\/[^/]+/, '~') : 'No folder yet'}</span>
        </span>
      </label>
      <label>
        Name
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Billing API" />
      </label>
      {!compact && (
        <label>
          Goal (optional, shared with every agent on this project)
          <input value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="e.g. Launch a first paid version by March" />
        </label>
      )}
      {error && <p className="err">{error}</p>}
      <div className="actions" style={{ justifyContent: compact ? 'flex-start' : 'flex-end' }}>
        {onCancel && <button className="btn ghost" onClick={onCancel}>Cancel</button>}
        <button className="btn pri" onClick={create} disabled={!name.trim() && !repoPath}>{compact ? 'Continue' : 'Create project'}</button>
      </div>
    </div>
  )
}

// First run: sign in, add a repo, start a task.
export function Setup({ state, account, onAccountChanged, onClose, onStarted }: {
  state: AppState
  account: Account | null
  onAccountChanged: () => Promise<Account>
  onClose: () => void
  onStarted: (taskId: string) => void
}) {
  const hasProject = state.projects.some((p) => !p.isSample)
  const signedIn = !!account && (account.loggedIn || (account.connection === 'api-key' && account.hasApiKey))
  const [step, setStep] = useState(signedIn ? (hasProject ? 3 : 2) : 1)
  const [waiting, setWaiting] = useState(false)
  const [projectId, setProjectId] = useState<string | null>(state.projects.find((p) => !p.isSample)?.id ?? null)
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const poll = useRef<ReturnType<typeof setInterval> | null>(null)
  useEffect(() => () => { if (poll.current) clearInterval(poll.current) }, [])
  // The account loads after this opens: skip sign-in once we know you're signed in.
  useEffect(() => { if (signedIn && step === 1 && !waiting) setStep(hasProject ? 3 : 2) }, [signedIn])

  const signIn = async () => {
    setError(null)
    try {
      await window.cc.signIn()
      setWaiting(true)
      let tries = 0
      poll.current = setInterval(async () => {
        tries++
        const a = await onAccountChanged()
        if (a.loggedIn) { clearInterval(poll.current!); setWaiting(false); setStep(hasProject ? 3 : 2) }
        if (tries > 60) { clearInterval(poll.current!); setWaiting(false) }
      }, 3000)
    } catch (e) {
      setError(cleanError(e))
    }
  }
  const start = async () => {
    if (!projectId || !text.trim()) return
    setError(null)
    try {
      const t = await window.cc.createTask({ projectId, text })
      onStarted(t.id)
    } catch (e) {
      setError(cleanError(e))
    }
  }

  return (
    <div className="setup" role="dialog" aria-modal="true" aria-label="Set up Command Center">
      <div style={{ width: 580, maxWidth: '100%' }}>
        <div className="segs" aria-hidden="true" style={{ gap: 6 }}>
          {[1, 2, 3].map((k) => <span key={k} className={`seg ${k < step ? 'done' : k === step ? 'cur' : ''}`} />)}
        </div>
        <p className="small muted" style={{ margin: '22px 0 0' }}>Step {step} of 3</p>
        {step === 1 && (
          <>
            <h1 className="h1" style={{ margin: '6px 0 10px' }}>Sign in to Claude</h1>
            <p className="muted" style={{ margin: 0, fontSize: 16 }}>
              Command Center uses your own Claude login, the same one as Claude Code. Agents work on your plan and on this Mac.
            </p>
            {waiting && <p className="small" style={{ color: 'var(--accent)' }}>Finish signing in in the browser window. This page moves on by itself.</p>}
            <div className="actions" style={{ marginTop: 28 }}>
              {signedIn
                ? <button className="btn pri" onClick={() => setStep(hasProject ? 3 : 2)}>You're signed in. Continue</button>
                : <button className="btn pri" onClick={signIn} disabled={waiting}>{waiting ? 'Waiting…' : 'Sign in with Claude'}</button>}
              <button className="btn ghost" onClick={onClose}>I'll do this later</button>
            </div>
          </>
        )}
        {step === 2 && (
          <>
            <h1 className="h1" style={{ margin: '6px 0 10px' }}>Add your first repo</h1>
            <p className="muted" style={{ margin: '0 0 22px', fontSize: 16 }}>
              Pick a folder with a git repo. Agents work on their own branches and never touch your main branch.
            </p>
            <ProjectForm compact onCreated={(id) => { setProjectId(id); setStep(3) }} />
            <div className="actions" style={{ marginTop: 10 }}><button className="btn ghost" onClick={onClose}>I'll do this later</button></div>
          </>
        )}
        {step === 3 && (
          <>
            <h1 className="h1" style={{ margin: '6px 0 10px' }}>Give an agent its first task</h1>
            <p className="muted" style={{ margin: 0, fontSize: 16 }}>
              Start small, the way you'd brief a new colleague. You'll see its plan before it changes anything risky.
            </p>
            <textarea className="field" aria-label="First task" rows={3} autoFocus value={text} onChange={(e) => setText(e.target.value)}
              placeholder="For example: add a test for the cart total with an empty cart" style={{ marginTop: 22, fontSize: 15, background: 'var(--panel)' }} />
            <div className="actions" style={{ marginTop: 18 }}>
              <button className="btn pri" onClick={start} disabled={!text.trim() || !projectId}>Start the task</button>
              <button className="btn ghost" onClick={onClose}>Skip for now</button>
            </div>
          </>
        )}
        {error && <p className="err" style={{ marginTop: 14 }}>{error}</p>}
      </div>
    </div>
  )
}
