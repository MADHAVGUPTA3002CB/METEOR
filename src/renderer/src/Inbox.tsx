import { useEffect, useState } from 'react'
import type { AppState } from '../../preload'
import { Icon, Segs } from './Bits'
import { ago, byRecent, cleanError, countWord, greeting, projectOf, routineOf } from './lib'
import PlanCard from './PlanCard'
import ShipPanel from './Ship'

// Everything that needs you, one card at a time, with a briefing of what's moving.
export default function Inbox({ state, focus, onOpenTask, onNewTask, banner, onToast }: {
  state: AppState
  focus: string | null
  onOpenTask: (id: string) => void
  onNewTask: () => void
  banner: React.ReactNode
  onToast: (message: string) => void
}) {
  const open = state.decisions.filter((d) => d.status === 'open')
  const [focusId, setFocusId] = useState<string | null>(focus)
  const [picks, setPicks] = useState<Record<string, number>>({})
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [noteOpen, setNoteOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => { if (focus) setFocusId(focus) }, [focus])
  // Decisions first, then finished work waiting to be shipped.
  const shipTasks = state.tasks.filter((t) => routineOf(t, state.decisions).ready).sort(byRecent)
  const items = [...open.map((d) => ({ key: d.id, d, ship: undefined })), ...shipTasks.map((t) => ({ key: `ship-${t.id}`, d: undefined, ship: t }))]
  const item = items.find((i) => i.key === focusId) ?? items[0] ?? null
  const cur = item?.d ?? null
  const shipTask = item?.ship
  const idx = item ? items.indexOf(item) : -1
  const go = (i: number) => { setFocusId(items[i]?.key ?? null); setNoteOpen(false); setError(null) }
  const afterDecide = () => {
    const rest = items.filter((i) => i.key !== item?.key)
    setFocusId(rest[Math.min(idx, rest.length - 1)]?.key ?? null)
    setNoteOpen(false)
  }

  const task = cur ? state.tasks.find((t) => t.id === cur.taskId) : shipTask
  const project = task ? projectOf(state.projects, task) : undefined
  const pick = cur ? picks[cur.id] : undefined

  const confirm = async () => {
    if (!cur || pick === undefined) return
    setBusy(true)
    setError(null)
    try {
      await window.cc.decide(cur.id, pick, notes[cur.id])
      afterDecide()
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setBusy(false)
    }
  }

  const working = state.tasks.filter((t) => (t.status === 'running' || t.status === 'queued') && !open.some((d) => d.taskId === t.id))
  const ready = state.tasks.filter((t) => t.status === 'done').sort(byRecent).slice(0, 4)
  const attention = state.tasks.filter((t) => t.status === 'failed').sort(byRecent).slice(0, 3)
  const brief = [
    { title: 'Needs a look', items: attention, empty: '' },
    { title: 'Working now', items: working, empty: 'No agents are working.' },
    { title: 'Finished recently', items: ready, empty: 'Nothing finished yet.' }
  ].filter((b) => b.items.length || b.empty)

  const n = items.length
  return (
    <div className="page">
      {banner}
      <header>
        <h1 className="serif" style={{ margin: 0, fontSize: 46, lineHeight: 1.1 }}>{greeting()}</h1>
        <p className="lede" style={{ fontSize: 16, marginTop: 10 }}>
          {n ? `${countWord(n)} ${n > 1 ? 'things need' : 'thing needs'} you. Everything else is moving.`
            : working.length ? 'Nothing needs you. Agents are working.' : 'Nothing needs you right now.'}
        </p>
      </header>

      <div className="split">
        <section className="wide" aria-label="Needs you">
          {item ? (
            <article className="focus">
              <div className="focus-head">
                <span className="kicker">{shipTask ? 'Ready to ship' : cur?.kind === 'plan' ? 'Plan' : 'Decision'} · {idx + 1} of {n}</span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><span className="pdot" style={{ background: project?.color }} />{project?.name}</span>
                <span>{ago(cur ? cur.createdAt : shipTask!.updatedAt)}</span>
                <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
                  <button className="btn icon" onClick={() => go(idx - 1)} disabled={idx <= 0} aria-label="Previous"><Icon.left /></button>
                  <button className="btn icon" onClick={() => go(idx + 1)} disabled={idx >= n - 1} aria-label="Next"><Icon.right /></button>
                </span>
              </div>
              {shipTask ? (
                <>
                  <div>
                    <h2 className="question">Ship “{shipTask.title}”?</h2>
                    {shipTask.handover?.summary && <p className="context">{shipTask.handover.summary}</p>}
                  </div>
                  <ShipPanel
                    key={shipTask.id}
                    task={shipTask}
                    onShipped={(m) => { onToast(m); afterDecide() }}
                    extra={<button className="btn" onClick={() => onOpenTask(shipTask.id)}>See the handover</button>}
                  />
                </>
              ) : !cur ? null : cur.kind === 'plan' ? (
                <PlanCard key={cur.id} decision={cur} task={task} onDone={afterDecide} />
              ) : (
                <>
                  <div>
                    <h2 className="question">{cur.question}</h2>
                    {cur.context && <p className="context">{cur.context}</p>}
                  </div>
                  <div className="options" role="group" aria-label="Choices">
                    {cur.options.map((o, i) => (
                      <button key={i} className="option" aria-pressed={pick === i} onClick={() => setPicks((p) => ({ ...p, [cur.id]: i }))}>
                        <span className="ring" />
                        <span>
                          <span className="l">{o.label}</span>
                          <span className="t">{o.tradeoff}</span>
                          {cur.recommended === i && <span className="r">Claude recommends this</span>}
                        </span>
                      </button>
                    ))}
                  </div>
                  {noteOpen && (
                    <label className="small" style={{ display: 'grid', gap: 6, fontWeight: 500 }}>
                      A note for the agent
                      <textarea className="field" rows={2} autoFocus value={notes[cur.id] ?? ''} onChange={(e) => setNotes((x) => ({ ...x, [cur.id]: e.target.value }))} />
                    </label>
                  )}
                  <div className="actions">
                    <button className="btn pri" onClick={confirm} disabled={pick === undefined || busy}>{busy ? 'Sending…' : 'Decide'}</button>
                    <button className="btn ghost" onClick={() => { setNoteOpen(!noteOpen); setNotes((x) => ({ ...x, [cur.id]: '' })) }}>{noteOpen ? 'Remove the note' : 'Add a note'}</button>
                    <button className="btn ghost" style={{ marginLeft: 'auto' }} onClick={() => onOpenTask(cur.taskId)}>See the task</button>
                  </div>
                  {cur.unblocks && <p className="small muted" style={{ margin: 0 }}>Unblocks: {cur.unblocks}</p>}
                  {error && <p className="err">{error}</p>}
                </>
              )}
            </article>
          ) : (
            <div className="clear">
              <h2 className="serif" style={{ margin: 0, fontSize: 30 }}>You're all caught up.</h2>
              <p className="muted" style={{ margin: '8px 0 22px' }}>Plans and questions come here when agents need you.</p>
              <button className="btn pri" onClick={onNewTask}>Start a new task</button>
            </div>
          )}
        </section>

        <aside className="narrow" aria-label="Briefing">
          <h2 className="serif" style={{ margin: 0, fontSize: 25 }}>Briefing</h2>
          {brief.map((b) => (
            <section key={b.title}>
              <h3 className="eyebrow" style={{ marginBottom: 6 }}>{b.title}</h3>
              {b.items.length === 0 && <p className="small muted" style={{ margin: 0, padding: '0 12px' }}>{b.empty}</p>}
              {b.items.map((t) => {
                const r = routineOf(t, state.decisions)
                const p = projectOf(state.projects, t)
                return (
                  <button key={t.id} className="brief-item" onClick={() => onOpenTask(t.id)}>
                    <span style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                      <span style={{ fontWeight: 500 }}>{t.title}</span>
                      <span className="small muted" style={{ whiteSpace: 'nowrap' }}>{ago(t.updatedAt)}</span>
                    </span>
                    <Segs states={r.steps.map((s) => s.state)} />
                    <span className="small muted" style={{ overflowWrap: 'anywhere' }}>
                      {p?.name} · <span style={{ color: r.status.color }}>{r.status.label}</span>{t.note && t.status !== 'done' ? ` · ${t.note}` : ''}
                    </span>
                  </button>
                )
              })}
            </section>
          ))}
        </aside>
      </div>
    </div>
  )
}
