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
    if (g && g.length < 3 && w.start - g[g.length - 1].end < 0.6 && !/[.?!]$/.test(g[g.length - 1].word)) g.push(w)
    else out.push([w])
  }
  return out
}

function draw(ctx, t, s, caps) {
  ctx.clearRect(0, 0, W, H)
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  ctx.lineJoin = 'round'
  const text = (words, size, y, colour, box) => {
    ctx.font = font(s.font, size)
    lines(ctx, words, W - 140).forEach((line, i) => {
      const width = ctx.measureText(line.map((w) => w.word).join(' ')).width
      let x = (W - width) / 2
      const cy = y + i * size * 1.35
      if (box) { ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.roundRect(x - 30, cy - size * 0.65, width + 60, size * 1.3, 24); ctx.fill() }
      for (const w of line) {
        if (!box) { ctx.strokeStyle = '#000'; ctx.lineWidth = size / 5; ctx.strokeText(w.word, x, cy) }
        ctx.fillStyle = colour(w); ctx.fillText(w.word, x, cy)
        x += ctx.measureText(w.word + ' ').width
      }
    })
  }
  if (s.hook.trim() && t < s.hookSecs) {
    text(s.hook.trim().split(/\s+/).map((word) => ({ word })), s.hookSize, H * s.hookY / 100, () => '#111', true)
  }
  if (!s.subs) return
  const i = caps.findIndex((g, n) => t >= g[0].start && t < Math.min(g[g.length - 1].end + 0.3, caps[n + 1]?.[0].start ?? Infinity))
  if (i >= 0) text(caps[i], s.size, H * s.y / 100, (w) => (t >= w.start && t < w.end ? s.colour : '#fff'))
}

export default function Editor({ jobId, clip }) {
  const video = useRef(null)
  const canvas = useRef(null)
  const [s, setS] = useState({ start: clip.in, end: clip.out, hook: clip.hooks?.[0] || '', hookY: 14, hookSize: 62, hookSecs: 4,
    subs: true, y: 70, size: 76, colour: '#ffe600', font: 'Montserrat' })
  const [words, setWords] = useState(clip.words || [])
  const [status, setStatus] = useState('')
  const [link, setLink] = useState('')
  const set = (k) => (e) => setS((p) => ({ ...p, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.type === 'range' || e.target.type === 'number' ? Number(e.target.value) : e.target.value }))

  // Words inside the trim, timed from the new start.
  const captions = () => groups(words.filter((w) => w.end > s.start && w.start < s.end && w.word.trim())
    .map((w) => ({ word: w.word.trim(), start: Math.max(0, w.start - s.start), end: Math.min(w.end, s.end) - s.start })))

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
        draw(canvas.current.getContext('2d'), Math.max(0, v.currentTime - s.start), s, caps)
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
      const caps = captions()
      const length = s.end - s.start
      const marks = [...new Set([0, length, s.hookSecs, ...caps.flatMap((g) => [...g.flatMap((w) => [w.start, w.end]), g[g.length - 1].end + 0.3])]
        .filter((t) => t >= 0 && t <= length).map((t) => Math.round(t * 1000) / 1000))].sort((a, b) => a - b)
      const durations = marks.slice(1).map((t, i) => Math.round((t - marks[i]) * 1000) / 1000)
      const job = await api('/exports', 'POST', { job: jobId, clip: clip.id, start: s.start, end: s.end, durations })
      // Upload 8 at a time. Each lane has its own canvas so frames cannot mix.
      let next = 0, sent = 0
      await Promise.all(Array.from({ length: 8 }, async () => {
        const c = Object.assign(document.createElement('canvas'), { width: W, height: H })
        while (next < durations.length) {
          const i = next++
          draw(c.getContext('2d'), marks[i] + durations[i] / 2, s, caps)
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

  return (
    <div className="space-y-3">
      <div className="relative mx-auto aspect-[9/16] h-[55vh] bg-black">
        <video ref={video} src={clip.video} playsInline className="absolute inset-0 w-full h-full"
          onLoadedMetadata={(e) => { e.target.currentTime = s.start }}
          onClick={(e) => (e.target.paused ? e.target.play() : e.target.pause())} />
        <canvas ref={canvas} width={W} height={H} className="absolute inset-0 w-full h-full pointer-events-none" />
      </div>
      <button type="button" className="btn-quiet" onClick={() => { const v = video.current; v.currentTime = s.start; v.play() }}>play from start</button>
      {slider('trim start (s)', 'start', 0, s.end - 3, 0.1)}
      {slider('trim end (s)', 'end', s.start + 3, clip.master_duration, 0.1)}
      <textarea className="input-field" rows={2} placeholder="hook (empty = none)" value={s.hook} onChange={set('hook')} />
      {slider('hook height %', 'hookY', 8, 85)}
      {slider('hook text size', 'hookSize', 40, 100)}
      {slider('hook shows for (s)', 'hookSecs', 1, 15)}
      <label className="flex gap-2 text-xs text-muted"><input type="checkbox" checked={s.subs} onChange={set('subs')} />subtitles</label>
      {slider('subtitle height %', 'y', 15, 85)}
      {slider('subtitle size', 'size', 50, 120)}
      <div className="flex gap-3">
        <select className="input-field" value={s.font} onChange={set('font')}>{FONTS.map((f) => <option key={f}>{f}</option>)}</select>
        <input type="color" value={s.colour} onChange={set('colour')} aria-label="highlight colour" />
      </div>
      <details>
        <summary className="text-xs text-muted">fix subtitle words</summary>
        <div className="flex flex-wrap gap-1 pt-2">
          {words.map((w, i) => w.end > s.start && w.start < s.end && (
            <input key={i} className="input-field !w-28 !py-1" value={w.word}
              onChange={(e) => setWords((p) => p.map((x, n) => (n === i ? { ...x, word: e.target.value } : x)))} />
          ))}
        </div>
      </details>
      <button type="button" className="btn-primary w-full" disabled={busy} onClick={exportClip}>export</button>
      {status && <p className="text-sm text-muted">{status}</p>}
      {link && <a className="btn-primary w-full" href={link}>download finished clip</a>}
    </div>
  )
}
