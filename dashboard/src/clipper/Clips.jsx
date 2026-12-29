import { useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, Plus, Trash2 } from 'lucide-react'
import { api, upload, ownWords, deleteOwn } from './api'

const duration = (file) => new Promise((resolve, reject) => {
  const url = URL.createObjectURL(file), v = document.createElement('video')
  v.preload = 'metadata'
  v.onloadedmetadata = () => { URL.revokeObjectURL(url); if (v.videoWidth && Number.isFinite(v.duration)) resolve(v.duration); else reject(new Error('this browser cannot play that video. Use an MP4 (H.264).')) }
  v.onerror = () => { URL.revokeObjectURL(url); reject(new Error('this browser cannot play that video. Use an MP4 (H.264).')) }
  v.src = url
})

// Videos to put on the track: your own files, or clips from any job.
export default function Clips({ onAdd }) {
  const [jobs, setJobs] = useState(null)
  const [own, setOwn] = useState([])
  const [open, setOpen] = useState('')
  const [clips, setClips] = useState({})
  const [status, setStatus] = useState('')
  const fail = (err) => setStatus(err.message)
  const loadOwn = () => api('/own').then((d) => setOwn(d.items), fail)
  useEffect(() => {
    api('/jobs').then((d) => setJobs(d.jobs.filter((j) => j.id && j.state === 'done')), fail)
    loadOwn()
  }, [])
  const toggle = (id) => {
    setOpen(open === id ? '' : id)
    if (!clips[id]) api(`/jobs/${id}`).then((d) => setClips((c) => ({ ...c, [id]: d.clips })), fail)
  }
  const addFile = async (ev) => {
    const file = ev.target.files?.[0]
    ev.target.value = ''
    if (!file) return
    try {
      if (file.size > 500e6) throw new Error('the video is over 500 MB')
      setStatus('Reading the video')
      const dur = await duration(file)
      const { id, url } = await api('/own', 'POST')
      await upload(url, file, (n) => setStatus(`Uploading ${n}%`))
      const words = await ownWords(id, setStatus).catch(() => [])
      setStatus('')
      onAdd({ own: id, in: 0, out: dur, dur, name: file.name.replace(/\.\w+$/, ''), words })
      loadOwn()
    } catch (err) { setStatus(`Not added: ${err.message}`) }
  }
  const removeOwn = async (id) => {
    try {
      if (await deleteOwn(id)) setOwn((list) => list.filter((x) => x !== id))
    } catch (err) { setStatus(`Not deleted: ${err.message}`) }
  }
  const addOwn = async (id) => {
    setStatus('Adding')
    const v = document.createElement('video')
    v.preload = 'metadata'; v.src = `/api/own/${id}`
    v.onloadedmetadata = async () => { const words = await ownWords(id, setStatus).catch(() => []); setStatus(''); onAdd({ own: id, in: 0, out: v.duration, dur: v.duration, name: 'My video', words }) }
    v.onerror = () => setStatus('That video did not load.')
  }
  const row = 'flex w-full items-center gap-2 rounded-md bg-[#1f2125] px-2 py-2 text-left text-sm text-ink2 hover:bg-white/10'
  return (
    <div className="space-y-2">
      <label className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-white/20 py-3 text-sm text-ink2 hover:border-brass hover:text-ink">
        <Plus size={16} />Upload a video
        <input type="file" accept="video/mp4,video/quicktime,video/webm" className="hidden" onChange={addFile} />
      </label>
      {status && <p className="text-xs text-muted">{status}</p>}
      {own.map((id) => (
        <div key={id} className="flex gap-1">
          <button type="button" className={row} onClick={() => addOwn(id)}><Plus size={14} />Upload of {new Date(Number(id)).toLocaleString()}</button>
          <button type="button" aria-label={`Delete upload of ${new Date(Number(id)).toLocaleString()}`} title="Delete" onClick={() => removeOwn(id)} className="shrink-0 rounded-md bg-[#1f2125] px-2 text-ink2 hover:bg-white/10 hover:text-danger"><Trash2 size={14} /></button>
        </div>
      ))}
      <p className="pt-1 text-xs font-semibold text-ink">From your jobs</p>
      {!jobs && <p className="text-xs text-muted">Loading</p>}
      {jobs?.length === 0 && <p className="text-xs text-muted">No finished jobs yet.</p>}
      {jobs?.map((j) => (
        <div key={j.id} className="space-y-1">
          <button type="button" className={row} onClick={() => toggle(j.id)}>{open === j.id ? <ChevronDown size={14} /> : <ChevronRight size={14} />}{new Date(j.created).toLocaleString()}</button>
          {open === j.id && !clips[j.id] && <p className="text-xs text-muted">Loading</p>}
          {open === j.id && clips[j.id] && (
            <div className="grid grid-cols-3 gap-1">
              {clips[j.id].map((c) => (
                <button key={c.id} type="button" title={c.title} aria-label={`add ${c.title}`} className="overflow-hidden rounded-md bg-black hover:ring-1 hover:ring-brass"
                  onClick={() => onAdd({ job: j.id, clip: c.id, in: c.in, out: c.out, dur: c.master_duration, name: c.title, words: c.words })}>
                  <img src={c.thumb} alt="" className="aspect-[9/16] w-full object-cover" />
                </button>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
