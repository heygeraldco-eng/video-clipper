// The video track: pieces ("parts") played one after another.
// A part is { id, src, job, clip, own, in, out, dur, name, fill }. in/out are seconds in its own file.
// Captions stay timed in their file's seconds (word.src says which), so cuts never put them out of step.
// Text, images and sounds are timed on the finished video and move along when pieces are cut.

export const uid = () => `${Date.now()}${Math.floor(Math.random() * 1000)}`
export const urlOf = (p) => (p.own ? `/api/own/${p.own}` : `/api/media/${p.job}/${p.clip}/master.mp4`)
const round = (v) => Math.round(v * 1000) / 1000

export const LAYERS = 6   // caption tracks
export const endOf = (o, total) => Math.min(total, o.from + o.out - o.in)

// Every text, image and sound has a track number. Ones saved without get their own, in order.
export function tracked(list) {
  let next = Math.max(-1, ...list.map((o) => o.track ?? -1)) + 1
  const seen = new Map()
  return list.map((o) => {
    if (o.track != null) return o
    const lane = o.lane || o.id
    if (!seen.has(lane)) seen.set(lane, next++)
    return { ...o, track: seen.get(lane) }
  })
}
export function toTrack(list, id, track) {
  let all = tracked(list)
  if (track < 0) { all = all.map((o) => ({ ...o, track: o.track + 1 })); track = 0 }
  return all.map((o) => (o.id === id ? { ...o, track } : o))
}

export const offsets = (parts) => parts.reduce((a, p) => [...a, round(a[a.length - 1] + p.out - p.in)], [0])
export const lengthOf = (parts) => offsets(parts)[parts.length]
export function partAt(parts, t) {
  const o = offsets(parts)
  const i = parts.findIndex((_, n) => t < o[n + 1] - 0.001)
  return i < 0 ? parts.length - 1 : i
}

// Edits saved before the video track existed have one trimmed clip and times in the file's seconds.
export function normalise(s, jobId, clip) {
  if (s.parts?.length) return { ...s, over: s.over || [], start: 0, end: lengthOf(s.parts) }
  const parts = [{ id: 'p0', src: 'main', job: jobId, clip: clip.id, in: s.start, out: s.end, dur: clip.master_duration, name: 'Clip' }]
  const end = lengthOf(parts)
  const move = (o, sound) => ({ ...o, from: Math.max(0, o.from - s.start), to: Math.min(end, o.to - s.start), ...(sound ? { offset: o.offset + Math.max(0, s.start - o.from) } : {}) })
  return { ...s, parts, over: [], start: 0, end, items: s.items.map((o) => move(o)).filter((o) => o.to > o.from), audio: s.audio.map((o) => move(o, true)).filter((o) => o.to > o.from) }
}

// Puts a new list of pieces in place and carries the overlays with the picture under them.
export function withParts(s, parts) {
  const old = offsets(s.parts), next = offsets(parts), end = next[parts.length]
  const moved = (t) => {
    const i = partAt(s.parts, t), p = s.parts[i], q = p.in + t - old[i]
    let j = parts.findIndex((n) => n.src === p.src && q >= n.in && q < n.out)
    if (j < 0) j = parts.findIndex((n) => n.id === p.id)
    if (j >= 0) return next[j] + Math.min(Math.max(q - parts[j].in, 0), parts[j].out - parts[j].in)
    // that piece is gone: go to where the next surviving one now starts
    const later = s.parts.slice(i + 1).map((n) => parts.findIndex((m) => m.id === n.id)).find((k) => k >= 0)
    return later === undefined ? end : next[later]
  }
  const carry = (o) => {
    const len = o.to - o.from, from = round(Math.max(0, Math.min(moved(o.from), end - Math.min(len, 0.3))))
    return { ...o, from, to: round(Math.min(end, from + len)) }
  }
  const over = (s.over || []).map((o) => ({ ...o, from: carry({ ...o, to: o.from + o.out - o.in }).from }))
  return { ...s, parts, over, start: 0, end, items: s.items.map(carry), audio: s.audio.map(carry) }
}

export function splitPart(parts, t) {
  const i = partAt(parts, t), p = parts[i], q = round(p.in + t - offsets(parts)[i])
  if (q - p.in < 0.2 || p.out - q < 0.2) return null
  return [...parts.slice(0, i), { ...p, out: q }, { ...p, id: uid(), in: q }, ...parts.slice(i + 1)]
}

// Behaves like a <video>, but plays all the pieces in order.
export class SeqPlayer {
  constructor() { this.parts = []; this.els = new Map(); this.over = []; this.oels = new Map(); this.t = 0; this.i = 0; this.playing = false; this.vol = 1; this.onstate = () => {} }
  attach(url, el) { if (el) this.els.set(url, el); else this.els.delete(url) }
  attachOver(id, el) { if (el) this.oels.set(id, el); else this.oels.delete(id) }
  // Videos on their own tracks follow the main clock.
  syncOver() {
    for (const o of this.over) {
      const el = this.oels.get(o.id)
      if (!el) continue
      const on = this.t >= o.from && this.t < endOf(o, this.duration)
      el.style.opacity = on ? 1 : 0
      el.volume = o.vol
      if (!on) { if (!el.paused) el.pause(); continue }
      const q = o.in + this.t - o.from
      if (!el.seeking && Math.abs(el.currentTime - q) > (this.playing ? 0.3 : 0.02)) el.currentTime = q
      if (this.playing && el.paused) el.play().catch(() => {})
      else if (!this.playing && !el.paused) el.pause()
    }
  }
  get el() { const p = this.parts[this.i]; return p && this.els.get(urlOf(p)) }
  get duration() { return this.parts.length ? lengthOf(this.parts) : 0 }
  get paused() { return !this.playing }
  get volume() { return this.vol }
  set volume(v) { this.vol = v; this.els.forEach((el) => { el.volume = v }) }
  get currentTime() { return this.t }
  set currentTime(t) { this.go(Math.min(Math.max(t, 0), this.duration)) }
  setParts(parts) { if (parts !== this.parts) { this.parts = parts; this.go(Math.min(this.t, this.duration)) } }
  show() {
    const active = this.el
    this.els.forEach((el) => { el.style.opacity = el === active ? 1 : 0; if (el !== active && !el.paused) el.pause() })
    if (active) active.style.objectFit = this.parts[this.i].fill ? 'cover' : 'contain'
  }
  go(t) {
    if (!this.parts.length) return
    this.t = t; this.i = partAt(this.parts, t)
    const p = this.parts[this.i], el = this.el
    this.show()
    if (!el) return
    const q = Math.min(p.in + t - offsets(this.parts)[this.i], p.out - 0.001)
    if (Math.abs(el.currentTime - q) > 0.01) el.currentTime = q
    if (this.playing) el.play().catch(() => {})
  }
  play() {
    if (this.t >= this.duration - 0.05) this.go(0)
    this.playing = true
    // Phones only let a video start from a tap, so every file is woken on the first one.
    this.els.forEach((el) => { if (el !== this.el && !el.dataset.woken) { el.dataset.woken = '1'; el.play().catch(() => {}); el.pause() } })
    this.oels.forEach((el) => { if (!el.dataset.woken) { el.dataset.woken = '1'; el.play().catch(() => {}); el.pause() } })
    this.el?.play().catch(() => {})
    this.onstate(true)
  }
  pause() { this.playing = false; this.els.forEach((el) => el.pause()); this.oels.forEach((el) => el.pause()); this.onstate(false) }
  // Called every screen frame: follows the file that is playing and moves to the next piece.
  tick() {
    const p = this.parts[this.i], el = this.el
    if (!p || !el) return
    if (!this.playing || el.seeking) return
    if (el.currentTime >= p.out - 0.02 || el.ended) {
      const n = this.parts[this.i + 1]
      if (!n) { this.t = this.duration; this.pause(); return }
      this.t = offsets(this.parts)[this.i + 1]
      // Two halves of an unbroken split just keep playing.
      if (urlOf(n) === urlOf(p) && Math.abs(n.in - p.out) < 0.05) { this.i += 1; this.show() } else this.go(this.t + 0.001)
      return
    }
    this.t = offsets(this.parts)[this.i] + Math.max(0, el.currentTime - p.in)
    if (el.paused) el.play().catch(() => {})
  }
}
