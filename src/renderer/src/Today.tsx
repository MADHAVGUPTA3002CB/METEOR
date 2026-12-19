import { useEffect, useMemo, useState } from 'react'
import type { AppState } from '../../preload'
import { ago, cleanError, countWord, isToday, STATUS } from './lib'
import PlanCard from './PlanCard'

export default function Today({ state, onOpenTask }: { state: AppState; onOpenTask: (taskId: string) => void }) {
  const open = state.decisions.filter((d) => d.status === 'open')
  const [focusId, setFocusId] = useState<string | null>(null)
  const [picks, setPicks] = useState<Record<string, number>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [noteOpen, setNoteOpen] = useState(false)

  const cur = open.find((d) => d.id === focusId) ?? open[0] ?? null
  useEffect(() => {
    if (cur && cur.id !== focusId) setFocusId(cur.id)
  }, [cur, focusId])

  const taskOf = (taskId: string) => state.tasks.find((t) => t.id === taskId)
  const projectOf = (taskId: string) => state.projects.find((p) => p.id === taskOf(taskId)?.projectId)

  const step = (dir: number) => {
    if (!cur || open.length < 2) return
    const i = open.indexOf(cur)
    setFocusId(open[(i + dir + open.length) % open.length].id)
  }

  const pick = cur ? picks[cur.id] : undefined
  const confirm = async () => {
    if (!cur || pick === undefined) return
    setBusy(true)
    setError(null)
    const i = open.indexOf(cur)
    const next = open.filter((d) => d.id !== cur.id)[i] ?? open.filter((d) => d.id !== cur.id)[0]
    try {
      await window.cc.decide(cur.id, pick, notes[cur.id])
      setFocusId(next?.id ?? null)
      setNoteOpen(false)
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setBusy(false)
    }
  }

  const decidedToday = state.decisions.filter((d) => d.status === 'decided' && isToday(d.decidedAt))
  const inMotion = state.tasks.filter((t) => t.status === 'running' || t.status === 'queued')
  const recent = useMemo(
    () =>
      state.tasks
        .filter((t) => t.status === 'done' || t.status === 'failed')
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, 4),
    [state.tasks]
  )
  const waitingTasks = state.tasks.filter((t) => t.status === 'waiting').length
  const doneCount = state.tasks.filter((t) => t.status === 'done').length

  const briefing = state.tasks.length
    ? `${doneCount ? `Agents have finished ${doneCount} task${doneCount > 1 ? 's' : ''}. ` : ''}` +
      `${inMotion.length ? `${countWord(inMotion.length)} ${inMotion.length > 1 ? 'are' : 'is'} in motion. ` : 'Nothing is running right now. '}` +
      `${waitingTasks ? `${countWord(waitingTasks)} ${waitingTasks > 1 ? 'tasks are' : 'task is'} paused until you decide.` : 'Nothing is blocked on you.'}`
    : 'No tasks yet. Describe one above and an agent will start on it.'

  return (
    <div className="today">
      <section className="today-main" aria-label="Decisions">
        {cur ? (
          <article className="focus">
            <div className="focus-head">
              <div className="meta">
                <span className="count">Decision {open.indexOf(cur) + 1} of {open.length}</span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <span className="pdot" style={{ background: projectOf(cur.taskId)?.color }} />
                  {projectOf(cur.taskId)?.name}
                </span>
                <span>{ago(cur.createdAt)}</span>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button className="iconbtn" onClick={() => step(-1)} disabled={open.length < 2} aria-label="Previous decision">
                  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M9 2.5L4.5 7 9 11.5" fill="none" stroke="#45433F" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
                </button>
                <button className="iconbtn" onClick={() => step(1)} disabled={open.length < 2} aria-label="Next decision">
                  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M5 2.5L9.5 7 5 11.5" fill="none" stroke="#45433F" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
                </button>
              </div>
            </div>
            {cur.kind === 'plan' ? (
              <PlanCard
                key={cur.id}
                decision={cur}
                task={taskOf(cur.taskId)}
                onDone={() => {
                  const rest = open.filter((d) => d.id !== cur.id)
                  setFocusId(rest[0]?.id ?? null)
                }}
              />
            ) : (
              <>
            <div>
              <h2 className="question">{cur.question}</h2>
              {cur.context && <p className="context">{cur.context}</p>}
            </div>
            <div className="options" role="group" aria-label="Options">
              {cur.options.map((o, i) => (
                <button
                  key={i}
                  className="option"
                  aria-pressed={pick === i}
                  onClick={() => setPicks((p) => ({ ...p, [cur.id]: i }))}
                >
                  <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true" style={{ flex: 'none', marginTop: 2 }}>
                    <circle cx="10" cy="10" r="8.5" fill="none" stroke={pick === i ? '#1E5A4C' : '#B8B4AB'} strokeWidth="1.5" />
                    {pick === i && <circle cx="10" cy="10" r="4.5" fill="#1E5A4C" />}
                  </svg>
                  <span>
                    <span className="l">{o.label}</span>
                    <span className="t">{o.tradeoff}</span>
                    {cur.recommended === i && <span className="r">Claude recommends this</span>}
                  </span>
                </button>
              ))}
            </div>
            {noteOpen ? (
              <label className="small" style={{ display: 'grid', gap: 6 }}>
                Note for the agent (optional)
                <textarea
                  value={notes[cur.id] ?? ''}
                  onChange={(e) => setNotes((n) => ({ ...n, [cur.id]: e.target.value }))}
                  rows={2}
                  style={{ font: 'inherit', padding: 10, borderRadius: 10, border: '1px solid var(--line)', resize: 'vertical' }}
                />
              </label>
            ) : (
              <button className="plain small muted" style={{ alignSelf: 'flex-start', textDecoration: 'underline' }} onClick={() => setNoteOpen(true)}>
                Add a note
              </button>
            )}
            <div className="focus-foot">
              <span className="small muted">
                {cur.unblocks ? <>Unblocks: <span style={{ color: 'var(--ink)', fontWeight: 500 }}>{cur.unblocks}</span> · </> : null}
                <button className="link" style={{ border: 0, padding: 0, background: 'none', textDecoration: 'underline', color: 'var(--muted)' }} onClick={() => onOpenTask(cur.taskId)}>
                  See the task
                </button>
              </span>
              <button className="primary" onClick={confirm} disabled={pick === undefined || busy}>
                {busy ? 'Sending…' : 'Confirm decision'}
              </button>
            </div>
            {error && <p className="err">{error}</p>}
              </>
            )}
          </article>
        ) : (
          <div className="clear">
            <h2 className="serif" style={{ margin: 0, fontSize: 34 }}>You're all clear.</h2>
            <p className="muted" style={{ margin: '8px 0 0' }}>
              {inMotion.length ? 'Agents are working. New decisions will appear here.' : 'Start a task above. Decisions will appear here.'}
            </p>
          </div>
        )}

        {decidedToday.length > 0 && (
          <div>
            <h3 className="eyebrow" style={{ margin: '8px 0 4px' }}>Decided today</h3>
            {decidedToday.map((d) => (
              <div key={d.id} className="list-row" style={{ alignItems: 'center' }}>
                <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" style={{ flex: 'none' }}><path d="M3 8.5l3 3 7-7" fill="none" stroke="#1E5A4C" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
                <span>
                  {d.question} <span className="muted">· {d.options[d.choice ?? 0]?.label}</span>
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      <aside className="today-side" aria-label="Briefing">
        <div>
          <h2 className="serif" style={{ margin: '0 0 8px', fontSize: 28 }}>Briefing</h2>
          <p style={{ margin: 0, color: '#45433F' }}>{briefing}</p>
        </div>
        {inMotion.length > 0 && (
          <div>
            <h3 className="eyebrow">In motion</h3>
            {inMotion.map((t) => (
              <TaskLine key={t.id} state={state} taskId={t.id} onOpen={onOpenTask} />
            ))}
          </div>
        )}
        {recent.length > 0 && (
          <div>
            <h3 className="eyebrow">Recently finished</h3>
            {recent.map((t) => (
              <TaskLine key={t.id} state={state} taskId={t.id} onOpen={onOpenTask} />
            ))}
          </div>
        )}
      </aside>
    </div>
  )
}

function TaskLine({ state, taskId, onOpen }: { state: AppState; taskId: string; onOpen: (id: string) => void }) {
  const t = state.tasks.find((x) => x.id === taskId)!
  const p = state.projects.find((x) => x.id === t.projectId)
  const s = STATUS[t.status]
  return (
    <div className="list-row">
      <span className="pdot" style={{ background: p?.color, marginTop: 7 }} />
      <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
        <button onClick={() => onOpen(t.id)} style={{ all: 'unset', cursor: 'pointer', fontWeight: 500 }}>
          {t.title}
        </button>
        <span className="small muted">
          {p?.name} · <span style={{ color: s.fg }}>{s.label}</span>
          {t.percent != null && t.status === 'running' ? ` · ${t.percent}%` : ''}
        </span>
        {t.note && <span className="small muted" style={{ overflowWrap: 'anywhere' }}>{t.note}</span>}
      </span>
    </div>
  )
}
