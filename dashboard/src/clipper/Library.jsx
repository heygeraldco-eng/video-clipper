import { useEffect, useState } from 'react'
import { Music, Plus, Trash2 } from 'lucide-react'
import { api, upload } from './api'

// Images are saved as PNG (longest side 1080). Sounds are saved as they are.
async function addFile(file) {
  if (file.type.startsWith('audio/')) {
    if (file.size > 50e6) throw new Error('the sound is over 50 MB')
    const { id, url } = await api('/audio', 'POST')
    await upload(url, file, () => {})
    return { kind: 'audio', id }
  }
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error('use PNG, JPG, WebP or a sound file (GIF is not supported yet)')
  const bmp = await createImageBitmap(file)
  const k = Math.min(1, 1080 / Math.max(bmp.width, bmp.height))
  const c = Object.assign(document.createElement('canvas'), { width: Math.round(bmp.width * k), height: Math.round(bmp.height * k) })
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height)
  const { id } = await api('/assets', 'POST', { data: c.toDataURL('image/png') })
  return { kind: 'image', id }
}

const seen = {}
function Thumb({ id }) {
  const [src, setSrc] = useState(seen[id] || '')
  useEffect(() => { if (!seen[id]) api(`/assets/${id}`).then((d) => { seen[id] = d.data; setSrc(d.data) }, () => {}) }, [id])
  return src ? <img src={src} alt="" className="h-20 w-full object-contain" /> : <div className="h-20 animate-pulse rounded-md bg-white/5" />
}

// The whole library on the dashboard, or one kind with onPick inside the editor.
export default function Library({ kind, onPick }) {
  const [items, setItems] = useState(null)
  const [status, setStatus] = useState('')
  const [doomed, setDoomed] = useState('')
  const fail = (err) => setStatus(err.message)
  const load = () => api('/library').then((d) => setItems(d.items), fail)
  useEffect(() => { load() }, [])

  const add = async (ev) => {
    const files = [...ev.target.files]
    ev.target.value = ''
    try {
      for (const file of files) {
        setStatus(`Uploading ${file.name}`)
        const made = await addFile(file)
        await api('/library', 'POST', { ...made, name: file.name.replace(/\.\w+$/, '') })
      }
      setStatus('')
    } catch (err) { setStatus(`Not added: ${err.message}`) }
    load()
  }
  const remove = (a) => {
    if (doomed !== a.id) return setDoomed(a.id)
    api(`/library/${a.kind}/${a.id}`, 'DELETE').then(load, fail)
  }

  return (
    <div className="space-y-3">
      <label className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-white/20 py-4 text-sm text-ink2 hover:border-brass hover:text-ink">
        <Plus size={16} />Upload
        <input type="file" multiple className="hidden" onChange={add}
          accept={kind === 'audio' ? 'audio/*' : kind === 'image' ? 'image/png,image/jpeg,image/webp' : 'image/png,image/jpeg,image/webp,audio/*'} />
      </label>
      {status && <p className="text-xs text-muted">{status}</p>}
      {!items && !status && <div aria-label="loading" className="grid grid-cols-[repeat(auto-fill,minmax(104px,1fr))] gap-2">{[0, 1, 2, 3, 4, 5].map((n) => <div key={n} className="h-36 animate-pulse rounded-lg bg-[#1f2125]" />)}</div>}
      {items && !items.some((a) => !kind || a.kind === kind) && <p className="text-xs text-muted">Nothing here yet. Upload a file to start.</p>}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(104px,1fr))] gap-2">
        {items?.filter((a) => !kind || a.kind === kind).map((a) => (
          <div key={a.id} className="min-w-0 space-y-1.5 rounded-lg border border-[#2a2d32] bg-[#1f2125] p-1.5">
            <button className="block w-full" disabled={!onPick} onClick={() => onPick(a)} aria-label={`use ${a.name}`}>
              {a.kind === 'image' ? <Thumb id={a.id} /> : <div className="flex h-20 items-center justify-center text-muted"><Music size={28} /></div>}
            </button>
            <input className="w-full min-w-0 rounded-md border border-transparent bg-black/30 px-2 py-1 text-xs text-ink outline-none focus:border-brass" defaultValue={a.name} aria-label="name"
              onBlur={(e) => e.target.value !== a.name && api('/library', 'POST', { id: a.id, kind: a.kind, name: e.target.value }).then(load, fail)} />
            <button type="button" onClick={() => remove(a)} onBlur={() => setDoomed('')}
              aria-label={doomed === a.id ? `confirm delete ${a.name}` : `delete ${a.name}`} title={doomed === a.id ? 'Tap again to delete' : 'Delete'}
              className={`flex h-7 w-full items-center justify-center gap-1 whitespace-nowrap rounded-md text-xs ${doomed === a.id ? 'bg-danger font-semibold text-black' : 'text-muted hover:bg-danger/15 hover:text-danger'}`}>
              <Trash2 size={13} />{doomed === a.id && 'Delete?'}
            </button>
          </div>
        ))}
      </div>
    </div>
  )
}
