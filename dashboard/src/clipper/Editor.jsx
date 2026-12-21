import { useEffect, useRef, useState } from 'react'
import { api, upload } from './api'

// One draw function makes both the preview and the exported overlay, so they match.
const W = 1080, H = 1920
const FONTS = ['Montserrat', 'Anton', 'Archivo Black']
const FONT_CSS = 'https://fonts.googleapis.com/css2?family=Anton&family=Archivo+Black&family=Montserrat:wght@800&display=swap'
const font = (s, size) => `${s === 'Montserrat' ? 800 : 400} ${size}px "${s}"`

function lines(ctx, words, max) {
  const out = [[]]
  for (const w of words) {
    const line = out[out.length - 1]
    if (line.length && ctx.measureText([...line, w].map((x) => x.word).join(' ')).width > max) out.push([w])
    else line.push(w)
  }
  return out
}

// Captions come in groups of up to 3 words, split at pauses.
function groups(words) {
  const out = []
  for (const w of words) {
    const g = out[out.length - 1]
    const auto = g && g.length < 3 && w.start - g[g.length - 1].end < 0.6 && !/[.?!]$/.test(g[g.length - 1].word)
    if (g && w.br !== true && (w.br === false || auto)) g.push(w)
    else out.push([w])
  }
  return out
}

// name: [box colour (null = outlined text), text colour]
const HOOKS = { white: ['#fff', '#111'], black: ['#111', '#fff'], yellow: ['#ffe600', '#111'], red: ['#e11d48', '#fff'], outline: [null, '#fff'] }

function draw(ctx, t, s, caps, imgs) {
  ctx.clearRect(0, 0, W, H)
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  ctx.lineJoin = 'round'
  const text = (words, size, y, colour, box, edge = '#000') => {
    ctx.font = font(s.font, size)
    lines(ctx, words, W - 140).forEach((line, i) => {
      const width = ctx.measureText(line.map((w) => w.word).join(' ')).width
      let x = (W - width) / 2
      const cy = y + i * size * 1.35
      if (box) { ctx.fillStyle = box; ctx.beginPath(); ctx.roundRect(x - 30, cy - size * 0.65, width + 60, size * 1.3, 24); ctx.fill() }
      for (const w of line) {
        if (!box) { ctx.strokeStyle = edge; ctx.lineWidth = size / 5; ctx.strokeText(w.word, x, cy) }
        ctx.fillStyle = colour(w); ctx.fillText(w.word, x, cy)
        x += ctx.measureText(w.word + ' ').width
      }
    })
  }
  for (const it of s.items) {
    if (t < it.from - s.start || t >= it.to - s.start) continue
    ctx.save()
    ctx.translate((W * it.x) / 100, (H * it.y) / 100)
    ctx.rotate((it.rot * Math.PI) / 180)
    const img = imgs[it.asset]
    if (it.type === 'image') {
      if (img?.complete && img.width) { const w = (W * it.size) / 100, h = (w * img.height) / img.width; ctx.drawImage(img, -w / 2, -h / 2, w, h) }
    } else {
      ctx.translate(-W / 2, 0)
      text(it.text.split(/\s+/).map((word) => ({ word })), it.size, 0, () => HOOKS[it.style][1], HOOKS[it.style][0])
    }
    ctx.restore()
  }
  if (s.hook.trim() && t >= s.hookStart && t < s.hookStart + s.hookSecs) {
    text(s.hook.trim().split(/\s+/).map((word) => ({ word })), s.hookSize, H * s.hookY / 100, () => HOOKS[s.hookStyle][1], HOOKS[s.hookStyle][0])
  }
  if (!s.subs) return
  const i = caps.findIndex((g, n) => t >= g[0].start && t < Math.min(g[g.length - 1].end + 0.3, caps[n + 1]?.[0].start ?? Infinity))
  if (i >= 0) text(caps[i], s.size, H * s.y / 100, (w) => (t >= w.start && t < w.end ? s.colour : '#fff'))
}

// Drag a bar to move it, or its edge handles to resize. Times are seconds in the master.
function Bar({ from, to, total, label, onDrag }) {
  const down = (part) => (e) => {
    e.stopPropagation(); e.preventDefault()
    const width = e.target.closest('[data-track]').getBoundingClientRect().width, x = e.clientX
    const move = (m) => onDrag(part, ((m.clientX - x) / width) * total, from, to)
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up) }
    addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up)
  }
  const edge = (part, side) => <span onPointerDown={down(part)} className={`absolute inset-y-0 ${side} w-3 cursor-ew-resize bg-white/60`} />
  return (
    <div onPointerDown={down('move')} className="absolute inset-y-0 rounded overflow-hidden bg-indigo-600 text-white text-[11px] px-4 leading-8 whitespace-nowrap cursor-grab touch-none"
      style={{ left: `${(from / total) * 100}%`, width: `${((to - from) / total) * 100}%` }}>
      {edge('from', 'left-0')}{label}{edge('to', 'right-0')}
    </div>
  )
}
const clamp = (v, a, b) => Math.round(Math.min(Math.max(v, a), b) * 10) / 10

export default function Editor({ jobId, clip }) {
  const video = useRef(null)
  const canvas = useRef(null)
  const [s, setS] = useState({ start: clip.in, end: clip.out, hook: clip.hooks?.[0] || '', hookY: 14, hookSize: 62, hookSecs: 4, hookStart: 0, hookStyle: 'white', items: [], audio: [], orig: 1,
    subs: true, y: 70, size: 76, colour: '#ffe600', font: 'Montserrat' })
  const [words, setWords] = useState(clip.words || [])
  const [status, setStatus] = useState('')
  const [link, setLink] = useState('')
  const playhead = useRef(null)
  const loaded = useRef(false)
  const hist = useRef({ list: [], i: -1 })
  const pending = useRef(null)
  const [saved, setSaved] = useState('loading')
  const path = `/edits/${jobId}/${clip.id}`
  const total = clip.master_duration
  const length = s.end - s.start

  const save = (snap) => {
    pending.current = null
    setSaved('saving')
    api(path, 'PUT', JSON.parse(snap)).then(() => setSaved('saved'), (err) => setSaved(`not saved: ${err.message}`))
  }
  const commit = () => {
    const snap = pending.current
    const h = hist.current
    if (!snap || snap === h.list[h.i]) { pending.current = null; return }
    h.list = [...h.list.slice(0, h.i + 1), snap].slice(-100); h.i = h.list.length - 1
    save(snap)
  }
  const step = (d) => {
    commit()
    const h = hist.current
    if (!h.list[h.i + d]) return
    h.i += d
    const snap = JSON.parse(h.list[h.i])
    setS(snap.s); setWords(snap.words); save(h.list[h.i])
  }
  useEffect(() => {
    api(path).then(({ edit }) => {
      const next = { s: { ...s, ...edit?.s }, words: edit?.words || words }
      setS(next.s); setWords(next.words)
      hist.current = { list: [JSON.stringify(next)], i: 0 }
      loaded.current = true; setSaved('saved')
    }, () => setSaved('could not load your saved edit, so nothing will be saved. Reload the page.'))
    return () => commit()
  }, [])
  useEffect(() => {
    if (!loaded.current) return undefined
    const snap = JSON.stringify({ s, words })
    if (snap === hist.current.list[hist.current.i]) { pending.current = null; return undefined }
    pending.current = snap
    const timer = setTimeout(commit, 800)
    return () => clearTimeout(timer)
  }, [s, words])

  const dragTrim = (part, d, a, b) => setS((p) => {
    if (part === 'from') return { ...p, start: clamp(a + d, 0, p.end - 3) }
    if (part === 'to') return { ...p, end: clamp(b + d, p.start + 3, total) }
    const start = clamp(a + d, 0, total - (b - a))
    return { ...p, start, end: clamp(start + b - a, 0, total) }
  })
  const dragHook = (part, d, a, b) => setS((p) => {
    const x = a - p.start, y = b - p.start, len = p.end - p.start
    if (part === 'move') return { ...p, hookStart: clamp(x + d, 0, len - p.hookSecs) }
    if (part === 'to') return { ...p, hookSecs: clamp(y + d - x, 0.5, len - x) }
    const from = clamp(x + d, 0, y - 0.5)
    return { ...p, hookStart: from, hookSecs: clamp(y - from, 0.5, len) }
  })

  const set = (k) => (e) => setS((p) => ({ ...p, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.type === 'range' || e.target.type === 'number' ? Number(e.target.value) : e.target.value }))

  // Words inside the trim, timed from the new start. n is the word's place in the full list.
  const captions = () => groups(words.map((w, n) => ({ ...w, n })).filter((w) => w.end > s.start && w.start < s.end && w.word.trim())
    .map((w) => ({ ...w, word: w.word.trim(), start: Math.max(0, w.start - s.start), end: Math.min(w.end, s.end) - s.start })))

  const imgs = useRef({})
  const [picked, setPicked] = useState(null)
  const item = s.items.find((it) => it.id === picked)
  const editItem = (id, change) => setS((p) => ({ ...p, items: p.items.map((it) => (it.id === id ? { ...it, ...change } : it)) }))
  const addItem = (extra) => {
    const at = video.current.currentTime
    const from = clamp(at >= s.start && at < s.end - 0.5 ? at : s.start, 0, total)
    const it = { id: `${Date.now()}`, x: 50, y: 45, rot: 0, from, to: clamp(from + 3, 0, s.end), ...extra }
    setS((p) => ({ ...p, items: [...p.items, it] })); setPicked(it.id)
  }
  // Images are stored once in the bucket and passed through the Worker, so the canvas can export them.
  const loadImage = (id) => {
    if (imgs.current[id]) return imgs.current[id].ready
    const img = new Image()
    imgs.current[id] = img
    img.ready = api(`/assets/${id}`).then(({ data }) => { img.src = data; return img.decode() })
    img.ready.catch(() => { delete imgs.current[id] })
    return img.ready
  }
  useEffect(() => { s.items.forEach((it) => it.asset && loadImage(it.asset).catch(() => setStatus('An image did not load.'))) }, [s.items])
  const addImage = async (ev) => {
    const file = ev.target.files[0]
    ev.target.value = ''
    if (!file) return
    try {
      setStatus('Adding image')
      const bmp = await createImageBitmap(file)
      const k = Math.min(1, 1080 / Math.max(bmp.width, bmp.height))
      const c = Object.assign(document.createElement('canvas'), { width: Math.round(bmp.width * k), height: Math.round(bmp.height * k) })
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height)
      const { id } = await api('/assets', 'POST', { data: c.toDataURL('image/png') })
      addItem({ type: 'image', asset: id, size: 40 }); setStatus('')
    } catch (err) { setStatus(`Image not added: ${err.message}`) }
  }
  // Press on a text or image to drag it; press anywhere else to play or pause.
  const press = (ev) => {
    const r = canvas.current.getBoundingClientRect(), v = video.current
    const px = ((ev.clientX - r.left) / r.width) * W, py = ((ev.clientY - r.top) / r.height) * H
    const hit = [...s.items].reverse().find((it) => {
      if (v.currentTime < it.from || v.currentTime >= it.to) return false
      const img = imgs.current[it.asset]
      const w = it.type === 'image' ? (W * it.size) / 100 : Math.min(W - 140, it.text.length * it.size * 0.6)
      const h = it.type === 'image' ? (w * (img?.height || 1)) / (img?.width || 1) : it.size * 1.5
      return Math.abs(px - (W * it.x) / 100) < w / 2 && Math.abs(py - (H * it.y) / 100) < h / 2
    })
    if (!hit) { if (v.paused) v.play(); else v.pause(); return }
    setPicked(hit.id); v.pause()
    const x = ev.clientX, y = ev.clientY
    const move = (m) => editItem(hit.id, { x: clamp(hit.x + ((m.clientX - x) / r.width) * 100, 0, 100), y: clamp(hit.y + ((m.clientY - y) / r.height) * 100, 0, 100) })
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up) }
    addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up)
  }
  const dragItem = (it) => (part, d, a, b) => {
    if (part === 'from') editItem(it.id, { from: clamp(a + d, 0, b - 0.3) })
    else if (part === 'to') editItem(it.id, { to: clamp(b + d, a + 0.3, total) })
    else { const from = clamp(a + d, 0, total - (b - a)); editItem(it.id, { from, to: from + b - a }) }
  }

  const players = useRef({})
  const editAudio = (id, change) => setS((p) => ({ ...p, audio: p.audio.map((a) => (a.id === id ? { ...a, ...change } : a)) }))
  useEffect(() => {
    s.audio.forEach((a) => {
      if (players.current[a.asset]) return
      const el = new Audio()
      players.current[a.asset] = el
      api(`/audio/${a.asset}`).then(({ url }) => { el.src = url }, () => setStatus('A sound did not load. Reload the page.'))
    })
  }, [s.audio])
  useEffect(() => () => Object.values(players.current).forEach((el) => el.pause()), [])
  // Keep each sound in step with the video. Two bars using one file share a player.
  const syncAudio = (v) => {
    v.volume = s.orig
    const live = new Set()
    for (const a of s.audio) {
      const el = players.current[a.asset], t = v.currentTime
      if (!el?.src || v.paused || t < a.from || t >= a.to || t < s.start || t >= s.end) continue
      live.add(el)
      const want = a.offset + t - a.from
      if (Math.abs(el.currentTime - want) > 0.3) el.currentTime = want
      const fade = Math.min(1, a.fadeIn ? (t - a.from) / a.fadeIn : 1, a.fadeOut ? (Math.min(a.to, s.end) - t) / a.fadeOut : 1)
      el.volume = Math.max(0, a.vol * fade)
      if (el.paused) el.play().catch(() => {})
    }
    Object.values(players.current).forEach((el) => { if (!live.has(el) && !el.paused) el.pause() })
  }
  const addAudio = async (ev) => {
    const file = ev.target.files[0]
    ev.target.value = ''
    if (!file) return
    try {
      if (file.size > 50e6) throw new Error('the file is over 50 MB')
      setStatus('Adding sound')
      const local = URL.createObjectURL(file)
      const dur = await new Promise((res, rej) => { const el = new Audio(local); el.onloadedmetadata = () => res(el.duration); el.onerror = () => rej(new Error('the browser cannot read it')) })
      URL.revokeObjectURL(local)
      const { id, url } = await api('/audio', 'POST')
      await upload(url, file, () => {})
      const at = video.current.currentTime
      const from = clamp(at >= s.start && at < s.end - 0.5 ? at : s.start, 0, total)
      setS((p) => ({ ...p, audio: [...p.audio, { id: `${Date.now()}`, asset: id, name: file.name, dur, offset: 0, from, to: Math.min(p.end, from + dur), vol: 0.5, fadeIn: 0, fadeOut: 1 }] }))
      setStatus('')
    } catch (err) { setStatus(`Sound not added: ${err.message}`) }
  }
  // Left edge trims the start of the sound, right edge the end.
  const dragAudio = (a) => (part, d) => {
    if (part === 'from') {
      const k = Math.min(Math.max(d, -a.offset, -a.from), a.to - a.from - 0.3)
      editAudio(a.id, { from: a.from + k, offset: a.offset + k })
    } else if (part === 'to') editAudio(a.id, { to: Math.min(Math.max(a.to + d, a.from + 0.3), a.from + a.dur - a.offset, total) })
    else { const from = clamp(a.from + d, 0, total - (a.to - a.from)); editAudio(a.id, { from, to: from + a.to - a.from }) }
  }

  const editWord = (n, change) => setWords((p) => p.map((w, i) => (i === n ? { ...w, ...change } : w)))
  // Move a whole line, or set where it starts or ends. `words` is as it was when the drag began.
  const retime = (g, part, d) => {
    const first = g[0].n, last = g[g.length - 1].n, ids = new Set(g.map((w) => w.n))
    const a = words[first], b = words[last]
    if (part === 'move') d = Math.min(Math.max(d, -a.start), total - b.end)
    setWords(words.map((w, i) => {
      if (part === 'move') return ids.has(i) ? { ...w, start: w.start + d, end: w.end + d } : w
      if (part === 'from' && i === first) return { ...w, start: clamp(a.start + d, 0, a.end - 0.1) }
      if (part === 'to' && i === last) return { ...w, end: clamp(b.end + d, b.start + 0.1, total) }
      return w
    }))
  }
  const [zoom, setZoom] = useState(1)

  useEffect(() => {
    if (!document.getElementById('clip-fonts')) {
      document.head.append(Object.assign(document.createElement('link'), { id: 'clip-fonts', rel: 'stylesheet', href: FONT_CSS }))
    }
  }, [])
  useEffect(() => {
    let frame
    const caps = captions()
    const loop = () => {
      const v = video.current
      if (v && canvas.current) {
        if (!v.paused && v.currentTime >= s.end) { v.pause(); v.currentTime = s.start }
        syncAudio(v)
        playhead.current.style.left = `${(v.currentTime / total) * 100}%`
        draw(canvas.current.getContext('2d'), Math.max(0, v.currentTime - s.start), s, caps, imgs.current)
      }
      frame = requestAnimationFrame(loop)
    }
    loop()
    return () => cancelAnimationFrame(frame)
  })

  const exportClip = async () => {
    setLink('')
    try {
      setStatus('Preparing')
      await document.fonts.load(font(s.font, 70))
      if (!document.fonts.check(font(s.font, 70))) throw new Error('The font did not load. Try again.')
      await Promise.all(s.items.filter((it) => it.asset).map((it) => loadImage(it.asset)))
      const caps = captions()
      const length = s.end - s.start
      const marks = [...new Set([0, length, s.hookStart, s.hookStart + s.hookSecs, ...s.items.flatMap((it) => [it.from - s.start, it.to - s.start]), ...caps.flatMap((g) => [...g.flatMap((w) => [w.start, w.end]), g[g.length - 1].end + 0.3])]
        .filter((t) => t >= 0 && t <= length).map((t) => Math.round(t * 1000) / 1000))].sort((a, b) => a - b)
      const durations = marks.slice(1).map((t, i) => Math.round((t - marks[i]) * 1000) / 1000)
      const job = await api('/exports', 'POST', { job: jobId, clip: clip.id, start: s.start, end: s.end, durations, audio: s.audio, orig: s.orig })
      // Upload 8 at a time. Each lane has its own canvas so frames cannot mix.
      let next = 0, sent = 0
      await Promise.all(Array.from({ length: 8 }, async () => {
        const c = Object.assign(document.createElement('canvas'), { width: W, height: H })
        while (next < durations.length) {
          const i = next++
          draw(c.getContext('2d'), marks[i] + durations[i] / 2, s, caps, imgs.current)
          await upload(job.frames[i], await new Promise((r) => c.toBlob(r, 'image/png')), () => {})
          setStatus(`Uploading overlay ${++sent}/${durations.length}`)
        }
      }))
      await api(`/exports/${job.id}`, 'POST', { job: jobId, clip: clip.id })
      setStatus('Rendering on GitHub. Keep this window open (a few minutes).')
      for (let n = 0; n < 90; n++) {
        await new Promise((r) => setTimeout(r, 10000))
        const state = await api(`/exports/${job.id}?job=${jobId}&clip=${clip.id}`)
        if (state.url) { setLink(state.url); setStatus('Ready'); return }
        if (state.failed) throw new Error('The render failed. Check the Export clip run on GitHub.')
      }
      throw new Error('Still not finished. Check GitHub Actions.')
    } catch (e) { setStatus(e.message) }
  }

  const slider = (label, k, min, max, step = 1) => (
    <label className="block text-xs text-muted">{label}: {Number(s[k]).toFixed(step < 1 ? 1 : 0)}
      <input type="range" className="w-full" min={min} max={max} step={step} value={s[k]} onChange={set(k)} />
    </label>
  )
  const busy = /^(Preparing|Uploading|Rendering)/.test(status)

  const track = (name, children) => (
    <div className="flex items-center gap-2">
      <span className="w-14 shrink-0 text-xs text-muted">{name}</span>
      <div data-track className="relative h-8 grow rounded bg-black/10"
        onPointerDown={(ev) => { const r = ev.currentTarget.getBoundingClientRect(); video.current.currentTime = ((ev.clientX - r.left) / r.width) * total }}>{children}</div>
    </div>
  )

  return (
    <div className="max-w-6xl mx-auto p-4 space-y-4">
      <div className="flex items-center gap-3">
        <a className="btn-quiet" href="#">back</a>
        <span className="grow text-sm text-ink truncate">{clip.title}</span>
        <span className="text-xs text-muted">{saved}</span>
        <button type="button" className="btn-quiet" onClick={() => step(-1)}>undo</button>
        <button type="button" className="btn-quiet" onClick={() => step(1)}>redo</button>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-2 text-center">
          <div className="relative mx-auto aspect-[9/16] h-[55vh] bg-black">
            <video ref={video} src={clip.video} playsInline className="absolute inset-0 w-full h-full"
              onLoadedMetadata={(ev) => { ev.target.currentTime = s.start }} />
            <canvas ref={canvas} width={W} height={H} className="absolute inset-0 w-full h-full touch-none cursor-pointer" onPointerDown={press} />
          </div>
          <button type="button" className="btn-quiet" onClick={() => { const v = video.current; v.currentTime = s.start; v.play() }}>play from start</button>
          <span className="ml-2 text-xs text-muted">{length.toFixed(1)} s</span>
        </div>
        <div className="space-y-3 md:max-h-[62vh] md:overflow-y-auto">
      <div className="flex gap-2">
        <button type="button" className="btn-quiet" onClick={() => addItem({ type: 'text', text: 'your text', style: 'white', size: 70 })}>add text</button>
        <label className="btn-quiet cursor-pointer">add image / sticker<input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={addImage} /></label>
      </div>
      <label className="btn-quiet cursor-pointer inline-block">add music / sound<input type="file" accept="audio/*" className="hidden" onChange={addAudio} /></label>
      {slider('original sound volume', 'orig', 0, 1, 0.1)}
      {s.audio.map((a) => (
        <div key={a.id} className="card p-3 space-y-1">
          <p className="text-xs text-ink truncate">{a.name}</p>
          {[['volume', 'vol', 1], ['fade in (s)', 'fadeIn', 5], ['fade out (s)', 'fadeOut', 5]].map(([label, k, max]) => (
            <label key={k} className="block text-xs text-muted">{label}: {a[k].toFixed(1)}
              <input type="range" className="w-full" min={0} max={max} step={0.1} value={a[k]} onChange={(ev) => editAudio(a.id, { [k]: Number(ev.target.value) })} />
            </label>
          ))}
          <button type="button" className="btn-danger" onClick={() => setS((p) => ({ ...p, audio: p.audio.filter((x) => x.id !== a.id) }))}>remove sound</button>
        </div>
      ))}
      {item && (
        <div className="card p-3 space-y-2">
          {item.type === 'text' && <>
            <input className="input-field" value={item.text} onChange={(ev) => editItem(item.id, { text: ev.target.value })} />
            <select className="input-field" value={item.style} onChange={(ev) => editItem(item.id, { style: ev.target.value })} aria-label="text style">{Object.keys(HOOKS).map((k) => <option key={k}>{k}</option>)}</select>
          </>}
          {[['size', 'size', item.type === 'text' ? 30 : 5, item.type === 'text' ? 200 : 100], ['rotate', 'rot', -180, 180], ['left to right', 'x', 0, 100], ['top to bottom', 'y', 0, 100]].map(([label, k, min, max]) => (
            <label key={k} className="block text-xs text-muted">{label}: {Math.round(item[k])}
              <input type="range" className="w-full" min={min} max={max} value={item[k]} onChange={(ev) => editItem(item.id, { [k]: Number(ev.target.value) })} />
            </label>
          ))}
          <div className="flex gap-2">
            <button type="button" className="btn-quiet" onClick={() => addItem({ ...item, id: `${Date.now()}`, y: Math.min(100, item.y + 8), from: item.from, to: item.to })}>duplicate</button>
            <button type="button" className="btn-quiet" onClick={() => setS((p) => ({ ...p, items: [...p.items.filter((it) => it.id !== item.id), item] }))}>bring to front</button>
            <button type="button" className="btn-danger" onClick={() => setS((p) => ({ ...p, items: p.items.filter((it) => it.id !== item.id) }))}>delete</button>
          </div>
        </div>
      )}
      <textarea className="input-field" rows={2} placeholder="hook (empty = none)" value={s.hook} onChange={set('hook')} />
      <div className="flex gap-3">
        <select className="input-field" value={s.hookStyle} onChange={set('hookStyle')} aria-label="hook style">{Object.keys(HOOKS).map((k) => <option key={k} value={k}>{k} hook</option>)}</select>
        <button type="button" className="btn-quiet" onClick={() => setS((p) => ({ ...p, hook: p.hook.trim() ? '' : clip.hooks?.[0] || 'your hook' }))}>{s.hook.trim() ? 'remove hook' : 'add hook'}</button>
      </div>
      {slider('hook height %', 'hookY', 8, 85)}
      {slider('hook text size', 'hookSize', 40, 100)}
      <label className="flex gap-2 text-xs text-muted"><input type="checkbox" checked={s.subs} onChange={set('subs')} />subtitles</label>
      {slider('subtitle height %', 'y', 15, 85)}
      {slider('subtitle size', 'size', 50, 120)}
      <div className="flex gap-3">
        <select className="input-field" value={s.font} onChange={set('font')}>{FONTS.map((f) => <option key={f}>{f}</option>)}</select>
        <input type="color" value={s.colour} onChange={set('colour')} aria-label="highlight colour" />
      </div>
      <details>
        <summary className="text-xs text-muted">edit subtitle lines</summary>
        <p className="text-xs text-muted pt-1">✂ starts a new line at that word. ⤒ joins a line to the one above.</p>
        {captions().map((g, i) => (
          <div key={g[0].n} className="flex flex-wrap items-center gap-1 pt-2">
            <button type="button" className="btn-quiet" title="play this line" onClick={() => { video.current.currentTime = s.start + g[0].start + 0.01 }}>{g[0].start.toFixed(1)}s</button>
            {i > 0 && <button type="button" className="btn-quiet" title="join with line above" onClick={() => editWord(g[0].n, { br: false })}>⤒</button>}
            {g.map((w, k) => (
              <span key={w.n} className="flex items-center">
                {k > 0 && <button type="button" className="px-1 text-muted" title="split here" onClick={() => editWord(w.n, { br: true })}>✂</button>}
                <input className="input-field !w-24 !py-1" value={words[w.n].word} onChange={(ev) => editWord(w.n, { word: ev.target.value })} />
              </span>
            ))}
          </div>
        ))}
      </details>
      <button type="button" className="btn-primary w-full" disabled={busy} onClick={exportClip}>export</button>
      {status && <p className="text-sm text-muted">{status}</p>}
      {link && <a className="btn-primary w-full" href={link}>download finished clip</a>}
        </div>
      </div>
      <label className="block text-xs text-muted">timeline zoom<input type="range" className="w-40 ml-2 align-middle" min={1} max={8} step={0.5} value={zoom} onChange={(ev) => setZoom(Number(ev.target.value))} /></label>
      <div className="card p-3 select-none overflow-x-auto">
        <div className="relative space-y-2" style={{ width: `${zoom * 100}%` }}>
        {track('video', <Bar from={s.start} to={s.end} total={total} label="clip" onDrag={dragTrim} />)}
        {track('subtitles', s.subs && captions().map((g) => (
          <Bar key={g[0].n} from={s.start + g[0].start} to={s.start + g[g.length - 1].end} total={total}
            label={g.map((w) => w.word).join(' ')} onDrag={(part, d) => retime(g, part, d)} />
        )))}
        {track('hook', s.hook.trim() && <Bar from={s.start + s.hookStart} to={s.start + Math.min(s.hookStart + s.hookSecs, length)} total={total} label={s.hook} onDrag={dragHook} />)}
        {s.audio.map((a) => (
          <div key={a.id}>{track('audio', <Bar from={a.from} to={a.to} total={total} label={a.name} onDrag={dragAudio(a)} />)}</div>
        ))}
        {s.items.map((it) => (
          <div key={it.id} onPointerDownCapture={() => setPicked(it.id)}>
            {track(it.type, <Bar from={it.from} to={it.to} total={total} label={it.type === 'text' ? it.text : 'image'} onDrag={dragItem(it)} />)}
          </div>
        ))}
        <div className="absolute top-0 bottom-0 left-16 right-0 !mt-0 pointer-events-none"><span ref={playhead} className="absolute inset-y-0 w-0.5 bg-red-500" /></div>
        </div>
      </div>
    </div>
  )
}
