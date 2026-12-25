import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Copy, Download, Link2, Loader2, Play, Trash2, Upload } from 'lucide-react'
import Modal from '../components/ui/Modal'
import SegmentedControl from '../components/ui/SegmentedControl'
import { api, upload, LoggedOut } from './api'
import Library from './Library'
import Editor, { defaultsFor, renderStart, renderWait } from './Editor'

const when = (iso) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })

function Login({ onDone }) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const submit = async (e) => {
    e.preventDefault()
    try { await api('/login', 'POST', { password }); onDone() } catch (err) { setError(err.message) }
  }
  return (
    <form onSubmit={submit} className="card max-w-sm mx-auto mt-24 p-6 space-y-4">
      <h1 className="font-display lowercase text-2xl text-ink">video clipper</h1>
      <input type="password" className="input-field" placeholder="password" value={password}
        onChange={(e) => setPassword(e.target.value)} autoFocus />
      {error && <p className="text-sm text-danger">{error}</p>}
      <button className="btn-primary w-full" disabled={!password}>Log in</button>
    </form>
  )
}

function NewJob({ onStarted, onError }) {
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
      await api('/jobs', 'POST', { video_url, type })
      setUrl(''); setFile(null)
      onStarted()
    } catch (err) { onError(err) } finally { setBusy('') }
  }
  return (
    <form onSubmit={submit} className="card p-4 sm:p-6 space-y-4">
      <p className="eyebrow">New job</p>
      <SegmentedControl value={mode} onChange={setMode} columns={2} options={[
        { value: 'url', label: 'video link', icon: <Link2 size={16} /> },
        { value: 'file', label: 'upload file', icon: <Upload size={16} /> },
      ]} />
      {mode === 'url' ? (
        <input type="url" className="input-field" placeholder="YouTube, Twitch, Kick or direct .mp4 link"
          value={url} onChange={(e) => setUrl(e.target.value)} />
      ) : (
        <input type="file" accept="video/mp4,video/quicktime" className="input-field"
          onChange={(e) => setFile(e.target.files?.[0] || null)} />
      )}
      <label className="block space-y-1 text-sm text-ink2">type of video
        <select className="input-field" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="podcast">Podcast</option>
          <option value="movie">Movie</option>
          <option value="tv">TV show</option>
          <option value="trailer">Trailer (whole video, one clip)</option>
        </select>
      </label>
      <button className="btn-primary w-full" disabled={!!busy || (mode === 'url' ? !url : !file)}>
        {busy ? <><Loader2 size={16} className="animate-spin" /> {busy}</> : type === 'trailer' ? 'Generate clip' : 'Get transcript'}
      </button>
    </form>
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
  return <span className="readout">{step ? `${step.done}/${step.total} · ${step.step}` : 'starting'}</span>
}

// Plays only the picked cut; the file also holds the extra seconds around it.
function Preview({ clip }) {
  const video = useRef(null)
  const [full, setFull] = useState(false)
  return (
    <div className="space-y-3">
      <video ref={video} src={clip.video} controls autoPlay playsInline className="w-full max-h-[60vh] bg-black rounded-input"
        onLoadedMetadata={() => { video.current.currentTime = clip.in }}
        onTimeUpdate={() => {
          const v = video.current
          if (!full && v.currentTime >= clip.out) { v.pause(); v.currentTime = clip.in }
        }} />
      <label className="flex items-center gap-2 text-xs text-muted">
        <input type="checkbox" checked={full} onChange={(e) => setFull(e.target.checked)} />
        play the extra seconds too
      </label>
    </div>
  )
}

function CopyButton({ text, label }) {
  const [done, setDone] = useState(false)
  return (
    <button type="button" className="btn-quiet" onClick={async () => {
      await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1500)
    }}>{done ? <Check size={14} /> : <Copy size={14} />} {label}</button>
  )
}

function ClipCard({ clip, onPlay, onEdit }) {
  return (
    <article className="card overflow-hidden flex flex-col">
      <button type="button" onClick={onPlay} className="relative aspect-[9/16] bg-black" aria-label={`play ${clip.title}`}>
        <img src={clip.thumb} alt="" className="absolute inset-0 w-full h-full object-cover" />
        <Play className="absolute inset-0 m-auto text-ink drop-shadow" size={32} />
        <span className="absolute bottom-2 right-2 badge-float">{Math.round(clip.duration)}s</span>
      </button>
      <div className="p-3 space-y-3 grow flex flex-col">
        <h3 className="text-sm text-ink leading-snug grow">{clip.title}</h3>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-quiet" onClick={onEdit}>edit</button>
          <a className="btn-quiet" href={clip.download}><Download size={14} /> download</a>
          <CopyButton text={clip.title} label="title" />
          {clip.hooks?.[0] && <CopyButton text={clip.hooks[0]} label="hook" />}
          {clip.description && <CopyButton text={clip.description} label="caption" />}
        </div>
      </div>
    </article>
  )
}

// Step 1 gives a transcript file; step 2 takes the times back and cuts them.
function Transcript({ id, onCut, onGone, onError }) {
  const [open, setOpen] = useState(false)
  const [times, setTimes] = useState('')
  const [busy, setBusy] = useState(false)
  const [, day, time, kind] = id.match(/^(\d{8})-(\d{6})-\d+-(\w+)$/) || []
  const made = `${day?.slice(0, 4)}-${day?.slice(4, 6)}-${day?.slice(6)}T${time?.slice(0, 2)}:${time?.slice(2, 4)}:00Z`
  const cut = async () => {
    setBusy(true)
    try { const r = await api(`/transcripts/${id}`, 'POST', { times }); setTimes(''); setOpen(false); onCut(r.count) } catch (err) { onError(err) } finally { setBusy(false) }
  }
  return (
    <div className="card p-3 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-ink2 grow">{kind} · {when(made)}</span>
        <a className="btn-quiet" href={`/api/transcripts/${id}/file`}><Download size={14} /> transcript</a>
        <button className="btn-quiet" onClick={() => setOpen(!open)}>paste times</button>
        <button className="btn-danger" aria-label="delete transcript" onClick={() => window.confirm('Delete this transcript?') && api(`/transcripts/${id}`, 'DELETE').then(onGone, onError)}><Trash2 size={14} /></button>
      </div>
      {open && (
        <>
          <textarea className="input-field w-full h-40 font-mono text-xs" placeholder="0:12:05 - 0:13:20 | title | hook | caption" value={times} onChange={(e) => setTimes(e.target.value)} />
          <button className="btn-primary" disabled={busy || !times.trim()} onClick={cut}>cut these clips</button>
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
    <details className="card p-3 space-y-2">
      <summary className="text-sm text-ink cursor-pointer">export several clips with a Look</summary>
      <div className="flex flex-wrap items-center gap-2 pt-2">
        <select className="input-field !w-44" value={look} onChange={(e) => setLook(e.target.value)}><option value="">keep each clip's own style</option>{looks.map((l) => <option key={l.name}>{l.name}</option>)}</select>
        <button className="btn-primary" disabled={running || !clips.some((c) => picked[c.id])} onClick={run}>export selected</button>
      </div>
      {clips.map((c) => (
        <label key={c.id} className="flex items-center gap-2 text-sm text-ink2">
          <input type="checkbox" checked={!!picked[c.id]} onChange={(e) => setPicked((p) => ({ ...p, [c.id]: e.target.checked }))} />
          <span className="truncate grow">{c.title || c.id}</span>
          <span className="text-xs text-muted">{rows[c.id]?.status}</span>
          {rows[c.id]?.url && <a className="btn-quiet" href={rows[c.id].url}>download</a>}
        </label>
      ))}
      <p className="text-xs text-muted">Keep this page open until every clip says Ready. Clips you have edited keep their trim, hook text and words.</p>
    </details>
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
    if (!job || !loggedIn) return
    api(`/jobs/${job}`).then((d) => setEditing({ jobId: job, clip: d.clips.find((c) => c.id === id) })).catch(report)
  }, [hash, loggedIn, report])

  const [showLib, setShowLib] = useState(false)
  const [demoClip, setDemoClip] = useState(null)
  useEffect(() => { if (hash === '#edit/demo' && !demoClip) import('./demo').then((m) => setDemoClip(m.DEMO_CLIP)) }, [hash, demoClip])

  if (hash === '#edit/demo') return demoClip ? <Editor demo jobId="demo" clip={demoClip} /> : <div className="p-6"><Loader2 className="animate-spin text-muted" /></div>
  if (!loggedIn) return <Login onDone={() => setLoggedIn(true)} />
  if (hash.startsWith('#edit/')) {
    if (editing?.clip) return <Editor key={editing.jobId + editing.clip.id} {...editing} />
    return <div className="p-6 space-y-3"><a className="btn-quiet" href="#">back</a>{error ? <p className="text-danger text-sm">{error}</p> : <Loader2 className="animate-spin text-muted" />}</div>
  }

  const show = async (job) => {
    setOpen({ id: job.id, clips: null })
    try { setOpen(await api(`/jobs/${job.id}`)) } catch (err) { setOpen(null); report(err) }
  }
  const remove = async (job) => {
    if (!window.confirm('Delete these clips from storage?')) return
    try { await api(`/jobs/${job.id}`, 'DELETE'); setOpen(null); refresh() } catch (err) { report(err) }
  }

  return (
    <div className="max-w-5xl mx-auto p-4 sm:p-6 space-y-6">
      <div className="flex items-center gap-3"><h1 className="font-display lowercase text-2xl text-ink grow">video clipper</h1><a className="btn-quiet" href="#edit/demo">preview editor design</a><button className="btn-quiet" onClick={() => setShowLib(!showLib)}>assets</button></div>
      {showLib && <Library />}
      <NewJob onError={report} onStarted={() => { setNotice('Job started. It appears below in a few seconds.'); setTimeout(refresh, 5000) }} />
      {notice && <p className="text-sm text-ok">{notice}</p>}
      {error && <p className="text-sm text-danger">{error}</p>}

      {transcripts.length > 0 && (
        <section className="space-y-2">
          <p className="eyebrow">Transcripts</p>
          {transcripts.map((id) => <Transcript key={id} id={id} onError={report} onGone={loadTranscripts}
            onCut={(n) => { setNotice(`Cutting ${n} clips. The job appears below in a few seconds.`); setTimeout(refresh, 5000) }} />)}
        </section>
      )}

      <section className="space-y-2">
        <p className="eyebrow">Jobs</p>
        {!jobs && !error && <Loader2 className="animate-spin text-muted" />}
        {jobs?.length === 0 && <p className="text-sm text-muted">No jobs yet.</p>}
        {jobs?.map((job) => (
          <div key={job.run} className="card p-3 flex flex-wrap items-center gap-3">
            <span className="text-sm text-ink2">{when(job.created)}</span>
            <span className={job.state === 'done' ? 'badge-ok' : job.state === 'failed' ? 'badge-danger' : 'badge-warn'}>{job.state}</span>
            {job.state === 'running' && <Running run={job.run} />}
            {job.queue && <span className="text-xs text-muted">{job.error || 'YouTube, via your laptop'}</span>}
            {job.queue && <button className="btn-danger" onClick={() => api(`/queue/${job.queue}`, 'DELETE').then(refresh, report)} aria-label="remove from queue"><Trash2 size={14} /></button>}
            <span className="grow" />
            {job.id && job.state === 'done' && <button className="btn-quiet" onClick={() => show(job)}>open clips</button>}
            {job.id && job.state !== 'running' && (
              <button className="btn-danger" onClick={() => remove(job)} aria-label="delete job"><Trash2 size={14} /></button>
            )}
          </div>
        ))}
      </section>

      {open && (
        <section className="space-y-3">
          <p className="eyebrow">Clips</p>
          {!open.clips ? <Loader2 className="animate-spin text-muted" /> : (
            <>
            <BatchExport jobId={open.id} clips={open.clips} />
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
              {open.clips.map((clip) => <ClipCard key={clip.id} clip={clip} onPlay={() => setPlaying(clip)} onEdit={() => { window.location.hash = `edit/${open.id}/${clip.id}` }} />)}
            </div>
            </>
          )}
        </section>
      )}

      <Modal isOpen={!!playing} onClose={() => setPlaying(null)} title={playing?.title} size="md">
        {playing && <Preview clip={playing} />}
      </Modal>
    </div>
  )
}
