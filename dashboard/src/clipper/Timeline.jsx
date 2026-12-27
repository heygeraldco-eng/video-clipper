import { useEffect, useState } from 'react'
import { offsets, splitPart, uid } from './sequence'
import { Copy, Film, Magnet, Plus, Redo2, Scissors, Trash2, Undo2, ArrowUp, ArrowDown, ZoomIn, ZoomOut } from 'lucide-react'

const LABEL = 96
const fmt = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`
const listen = (move) => {
  const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up) }
  addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up)
}

export default function Timeline(p) {
  const { s, setS, words, setWords, caps, total, zoom, setZoom, video, playhead } = p
  const [sel, setSel] = useState(null)   // "kind:id"
  const [snap, setSnap] = useState(true)
  const now = () => video.current?.currentTime || 0
  const seek = (t) => { if (video.current) video.current.currentTime = Math.min(Math.max(t, 0), total) }
  const [kind, id] = (sel || ':').split(':')
  const line = kind === 'cap' ? caps.find((g) => String(g[0].n) === id) : null
  const list = kind === 'item' ? 'items' : kind === 'audio' ? 'audio' : null
  const obj = list && s[list].find((o) => o.id === id)

  // Keeps every caption line as it is now, so moving one does not regroup the others.
  const pinned = () => {
    const next = words.map((w) => ({ ...w }))
    caps.forEach((g) => g.forEach((w, i) => { next[w.n].br = i === 0 }))
    return next
  }
  const piece = kind === 'part' ? s.parts.find((o) => o.id === id) : null
  const lineY = (g) => g[0].cap?.y ?? s.y

  const split = () => {
    const t = now(), rel = t
    // With nothing (or a video piece) selected, the cut goes through the video.
    if (!sel || piece) { const next = splitPart(s.parts, t); if (next) p.changeParts(next); return }
    const cut = (arr, k, more) => arr.flatMap((o) => {
      if ((sel && !(kind === k && o.id === id)) || t < o.from + 0.1 || t > o.to - 0.1) return [o]
      const lane = o.lane || o.id
      return [{ ...o, lane, to: t, ...more?.a }, { ...o, lane, id: uid(), from: t, ...more?.b(o) }]
    })
    setS((v) => ({ ...v, items: cut(v.items, 'item'), audio: cut(v.audio, 'audio', { a: { fadeOut: 0 }, b: (o) => ({ offset: o.offset + t - o.from, fadeIn: 0 }) }) }))
    const at = []
    caps.forEach((g) => {
      if (sel && g !== line) return
      const w = g.slice(1).find((o) => (o.start + o.end) / 2 >= rel)
      if (w && rel > g[0].start && rel < g[g.length - 1].end) at.push(w.n)
    })
    if (at.length) { const next = pinned(); at.forEach((n) => { next[n].br = true }); setWords(next) }
  }
  const remove = () => {
    if (piece) p.removePart(id)
    else if (obj) setS((v) => ({ ...v, [list]: v[list].filter((o) => o.id !== id) }))
    else if (line) { const next = pinned(); line.forEach((w) => { next[w.n].word = '' }); setWords(next) }
    else if (kind === 'hook') setS((v) => ({ ...v, hook: '' }))
    setSel(null)
  }
  const duplicate = () => {
    if (piece) setSel(`part:${p.duplicatePart(piece)}`)
    else if (obj) {
      const len = obj.to - obj.from, from = Math.min(obj.to, total - len), nid = uid()
      setS((v) => ({ ...v, [list]: [...v[list], { ...obj, id: nid, lane: nid, from, to: from + len }] }))
      setSel(`${kind}:${nid}`)
    } else if (line) {
      const layer = Math.min((line[0].layer || 0) + 1, 2), y = Math.max(5, lineY(line) - 12)
      const copy = line.map((w, i) => ({ ...words[w.n], layer, br: i === 0, cap: { ...words[w.n].cap, y } }))
      setWords([...pinned(), ...copy])
    }
  }
  const shift = (d) => {
    if (line) {
      const layer = Math.min(Math.max((line[0].layer || 0) + d, 0), 2)
      if (layer === (line[0].layer || 0)) return
      const next = pinned(), y = Math.min(95, Math.max(5, lineY(line) - d * 12))
      line.forEach((w) => { next[w.n].layer = layer; next[w.n].cap = { ...next[w.n].cap, y } })
      setWords(next)
    } else if (obj) setS((v) => {
      const all = [...v[list]], i = all.findIndex((o) => o.id === id), j = i + d
      if (!all[j]) return v
      ;[all[i], all[j]] = [all[j], all[i]]
      return { ...v, [list]: all }
    })
  }
  useEffect(() => {
    const key = (ev) => {
      if (/INPUT|TEXTAREA|SELECT/.test(ev.target.tagName)) return
      const k = ev.key.toLowerCase()
      if (k === 's' && !ev.ctrlKey && !ev.metaKey) split()
      else if (k === 'd' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); duplicate() }
      else if (k === 'delete' || k === 'backspace') remove()
      else if (k === 'arrowleft' || k === 'arrowright') { ev.preventDefault(); seek(now() + (k === 'arrowleft' ? -1 : 1) * (ev.shiftKey ? 1 : 1 / 30)) }
    }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  })

  // Click anywhere to move the playhead; keep holding to scrub.
  const scrub = (ev) => {
    const box = ev.currentTarget.closest('[data-content]')
    const at = (x) => { const r = box.getBoundingClientRect(); seek(((x - r.left - LABEL) / (r.width - LABEL)) * total) }
    if (ev.clientX - box.parentElement.getBoundingClientRect().left < LABEL) return
    if (ev.target.matches('[data-lane]')) setSel(null)
    at(ev.clientX)
    listen((m) => at(m.clientX))
  }

  const down = (bar, part) => (ev) => {
    ev.stopPropagation(); ev.preventDefault()
    setSel(bar.key); bar.pick()
    const r = ev.target.closest('[data-lane]').getBoundingClientRect(), x = ev.clientX
    if (part === 'move') seek(((x - r.left) / r.width) * total)
    const near = (8 / r.width) * total
    const points = [0, total, now(), ...bars.filter((b) => b.key !== bar.key).flatMap((b) => [b.from, b.to])]
    const drag = bar.drag
    listen((m) => {
      if (Math.abs(m.clientX - x) < 3) return
      let d = ((m.clientX - x) / r.width) * total
      if (snap) {
        const edges = part === 'from' ? [bar.from] : part === 'to' ? [bar.to] : [bar.from, bar.to]
        let best = near
        for (const e of edges) for (const q of points) if (Math.abs(q - e - d) < Math.abs(best)) best = q - e - d
        if (Math.abs(best) < near) d += best
      }
      drag(part, d, bar.from, bar.to)
    })
  }

  // Lanes, front layer first. Pieces of a split share a lane.
  const lanes = []
  const add = (name, color, group) => lanes.push({ name, color, bars: group })
  const byLane = (arr) => [...arr.reduce((m, o) => m.set(o.lane || o.id, [...(m.get(o.lane || o.id) || []), o]), new Map()).values()]
  byLane(s.items).reverse().forEach((g) => add(g[0].type === 'text' ? 'Text' : 'Image', g[0].type === 'text' ? 'bg-violet-600' : 'bg-pink-600',
    g.map((it) => ({ key: `item:${it.id}`, from: it.from, to: it.to, label: it.text || 'Image', drag: p.dragItem(it), pick: () => p.pick(it.type === 'text' ? 'text' : 'media', it.id) }))))
  if (s.hook.trim()) add('Hook', 'bg-amber-600', [{ key: 'hook:1', from: s.start + s.hookStart, to: Math.min(s.start + s.hookStart + s.hookSecs, s.end), label: s.hook, drag: p.dragHook, pick: () => p.pick('hook') }])
  if (s.subs) [2, 1, 0].forEach((l) => {
    const own = caps.filter((g) => (g[0].layer || 0) === l)
    if (own.length || l === 0) add(l ? `Captions ${l + 1}` : 'Captions', 'bg-emerald-600', own.map((g) => ({
      key: `cap:${g[0].n}`, from: s.start + g[0].start, to: s.start + g[g.length - 1].end, label: g.map((w) => w.word).join(' '),
      drag: (part, d) => p.retime(g, part, d), pick: () => p.pickCap(g[0].n) })))
  })
  const at = offsets(s.parts)
  add('Video', 'bg-sky-700', s.parts.map((o, i) => ({ key: `part:${o.id}`, from: at[i], to: at[i + 1], label: `${o.name} ${(o.out - o.in).toFixed(1)}s`, drag: p.dragPart(o), pick: () => p.pickPart(o.id) })))
  byLane(s.audio).forEach((g) => add('Audio', 'bg-teal-700',
    g.map((a) => ({ key: `audio:${a.id}`, from: a.from, to: a.to, label: a.name, drag: p.dragAudio(a), pick: () => p.pick('audio', a.id) }))))
  const bars = lanes.flatMap((l) => l.bars)

  const btn = (label, Icon, onClick, disabled, on) => (
    <button type="button" aria-label={label} title={label} onClick={onClick} disabled={disabled}
      className={`shrink-0 rounded-lg p-2 hover:bg-white/10 disabled:opacity-30 ${on ? 'text-brass' : 'text-ink2'}`}><Icon size={16} /></button>
  )
  const every = total / zoom > 60 ? 10 : total / zoom > 25 ? 5 : total / zoom > 8 ? 2 : 0.5
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-[#222428] px-2 py-1">
        {btn('Undo', Undo2, () => p.step(-1))}
        {btn('Redo', Redo2, () => p.step(1))}
        {btn('Split at playhead (S)', Scissors, split)}
        {btn('Duplicate (Ctrl+D)', Copy, duplicate, !obj && !line && !piece)}
        {btn('Move layer up', ArrowUp, () => shift(1), !obj && !line)}
        {btn('Move layer down', ArrowDown, () => shift(-1), !obj && !line)}
        {btn('Delete (Del)', Trash2, remove, !obj && !line && kind !== 'hook' && !(piece && s.parts.length > 1))}
        {btn('Snapping', Magnet, () => setSnap(!snap), false, snap)}
        {btn('Add a clip', Film, p.addClip)}
        {btn('Add text', Plus, p.addText)}
        <span className="grow" />
        {btn('Zoom out', ZoomOut, () => setZoom((z) => Math.max(1, z - 1)))}
        <input type="range" aria-label="Zoom" className="w-24 shrink-0 accent-brass" min={1} max={12} step={0.5} value={zoom} onChange={(ev) => setZoom(Number(ev.target.value))} />
        {btn('Zoom in', ZoomIn, () => setZoom((z) => Math.min(12, z + 1)))}
      </div>
      <div className="min-h-0 grow select-none overflow-auto">
        <div data-content className="relative min-h-full" style={{ width: `${zoom * 100}%` }} onPointerDown={scrub}>
          <div className="sticky top-0 z-30 flex h-7 border-b border-[#222428] bg-[#17181b]">
            <span className="sticky left-0 z-10 shrink-0 bg-[#17181b]" style={{ width: LABEL }} />
            <div className="relative grow cursor-ew-resize touch-none">
              {Array.from({ length: Math.floor(total / every) + 1 }, (_, i) => i * every).map((t) => (
                <span key={t} className="absolute inset-y-0 border-l border-[#33363c] pl-1 font-mono text-[10px] text-muted" style={{ left: `${(t / total) * 100}%` }}>{fmt(t)}</span>
              ))}
            </div>
          </div>
          {lanes.map((l, i) => (
            <div key={`${l.name}${i}`} className="flex h-11 border-b border-[#222428]">
              <span className="sticky left-0 z-20 flex shrink-0 items-center border-r border-[#222428] bg-[#17181b] px-3 text-xs text-muted" style={{ width: LABEL }}>{l.name}</span>
              <div data-lane className="relative grow">
                {l.bars.map((b) => (
                  <div key={b.key} onPointerDown={down(b, 'move')}
                    className={`absolute inset-y-1 cursor-grab touch-none overflow-hidden whitespace-nowrap rounded-md px-4 text-[11px] font-medium leading-9 text-white ${l.color} ${sel === b.key ? 'z-10 ring-2 ring-white' : 'ring-1 ring-black/40'}`}
                    style={{ left: `${(b.from / total) * 100}%`, width: `${(Math.max(b.to - b.from, 0) / total) * 100}%` }}>
                    <span onPointerDown={down(b, 'from')} className="absolute inset-y-0 left-0 w-2.5 cursor-ew-resize bg-white/60" />
                    {b.label}
                    <span onPointerDown={down(b, 'to')} className="absolute inset-y-0 right-0 w-2.5 cursor-ew-resize bg-white/60" />
                  </div>
                ))}
              </div>
            </div>
          ))}
          <div className="pointer-events-none absolute inset-y-0 right-0 z-10" style={{ left: LABEL }}>
            <span ref={playhead} className="absolute inset-y-0 w-0.5 bg-brass">
              <i onPointerDown={scrub} className="pointer-events-auto sticky top-0 z-40 -ml-[7px] block h-5 w-4 cursor-ew-resize touch-none rounded-b-full bg-brass" />
            </span>
          </div>
        </div>
      </div>
    </div>
  )
}
