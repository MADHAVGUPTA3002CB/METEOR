import { useEffect, useState } from 'react'
import type { ExtensionInfo, Project } from '../../preload'
import { cleanError } from './lib'

// Official Claude Code plugins for Command Center's agents. Used in Settings (for every project)
// and on a project page (for that project only).
export default function Extensions({ project }: { project?: Project }) {
  const [list, setList] = useState<ExtensionInfo[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const load = () => window.cc.listExtensions().then(setList)
  useEffect(() => { load() }, [])

  const toggle = async (e: ExtensionInfo, on: boolean) => {
    setBusy(e.id)
    setError(null)
    try {
      if (project) await window.cc.setExtensionProject(project.id, e.id, on)
      else await window.cc.setExtensionAll(e.id, on)
      await load()
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setBusy(null)
    }
  }

  const groups = list ? [...new Set(list.map((e) => e.group))] : []
  return (
    <>
      {!project && (
        <>
          <h2 className="h2">Extensions</h2>
          <p className="muted" style={{ margin: 0 }}>
            Official Claude Code plugins that give agents extra skills. Turn one on here for every project, or on a project's
            page for just that project. They only apply to agents started from Command Center; your own Claude Code is left as it is.
          </p>
        </>
      )}
      {error && <p className="err">{error}</p>}
      {!list && <p className="small muted">Loading…</p>}
      {groups.map((g) => (
        <div key={g} style={{ display: 'grid', gap: 8 }}>
          <div className="kicker">{g}</div>
          <div className="card" style={{ padding: 0 }}>
            {list!.filter((e) => e.group === g).map((e) => {
              const forAll = e.onForAll
              const here = !!project?.extensions.includes(e.id)
              const on = project ? here || forAll : forAll
              return (
                <div key={e.id} className="ext-row">
                  <div style={{ minWidth: 0 }}>
                    <div className="label">{e.name}</div>
                    <div className="detail">{e.description}</div>
                    {(e.outside || (e.missing && e.needs) || (project && forAll)) && (
                      <div className="ext-notes">
                        {project && forAll && <span className="chip">On for every project</span>}
                        {e.outside && <span className="chip" style={{ color: 'var(--amber)' }}>Uses an outside service: {e.outside}</span>}
                        {e.missing && e.needs && <span className="chip">Needs <code>{e.needs.command}</code>: {e.needs.install}</span>}
                      </div>
                    )}
                  </div>
                  <button
                    className={`btn small${on ? '' : ' pri'}`}
                    disabled={busy !== null || (!!project && forAll)}
                    onClick={() => toggle(e, !(project ? here : forAll))}
                  >
                    {busy === e.id ? (on ? 'Turning off…' : 'Installing…') : on ? 'Turn off' : 'Turn on'}
                  </button>
                </div>
              )
            })}
          </div>
        </div>
      ))}
    </>
  )
}
