import { useEffect, useState } from 'react'
import { offsets, splitPart, uid, tracked, toTrack, endOf, LAYERS } from './sequence'
import { KINDS } from './fx'
import { Copy, Film, Magnet, Plus, Redo2, Scissors, Trash2, Undo2, ArrowUp, ArrowDown, ZoomIn, ZoomOut } from 'lucide-react'

const LABEL = 96
const fmt = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`
const listen = (move, done) => {
  const up = () => { done?.(); removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up) }
  addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up)
}

export default function Timeline(p) {
  const { s, setS, words, setWords, caps, total, zoom, setZoom, video, playhead } = p
  const [sel, setSel] = useState(null)   // "kind:id"
  const [snap, setSnap] = useState(true)
  const [held, setHeld] = useState(null)
  // The ruler runs past the end, so there is always room to drag things later. It holds still during a drag.
  const view = held ?? total + Math.max(4, total * 0.5)
  const now = () => video.current?.currentTime || 0
  const seek = (t) => { if (video.current) video.current.currentTime = Math.min(Math.max(t, 0), total) }
  const [kind, id] = (sel || ':').split(':')
  const line = kind === 'cap' ? caps.find((g) => String(g[0].n) === id) : null
  const list = kind === 'item' ? 'items' : kind === 'audio' ? 'audio' : kind === 'fx' ? 'fx' : null
  const obj = list && s[list].find((o) => o.id === id)

  // Keeps every caption line as it is now, so moving one does not regroup the others.
  const pinned = () => {
    const next = words.map((w) => ({ ...w }))
    caps.forEach((g) => g.forEach((w, i) => { next[w.n].br = i === 0 }))
    return next
  }
  const piece = kind === 'part' ? s.parts.find((o) => o.id === id) : null
  const video2 = kind === 'over' ? s.over.find((o) => o.id === id) : null
  const lineY = (g) => g[0].cap?.y ?? s.y

  const split = () => {
    const t = now(), rel = t
    // With nothing (or a video piece) selected, the cut goes through the video.
    if (video2) { p.splitOver(video2); return }
    if (!sel || piece) { const next = splitPart(s.parts, t); if (next) p.changeParts(next); return }
    const cut = (arr, k, more) => arr.flatMap((o) => {
      if ((sel && !(kind === k && o.id === id)) || t < o.from + 0.1 || t > o.to - 0.1) return [o]
      const lane = o.lane || o.id
      return [{ ...o, lane, to: t, ...more?.a }, { ...o, lane, id: uid(), from: t, ...more?.b(o) }]
    })
    setS((v) => ({ ...v, items: cut(v.items, 'item'), audio: cut(v.audio, 'audio', { a: { fadeOut: 0 }, b: (o) => ({ offset: o.offset + t - o.from, fadeIn: 0 }) }), fx: cut(v.fx || [], 'fx') }))
    const at = []
    caps.forEach((g) => {
      if (sel && g !== line) return
      const w = g.slice(1).find((o) => (o.start + o.end) / 2 >= rel)
      if (w && rel > g[0].start && rel < g[g.length - 1].end) at.push(w.n)
    })
    if (at.length) { const next = pinned(); at.forEach((n) => { next[n].br = true }); setWords(next) }
  }
  const remove = () => {
    if (piece || video2) p.removePart(id)
    else if (obj) setS((v) => ({ ...v, [list]: v[list].filter((o) => o.id !== id) }))
    else if (line) { const next = pinned(); line.forEach((w) => { next[w.n].word = '' }); setWords(next) }
    else if (kind === 'hook') setS((v) => ({ ...v, hook: '' }))
    setSel(null)
  }
  const duplicate = () => {
    if (piece || video2) setSel(`${kind}:${p.duplicateVideo(id)}`)
    else if (obj) {
      const len = obj.to - obj.from, from = Math.min(obj.to, total - len), nid = uid()
      // It keeps its track unless it would sit on top of something there.
      const track = tracked(s[list]).find((o) => o.id === obj.id).track
      const taken = tracked(s[list]).some((o) => o.track === track && o.from < from + len - 0.05 && o.to > from + 0.05)
      setS((v) => ({ ...v, [list]: [...tracked(v[list]), { ...obj, id: nid, lane: nid, track: taken ? undefined : track, from, to: from + len }] }))
      setSel(`${kind}:${nid}`)
    } else if (line) {
      const layer = Math.min((line[0].layer || 0) + 1, LAYERS - 1), y = Math.max(5, lineY(line) - 12)
      const copy = line.map((w, i) => ({ ...words[w.n], layer, br: i === 0, cap: { ...words[w.n].cap, y } }))
      setWords([...pinned(), ...copy])
    }
  }
  const shift = (d) => {
    if (piece || video2) {
      p.moveVideo(id, d)
      if (piece && d > 0 && s.parts.length > 1) setSel(`over:${id}`)
      else if (video2 && video2.track + d < 1) setSel(`part:${id}`)
    } else if (line) {
      const layer = Math.min(Math.max((line[0].layer || 0) + d, 0), LAYERS - 1)
      if (layer === (line[0].layer || 0)) return
      const next = pinned(), y = Math.min(95, Math.max(5, lineY(line) - d * 12))
      line.forEach((w) => { next[w.n].layer = layer; next[w.n].cap = { ...next[w.n].cap, y } })
      setWords(next)
    } else if (obj) {
      const track = tracked(s[list]).find((o) => o.id === id).track
      setS((v) => ({ ...v, [list]: toTrack(v[list], id, track + d) }))
    }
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
    const at = (x) => { const r = box.getBoundingClientRect(); seek(((x - r.left - LABEL) / (r.width - LABEL)) * view) }
    if (ev.clientX - box.parentElement.getBoundingClientRect().left < LABEL) return
    if (ev.target.matches('[data-lane]')) setSel(null)
    at(ev.clientX)
    listen((m) => at(m.clientX))
  }

  const down = (bar, part) => (ev) => {
    ev.stopPropagation(); ev.preventDefault()
    setSel(bar.key); bar.pick()
    const r = ev.target.closest('[data-lane]').getBoundingClientRect(), x = ev.clientX
    if (part === 'move') seek(((x - r.left) / r.width) * view)
    const near = (8 / r.width) * view
    const points = [0, total, now(), ...bars.filter((b) => b.key !== bar.key).flatMap((b) => [b.from, b.to])]
    const drag = bar.drag, y = ev.clientY
    // Row positions are read once, so rows appearing or going during a drag cannot make it jump.
    const content = ev.target.closest('[data-content]')
    const rows = () => [...content.querySelectorAll('[data-row]')].map((el) => ({ ...el.getBoundingClientRect().toJSON(), kind: el.dataset.kind, track: Number(el.dataset.track) }))
    const seen = rows()
    // The row under the pointer. Past the last row of its own kind (above it; below for sounds) means a new track.
    const targetAt = (cy) => {
      const family = bar.kind === 'main' ? 'over' : bar.kind, video = family === 'over'
      const hit = seen.find((o) => cy >= o.top && cy < o.bottom)
      if (hit && (hit.kind === family || (video && hit.kind === 'main'))) return hit
      let own = seen.filter((o) => o.kind === family)
      const empty = !own.length
      if (empty) own = seen.filter((o) => o.kind === 'main')
      if (!own.length) return null
      const past = family === 'audio' ? cy >= Math.max(...own.map((o) => o.bottom)) : cy < Math.min(...own.map((o) => o.top))
      return past ? { kind: family, track: empty ? 0 : Math.max(...own.map((o) => o.track)) + 1 } : null
    }
    listen((m) => {
      if (Math.abs(m.clientX - x) < 3 && Math.abs(m.clientY - y) < 8) return
      let d = ((m.clientX - x) / r.width) * view
      if (snap) {
        const edges = part === 'from' ? [bar.from] : part === 'to' ? [bar.to] : [bar.from, bar.to]
        let best = near
        for (const e of edges) for (const q of points) if (Math.abs(q - e - d) < Math.abs(best)) best = q - e - d
        if (Math.abs(best) < near) d += best
      }
      const target = part === 'move' && Math.abs(m.clientY - y) > 18 ? targetAt(m.clientY) : null
      drag(part, d, bar.from, bar.to, target)
    }, () => setHeld(null))
    setHeld(view)
  }

  // Rows, front layer first: text and images, hook, captions, videos on their own tracks, the main video, sounds.
  const lanes = []
  const add = (name, color, kind, track, bars) => lanes.push({ name, color, kind, track, bars: bars.map((b) => ({ ...b, kind })) })
  const byTrack = (arr) => [...arr.reduce((m, o) => m.set(o.track, [...(m.get(o.track) || []), o]), new Map())].sort((a, b) => a[0] - b[0])
  const fx = byTrack(tracked(s.fx || []))
  const items = byTrack(tracked(s.items)), over = byTrack(s.over), audio = byTrack(tracked(s.audio))
  items.reverse().forEach(([t, g]) => add(g.every((o) => o.type === 'text') ? 'Text' : g.every((o) => o.type === 'image') ? 'Image' : 'Layer', 'bg-violet-600', 'item', t,
    g.map((it) => ({ key: `item:${it.id}`, from: it.from, to: it.to, label: it.text || 'Image', drag: p.dragItem(it), pick: () => p.pick(it.type === 'text' ? 'text' : 'media', it.id) }))))
  ;[...fx].reverse().forEach(([t, g]) => add('Effects', 'bg-fuchsia-700', 'fx', t,
    g.map((f) => ({ key: `fx:${f.id}`, from: f.from, to: f.to, label: KINDS[f.kind]?.name || f.kind, drag: p.dragFx(f), pick: () => p.pick('fx', f.id) }))))
  if (s.hook.trim()) add('Hook', 'bg-amber-600', 'hook', 0, [{ key: 'hook:1', from: s.hookStart, to: Math.min(s.hookStart + s.hookSecs, total), label: s.hook, drag: p.dragHook, pick: () => p.pick('hook') }])
  if (s.subs) {
    const used = caps.map((g) => g[0].layer || 0), high = Math.max(0, ...used)
    for (let l = high; l >= 0; l -= 1) {
      add(l ? `Captions ${l + 1}` : 'Captions', 'bg-emerald-600', 'cap', l, caps.filter((g) => (g[0].layer || 0) === l).map((g) => ({
        key: `cap:${g[0].n}`, from: g[0].start, to: g[g.length - 1].end, label: g.map((w) => w.word).join(' '),
        drag: (part, d, a, b, to) => p.retime(g, part, d, to), pick: () => p.pickCap(g[0].n) })))
    }
  }
  over.reverse().forEach(([t, g]) => add(`Video ${t + 1}`, 'bg-indigo-600', 'over', t,
    g.map((o) => ({ key: `over:${o.id}`, from: o.from, to: endOf(o, total), label: `${o.name} ${(o.out - o.in).toFixed(1)}s`, drag: p.dragOver(o), pick: () => p.pickPart(o.id) }))))
  const at = offsets(s.parts)
  add('Main video', 'bg-sky-700', 'main', 0, s.parts.map((o, i) => ({ key: `part:${o.id}`, from: at[i], to: at[i] + o.out - o.in, label: `${o.name} ${(o.out - o.in).toFixed(1)}s`, drag: p.dragPart(o), pick: () => p.pickPart(o.id) })))
  audio.forEach(([t, g]) => add('Audio', 'bg-teal-700', 'audio', t,
    g.map((a) => ({ key: `audio:${a.id}`, from: a.from, to: a.to, label: a.name, drag: p.dragAudio(a), pick: () => p.pick('audio', a.id) }))))
  const bars = lanes.flatMap((l) => l.bars)

  const btn = (label, Icon, onClick, disabled, on) => (
    <button type="button" aria-label={label} title={label} onClick={onClick} disabled={disabled}
      className={`shrink-0 rounded-lg p-2 hover:bg-white/10 disabled:opacity-30 ${on ? 'text-brass' : 'text-ink2'}`}><Icon size={16} /></button>
  )
  const every = view / zoom > 60 ? 10 : view / zoom > 25 ? 5 : view / zoom > 8 ? 2 : 0.5
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-[#222428] px-2 py-1">
        {btn('Undo', Undo2, () => p.step(-1))}
        {btn('Redo', Redo2, () => p.step(1))}
        {btn('Split at playhead (S)', Scissors, split)}
        {btn('Duplicate (Ctrl+D)', Copy, duplicate, !obj && !line && !piece && !video2)}
        {btn('Move layer up', ArrowUp, () => shift(1), !obj && !line && !piece && !video2)}
        {btn('Move layer down', ArrowDown, () => shift(-1), !obj && !line && !video2)}
        {btn('Delete (Del)', Trash2, remove, !obj && !line && kind !== 'hook' && !video2 && !(piece && s.parts.length > 1))}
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
              {Array.from({ length: Math.floor(view / every) + 1 }, (_, i) => i * every).map((t) => (
                <span key={t} className="absolute inset-y-0 border-l border-[#33363c] pl-1 font-mono text-[10px] text-muted" style={{ left: `${(t / view) * 100}%` }}>{fmt(t)}</span>
              ))}
            </div>
          </div>
          {lanes.map((l) => (
            <div key={`${l.kind}${l.track}`} data-row data-kind={l.kind} data-track={l.track} className="flex h-11 border-b border-[#222428]">
              <span className="sticky left-0 z-20 flex shrink-0 items-center border-r border-[#222428] bg-[#17181b] px-3 text-xs text-muted" style={{ width: LABEL }}>{l.name}</span>
              <div data-lane className="relative grow">
                {l.bars.map((b) => (
                  <div key={b.key} onPointerDown={down(b, 'move')}
                    className={`absolute inset-y-1 cursor-grab touch-none overflow-hidden whitespace-nowrap rounded-md px-4 text-[11px] font-medium leading-9 text-white ${l.color} ${sel === b.key ? 'z-10 ring-2 ring-white' : 'ring-1 ring-black/40'}`}
                    style={{ left: `${(b.from / view) * 100}%`, width: `${(Math.max(b.to - b.from, 0) / view) * 100}%` }}>
                    <span onPointerDown={down(b, 'from')} className="absolute inset-y-0 left-0 w-2.5 cursor-ew-resize bg-white/60" />
                    {b.label}
                    <span onPointerDown={down(b, 'to')} className="absolute inset-y-0 right-0 w-2.5 cursor-ew-resize bg-white/60" />
                  </div>
                ))}
              </div>
            </div>
          ))}
          <div className="pointer-events-none absolute inset-y-0 right-0 z-10" style={{ left: LABEL }}>
            <span ref={playhead} data-view={view} className="absolute inset-y-0 w-0.5 bg-brass">
              <i onPointerDown={scrub} className="pointer-events-auto sticky top-0 z-40 -ml-[7px] block h-5 w-4 cursor-ew-resize touch-none rounded-b-full bg-brass" />
            </span>
          </div>
        </div>
      </div>
    </div>
  )
}
