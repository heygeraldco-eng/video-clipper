import { useCallback, useEffect, useState } from 'react'
import { Copy, FileText, Loader2, Plus, Scissors, Trash2 } from 'lucide-react'
import { api, upload, ownWords, deleteOwn, LoggedOut } from './api'
import Editor from './Editor'

const when = (iso) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })

// Same surfaces as the editor.
const CARD = 'rounded-xl border border-[#222428] bg-[#17181b]'
const FIELD = 'w-full min-w-0 rounded-lg border border-[#2a2d32] bg-[#1f2125] px-3 py-2 text-sm text-ink outline-none focus:border-brass'
const BTN = 'inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#1f2125] px-3 py-1.5 text-xs text-ink2 hover:bg-white/10 disabled:opacity-40'
const MAIN = 'inline-flex items-center justify-center gap-1.5 rounded-lg bg-brass px-4 py-2 text-sm font-semibold text-brassink disabled:opacity-50'
const BIN = 'rounded-lg p-2 text-muted hover:bg-danger/15 hover:text-danger'
const Head = ({ icon: Icon, title, children }) => (
  <div className="flex items-center gap-2 border-b border-[#222428] px-4 py-3">
    <Icon size={16} className="text-muted" /><h2 className="grow text-sm font-semibold text-ink">{title}</h2>{children}
  </div>
)

const drain = async (path) => { while ((await api(path, 'DELETE')).more); }
const AREAS = { sources: ['Uploaded videos', 'Transcripts from uploads can no longer be cut.'], exports: ['Finished exports', 'Download links stop working.'],
  own: ['Videos added in the editor', 'Edits that use them can no longer play or export.'],
  projects: ['Export frames', 'Do not do this while an export is running.'], yt: ['YouTube downloads (Tigris)', 'Do not do this while a job is running.'],
  clips: ['Clips', 'Delete these from their job on Home.'], hidden: ['Hidden leftovers on B2', 'Removes files already deleted or replaced.'] }
function Storage({ onError }) {
  const [rows, setRows] = useState(null)
  const [busy, setBusy] = useState('')
  const load = async () => {
    setBusy('load')
    try { setRows((await api('/storage')).areas) } catch (err) { onError(err) } finally { setBusy('') }
  }
  const empty = async (area) => {
    if (!window.confirm(`${AREAS[area][0]}: delete for good? ${AREAS[area][1]}`)) return
    setBusy(area)
    try { await drain(`/storage/${area}`); await load() } catch (err) { onError(err); setBusy('') }
  }
  return (
    <section className={CARD}>
      <Head icon={Trash2} title="Storage"><button type="button" className={BTN} disabled={!!busy} onClick={load}>{busy === 'load' ? 'Checking' : 'Check storage'}</button></Head>
      <div className="space-y-2 p-3">
        {(rows || []).filter((r) => r.area !== 'clips').map((r) => (
          <div key={r.area} className="flex items-center gap-2 text-sm text-ink2">
            <span className="grow">{AREAS[r.area][0]}</span>
            {r.count !== undefined && <span className="text-xs text-muted">{r.count} files, {(r.bytes / 1e6).toFixed(1)} MB</span>}
            {r.area !== 'clips' && <button type="button" className={BTN} disabled={!!busy} onClick={() => empty(r.area)}>{busy === r.area ? 'Deleting' : 'Empty'}</button>}
          </div>
        ))}
      </div>
    </section>
  )
}

function Login({ onDone }) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const submit = async (e) => {
    e.preventDefault()
    try { await api('/login', 'POST', { password }); onDone() } catch (err) { setError(err.message) }
  }
  return (
    <form onSubmit={submit} className={`${CARD} mx-auto mt-24 max-w-sm space-y-4 p-6`}>
      <h1 className="text-lg font-semibold text-ink">Video Clipper</h1>
      <input type="password" className={FIELD} placeholder="Password" value={password}
        onChange={(e) => setPassword(e.target.value)} autoFocus />
      {error && <p className="text-sm text-danger">{error}</p>}
      <button className={`${MAIN} w-full`} disabled={!password}>Log in</button>
    </form>
  )
}

const hms = (t) => new Date(t * 1000).toISOString().slice(11, 19)
const secs = (t) => t.split(':').reduce((n, x) => n * 60 + Number(x), 0)
const read = (key) => { try { return JSON.parse(localStorage.getItem(key)) } catch { return null } }
const write = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)) } catch { /* private window */ } }
const secondsOf = (own) => new Promise((resolve, reject) => {
  const v = document.createElement('video')
  v.preload = 'metadata'
  v.onloadedmetadata = () => resolve(v.duration)
  v.onerror = () => reject(new Error('This video cannot be played. Use an H.264 MP4.'))
  v.src = `/api/own/${own}`
})
const PROMPT = 'These are timestamped lines from a stream. Pick the best moments for short clips. Reply only with lines like: HH:MM:SS - HH:MM:SS | title'

// One block of transcript per hour, small enough to paste into an AI.
function blocks(words) {
  const lines = []
  for (const w of words) {
    const last = lines[lines.length - 1]
    if (last && w.start - last.start < 8) last.text += ` ${w.word}`
    else lines.push({ start: w.start, text: w.word })
  }
  const hours = []
  for (const l of lines) (hours[Math.floor(l.start / 3600)] ||= []).push(`[${hms(l.start)}] ${l.text}`)
  return hours
}

function Transcribe({ own, onError }) {
  const [words, setWords] = useState(null)
  const [status, setStatus] = useState('')
  useEffect(() => { api(`/own/${own}/words`).then((d) => setWords(d.words || []), onError) }, [own, onError])
  const start = async () => {
    setStatus('Starting')
    try {
      const found = await ownWords(own, setStatus)
      setWords(found)
      setStatus(found.length ? '' : 'Still working. Come back later and open this tab again.')
    } catch (err) { setStatus(''); onError(err) }
  }
  if (!words) return <Loader2 className="animate-spin text-muted" />
  return (
    <div className="space-y-2">
      {!words.length && <button type="button" className={MAIN} disabled={status === 'Starting' || status.startsWith('Transcribing')} onClick={start}><FileText size={16} /> Transcribe this video</button>}
      {status && <p className="text-sm text-muted">{status}</p>}
      {blocks(words).map((lines, h) => lines && (
        <button key={h} type="button" className={BTN} onClick={() => navigator.clipboard.writeText(`${PROMPT}\n\n${lines.join('\n')}`).then(() => setStatus(`Hour ${h + 1} copied`), onError)}><Copy size={13} /> Copy hour {h + 1} for AI</button>
      ))}
    </div>
  )
}

function Moments({ own, onError }) {
  const [list, setList] = useState(() => read(`moments:${own}`) || [])
  const [text, setText] = useState('')
  const keep = (next) => { setList(next); write(`moments:${own}`, next) }
  const add = () => {
    const found = [...text.matchAll(/(\d+:\d\d:\d\d)\s*[-–]\s*(\d+:\d\d:\d\d)[ \t]*(?:\|[ \t]*(.*))?/g)]
      .map((m) => ({ a: secs(m[1]), b: secs(m[2]), title: (m[3] || 'Moment').trim() })).filter((m) => m.b > m.a)
    if (!found.length) return onError(new Error('No moments found. Use lines like 00:12:35 - 00:13:20 | title'))
    keep([...new Map([...list, ...found].map((m) => [m.a, m])).values()].sort((x, y) => x.a - y.a))
    setText('')
  }
  return (
    <div className="space-y-2">
      <a className={MAIN} href={`#editor/${own}/0`}><Scissors size={16} /> Open whole video on the timeline</a>
      <textarea className={FIELD} rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder="Paste moments: 00:12:35 - 00:13:20 | title" />
      <button type="button" className={BTN} onClick={add}><Plus size={13} /> Add moments</button>
      {list.map((m) => (
        <div key={m.a} className="flex items-center gap-2 text-sm text-ink2">
          <a className={BTN} href={`#editor/${own}/${Math.floor(m.a) + 1}`}>Edit</a>
          <span className="grow">{hms(m.a)} to {hms(m.b)}: {m.title}</span>
          <button type="button" className={BIN} aria-label={`Remove ${m.title}`} onClick={() => keep(list.filter((x) => x !== m))}><Trash2 size={14} /></button>
        </div>
      ))}
    </div>
  )
}

export default function App() {
  const [loggedIn, setLoggedIn] = useState(true)
  const [hash, setHash] = useState(window.location.hash)
  const [items, setItems] = useState(null)
  const [own, setOwn] = useState(() => read('video') || '')
  const [busy, setBusy] = useState('')
  const [editing, setEditing] = useState(null)
  const [error, setError] = useState('')
  const report = useCallback((err) => {
    if (err instanceof LoggedOut) setLoggedIn(false)
    else setError(err.message)
  }, [])

  useEffect(() => {
    const change = () => { setError(''); setHash(window.location.hash) }
    window.addEventListener('hashchange', change)
    return () => window.removeEventListener('hashchange', change)
  }, [])
  useEffect(() => { if (loggedIn) api('/own').then((d) => setItems(d.items), report) }, [loggedIn, report])
  const pick = (id) => { setOwn(id); write('video', id) }

  // #editor/<video>/<n>: n is 0 for the whole video, otherwise the moment's start second + 1.
  useEffect(() => {
    setEditing(null)
    const [, id, n] = hash.match(/^#editor\/(\d+)\/(\d+)$/) || []
    if (!id || !loggedIn) return
    Promise.all([secondsOf(id), api(`/own/${id}/words`).then((d) => d.words || [])]).then(([length, words]) => {
      const m = (read(`moments:${id}`) || []).find((x) => Math.floor(x.a) + 1 === Number(n))
      const clip = { id: `clip_${n}`, own: id, in: m ? m.a : 0, out: m ? Math.min(m.b, length) : length, master_duration: length, title: m?.title || 'Whole video', shape: '9:16', words, hooks: [] }
      setEditing({ jobId: `19700101-000000-${id}`, clip })
    }, report)
  }, [hash, loggedIn, report])

  if (!loggedIn) return <Login onDone={() => setLoggedIn(true)} />
  if (hash.startsWith('#editor/')) {
    if (editing) return <Editor key={editing.jobId + editing.clip.id} {...editing} />
    return <div className="p-6 space-y-3"><a className={BTN} href="#">back</a>{error ? <p className="text-danger text-sm">{error}</p> : <Loader2 className="animate-spin text-muted" />}</div>
  }

  const add = async (file) => {
    if (!file) return
    if (file.size > 5e9) return report(new Error('This file is over 5 GB, which is too big for one upload.'))
    try {
      setBusy('Uploading 0%')
      const target = await api('/own', 'POST')
      await upload(target.url, file, (p) => setBusy(`Uploading ${p}%`))
      setItems((list) => [target.id, ...(list || [])])
      pick(target.id)
    } catch (err) { report(err) } finally { setBusy('') }
  }
  const remove = async () => {
    try {
      if (await deleteOwn(own)) { setItems((list) => list.filter((x) => x !== own)); pick('') }
    } catch (err) { report(err) }
  }
  const transcribing = hash === '#transcribe'
  const current = items?.includes(own) ? own : ''

  return (
    <div className="min-h-screen bg-[#0f1012] p-2 font-body text-ink">
      <div className="mx-auto max-w-3xl space-y-2">
        <nav className="flex gap-2">
          <a href="#transcribe" className={transcribing ? MAIN : BTN}>Transcribe</a>
          <a href="#editor" className={transcribing ? BTN : MAIN}>Editor</a>
        </nav>
        {error && <p className="rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p>}
        <div className={`${CARD} space-y-2 p-3`}>
          <label className={`${BTN} cursor-pointer`}>
            {busy || 'Upload an MP4'}
            <input type="file" accept="video/mp4" className="hidden" disabled={!!busy} onChange={(e) => add(e.target.files?.[0])} />
          </label>
          <div className="flex gap-2">
            <select className={FIELD} value={current} onChange={(e) => pick(e.target.value)} aria-label="Video">
              <option value="">Choose a video</option>
              {items?.map((id) => <option key={id} value={id}>{when(Number(id))}</option>)}
            </select>
            {current && <button type="button" className={BIN} aria-label="Delete video" onClick={remove}><Trash2 size={16} /></button>}
          </div>
          {current && <video key={current} src={`/api/own/${current}`} controls preload="metadata" className="aspect-video w-full bg-black" />}
        </div>
        {current && <div className={`${CARD} p-3`}>{transcribing ? <Transcribe key={current} own={current} onError={report} /> : <Moments key={current} own={current} onError={report} />}</div>}
        <Storage onError={report} />
      </div>
    </div>
  )
}
