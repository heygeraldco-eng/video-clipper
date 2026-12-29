import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Clapperboard, Copy, Download, FileText, Film, Home, Image as ImageIcon, Link2, Loader2, Pencil, Play, Plus, Scissors, Trash2, Upload, X } from 'lucide-react'
import { api, upload, ownWords, deleteOwn, LoggedOut } from './api'
import Library from './Library'
import Editor, { defaultsFor, renderStart, renderWait } from './Editor'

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
        {[...(rows || []), { area: 'hidden' }].map((r) => (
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

// The clip's shape, remembered in this browser.
function useShape() {
  const [shape, set] = useState(() => { try { return localStorage.getItem('clipShape') || '9:16' } catch { return '9:16' } })
  return [shape, (v) => { set(v); try { localStorage.setItem('clipShape', v) } catch { /* private window */ } }]
}
function ShapePick({ shape, onPick }) {
  return (
    <div className="space-y-1 text-xs text-muted">Clip shape
      <div className="grid grid-cols-2 gap-2">
        {[['9:16', 'Tall, wide shots blurred', 'h-8 w-[18px]'], ['3:4', 'Fills the frame, no blur', 'h-8 w-6']].map(([v, note, box]) => (
          <button key={v} type="button" aria-pressed={shape === v} onClick={() => onPick(v)} className={`flex items-center gap-2 rounded-lg border p-2 text-left ${shape === v ? 'border-brass text-ink' : 'border-[#2a2d32] text-muted'}`}>
            <span className={`shrink-0 rounded-sm border-2 border-current ${box}`} />
            <span><b className="block text-sm">{v}</b>{note}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

function NewJob({ onStarted, onError }) {
  const [shape, setShape] = useShape()
  const [mode, setMode] = useState('url')
  const [url, setUrl] = useState('')
  const [type, setType] = useState('podcast')
  const [file, setFile] = useState(null)
  const [busy, setBusy] = useState('')
  const submit = async (e) => {
    e.preventDefault()
    try {
      let video_url = url.trim()
      if (mode === 'file') {
        if (file.size > 5e9) throw new Error('This file is over 5 GB. Put it on Google Drive and paste the link instead.')
        setBusy('Uploading 0%')
        const target = await api('/uploads', 'POST')
        await upload(target.url, file, (p) => setBusy(`Uploading ${p}%`))
        video_url = target.source
      }
      setBusy('Starting')
      await api('/jobs', 'POST', { video_url, type, shape })
      setUrl(''); setFile(null)
      onStarted()
    } catch (err) { onError(err) } finally { setBusy('') }
  }
  return (
    <form onSubmit={submit} className={CARD}>
      <Head icon={Scissors} title="New job" />
      <div className="space-y-3 p-4">
        <div className="grid grid-cols-2 gap-1 rounded-lg bg-black/30 p-1">
          {[['url', 'Video link', Link2], ['file', 'Upload file', Upload]].map(([v, label, Icon]) => (
            <button key={v} type="button" onClick={() => setMode(v)} className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs ${mode === v ? 'bg-[#24262b] text-ink' : 'text-muted'}`}><Icon size={14} />{label}</button>
          ))}
        </div>
        {mode === 'url' ? (
          <input type="url" className={FIELD} placeholder="YouTube, Twitch, Kick or .mp4 link" value={url} onChange={(e) => setUrl(e.target.value)} />
        ) : (
          <input type="file" accept="video/mp4,video/quicktime" className={FIELD} onChange={(e) => setFile(e.target.files?.[0] || null)} />
        )}
        <label className="block space-y-1 text-xs text-muted">Type of video
          <select className={FIELD} value={type} onChange={(e) => setType(e.target.value)}>
            <option value="podcast">Podcast</option>
            <option value="movie">Movie</option>
            <option value="tv">TV show</option>
            <option value="streamer">Streamer</option>
            <option value="trailer">Trailer (whole video, one clip)</option>
          </select>
        </label>
        <ShapePick shape={shape} onPick={setShape} />
        <button className={`${MAIN} w-full`} disabled={!!busy || (mode === 'url' ? !url : !file)}>
          {busy ? <><Loader2 size={16} className="animate-spin" /> {busy}</> : type === 'trailer' ? 'Generate clip' : 'Get transcript'}
        </button>
      </div>
    </form>
  )
}

// Progress bar. Without a step count (a queued download) it just pulses.
function Loading({ value, label }) {
  return (
    <div className="space-y-1.5">
      <div role="progressbar" aria-label={label} aria-valuenow={value} className="h-1.5 overflow-hidden rounded-full bg-black/40">
        <div className={`h-full rounded-full bg-brass transition-all duration-700 ${value === undefined ? 'w-1/3 animate-pulse' : ''}`} style={value === undefined ? undefined : { width: `${value}%` }} />
      </div>
      <p className="flex justify-between gap-2 text-xs text-muted"><span className="truncate">{label}</span>{value !== undefined && <span>{value}%</span>}</p>
    </div>
  )
}

function Running({ run }) {
  const [step, setStep] = useState(null)
  useEffect(() => {
    const load = () => api(`/runs/${run}`).then(setStep).catch(() => {})
    load()
    const timer = setInterval(load, 10000)
    return () => clearInterval(timer)
  }, [run])
  return <Loading value={step?.total ? Math.round((step.done / step.total) * 100) : undefined} label={step?.step || 'Starting'} />
}

// Plays only the picked cut; the file also holds the extra seconds around it.
function Preview({ clip, onClose, onEdit }) {
  const video = useRef(null)
  const [full, setFull] = useState(false)
  useEffect(() => {
    const key = (e) => e.key === 'Escape' && onClose()
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  }, [onClose])
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={clip.title} onClick={(e) => e.stopPropagation()}
        className={`${CARD} flex max-h-full w-full max-w-3xl flex-col overflow-y-auto md:flex-row`}>
        <div className="flex shrink-0 justify-center bg-black p-2">
          <video ref={video} src={clip.video} controls autoPlay playsInline className={`${clip.shape === '3:4' ? 'aspect-[3/4]' : 'aspect-[9/16]'} max-h-[55vh] max-w-full md:max-h-[80vh]`}
            onLoadedMetadata={() => { video.current.currentTime = clip.in }}
            onTimeUpdate={() => {
              const v = video.current
              if (!full && v.currentTime >= clip.out) { v.pause(); v.currentTime = clip.in }
            }} />
        </div>
        <div className="flex min-w-0 grow flex-col">
          <Head icon={Film} title={`${Math.round(clip.duration)}s clip`}><button type="button" aria-label="close" onClick={onClose} className="rounded-lg p-1.5 text-muted hover:bg-white/10"><X size={16} /></button></Head>
          <div className="grow space-y-4 p-4 text-sm">
            <h3 className="font-semibold text-ink">{clip.title}</h3>
            {clip.hooks?.[0] && <div><p className="text-xs text-muted">Hook</p><p className="text-ink2">{clip.hooks[0]}</p></div>}
            {clip.description && <div><p className="text-xs text-muted">Caption</p><p className="text-ink2">{clip.description}</p></div>}
            <label className="flex items-center gap-2 text-xs text-muted">
              <input type="checkbox" className="accent-brass" checked={full} onChange={(e) => setFull(e.target.checked)} />Play the extra seconds too
            </label>
          </div>
          <div className="flex flex-wrap gap-2 border-t border-[#222428] p-3">
            <button type="button" className={MAIN} onClick={onEdit}><Pencil size={14} />Edit</button>
            <a className={BTN} href={clip.download}><Download size={14} />Download</a>
            <CopyButton text={clip.title} label="Title" />
            {clip.hooks?.[0] && <CopyButton text={clip.hooks[0]} label="Hook" />}
            {clip.description && <CopyButton text={clip.description} label="Caption" />}
          </div>
        </div>
      </div>
    </div>
  )
}

function CopyButton({ text, label }) {
  const [done, setDone] = useState(false)
  return (
    <button type="button" className={BTN} onClick={async () => {
      await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1500)
    }}>{done ? <Check size={14} /> : <Copy size={14} />} {label}</button>
  )
}

function ClipCard({ clip, onPlay, onEdit }) {
  return (
    <article className={`${CARD} flex flex-col overflow-hidden`}>
      <button type="button" onClick={onPlay} className={`group relative bg-black ${clip.shape === '3:4' ? 'aspect-[3/4]' : 'aspect-[9/16]'}`} aria-label={`play ${clip.title}`}>
        <img src={clip.thumb} alt="" loading="lazy" className="absolute inset-0 h-full w-full object-cover" />
        <Play className="absolute inset-0 m-auto text-ink drop-shadow group-hover:text-brass" size={32} />
        <span className="absolute bottom-2 right-2 rounded-md bg-black/70 px-1.5 py-0.5 text-xs text-ink">{Math.round(clip.duration)}s</span>
      </button>
      <div className="flex grow flex-col gap-2 p-2.5">
        <h3 className="line-clamp-2 grow text-xs leading-snug text-ink">{clip.title}</h3>
        <div className="flex gap-1.5">
          <button type="button" className={`${BTN} grow`} onClick={onEdit}><Pencil size={13} />Edit</button>
          <a className={BTN} href={clip.download} aria-label="download" title="Download"><Download size={14} /></a>
        </div>
      </div>
    </article>
  )
}

// Step 1 gives a transcript file; step 2 takes the times back and cuts them.
function Transcript({ id, onCut, onGone, onError }) {
  const [open, setOpen] = useState(false)
  const [times, setTimes] = useState('')
  const [shape, setShape] = useShape()
  const [busy, setBusy] = useState(false)
  const [, day, time, kind] = id.match(/^(\d{8})-(\d{6})-\d+-(\w+)$/) || []
  const made = `${day?.slice(0, 4)}-${day?.slice(4, 6)}-${day?.slice(6)}T${time?.slice(0, 2)}:${time?.slice(2, 4)}:00Z`
  const cut = async () => {
    setBusy(true)
    try { const r = await api(`/transcripts/${id}`, 'POST', { times, shape }); setTimes(''); setOpen(false); onCut(r.count) } catch (err) { onError(err) } finally { setBusy(false) }
  }
  return (
    <div className="space-y-2 rounded-lg bg-[#1f2125]/60 p-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-ink2 grow">{kind} · {when(made)}</span>
        <a className={BTN} href={`/api/transcripts/${id}/file`}><Download size={14} /> transcript</a>
        <button className={BTN} onClick={() => { try { setShape(localStorage.getItem('clipShape') || '9:16') } catch { /* private window */ } setOpen(!open) }}>paste times</button>
        <button className={BIN} aria-label="delete transcript" onClick={() => window.confirm('Delete this transcript?') && drain(`/transcripts/${id}`).then(onGone, onError)}><Trash2 size={14} /></button>
      </div>
      {open && (
        <>
          <textarea className={`${FIELD} h-40 font-mono !text-xs`} placeholder="0:12:05 - 0:13:20 | title | hook | caption" value={times} onChange={(e) => setTimes(e.target.value)} />
          <ShapePick shape={shape} onPick={setShape} />
          <button className={MAIN} disabled={busy || !times.trim()} onClick={cut}>cut these clips</button>
        </>
      )}
    </div>
  )
}

// Applies one saved Look to the chosen clips, then renders them on GitHub in parallel.
function BatchExport({ jobId, clips }) {
  const [looks, setLooks] = useState([])
  const [look, setLook] = useState('')
  const [picked, setPicked] = useState({})
  const [rows, setRows] = useState({})
  const [running, setRunning] = useState(false)
  useEffect(() => { api('/looks').then((d) => setLooks(d.looks), () => {}) }, [])
  const say = (id, patch) => setRows((p) => ({ ...p, [id]: { ...p[id], ...patch } }))
  const run = async () => {
    const chosen = clips.filter((c) => picked[c.id])
    const style = looks.find((l) => l.name === look)?.v || {}
    setRunning(true); setRows({})
    const started = []
    for (const clip of chosen) {   // one at a time: each uploads many pictures
      try {
        const saved = (await api(`/edits/${jobId}/${clip.id}`)).edit
        const base = { ...defaultsFor(clip), ...saved?.s, ...style }
        const id = await renderStart(jobId, clip, base, saved?.words || clip.words || [], (status) => say(clip.id, { status }))
        started.push(renderWait(jobId, clip, id).then((url) => say(clip.id, { status: 'Ready', url }), (err) => say(clip.id, { status: err.message })))
      } catch (err) { say(clip.id, { status: err.message }) }
    }
    await Promise.all(started)
    setRunning(false)
  }
  return (
    <details className={`${CARD} space-y-2 p-3`}>
      <summary className="text-sm text-ink cursor-pointer">export several clips with a Look</summary>
      <div className="flex flex-wrap items-center gap-2 pt-2">
        <select className={`${FIELD} !w-48`} value={look} onChange={(e) => setLook(e.target.value)}><option value="">keep each clip's own style</option>{looks.map((l) => <option key={l.name}>{l.name}</option>)}</select>
        <button className={MAIN} disabled={running || !clips.some((c) => picked[c.id])} onClick={run}>export selected</button>
      </div>
      {clips.map((c) => (
        <label key={c.id} className="flex items-center gap-2 text-sm text-ink2">
          <input type="checkbox" checked={!!picked[c.id]} onChange={(e) => setPicked((p) => ({ ...p, [c.id]: e.target.checked }))} />
          <span className="truncate grow">{c.title || c.id}</span>
          <span className="text-xs text-muted">{rows[c.id]?.status}</span>
          {rows[c.id]?.url && <a className={BTN} href={rows[c.id].url}>download</a>}
        </label>
      ))}
      <p className="text-xs text-muted">Keep this page open until every clip says Ready. Clips you have edited keep their trim, hook text and words.</p>
    </details>
  )
}

// The editor on its own videos. Each one is kept as a project with a made-up job id, so edits save like any clip's.
const ownProject = (own, seconds, words) => ({ jobId: `19700101-000000-${own}`, clip: { id: 'clip_1', own, in: 0, out: seconds, master_duration: seconds, title: 'My video', shape: '9:16', words, hooks: [] } })
const secondsOf = (own) => new Promise((resolve, reject) => {
  const v = document.createElement('video')
  v.preload = 'metadata'
  v.onloadedmetadata = () => resolve(v.duration)
  v.onerror = () => reject(new Error('This video cannot be played. Use an H.264 MP4.'))
  v.src = `/api/own/${own}`
})

function OwnVideos({ onError }) {
  const [items, setItems] = useState(null)
  const [busy, setBusy] = useState('')
  useEffect(() => { api('/own').then((d) => setItems(d.items), onError) }, [onError])
  const remove = async (id) => {
    try {
      if (await deleteOwn(id)) setItems((list) => list.filter((x) => x !== id))
    } catch (err) { onError(err) }
  }
  const add = async (file) => {
    if (!file) return
    try {
      setBusy('Uploading 0%')
      const target = await api('/own', 'POST')
      await upload(target.url, file, (p) => setBusy(`Uploading ${p}%`))
      await ownWords(target.id, setBusy).catch(onError)
      window.location.hash = `editor/${target.id}`
    } catch (err) { onError(err) } finally { setBusy('') }
  }
  return (
    <section className={CARD}>
      <Head icon={Scissors} title="Editor" />
      <div className="space-y-3 p-4">
        <label className={`${MAIN} cursor-pointer`}>
          {busy ? <><Loader2 size={16} className="animate-spin" /> {busy}</> : <><Plus size={16} /> Upload an MP4</>}
          <input type="file" accept="video/mp4" className="hidden" disabled={!!busy} onChange={(e) => add(e.target.files?.[0])} />
        </label>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-2">
          {items?.map((id) => (
            <div key={id} className={`${CARD} overflow-hidden`}>
              <a href={`#editor/${id}`}>
                <video src={`/api/own/${id}#t=1`} preload="metadata" muted playsInline className="aspect-video w-full bg-black object-contain" />
              </a>
              <div className="flex items-center justify-between gap-1 p-2 text-xs text-muted">
                <span>{when(Number(id))}</span>
                <button type="button" aria-label={`Delete upload of ${when(Number(id))}`} title="Delete" onClick={() => remove(id)} className="shrink-0 rounded-md p-1 hover:bg-white/10 hover:text-danger"><Trash2 size={14} /></button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}

export default function App() {
  const [loggedIn, setLoggedIn] = useState(true)
  const [jobs, setJobs] = useState(null)
  const [open, setOpen] = useState(null)
  const [playing, setPlaying] = useState(null)
  const [editing, setEditing] = useState(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const report = useCallback((err) => {
    if (err instanceof LoggedOut) setLoggedIn(false)
    else setError(err.message)
  }, [])
  const refresh = useCallback(() => api('/jobs').then((d) => { setJobs(d.jobs); setError('') }).catch(report), [report])

  useEffect(() => { if (loggedIn) refresh() }, [loggedIn, refresh])
  const busy = !!notice || jobs?.some((j) => ['running', 'waiting', 'downloading'].includes(j.state))
  useEffect(() => {
    if (!busy) return undefined
    const timer = setInterval(refresh, 15000)
    return () => clearInterval(timer)
  }, [busy, refresh])
  useEffect(() => {
    if (!notice) return undefined
    const timer = setTimeout(() => setNotice(''), 30000)
    return () => clearTimeout(timer)
  }, [notice])

  // Listing storage is rationed, so only look again when the number of busy jobs changes.
  const [transcripts, setTranscripts] = useState([])
  const active = jobs?.filter((j) => j.state === 'running').length
  const loadTranscripts = useCallback(() => api('/transcripts').then((d) => setTranscripts(d.items)).catch(report), [report])
  useEffect(() => { if (loggedIn) loadTranscripts() }, [loggedIn, active, loadTranscripts])

  // The editor is its own page at #edit/<job>/<clip>, so back and reload work.
  const [hash, setHash] = useState(window.location.hash)
  useEffect(() => {
    const change = () => setHash(window.location.hash)
    window.addEventListener('hashchange', change)
    return () => window.removeEventListener('hashchange', change)
  }, [])
  useEffect(() => {
    const [, job, id] = hash.match(/^#edit\/([\d-]+)\/(clip_\d+)$/) || []
    setEditing(null)
    const [, own] = hash.match(/^#editor\/(\d+)$/) || []
    if (own && loggedIn) Promise.all([secondsOf(own), ownWords(own, () => {}).catch(() => [])]).then(([s, words]) => setEditing(ownProject(own, s, words)), report)
    if (!job || !loggedIn) return
    api(`/jobs/${job}`).then((d) => setEditing({ jobId: job, clip: d.clips.find((c) => c.id === id) })).catch(report)
  }, [hash, loggedIn, report])

  const closePreview = useCallback(() => setPlaying(null), [])

  if (!loggedIn) return <Login onDone={() => setLoggedIn(true)} />
  if (hash.startsWith('#edit/') || hash.startsWith('#editor/')) {
    if (editing?.clip) return <Editor key={editing.jobId + editing.clip.id} {...editing} />
    return <div className="p-6 space-y-3"><a className={BTN} href="#">back</a>{hash.startsWith('#editor/') && <p className="text-sm text-muted">Getting the video and its transcript ready. A new transcript takes a few minutes.</p>}{error ? <p className="text-danger text-sm">{error}</p> : <Loader2 className="animate-spin text-muted" />}</div>
  }

  const show = async (job) => {
    setOpen({ id: job.id, clips: null })
    try { setOpen(await api(`/jobs/${job.id}`)) } catch (err) { setOpen(null); report(err) }
  }
  const remove = async (job) => {
    if (!window.confirm(job.id ? 'Delete this job, its clips, edits and exports for good?' : 'Delete this failed job?')) return
    try {
      setNotice('Deleting')
      await drain(job.id ? `/jobs/${job.id}` : `/runs/${job.run}`)
      setOpen(null); setNotice(''); refresh()
    } catch (err) { setNotice(''); report(err) }
  }

  const assets = hash === '#assets'
  const NAV = [['#', 'Home', Home, !assets && hash !== '#editor'], ['#editor', 'Editor', Scissors, hash === '#editor'], ['#assets', 'Assets', ImageIcon, assets]]
  const edit = (clip) => { setPlaying(null); window.location.hash = `edit/${open.id}/${clip.id}` }

  return (
    <div className="min-h-screen bg-[#0f1012] font-body text-ink md:pl-16">
      <nav className="fixed inset-x-0 bottom-0 z-30 flex justify-center gap-2 border-t border-[#222428] bg-[#17181b] p-1.5 md:inset-y-0 md:right-auto md:w-16 md:flex-col md:justify-start md:border-r md:border-t-0">
        {NAV.map(([href, label, Icon, on]) => (
          <a key={label} href={href} className={`flex w-14 flex-col items-center gap-1 rounded-lg py-2 text-[11px] ${on ? 'bg-brass/10 text-brass' : 'text-muted hover:text-ink'}`}><Icon size={18} strokeWidth={1.6} />{label}</a>
        ))}
      </nav>
      <header className="border-b border-[#222428] bg-[#17181b] px-4 py-3 text-sm font-semibold">Video Clipper</header>
      <div className="space-y-2 p-2 pb-24 md:pb-2">
        {notice && <p className="rounded-lg bg-[#1f2125] px-3 py-2 text-sm text-ok">{notice}</p>}
        {error && <p className="rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p>}
        {hash === '#editor' ? <OwnVideos onError={report} /> : assets ? (
          <><section className={CARD}><Head icon={ImageIcon} title="Assets" /><div className="p-4"><Library /></div></section><Storage onError={report} /></>
        ) : (
          <div className="grid items-start gap-2 lg:grid-cols-[340px_minmax(0,1fr)]">
            <div className="min-w-0 space-y-2">
              <NewJob onError={report} onStarted={() => { setNotice('Job started. It appears in Jobs in a few seconds.'); setTimeout(refresh, 5000) }} />
              {transcripts.length > 0 && (
                <section className={CARD}>
                  <Head icon={FileText} title="Transcripts" />
                  <div className="max-h-[28rem] space-y-2 overflow-y-auto p-2">
                    {transcripts.map((id) => <Transcript key={id} id={id} onError={report} onGone={loadTranscripts}
                      onCut={(n) => { setNotice(`Cutting ${n} clips. The job appears in Jobs in a few seconds.`); setTimeout(refresh, 5000) }} />)}
                  </div>
                </section>
              )}
            </div>
            <div className="min-w-0 space-y-2">
              {open && (
                <section className={CARD}>
                  <Head icon={Film} title="Clips"><button type="button" aria-label="close clips" onClick={() => setOpen(null)} className="rounded-lg p-1.5 text-muted hover:bg-white/10"><X size={16} /></button></Head>
                  <div className="space-y-2 p-2">
                    {!open.clips ? <Loader2 className="m-4 animate-spin text-muted" /> : (
                      <>
                        <BatchExport jobId={open.id} clips={open.clips} />
                        <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-2">
                          {open.clips.map((clip) => <ClipCard key={clip.id} clip={clip} onPlay={() => setPlaying(clip)} onEdit={() => edit(clip)} />)}
                        </div>
                      </>
                    )}
                  </div>
                </section>
              )}
              <section className={CARD}>
                <Head icon={Clapperboard} title="Jobs" />
                <div className="grid gap-2 p-2 sm:grid-cols-2 2xl:grid-cols-3">
                  {!jobs && !error && <Loader2 className="m-2 animate-spin text-muted" />}
                  {jobs?.length === 0 && <p className="p-2 text-sm text-muted">No jobs yet. Add a video to start one.</p>}
                  {jobs?.map((job) => (
                    <div key={job.run} className={`flex min-w-0 flex-col gap-2 rounded-lg border bg-[#1f2125]/60 p-3 ${open?.id && open.id === job.id ? 'border-brass' : 'border-[#2a2d32]'}`}>
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-sm text-ink2">{when(job.created)}</span>
                        <span className={`rounded-md px-2 py-0.5 text-xs ${job.state === 'done' ? 'bg-ok/15 text-ok' : job.state === 'failed' ? 'bg-danger/15 text-danger' : 'bg-warn/15 text-warn'}`}>{job.state}</span>
                      </div>
                      {job.state === 'running' && <Running run={job.run} />}
                      {['waiting', 'downloading'].includes(job.state) && <Loading label={job.state === 'waiting' ? 'Waiting for your laptop' : 'Downloading on your laptop'} />}
                      {job.queue && <p className="break-words text-xs text-muted">{job.error || 'YouTube, via your laptop'}</p>}
                      <div className="mt-auto flex items-center justify-end gap-1">
                        {job.id && job.state === 'done' && <button className={`${BTN} mr-auto`} onClick={() => show(job)}><Play size={13} />Open clips</button>}
                        {job.queue && <button className={BIN} onClick={() => api(`/queue/${job.queue}`, 'DELETE').then(refresh, report)} aria-label="remove from queue"><Trash2 size={14} /></button>}
                        {!job.queue && (job.state === 'failed' || (job.id && job.state !== 'running')) && <button className={BIN} onClick={() => remove(job)} aria-label="delete job"><Trash2 size={14} /></button>}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            </div>
          </div>
        )}
      </div>
      {playing && <Preview clip={playing} onClose={closePreview} onEdit={() => edit(playing)} />}
    </div>
  )
}
