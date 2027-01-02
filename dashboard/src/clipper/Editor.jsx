import { useEffect, useRef, useState } from 'react'
import { Download, Home, Image as ImageIcon, Layers, Maximize, Music, Pause, Play, Plus, Redo2, Scissors, SkipBack, SkipForward, Sparkles, Subtitles, Wand2, Trash2, Type, Undo2, Volume2, VolumeX, ZoomIn, ZoomOut, ArrowLeftToLine, ArrowRightToLine, Zap } from 'lucide-react'
import { api, upload } from './api'
import Library from './Library'
import Timeline from './Timeline'
import Clips from './Clips'
import { FxAdd, FxEdit } from './FxPanel'
import { look as lookAt, rows, paint, drawStickers, stickerMarks, isSticker, KINDS } from './fx'
import { SeqPlayer, normalise, withParts, lengthOf, offsets, splitPart, partAt, filled, place, totalOf, urlOf, uid, tracked, toTrack, endOf, LAYERS, joins } from './sequence'
import TextPanel, { TextStyles } from './TextPanel'
import MomentsPanel from './Moments'
import { drawText, textMarks, loadTextFonts } from './textfx'

// One draw function makes both the preview and the exported overlay, so they match.
const W = 1080
let H = 1920   // follows the clip's shape
const SHAPES = { '9:16': 1920, '3:4': 1440, '4:5': 1350, '1:1': 1080 }
const heightOf = (s) => SHAPES[s?.shape] || 1920
const FONTS = ['Montserrat', 'Anton', 'Archivo Black', 'Bebas Neue', 'Poppins', 'Bangers', 'Inter', 'Jost']
const FONT_CSS = 'https://fonts.googleapis.com/css2?family=Anton&family=Archivo+Black&family=Bebas+Neue&family=Bangers&family=Jost:ital,wght@0,800;1,800&family=Inter:ital,wght@0,300;0,600;0,800;1,800;1,900&family=Poppins:wght@800&family=Montserrat:wght@800&display=swap'
const font = (s, size) => `${s === 'Montserrat' || s === 'Poppins' || s === 'Inter' || s === 'Jost' ? 800 : 400} ${size}px "${s}"`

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
function groups(words, most = 3) {
  const out = []
  for (const w of words) {
    const g = out[out.length - 1]
    const auto = g && g.length < most && w.start - g[g.length - 1].end < 0.6 && !/[.?!]$/.test(g[g.length - 1].word)
    if (g && w.br !== true && (w.br === false || auto)) g.push(w)
    else out.push([w])
  }
  return out
}

// name: [box colour (null = outlined text), text colour]
const HOOKS = { white: ['#fff', '#111'], black: ['#111', '#fff'], yellow: ['#ffe600', '#111'], red: ['#e11d48', '#fff'], outline: [null, '#fff'] }

// Caption styles. A line can override any of these; the override lives on its words (w.cap).
export const PRESETS = { stream: { name: 'Stream', font: 'Jost', size: 62, y: 50, ink: '#ffffff', colour: '#ffe600', glow: 1 }, classic: { name: 'Classic', font: 'Montserrat', size: 76, y: 70, ink: '#ffffff', colour: '#ffe600', glow: 0 }, invert: { name: 'Big invert', font: 'Anton', size: 210, y: 50, ink: '#ffffff', colour: '#ffffff', glow: 0 }, reveal: { name: 'Word reveal', font: 'Inter', size: 72, y: 88, ink: '#ffffff', colour: '#ffffff', glow: 0 }, spaced: { name: 'Spaced type', font: 'Inter', size: 88, y: 58, ink: '#ffffff', colour: '#ffffff', glow: 0 }, boxes: { name: 'Red & yellow', font: 'Jost', size: 56, y: 57, ink: '#ffffff', colour: '#e8402a', glow: 0, x: 5 }, yellow: { name: 'Clean yellow', font: 'Montserrat', size: 50, y: 67, ink: '#ffe62e', colour: '#ffffff', glow: 0 }, glow: { name: 'Soft glow', font: 'Inter', size: 64, y: 64, ink: '#ffffff', colour: '#f2a47f', glow: 1 }, glowpop: { name: 'Glow highlight', font: 'Montserrat', size: 72, y: 68, ink: '#ffffff', colour: '#ffe600', glow: 1 } }
const capStyle = (s, g) => ({ ...s, ...g[0].cap })
const inkOf = (c) => c.ink || '#fff'
const hiOf = (c, old) => (c.ink ? c.colour : old)   // edits saved before this keep their look
// Glow in the text's colour. At 0 the style keeps its own dark shadow.
function halo(ctx, c, colour, dark = 0) {
  ctx.shadowColor = c.glow ? colour : 'rgba(0,0,0,.7)'
  ctx.shadowBlur = c.glow ? 32 * c.glow : dark
}
// Centred phrase, coloured word by word.
function wordLine(ctx, c, g, colourOf) {
  ctx.save()
  ctx.font = font(c.font, c.size); ctx.textAlign = 'left'; ctx.textBaseline = 'middle'
  const rows = lines(ctx, g, W - 140)
  rows.forEach((row, r) => {
    let x = (W * c.x) / 100 - ctx.measureText(row.map((w) => w.word).join(' ')).width / 2
    const y = (H * c.y) / 100 + (r - (rows.length - 1) / 2) * c.size * 1.25
    for (const w of row) {
      ctx.fillStyle = colourOf(w); halo(ctx, c, ctx.fillStyle, 10)
      ctx.fillText(w.word, x, y); if (c.glow) ctx.fillText(w.word, x, y)
      x += ctx.measureText(w.word + ' ').width
    }
  })
  ctx.restore()
}
const lineAt = (caps, t) => caps.findIndex((g, n) => t >= g[0].start && t < Math.min(g[g.length - 1].end + 0.3, caps[n + 1]?.[0].start ?? Infinity))
// "Word reveal": the line builds up as it is spoken. A new word comes in faded and small for
// a moment (POP seconds), then full. One key word per line is bold italic.
const POP = 0.1
const keyWord = (c, g) => (g.find((w) => w.n === c.em) || g.reduce((a, b) => (b.word.length > a.word.length ? b : a))).n
function revealLine(ctx, t, c, g) {
  const key = keyWord(c, g), face = (w) => `${w.n === key ? 'italic ' : ''}${font(c.font, c.size)}`
  const rows = [[]]
  let used = 0
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle'
  const gap = c.size * 0.26
  for (const w of g) {
    ctx.font = face(w)
    const width = ctx.measureText(w.word).width
    if (rows[rows.length - 1].length && used + gap + width > W - 120) { rows.push([]); used = 0 }
    used += (rows[rows.length - 1].length ? gap : 0) + width
    rows[rows.length - 1].push({ w, width })
  }
  // Places are fixed by the whole line, so words do not move as later ones appear.
  rows.forEach((row, r) => {
    let x = (W * c.x) / 100 - (row.reduce((a, o) => a + o.width, 0) + gap * (row.length - 1)) / 2
    const y = (H * c.y) / 100 + (r - (rows.length - 1) / 2) * c.size * 1.25
    for (const { w, width } of row) {
      if (t >= w.start) {
        const fresh = t < w.start + POP
        ctx.save()
        ctx.translate(x + width / 2, y); ctx.scale(fresh ? 0.75 : 1, fresh ? 0.75 : 1)
        ctx.globalAlpha = fresh ? 0.45 : 1
        ctx.font = face(w); ctx.fillStyle = w.n === key ? hiOf(c, inkOf(c)) : inkOf(c); halo(ctx, c, ctx.fillStyle, 12)
        ctx.fillText(w.word, -width / 2, 0)
        ctx.restore()
      }
      x += width + gap
    }
  })
}

// "Red & yellow": words collect in a red box on the left; the word that closes the sentence
// (or the picked key word) lands bigger in a yellow box underneath.
const boxKey = (c, g) => (g.find((w) => w.n === c.em) || (/[.?!]$/.test(g[g.length - 1].word) ? g[g.length - 1] : null))?.n
function boxLine(ctx, t, c, g) {
  const key = boxKey(c, g), left = (W * c.x) / 100, size = c.size, pad = size * 0.22, gap = size * 0.25
  const face = (s) => `italic ${font(c.font, s)}`
  ctx.save()
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.font = face(size)
  const rows = [[]]
  let used = 0
  for (const w of g.filter((o) => o.n !== key)) {
    const width = ctx.measureText(w.word.toUpperCase()).width
    if (rows[rows.length - 1].length && used + gap + width > W - left - 60) { rows.push([]); used = 0 }
    used += (rows[rows.length - 1].length ? gap : 0) + width
    rows[rows.length - 1].push({ w, width })
  }
  let y = (H * c.y) / 100
  for (const row of rows.filter((r) => r.length)) {
    const shown = row.filter((o) => t >= o.w.start)
    if (shown.length) {
      ctx.globalAlpha = shown.length === 1 && t < shown[0].w.start + POP ? 0.55 : 1
      ctx.fillStyle = hiOf(c, '#e8402a')
      ctx.fillRect(left, y - size * 0.66, shown.reduce((a, o) => a + o.width, 0) + gap * (shown.length - 1) + pad * 2, size * 1.32)
    }
    let x = left + pad
    for (const { w, width } of row) {
      ctx.globalAlpha = t < w.start ? 0.3 : t < w.start + POP ? 0.55 : 1
      ctx.fillStyle = inkOf(c); halo(ctx, c, ctx.fillStyle)
      if (shown.length) ctx.fillText(w.word.toUpperCase(), x, y)
      x += width + gap
    }
    y += size * 1.32
  }
  const last = g.find((w) => w.n === key)
  if (last && t >= last.start) {
    const word = last.word.toUpperCase()
    ctx.font = face(size * 1.4)
    const big = Math.min(size * 1.4, (size * 1.4 * (W - left - 80)) / ctx.measureText(word).width)
    ctx.font = face(big)
    const width = ctx.measureText(word).width + pad * 2.4
    const mid = y + (rows[0].length ? big / 2 - size * 0.56 : 0)
    ctx.globalAlpha = t < last.start + POP ? 0.55 : 1
    ctx.fillStyle = '#111'; ctx.fillRect(left + 6, mid - big * 0.64 + 6, width, big * 1.28)
    ctx.fillStyle = '#eefc2f'; ctx.fillRect(left, mid - big * 0.64, width, big * 1.28)
    ctx.fillStyle = '#111'; ctx.fillText(word, left + pad * 1.2, mid)
  }
  ctx.restore()
}

// "Soft glow": small glowing words that rise and fade in. Words picked as headline (cap.big)
// show huge in orange at the top instead.
const GLOW = [0.08, 0.16]
function glowLine(ctx, t, c, g) {
  const big = c.big || [], small = g.filter((w) => !big.includes(w.n))
  const face = (size) => (c.font === 'Inter' ? `600 ${size}px "Inter"` : font(c.font, size))
  const stage = (w) => GLOW.filter((d) => t >= w.start + d).length
  const fade = (w) => { const k = stage(w); ctx.globalAlpha = [0.3, 0.65, 1][k]; return [0.35, 0.15, 0][k] }
  ctx.save()
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.font = face(c.size)
  const gap = c.size * 0.22, rows = [[]]
  let used = 0
  for (const w of small) {
    const width = ctx.measureText(w.word).width
    if (rows[rows.length - 1].length && used + gap + width > W - 200) { rows.push([]); used = 0 }
    used += (rows[rows.length - 1].length ? gap : 0) + width
    rows[rows.length - 1].push({ w, width })
  }
  const amt = c.glow ?? 1
  ctx.fillStyle = inkOf(c); ctx.shadowColor = inkOf(c); ctx.shadowBlur = 32 * amt
  rows.forEach((row, r) => {
    let x = (W * c.x) / 100 - (row.reduce((a, o) => a + o.width, 0) + gap * (row.length - 1)) / 2
    for (const { w, width } of row) {
      if (t >= w.start) { const lift = fade(w), y = (H * c.y) / 100 + (r - (rows.length - 1) / 2) * c.size * 1.15 + lift * c.size; ctx.fillText(w.word, x, y); ctx.fillText(w.word, x, y) }  // twice: a stronger halo
      x += width + gap
    }
  })
  const head = g.filter((w) => big.includes(w.n))
  if (head.length && t >= head[0].start) {
    const words = head.map((w) => w.word.replace(/[.,]+$/, '').toLowerCase()).join(' ')
    const big9 = (size) => `italic 900 ${size}px "Inter"`
    let size = c.size * 3.6
    ctx.font = big9(size)
    size = Math.min(size, (size * (W - 120)) / ctx.measureText(words).width)
    ctx.font = big9(size)
    const width = ctx.measureText(words).width, x = (W - width) / 2
    const paint = ctx.createLinearGradient(x, 0, x + width, 0)
    paint.addColorStop(0, '#b4532e'); paint.addColorStop(0.45, '#f2a47f'); paint.addColorStop(1, '#b4532e')
    const lift = fade(head[0])
    ctx.fillStyle = hiOf(c, '') || paint; ctx.shadowColor = hiOf(c, '') || 'rgba(226,110,60,.55)'; ctx.shadowBlur = 40 * amt
    ctx.fillText(words, x, H * 0.1 + lift * size * 0.5)
  }
  ctx.restore()
}

// The single big word on screen, shrunk if it would not fit.
function bigWord(ctx, t, c, g) {
  const hit = [...g].reverse().find((w) => t >= w.start) || g[0]
  const word = hit.word.toUpperCase(), base = hit.n === c.em ? c.size * 1.3 : c.size
  ctx.font = font(c.font, base)
  const size = Math.min(base, (base * (W - 80)) / ctx.measureText(word).width)
  ctx.font = font(c.font, size)
  return { word, size, width: ctx.measureText(word).width }
}
let FX
// Letters show the video behind them in inverted colours with extra contrast, with a soft shadow
// around them for bright footage. The preview does it here; for the export the letters go in a
// mask under the picture (y + H) and ffmpeg does the same sum (worker/index.js).
function invertWord(ctx, t, c, g, video) {
  const x = (W * c.x) / 100, y = (H * c.y) / 100
  const b = bigWord(ctx, t, c, g)
  FX = FX && FX.height === H ? FX : Object.assign(document.createElement('canvas'), { width: W, height: H })
  const f = FX.getContext('2d')
  const paint = (target, dy = 0) => { target.font = ctx.font; target.textAlign = 'center'; target.textBaseline = 'middle'; target.fillText(b.word, x, y + dy) }
  const reset = () => { f.globalCompositeOperation = 'source-over'; f.filter = 'none'; f.shadowBlur = 0; f.fillStyle = '#000'; f.clearRect(0, 0, W, H) }
  reset()
  f.shadowColor = 'rgba(0,0,0,.6)'; f.shadowBlur = 28; paint(f); f.shadowBlur = 0
  f.globalCompositeOperation = 'destination-out'; paint(f)
  ctx.drawImage(FX, 0, 0)
  if (!video) { ctx.fillStyle = '#fff'; paint(ctx, H); ctx.textAlign = 'left'; return }
  if (!video.videoWidth) return
  reset()
  const bx = x - b.width / 2 - 20, by = y - b.size, bw = b.width + 40, bh = b.size * 2, k = video.videoWidth / W
  f.filter = 'invert(1) contrast(1.35) brightness(1.15)'
  f.drawImage(video, bx * k, by * k, bw * k, bh * k, bx, by, bw, bh)
  f.filter = 'none'; f.globalCompositeOperation = 'destination-in'; paint(f)
  ctx.drawImage(FX, 0, 0)
}

// "Spaced type": one thin, lowercase, widely spaced word that types in and moves about.
const TYPE = [0.05, 0.1]
function spacedWord(ctx, t, c, g) {
  const word = [...g].reverse().find((w) => t >= w.start) || g[0]
  const letters = [...word.word.toLowerCase()]
  const face = (size) => (c.font === 'Inter' ? `300 ${size}px "Inter"` : font(c.font, size))
  const measure = (size) => { ctx.font = face(size); const each = letters.map((l) => ctx.measureText(l).width); return { each, width: each.reduce((a, v) => a + v, 0) + size * 0.55 * (letters.length - 1) } }
  let size = c.size, m = measure(size)
  if (m.width > W - 80) { size = (size * (W - 80)) / m.width; m = measure(size) }
  const shift = [0, 0.18, -0.18][word.n % 3] * W
  let x = clamp((W * c.x) / 100 + shift - m.width / 2, 40, W - 40 - m.width)
  const step = TYPE.filter((d) => t >= word.start + d).length
  const shown = step === TYPE.length ? letters.length : Math.ceil((letters.length * (step + 1)) / 3)
  ctx.save()
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillStyle = word.n === c.em ? hiOf(c, inkOf(c)) : inkOf(c); halo(ctx, c, ctx.fillStyle, 14)
  letters.slice(0, shown).forEach((l, i) => {
    ctx.globalAlpha = step < TYPE.length && i === shown - 1 ? 0.4 : 1
    ctx.fillText(l, x, (H * c.y) / 100)
    x += m.each[i] + size * 0.55
  })
  ctx.restore()
}

const CYCLE = ['#ffe600', '#27ff3c', '#ff2a2a', '#d23cff', '#2fc4ff']
// The stream style: capitals, first row glowing in a colour that changes each line, second row white.
function streamLine(ctx, t, c, g, i, own) {
  const colour = own || CYCLE[i % CYCLE.length]
  const cut = g.length > 3 ? Math.ceil(g.length / 2) : g.length
  const rows = [g.slice(0, cut), g.slice(cut)].filter((r) => r.length)
  ctx.save()
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle'
  rows.forEach((row, r) => {
    const words = row.map((w) => w.word.toUpperCase())
    ctx.font = font(c.font, c.size)
    const size = Math.min(c.size, (c.size * (W - 120)) / ctx.measureText(words.join(' ')).width)
    ctx.font = font(c.font, size)
    let x = (W * c.x) / 100 - ctx.measureText(words.join(' ')).width / 2
    const y = (H * c.y) / 100 + (r - (rows.length - 1) / 2) * c.size * 1.08
    row.forEach((w, n) => {
      if (t >= w.start) {
        const ink = c.em !== undefined ? (w.n === c.em ? colour : '#fff') : r ? '#fff' : colour
        ctx.globalAlpha = t >= w.start + GLOW[1] ? 1 : t >= w.start + GLOW[0] ? 0.7 : 0.35
        ctx.fillStyle = ink; ctx.shadowColor = ink; ctx.shadowBlur = 30 * (c.glow ?? 1)
        ctx.fillText(words[n], x, y); ctx.fillText(words[n], x, y)
        ctx.shadowColor = 'rgba(0,0,0,.8)'; ctx.shadowBlur = 6; ctx.fillText(words[n], x, y)
      }
      x += ctx.measureText(words[n] + ' ').width
    })
  })
  ctx.restore()
}
const ENDING = 3   // seconds the end card stays
// Film lines, watermark and end card. Returns true while the end card is up.
function extras(ctx, t, s) {
  ctx.save()
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
  const ending = !!s.endText && t >= s.end - ENDING
  if (s.film) {
    ctx.fillStyle = 'rgba(255,255,255,.35)'
    ctx.fillRect(W * 0.18, 0, 2, H); ctx.fillRect(W * 0.81, 0, 1, H)
  }
  if (s.film || ending) {
    ctx.fillStyle = 'rgba(255,255,255,.7)'
    for (let n = 0; n < (ending ? 90 : 25); n++) { ctx.beginPath(); ctx.arc((n * 397) % W, (n * 883) % H, 1 + (n % 3), 0, 7); ctx.fill() }
  }
  if (s.mark) { ctx.font = 'italic 800 34px "Jost"'; ctx.fillStyle = 'rgba(255,255,255,.75)'; ctx.fillText(s.mark.toUpperCase(), W / 2, H * 0.92) }
  if (ending) {
    ctx.font = '190px sans-serif'; ctx.fillStyle = '#fff'; ctx.fillText(s.endEmoji || '❤️', W / 2, H * 0.52)
    ctx.font = font('Jost', 72); ctx.fillStyle = '#27ff3c'; ctx.shadowColor = '#27ff3c'; ctx.shadowBlur = 40
    const words = s.endText.toUpperCase()
    ctx.fillText(words, W / 2, H * 0.65, W - 100); ctx.fillText(words, W / 2, H * 0.65, W - 100)
  }
  ctx.restore()
  return ending
}

function draw(ctx, t, s, caps, imgs, video) {
  H = heightOf(s)
  ctx.clearRect(0, 0, W, ctx.canvas.height)
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  ctx.lineJoin = 'round'
  const text = (words, size, y, colour, box, edge = '#000', face = s.font, centre = W / 2) => {
    ctx.font = font(face, size)
    lines(ctx, words, W - 140).forEach((line, i) => {
      const width = ctx.measureText(line.map((w) => w.word).join(' ')).width
      let x = centre - width / 2
      const cy = y + i * size * 1.35
      if (box) { ctx.fillStyle = box; ctx.beginPath(); ctx.roundRect(x - 30, cy - size * 0.65, width + 60, size * 1.3, 24); ctx.fill() }
      for (const w of line) {
        if (!box) { ctx.strokeStyle = edge; ctx.lineWidth = size / 5; ctx.strokeText(w.word, x, cy) }
        ctx.fillStyle = colour(w); ctx.fillText(w.word, x, cy)
        x += ctx.measureText(w.word + ' ').width
      }
    })
  }
  for (const it of tracked(s.items).sort((a, b) => a.track - b.track)) {
    if (t < it.from - s.start || t >= it.to - s.start) continue
    ctx.save()
    ctx.translate((W * it.x) / 100, (H * it.y) / 100)
    ctx.rotate((it.rot * Math.PI) / 180)
    const img = imgs[it.asset]
    if (it.type === 'image') {
      if (img?.complete && img.width) { const w = (W * it.size) / 100, h = (w * img.height) / img.width; ctx.drawImage(img, -w / 2, -h / 2, w, h) }
    } else {
      drawText(ctx, it, t - (it.from - s.start), s.font)
    }
    ctx.restore()
  }
  drawStickers(ctx, s.fx || [], t, W, H)
  if (s.hook.trim() && t >= s.hookStart && t < s.hookStart + s.hookSecs) {
    text(s.hook.trim().split(/\s+/).map((word) => ({ word })), s.hookSize, H * s.hookY / 100, () => HOOKS[s.hookStyle][1], HOOKS[s.hookStyle][0])
  }
  if (extras(ctx, t, s) || !s.subs) return
  for (const layer of TRACKS) {
  const own = caps.filter((g) => (g[0].layer || 0) === layer)
  const i = lineAt(own, t)
  if (i < 0) continue
  const c = capStyle(s, own[i])
  if (c.preset === 'stream') streamLine(ctx, t, c, own[i], i, own[i][0].cap?.colour)
  else if (c.preset === 'invert') invertWord(ctx, t, c, own[i], video)
  else if (c.preset === 'reveal') revealLine(ctx, t, c, own[i])
  else if (c.preset === 'spaced') spacedWord(ctx, t, c, own[i])
  else if (c.preset === 'boxes') boxLine(ctx, t, c, own[i])
  else if (c.preset === 'yellow') wordLine(ctx, c, own[i], (w) => (w.n === c.em ? hiOf(c, '#fff') : c.ink || c.colour))
  else if (c.preset === 'glow') glowLine(ctx, t, c, own[i])
  else if (c.preset === 'glowpop') wordLine(ctx, c, own[i], (w) => (w.n === c.em || (t >= w.start && t < w.end) ? c.colour : inkOf(c)))
  else {
    ctx.save()
    if (c.glow) halo(ctx, c, c.colour)
    text(own[i], c.size, H * c.y / 100, (w) => (w.n === c.em || (t >= w.start && t < w.end) ? c.colour : inkOf(c)), undefined, '#000', c.font, (W * c.x) / 100)
    ctx.restore()
  }
  }
}

// Drag a bar to move it, or its edge handles to resize. Times are seconds in the master.
// ---- shared by the editor and batch export ----
const IMGS = {}
export function loadImage(id) {
  if (IMGS[id]) return IMGS[id].ready
  const img = new Image()
  IMGS[id] = img
  img.ready = api(`/assets/${id}`).then(({ data }) => { img.src = data; return img.decode() })
  img.ready.catch(() => { delete IMGS[id] })
  return img.ready
}
export const defaultsFor = (clip) => ({ mark: '', film: true, endText: '', endEmoji: '❤️', shape: '3:4', start: clip.in, end: clip.out, hook: clip.hooks?.[0] || '', hookY: 14, hookSize: 62, hookSecs: 4, hookStart: 0, hookStyle: 'white',
  items: [], audio: [], orig: 1, sync: 0, subs: true, preset: 'stream', x: 50, y: 50, size: 62, glow: 1, colour: '#ffe600', font: 'Montserrat' })
// The parts of an edit that make up a Look (style and position only, never text or timing of your own content).
export const LOOK_KEYS = ['preset', 'x', 'font', 'size', 'y', 'colour', 'ink', 'glow', 'subs', 'hookStyle', 'hookY', 'hookSize', 'hookSecs', 'hookStart']
export const pickLook = (s) => Object.fromEntries(LOOK_KEYS.map((k) => [k, s[k]]))
// Words of one piece, moved to where the piece sits in the finished video. n is the place in the full list.
const layerCaps = (s, words, layer) => {
  const at = offsets(s.parts)
  const shown = [...s.parts.map((p, i) => [p, at[i]]), ...(s.over || []).filter((o) => o.captions).map((o) => [{ ...o, out: o.in + endOf(o, s.end) - o.from }, o.from])]
  const covers = (s.over || []).filter((o) => o.captions && o.size >= 90 && words.some((w) => w.src === o.src))
  const covered = (g, track) => { const mid = (g[0].start + g[g.length - 1].end) / 2; return covers.some((o) => o.track > track && mid >= o.from && mid < o.from + o.out - o.in) }
  return shown.flatMap(([p, start]) => groups(words.map((w, n) => ({ ...w, n, start: w.start / (p.speed || 1), end: w.end / (p.speed || 1) }))
    .filter((w) => (w.src || 'main') === p.src && (w.layer || 0) === layer && w.word.trim() && (w.start + w.end) / 2 >= p.in && (w.start + w.end) / 2 < p.out)
    .sort((a, b) => a.start - b.start)
    .map((w) => ({ ...w, word: w.word.trim(), max: p.dur, start: start + Math.max(0, w.start - p.in), end: start + Math.min(w.end, p.out) - p.in })), s.preset === 'stream' ? 6 : 3).sort((a, b) => a[0].start - b[0].start).filter((g) => !covered(g, p.track || 0)))
    .sort((a, b) => a[0].start - b[0].start)
}

const TRACKS = [...Array(LAYERS).keys()]
const captionsOf = (s, words) => TRACKS.flatMap((l) => layerCaps(s, words, l))

// Draws every overlay picture, uploads them and starts the render on GitHub. Returns the export id.
export async function renderStart(jobId, clip, edit, words, say) {
  say('Preparing')
  const s = normalise(edit, jobId, clip)
  if (!s.parts.length && !s.over.length) throw new Error('Add a video first.')
  H = heightOf(s)
  if (!document.getElementById('clip-fonts')) {
    document.head.append(Object.assign(document.createElement('link'), { id: 'clip-fonts', rel: 'stylesheet', href: FONT_CSS }))
  }
  const caps = captionsOf(s, words)
  for (const face of new Set([s.font, ...caps.map((g) => capStyle(s, g).font)])) {
    await document.fonts.load(font(face, 70))
    if (!document.fonts.check(font(face, 70))) throw new Error('A font did not load. Try again.')
  }
  await document.fonts.load('300 70px "Inter"')
  await document.fonts.load('italic 800 70px "Jost"')
  await document.fonts.load('600 70px "Inter"')
  await document.fonts.load('italic 900 70px "Inter"')
  const invert = s.subs && caps.some((g) => capStyle(s, g).preset === 'invert')
  await loadTextFonts(s.items)
  await Promise.all(s.items.filter((it) => it.asset).map((it) => loadImage(it.asset)))
  const length = s.end - s.start
  // The export takes up to 900 pictures. Long clips drop the in-between animation steps.
  const tidy = (list) => [...new Set(list.filter((t) => t >= 0 && t <= length).map((t) => Math.round(t * 1000) / 1000))].sort((a, b) => a - b)
  const base = [0, length, length - ENDING, ...s.fx.filter(isSticker).flatMap((f) => [f.from, f.to]), s.hookStart, s.hookStart + s.hookSecs, ...s.items.flatMap((it) => [it.from - s.start, it.to - s.start]), ...caps.flatMap((g) => [...g.flatMap((w) => [w.start, w.end]), g[g.length - 1].end + 0.3])]
  const moving = caps.flatMap((g) => g.flatMap((w) => ({ reveal: [POP], spaced: TYPE, boxes: [POP], glow: GLOW, stream: GLOW }[capStyle(s, g).preset] || []).map((d) => w.start + d))).concat(textMarks(s), stickerMarks(s.fx))
  let marks = tidy([...base, ...moving])
  if (marks.length > 901) marks = tidy(base)
  const durations = marks.slice(1).map((t, i) => Math.round((t - marks[i]) * 1000) / 1000)
  const job = await api('/exports', 'POST', { fx: rows([...s.fx, ...joins(s)], s.end), shape: s.shape, job: jobId, clip: clip.id, start: 0, end: s.end, durations, audio: s.audio, orig: s.orig, sync: s.sync || 0, invert,
    parts: filled(s.parts, s.end).map((p) => ({ blank: p.blank, job: p.job, clip: p.clip, own: p.own, in: p.in, out: p.out, fill: !!p.fill, z: p.z, px: p.px, py: p.py, speed: p.speed })),
    over: [...s.over].sort((a, b) => a.track - b.track).filter((o) => endOf(o, s.end) - o.from > 0.1)
      .map((o) => ({ job: o.job, clip: o.clip, own: o.own, in: o.in, out: o.in + endOf(o, s.end) - o.from, from: o.from, x: o.x, y: o.y, size: o.size, vol: o.vol, fill: !!o.fill })) })
  // Upload 8 at a time. Each lane has its own canvas so frames cannot mix.
  let next = 0, sent = 0
  await Promise.all(Array.from({ length: 8 }, async () => {
    const c = Object.assign(document.createElement('canvas'), { width: W, height: invert ? H * 2 : H })
    while (next < durations.length) {
      const i = next++
      draw(c.getContext('2d'), marks[i] + durations[i] / 2, s, caps, IMGS)
      await upload(job.frames[i], await new Promise((r) => c.toBlob(r, 'image/png')), () => {})
      say(`Uploading overlay ${++sent}/${durations.length}`)
    }
  }))
  await api(`/exports/${job.id}`, 'POST', { job: jobId, clip: clip.id })
  say('Rendering on GitHub. Keep this window open (a few minutes).')
  return job.id
}
export async function renderWait(jobId, clip, id) {
  for (let n = 0; n < 90; n++) {
    await new Promise((r) => setTimeout(r, 10000))
    const state = await api(`/exports/${id}?job=${jobId}&clip=${clip.id}`)
    if (state.url) return state.url
    if (state.failed) throw new Error('The render failed. Check the Export clip run on GitHub.')
  }
  throw new Error('Still not finished. Check GitHub Actions.')
}

function Bar({ from, to, total, label, onDrag, color = 'bg-indigo-600', selected, onSelect, bg }) {
  const down = (part) => (e) => {
    e.stopPropagation(); e.preventDefault()
    onSelect?.()
    const width = e.target.closest('[data-track]').getBoundingClientRect().width, x = e.clientX
    const move = (m) => onDrag(part, ((m.clientX - x) / width) * total, from, to)
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up) }
    addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up)
  }
  const edge = (part, side) => (
    <span onPointerDown={down(part)} className={`absolute inset-y-0 ${side} z-10 flex w-3.5 cursor-ew-resize items-center justify-center bg-white/70 hover:bg-white`}>
      <i className="h-3 w-0.5 rounded bg-black/50" />
    </span>
  )
  return (
    <div onPointerDown={down('move')} className={`absolute inset-y-0 cursor-grab touch-none overflow-hidden rounded-md px-5 text-[11px] font-medium leading-9 whitespace-nowrap text-white ${color} ${selected ? 'ring-2 ring-white' : ''}`}
      style={{ left: `${(from / total) * 100}%`, width: `${((to - from) / total) * 100}%`, ...(bg ? { backgroundImage: `linear-gradient(rgba(0,0,0,.4),rgba(0,0,0,.4)), url(${bg})`, backgroundSize: 'auto 100%' } : {}) }}>
      {edge('from', 'left-0')}{label}{edge('to', 'right-0')}
    </div>
  )
}

const clamp = (v, a, b) => Math.round(Math.min(Math.max(v, a), b) * 10) / 10

const fmt = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`

export default function Editor({ jobId, clip }) {
  const call = api
  const video = useRef(null)
  const canvas = useRef(null)
  const [s, setRaw] = useState(() => normalise(defaultsFor(clip), jobId, clip))
  // The length follows the videos, whatever changed them.
  const [setS] = useState(() => (v) => setRaw((p) => {
    const n = typeof v === 'function' ? v(p) : v
    const end = totalOf(n.parts, n.over)
    return n.end === end ? n : { ...n, end }
  }))
  const [player] = useState(() => new SeqPlayer())
  const fxBox = useRef(null), fxCanvas = useRef(null)
  video.current = player
  const [words, setWords] = useState(clip.words || [])
  const [status, setStatus] = useState('')
  const [link, setLink] = useState('')
  const playhead = useRef(null)
  const timeRef = useRef(null)
  const loaded = useRef(false)
  const hist = useRef({ list: [], i: -1 })
  const pending = useRef(null)
  const [saved, setSaved] = useState('loading')
  const path = `/edits/${jobId}/${clip.id}`
  H = heightOf(s)
  const total = s.end   // the finished video
  const length = s.end

  const save = (snap) => {
    pending.current = null
    setSaved('saving')
    call(path, 'PUT', JSON.parse(snap)).then(() => setSaved('saved'), (err) => setSaved(`not saved: ${err.message}`))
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
    call(path).then(({ edit }) => {
      const next = { s: normalise({ ...defaultsFor(clip), ...edit?.s, ...(edit?.s && edit.s.mark === undefined ? { preset: 'stream', x: 50, y: 50, size: 62, glow: 1, shape: '3:4' } : {}) }, jobId, clip), words: edit?.words?.length ? edit.words : words }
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

  const changeParts = (next) => setS((p) => withParts(p, typeof next === 'function' ? next(p.parts) : next))
  const [partId, setPartId] = useState(null)
  const part = s.parts.find((p) => p.id === partId)
  const layer = s.over.find((o) => o.id === partId)
  const editOver = (id, change) => setS((p) => ({ ...p, over: p.over.map((o) => (o.id === id ? { ...o, ...change } : o)) }))
  // For a small video they start higher, on a second caption track, so they do not cover the main ones.
  const showCaptions = (o, on) => {
    if (on && o.size < 90) setWords((w) => w.map((x) => (x.src === o.src && !x.layer && !x.cap?.y ? { ...x, layer: 1, cap: { ...x.cap, y: 35 }, auto: true } : x)))
    editOver(o.id, { captions: on, size: o.size })
  }
  const freeTrack = (list, from, to) => { let k = 1; while (list.some((o) => o.track === k && o.from < to && o.from + o.out - o.in > from)) k += 1; return k }
  const tidy = (v) => Math.round(v * 100) / 100
  // Main track -> its own track. The other pieces stay where they are.
  const lifted = (base, p, from, track) => {
    const i = base.parts.findIndex((o) => o.id === p.id)
    const parts = base.parts.filter((o) => o.id !== p.id)
    if (parts[i]) parts[i] = { ...parts[i], gap: (parts[i].gap || 0) + (p.gap || 0) + p.out - p.in }
    const at = tidy(Math.max(0, from))
    return { ...base, parts, over: [...base.over, { x: 50, y: 50, size: 100, vol: 1, captions: true, ...p, in: p.in * (p.speed || 1), out: p.out * (p.speed || 1), dur: p.dur * (p.speed || 1), speed: 1, gap: 0, from: at, track: track || freeTrack(next.over, at, at + p.out - p.in) }] }
  }
  // Own track -> main track, at the nearest join.
  const lowered = (base, o, from) => {
    const at = offsets(base.parts)
    const next = place([...base.parts.map((part, i) => ({ part, at: at[i] })), { part: o, at: Math.max(0, from) }])
    setWords((w) => w.map((x) => (x.src === o.src && x.auto ? { ...x, layer: 0, auto: false, cap: { ...x.cap, y: undefined } } : x)))
    return { ...base, parts: next, over: base.over.filter((v) => v.id !== o.id) }
  }
  // Edge drags trim a piece; dragging the middle moves it to another place in the order.
  const dragPart = (p) => (edge, d, a, b, to) => {
    if (edge === 'move' && to?.kind === 'over' && s.parts.length > 1) { setS(lifted(s, p, a + d, Math.max(1, to.track))); return }
    if (edge === 'move') {
      const at = offsets(s.parts)
      setS({ ...s, parts: place(s.parts.map((part, i) => ({ part, at: part.id === p.id ? Math.max(0, a + d) : at[i] }))) })
      return
    }
    const next = s.parts.map((o) => {
      if (o.id !== p.id) return o
      if (edge === 'to') return { ...o, out: tidy(Math.max(Math.min(p.out + d, p.dur), p.in + 0.3)) }
      const start = tidy(Math.min(Math.max(p.in + d, 0), p.out - 0.3))
      return { ...o, in: start, gap: p.gap ? Math.max(0, p.gap + start - p.in) : 0 }   // after a gap, the right end stays put
    })
    setS(withParts(s, next))
  }
  // A video on its own track: move it anywhere, onto another track or down to the main one.
  const dragOver = (o) => (edge, d, a, b, to) => {
    if (edge === 'move') {
      const from = tidy(Math.max(0, a + d))
      if (to?.kind === 'main') { setS(lowered(s, o, from)); return }
      editOver(o.id, { from, track: to?.kind === 'over' ? Math.max(1, to.track) : o.track })
    } else if (edge === 'from') {
      const k = Math.min(Math.max(d, -o.in, -o.from), o.out - o.in - 0.3)
      editOver(o.id, { in: tidy(o.in + k), from: tidy(o.from + k) })
    } else editOver(o.id, { out: tidy(Math.max(o.in + 0.3, Math.min(o.in + (b - a) + d, o.dur))) })
  }
  const moveVideo = (id, dir) => {
    const p = s.parts.find((o) => o.id === id), o = s.over.find((v) => v.id === id)
    if (p && dir > 0 && s.parts.length > 1) setS(lifted(s, p, offsets(s.parts)[s.parts.indexOf(p)], 0))
    else if (o && o.track + dir < 1) setS(lowered(s, o, o.from))
    else if (o) editOver(o.id, { track: o.track + dir })
  }
  const splitOver = (o) => {
    const t = player.currentTime, q = tidy(o.in + t - o.from)
    if (t < o.from + 0.2 || o.out - q < 0.2) return
    setS((p) => ({ ...p, over: p.over.flatMap((v) => (v.id === o.id ? [{ ...v, out: q }, { ...v, id: uid(), in: q, from: tidy(t) }] : [v])) }))
  }
  // A second copy of a file gets its own captions, so editing one does not change the other.
  const copyOf = (src, list) => { const id = uid(); setWords((w) => [...w, ...list.map((o) => ({ ...o, src: id }))]); return id }
  const duplicateVideo = (id) => {
    const o = s.over.find((v) => v.id === id)
    if (!o) return duplicatePart(s.parts.find((p) => p.id === id))
    const src = copyOf(o.src, words.filter((w) => (w.src || 'main') === o.src)), nid = uid()
    const len = o.out - o.in, from = tidy(o.from + len)
    setS((p) => ({ ...p, over: [...p.over, { ...o, id: nid, src, from, track: freeTrack(p.over, from, from + len) }] }))
    return nid
  }
  const duplicatePart = (p) => {
    const src = copyOf(p.src, words.filter((w) => (w.src || 'main') === p.src)), nid = uid()
    changeParts((parts) => parts.flatMap((o) => (o.id === p.id ? [o, { ...o, id: nid, src }] : [o])))
    return nid
  }
  const [addTo, setAddTo] = useState('over')
  const addPart = ({ words: found = [], ...info }) => {
    const t = player.currentTime, id = uid()
    if (addTo === 'over') {
      // On its own track at the playhead. Its captions start off, on a second caption track.
      const src = copyOf(null, found)
      const len = info.out - info.in, from = tidy(t)
      setS((p) => ({ ...p, over: [...p.over, { ...info, id, src, from, track: freeTrack(p.over, from, from + len), x: 50, y: 50, size: 100, vol: 1, captions: found.length > 0 }] }))
      setPartId(id)
      return
    }
    const src = copyOf(null, found)
    // It goes in at the playhead: the piece there is split unless the playhead is at one of its ends.
    changeParts((parts) => {
      const cut = splitPart(parts, t) || parts
      const i = t >= lengthOf(parts) - 0.2 ? cut.length : partAt(cut, t + 0.2)
      return [...cut.slice(0, i), { ...info, id, src }, ...cut.slice(i)]
    })
    setPartId(id)
  }
  const cutAt = (side) => changeParts((parts) => {
    const t = player.currentTime, cut = splitPart(parts, t)
    if (!cut) return parts
    const i = partAt(cut, t + 0.01)
    return cut.filter((_, k) => k !== (side === 'before' ? i - 1 : i))
  })
  const removePart = (id) => (s.over.some((o) => o.id === id) ? setS((p) => ({ ...p, over: p.over.filter((o) => o.id !== id) }))
    : changeParts((parts) => parts.filter((p) => p.id !== id)))
  const resetParts = () => changeParts([{ id: 'p0', src: 'main', job: jobId, clip: clip.id, own: clip.own, in: clip.in, out: clip.out, dur: clip.master_duration, name: 'Clip' }])
  const dragHook = (part, d, a, b) => setS((p) => {
    const x = a - p.start, y = b - p.start, len = p.end - p.start
    if (part === 'move') return { ...p, hookStart: clamp(x + d, 0, len - p.hookSecs) }
    if (part === 'to') return { ...p, hookSecs: clamp(y + d - x, 0.5, len - x) }
    const from = clamp(x + d, 0, y - 0.5)
    return { ...p, hookStart: from, hookSecs: clamp(y - from, 0.5, len) }
  })

  const set = (k) => (e) => setS((p) => ({ ...p, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.type === 'range' || e.target.type === 'number' ? Number(e.target.value) : e.target.value }))

  // Words inside the trim, timed from the new start. n is the word's place in the full list.
  const captions = () => captionsOf(s, words)

  const imgs = { current: IMGS }
  const [picked, setPicked] = useState(null)
  const item = s.items.find((it) => it.id === picked)
  const editItem = (id, change) => setS((p) => ({ ...p, items: p.items.map((it) => (it.id === id ? { ...it, ...change } : it)) }))
  const addItem = (extra) => {
    const at = video.current.currentTime
    const from = clamp(at < s.end - 0.5 ? at : 0, 0, total)
    const it = { id: `${Date.now()}`, x: 50, y: 45, rot: 0, from, to: clamp(from + 3, 0, s.end), ...extra }
    setS((p) => ({ ...p, items: [...p.items, it] })); setPicked(it.id)
  }
  useEffect(() => { s.items.forEach((it) => it.asset && loadImage(it.asset).catch(() => setStatus('An image did not load.'))) }, [s.items])
  const addImage = (asset) => addItem({ type: 'image', asset: asset.id, size: 40 })
  // Press on a text or image to drag it; press anywhere else to play or pause.
  const press = (ev) => {
    const r = canvas.current.getBoundingClientRect(), v = video.current
    const px = ((ev.clientX - r.left) / r.width) * W, py = ((ev.clientY - r.top) / r.height) * H
    const stuck = [...s.fx].reverse().find((f) => isSticker(f) && v.currentTime >= f.from && v.currentTime < f.to && Math.hypot(px - (W * f.x) / 100, py - (H * f.y) / 100) < Math.max(80, (W * f.size) / 200))
    if (stuck) {
      v.pause(); setTool('fx'); setPicked(stuck.id)
      const move = (m) => { const nx = clamp(((m.clientX - r.left) / r.width) * 100, 0, 100), ny = clamp(((m.clientY - r.top) / r.height) * 100, 0, 100); setS((p) => ({ ...p, fx: p.fx.map((f) => (f.id === stuck.id ? { ...f, x: nx, y: ny } : f)) })) }
      const stop = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', stop); removeEventListener('pointercancel', stop) }
      addEventListener('pointermove', move); addEventListener('pointerup', stop); addEventListener('pointercancel', stop)
      return
    }
    const caps = captions(), t = v.currentTime - s.start, g = s.subs && caps.filter((x) => t >= x[0].start && t < x[x.length - 1].end + 0.3).sort((a, b) => Math.abs(py - (H * capStyle(s, a).y) / 100) - Math.abs(py - (H * capStyle(s, b).y) / 100))[0]
    if (g) {
      const c = capStyle(s, g), ctx = canvas.current.getContext('2d')
      let width = W - 140, height = c.size * 2
      if (c.preset === 'invert') { const b = bigWord(ctx, t, c, g); width = b.width; height = b.size * 1.2 } else { ctx.font = font(c.font, c.size); width = Math.min(width, ctx.measureText(g.map((w) => w.word).join(' ')).width) }
      let midX = (W * c.x) / 100, midY = (H * c.y) / 100
      if (c.preset === 'boxes') { midX += width / 2; midY += c.size; height = c.size * 4 }   // left-aligned, two rows
      if (Math.abs(px - midX) < width / 2 && Math.abs(py - midY) < height / 2) {
        v.pause(); setTool('subs'); setCapLine(g[0].n)
        const x = ev.clientX, y = ev.clientY
        const move = (m) => setCap({ x: clamp(c.x + ((m.clientX - x) / r.width) * 100, 0, 100), y: clamp(c.y + ((m.clientY - y) / r.height) * 100, 0, 100) }, g)
        const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up) }
        addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up)
        return
      }
    }
    const hit = [...s.items].reverse().find((it) => {
      if (v.currentTime < it.from || v.currentTime >= it.to) return false
      const img = imgs.current[it.asset]
      const w = it.type === 'image' ? (W * it.size) / 100 : Math.min(W - 140, it.text.length * it.size * 0.6)
      const h = it.type === 'image' ? (w * (img?.height || 1)) / (img?.width || 1) : it.size * 1.5
      return Math.abs(px - (W * it.x) / 100) < w / 2 && Math.abs(py - (H * it.y) / 100) < h / 2
    })
    if (!hit) {
      const o = [...s.over].sort((a, b) => b.track - a.track).find((q) => v.currentTime >= q.from && v.currentTime < endOf(q, s.end) &&
        Math.abs(px - (W * q.x) / 100) < (W * q.size) / 200 && Math.abs(py - (H * q.y) / 100) < (H * q.size) / 200)
      // A full-screen video still lets a tap play and pause.
      if (!o || o.size >= 100) { if (v.paused) v.play(); else v.pause(); return }
      v.pause(); setTool('clip'); setPartId(o.id)
      const ox = ev.clientX, oy = ev.clientY
      const drag = (m) => editOver(o.id, { x: clamp(o.x + ((m.clientX - ox) / r.width) * 100, 0, 100), y: clamp(o.y + ((m.clientY - oy) / r.height) * 100, 0, 100) })
      const stop = () => { removeEventListener('pointermove', drag); removeEventListener('pointerup', stop); removeEventListener('pointercancel', stop) }
      addEventListener('pointermove', drag); addEventListener('pointerup', stop); addEventListener('pointercancel', stop)
      return
    }
    setPicked(hit.id); v.pause()
    const x = ev.clientX, y = ev.clientY
    const move = (m) => editItem(hit.id, { x: clamp(hit.x + ((m.clientX - x) / r.width) * 100, 0, 100), y: clamp(hit.y + ((m.clientY - y) / r.height) * 100, 0, 100) })
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up) }
    addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up)
  }
  const dragFx = (f) => (part, d, a, b, to) => setS((p) => {
    const len = b - a, from = part === 'to' ? a : Math.max(0, Math.min(a + d, part === 'from' ? b - 0.1 : s.end - 0.1))
    const next = part === 'to' ? Math.max(a + 0.1, Math.min(s.end, b + d)) : part === 'from' ? b : Math.min(s.end, from + len)
    const list = p.fx.map((o) => (o.id === f.id ? { ...o, from, to: next } : o))
    return { ...p, fx: part === 'move' && to?.kind === 'fx' ? toTrack(list, f.id, to.track) : list }
  })
  const dragItem = (it) => (part, d, a, b, to) => {
    if (part === 'from') editItem(it.id, { from: clamp(a + d, 0, b - 0.3) })
    else if (part === 'to') editItem(it.id, { to: clamp(b + d, a + 0.3, total) })
    else { const from = clamp(a + d, 0, total - (b - a)); setS((p) => {
        const list = p.items.map((o) => (o.id === it.id ? { ...o, from, to: from + b - a } : o))
        return { ...p, items: to?.kind === 'item' ? toTrack(list, it.id, to.track) : list }
      }) }
  }

  const players = useRef({})
  const editAudio = (id, change) => setS((p) => ({ ...p, audio: p.audio.map((a) => (a.id === id ? { ...a, ...change } : a)) }))
  useEffect(() => {
    s.audio.forEach((a) => {
      if (players.current[a.asset]) return
      const el = new Audio()
      players.current[a.asset] = el
      call(`/audio/${a.asset}`).then(({ url }) => { el.src = url }, () => setStatus('A sound did not load. Reload the page.'))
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
  const addAudio = async ({ id, name }) => {
    try {
      setStatus('Adding sound')
      const { url } = await call(`/audio/${id}`)
      const dur = await new Promise((res, rej) => { const el = new Audio(url); el.onloadedmetadata = () => res(el.duration); el.onerror = () => rej(new Error('the browser cannot read it')) })
      const at = video.current.currentTime
      const from = clamp(at >= s.start && at < s.end - 0.5 ? at : s.start, 0, total)
      setS((p) => ({ ...p, audio: [...p.audio, { id: `${Date.now()}`, asset: id, name, dur, offset: 0, from, to: Math.min(p.end, from + dur), vol: 0.5, fadeIn: 0, fadeOut: 1 }] }))
      setStatus('')
    } catch (err) { setStatus(`Sound not added: ${err.message}`) }
  }
  // Left edge trims the start of the sound, right edge the end.
  const dragAudio = (a) => (part, d, x, y, to) => {
    if (part === 'from') {
      const k = Math.min(Math.max(d, -a.offset, -a.from), a.to - a.from - 0.3)
      editAudio(a.id, { from: a.from + k, offset: a.offset + k })
    } else if (part === 'to') editAudio(a.id, { to: Math.min(Math.max(a.to + d, a.from + 0.3), a.from + a.dur - a.offset, total) })
    else { const from = clamp(a.from + d, 0, total - (a.to - a.from)); setS((p) => {
        const list = p.audio.map((o) => (o.id === a.id ? { ...o, from, to: from + a.to - a.from } : o))
        return { ...p, audio: to?.kind === 'audio' ? toTrack(list, a.id, to.track) : list }
      }) }
  }

  const editWord = (n, change) => setWords((p) => p.map((w, i) => (i === n ? { ...w, ...change } : w)))
  // Move a whole line, or set where it starts or ends. `words` is as it was when the drag began.
  const retime = (g, part, d, to) => {
    const old = g[0].layer || 0, track = part === 'move' && to?.kind === 'cap' ? Math.min(Math.max(to.track, 0), LAYERS - 1) : old
    const first = g[0].n, last = g[g.length - 1].n, ids = new Set(g.map((w) => w.n))
    const a = words[first], b = words[last]
    const max = g[0].max
    if (part === 'move') d = Math.min(Math.max(d, -a.start), max - b.end)
    setWords(words.map((w, i) => {
      if (part === 'move') {
        if (!ids.has(i)) return w
        const moved = { ...w, start: w.start + d, end: w.end + d }
        if (track === old) return moved
        const y = Math.min(95, Math.max(5, (g[0].cap?.y ?? s.y) - (track - old) * 12))
        return { ...moved, layer: track, br: i === first, cap: { ...w.cap, y } }
      }
      if (part === 'from' && i === first) return { ...w, start: clamp(a.start + d, 0, a.end - 0.1) }
      if (part === 'to' && i === last) return { ...w, end: clamp(b.end + d, b.start + 0.1, max) }
      return w
    }))
  }
  const [zoom, setZoom] = useState(1)
  const [capLine, setCapLine] = useState(null)   // first word of the picked line
  const [scope, setScope] = useState('line')
  const line = captions().find((g) => g.some((w) => w.n === capLine))
  const oneLine = scope === 'line' && !!line
  const cs = oneLine ? capStyle(s, line) : s
  // Change one line, or all of them (which also clears that setting from every line).
  const setCap = (change, g = line) => {
    if (scope === 'line' && g) {
      const ids = new Set(g.map((w) => w.n))
      setWords((p) => p.map((w, i) => (ids.has(i) ? { ...w, cap: { ...w.cap, ...change } } : w)))
    } else {
      setS((p) => ({ ...p, ...change }))
      setWords((p) => p.map((w) => (w.cap ? { ...w, cap: Object.fromEntries(Object.entries(w.cap).filter(([k]) => !(k in change))) } : w)))
    }
  }
  const pickPreset = (id) => setCap({ preset: id, font: PRESETS[id].font, size: PRESETS[id].size, y: PRESETS[id].y, x: PRESETS[id].x ?? 50, colour: PRESETS[id].colour, ink: PRESETS[id].ink, glow: PRESETS[id].glow })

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
        v.over = s.over
        if (v.from !== s.parts || v.until !== s.end) { v.from = s.parts; v.until = s.end; v.setParts(filled(s.parts, s.end)) }
        v.tick()
        v.syncOver()
        syncAudio(v)
        if (timeRef.current) timeRef.current.textContent = `${fmt(Math.max(0, v.currentTime - s.start))} / ${fmt(s.end - s.start)}`
        playhead.current.style.left = `${(v.currentTime / (Number(playhead.current.dataset.view) || total)) * 100}%`
        paint(fxBox.current, fxCanvas.current, lookAt([...s.fx.filter((f) => !isSticker(f)), ...joins(s)], v.currentTime), v.el)
        draw(canvas.current.getContext('2d'), v.currentTime, s, caps, imgs.current, v.el || Object.assign(document.createElement('canvas'), { width: 9, height: 16, videoWidth: 9, videoHeight: 16 }))
      }
      frame = requestAnimationFrame(loop)
    }
    loop()
    return () => cancelAnimationFrame(frame)
  })

  const exportClip = async () => {
    setLink('')
    try {
      const id = await renderStart(jobId, clip, s, words, setStatus)
      setLink(await renderWait(jobId, clip, id)); setStatus('Ready')
    } catch (err) { setStatus(err.message) }
  }

  const [looks, setLooks] = useState([])
  const [look, setLook] = useState('')
  useEffect(() => { call('/looks').then((d) => setLooks(d.looks), () => {}) }, [])
  const storeLooks = (next) => { setLooks(next); call('/looks', 'PUT', next).catch((err) => setStatus(`Looks not saved: ${err.message}`)) }
  const saveLook = () => {
    const name = window.prompt('Name this Look (same name replaces it)')?.trim()
    if (name) { storeLooks([...looks.filter((l) => l.name !== name), { name, v: pickLook(s) }]); setLook(name) }
  }


  // ---------- look and layout ----------
  const [tool, setTool] = useState(clip.own ? 'moments' : 'clip')
  const [sheet, setSheet] = useState(false)   // phone: tool panel replaces the timeline while open
  const [playing, setPlaying] = useState(false)
  player.onstate = setPlaying
  useEffect(() => () => player.pause(), [])
  const busy = /^(Preparing|Uploading|Rendering)/.test(status)
  const field = 'w-full rounded-lg border border-[#2a2d32] bg-[#1f2125] px-2 py-1.5 text-sm text-ink outline-none focus:border-brass'
  const chip = 'inline-flex items-center justify-center gap-1.5 rounded-md bg-[#1f2125] px-3 py-1.5 text-xs text-ink2 hover:bg-white/10 disabled:opacity-40'
  const cap = (t) => <p className="pt-2 text-xs font-semibold text-ink">{t}</p>
  const TOOLS = [...(clip.own ? [['moments', 'Moments', Scissors]] : []), ['clip', 'Video', Scissors], ['subs', 'Captions', Subtitles], ['fx', 'Effects', Wand2], ['audio', 'Audio', Music]]
  const pick = (id) => { setTool(id); setSheet(true) }
  const select = (id, itemId) => () => { setTool(id); if (itemId) setPicked(itemId) }
  const togglePlay = () => {
    const v = video.current
    if (!v) return
    if (v.paused) v.play(); else v.pause()
  }
  useEffect(() => {
    const key = (ev) => {
      if (/INPUT|TEXTAREA|SELECT/.test(ev.target.tagName)) return
      if (ev.code === 'Space') { ev.preventDefault(); togglePlay() }
      else if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z') { ev.preventDefault(); step(ev.shiftKey ? 1 : -1) }
    }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  })

  const slider = (name, k, min, max, step = 1) => (
    <label className="block text-xs text-ink2">{name}<span className="float-right text-muted">{Number(s[k]).toFixed(step < 1 ? 1 : 0)}</span>
      <input type="range" className="w-full accent-brass" min={min} max={max} step={step} value={s[k]} onChange={set(k)} />
    </label>
  )
  const swatches = (value, onPick) => (
    <div className="flex flex-wrap gap-2">
      {Object.entries(HOOKS).map(([k, [box, ink]]) => (
        <button key={k} type="button" onClick={() => onPick(k)} aria-label={`${k} style`}
          className={`h-10 w-14 rounded-md border text-sm font-bold ${value === k ? 'border-brass ring-1 ring-brass' : 'border-white/10'}`}
          style={{ background: box || '#2a2a2e', color: ink, WebkitTextStroke: box ? undefined : '0.6px #000' }}>Aa</button>
      ))}
    </div>
  )
  const addLabel = (icon, text, input) => (
    <label className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-white/20 py-4 text-sm text-ink2 hover:border-brass hover:text-ink">
      {icon}{text}{input}
    </label>
  )
  const itemList = (type, nameOf) => s.items.filter((it) => it.type === type).map((it, i) => (
    <button key={it.id} type="button" onClick={() => setPicked(it.id)}
      className={`flex w-full items-center gap-2 rounded-md bg-[#1f2125] px-2 py-1.5 text-left text-sm text-ink2 ${picked === it.id ? 'ring-1 ring-brass' : ''}`}>
      {type === 'image' && IMGS[it.asset]?.src ? <img src={IMGS[it.asset].src} alt="" className="h-8 w-8 rounded object-contain bg-black/40" /> : null}
      <span className="truncate">{nameOf(it, i)}</span>
    </button>
  ))
  const itemPanel = (type) => item?.type === type && (
    <div className="space-y-2 rounded-lg bg-[#1f2125]/60 p-3">
      {type === 'text' && <TextPanel item={item} change={(c) => editItem(item.id, c)} />}
      {[['Size', 'size', type === 'text' ? 30 : 5, type === 'text' ? 300 : 100], ['Rotate', 'rot', -180, 180], ['Left to right', 'x', 0, 100], ['Top to bottom', 'y', 0, 100]].map(([name, k, min, max]) => (
        <label key={k} className="block text-xs text-ink2">{name}<span className="float-right text-muted">{Math.round(item[k])}</span>
          <input type="range" className="w-full accent-brass" min={min} max={max} value={item[k]} onChange={(ev) => editItem(item.id, { [k]: Number(ev.target.value) })} />
        </label>
      ))}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={chip} onClick={() => addItem({ ...item, id: `${Date.now()}`, lane: undefined, track: undefined, y: Math.min(100, item.y + 8) })}>Duplicate</button>
        <button type="button" className={chip} onClick={() => setS((p) => ({ ...p, items: toTrack(p.items, item.id, Math.max(...tracked(p.items).map((it) => it.track)) + 1) }))}>To front</button>
        <button type="button" className={`${chip} !text-danger`} onClick={() => setS((p) => ({ ...p, items: p.items.filter((it) => it.id !== item.id) }))}><Trash2 size={13} />Delete</button>
      </div>
    </div>
  )

  const addWords = (found) => setWords((w) => [...w.filter((x) => (x.src || 'main') !== 'main'), ...found])
  const panel = (
    <div className="space-y-3">
      {tool === 'moments' && <MomentsPanel own={clip.own} onWords={addWords} />}
      {tool === 'clip' && (<>
        <p className="text-xs text-muted">New videos go in at the playhead.</p>
        <div className="grid grid-cols-2 gap-1 rounded-lg bg-black/30 p-1">
          {[['over', 'Own track'], ['main', 'Main track']].map(([v, name]) => (
            <button key={v} type="button" onClick={() => setAddTo(v)} className={`rounded-md py-1.5 text-xs ${addTo === v ? 'bg-[#24262b] text-ink' : 'text-muted'}`}>{name}</button>
          ))}
        </div>
        <Clips onAdd={addPart} />
      </>)}
      {tool === 'media' && (<>
        <Library kind="image" onPick={addImage} />
        {itemList('image', (it, i) => `Image ${i + 1}`)}
      </>)}
      {tool === 'audio' && (<>
        <Library kind="audio" onPick={addAudio} />
      </>)}
      {tool === 'text' && (<>
        {addLabel(<Plus size={16} />, 'Add text', <button type="button" className="hidden" onClick={() => addItem({ type: 'text', text: 'your text', style: 'white', size: 70 })} />)}
        <TextStyles add={(look) => addItem({ type: 'text', text: 'your text', size: 90, ...look })} />
        {itemList('text', (it) => it.text)}
      </>)}
      {tool === 'subs' && (<>
        {[['mark', 'Watermark'], ['endText', 'End card words (last 3 seconds)'], ['endEmoji', 'End card emoji']].map(([key, label]) => (
          <label key={key} className="block text-xs text-ink2">{label}
            <input className="mt-1 w-full rounded-md bg-[#1f2125] px-2 py-1 text-sm text-ink" value={s[key] || ''} onChange={(ev) => setS((p) => ({ ...p, [key]: ev.target.value }))} />
          </label>))}
        <label className="flex items-center gap-2 text-xs text-ink2"><input type="checkbox" checked={!!s.film} onChange={(ev) => setS((p) => ({ ...p, film: ev.target.checked }))} /> Film lines and dust</label>
        {cap('Lines')}
        <p className="text-xs text-muted">✂ starts a new line at that word. ⤒ joins a line to the one above. Drag the green bars on the timeline to retime.</p>
        {captions().map((g, i) => (
          <div key={g[0].n} className="flex flex-wrap items-center gap-1 rounded-md bg-paper3/60 p-1.5">
            <button type="button" className="rounded bg-black/30 px-1.5 py-1 text-[11px] text-muted" title="jump here" onClick={() => { setCapLine(g[0].n); video.current.currentTime = s.start + g[0].start + 0.01 }}>{g[0].start.toFixed(1)}s</button>
            {i > 0 && <button type="button" className="px-1 text-muted" title="join with line above" onClick={() => editWord(g[0].n, { br: false })}>⤒</button>}
            {g.map((w, k) => (
              <span key={w.n} className="flex items-center">
                {k > 0 && <button type="button" className="px-1 text-muted" title="split here" onClick={() => editWord(w.n, { br: true })}>✂</button>}
                <input className={`${field} !w-20 !py-1`} value={words[w.n].word} onChange={(ev) => editWord(w.n, { word: ev.target.value })} />
              </span>
            ))}
          </div>
        ))}
      </>)}
      {tool === 'hook' && (<>
        {s.hook.trim() ? (<>
          <textarea className={field} rows={3} value={s.hook} onChange={set('hook')} />
          <button type="button" className={`${chip} !text-danger`} onClick={() => setS((p) => ({ ...p, hook: '' }))}><Trash2 size={13} />Remove hook</button>
        </>) : addLabel(<Plus size={16} />, 'Add a hook', <button type="button" className="hidden" onClick={() => setS((p) => ({ ...p, hook: clip.hooks?.[0] || 'your hook' }))} />)}
      </>)}
      {tool === 'fx' && <FxAdd s={s} setS={setS} now={() => player.currentTime} onPick={setPicked} />}
      {tool === 'looks' && (<>
        {looks.length === 0 && <p className="text-xs text-muted">No Looks yet. A Look remembers caption and hook style, so you can apply it to any clip in one tap.</p>}
        {looks.map((l) => (
          <div key={l.name} className={`flex items-center gap-2 rounded-md bg-paper3 px-3 py-2 ${look === l.name ? 'ring-1 ring-brass' : ''}`}>
            <button type="button" className="grow text-left text-sm text-ink" onClick={() => { setLook(l.name); setS((p) => ({ ...p, ...l.v })) }}>{l.name}</button>
            <button type="button" className="text-muted hover:text-danger" aria-label="delete Look" onClick={() => { storeLooks(looks.filter((x) => x.name !== l.name)); if (look === l.name) setLook('') }}><Trash2 size={14} /></button>
          </div>
        ))}
      </>)}
    </div>
  )
  const inspector = (
    <div className="space-y-3">
      {tool === 'clip' && (<>
        <p className="text-sm text-ink">Video length <b>{length.toFixed(1)} s</b></p>
        <p className="text-xs text-muted">Drag any bar left, right, up or down. Drag its white ends to trim or bring footage back. S splits the selected video.</p>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" className={chip} onClick={() => cutAt('before')}>Cut before playhead</button>
          <button type="button" className={chip} onClick={() => cutAt('after')}>Cut after playhead</button>
        </div>
        {part && (
          <div className="space-y-2 rounded-lg bg-[#1f2125]/60 p-3">
            <p className="truncate text-xs text-ink">{part.name}</p>
            <label className="flex items-center gap-2 text-xs text-ink2"><input type="checkbox" className="accent-brass" checked={s.smooth !== false} onChange={(e) => setS((p) => ({ ...p, smooth: e.target.checked }))} />Smooth joins between all shots</label>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={chip} onClick={() => changeParts((parts) => parts.map((o) => (o.id === part.id ? { ...o, fill: !o.fill } : o)))}>{part.fill ? 'Show the whole picture' : 'Fill the screen'}</button>
              <button type="button" className={chip} onClick={() => setPartId(duplicatePart(part))}>Duplicate</button>
              <button type="button" className={chip} disabled={s.parts.length < 2} onClick={() => moveVideo(part.id, 1)}>To own track</button>
              <button type="button" className={`${chip} !text-danger`} onClick={() => removePart(part.id)}><Trash2 size={13} />Delete</button>
              <button type="button" className={chip} onClick={() => changeParts((parts) => parts.map((o) => (o.id === part.id ? { ...o, z: 1, px: 50, py: 50 } : o)))}>Reset framing</button>
            </div>
            {[['Zoom', 'z', 0.5, 3, 0.05, 1], ['Move left / right', 'px', 0, 100, 1, 50], ['Move up / down', 'py', 0, 100, 1, 50], ['Speed', 'speed', 0.25, 3, 0.05, 1]].map(([name, key, min, max, step, start]) => (
              <label key={key} className="block text-xs text-ink2">{name}<span className="float-right text-muted">{part[key] ?? start}</span>
                <input type="range" className="w-full accent-brass" min={min} max={max} step={step} value={part[key] ?? start}
                  onChange={(e) => { const v = Number(e.target.value); changeParts((parts) => parts.map((o) => {
                    if (o.id !== part.id) return o
                    if (key !== 'speed') return { ...o, [key]: v }
                    const k = (o.speed || 1) / v   // same footage, new length
                    return { ...o, speed: v, in: o.in * k, out: o.out * k, dur: o.dur * k }
                  })) }} />
              </label>
            ))}
          </div>
        )}
        {layer && (
          <div className="space-y-2 rounded-lg bg-[#1f2125]/60 p-3">
            <p className="truncate text-xs text-ink">{layer.name}</p>
            {[['Size', 'size', 15, 100], ['Left to right', 'x', 0, 100], ['Top to bottom', 'y', 0, 100], ['Volume', 'vol', 0, 1, 0.1]].map(([name, k, min, max, by = 1]) => (
              <label key={k} className="block text-xs text-ink2">{name}<span className="float-right text-muted">{layer[k].toFixed(k === 'vol' ? 1 : 0)}</span>
                <input type="range" className="w-full accent-brass" min={min} max={max} step={by} value={layer[k]} onChange={(ev) => {
                  const v = Number(ev.target.value)
                  editOver(layer.id, { [k]: v })
                  // A small video leaves the main captions showing, so its own move up out of their way.
                  if (k === 'size' && v < 90 && layer.captions) showCaptions({ ...layer, size: v }, true)
                }} />
              </label>
            ))}
            <label className="flex items-center justify-between text-xs text-ink2">Show its captions
              <input type="checkbox" className="h-4 w-4 accent-brass" checked={!!layer.captions} onChange={(ev) => showCaptions(layer, ev.target.checked)} />
            </label>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={chip} onClick={() => editOver(layer.id, { fill: !layer.fill })}>{layer.fill ? 'Show the whole picture' : 'Fill the box'}</button>
              <button type="button" className={chip} onClick={() => setPartId(duplicateVideo(layer.id))}>Duplicate</button>
              <button type="button" className={chip} onClick={() => moveVideo(layer.id, -layer.track)}>To main track</button>
              <button type="button" className={`${chip} !text-danger`} onClick={() => removePart(layer.id)}><Trash2 size={13} />Delete</button>
            </div>
          </div>
        )}
        <button type="button" className={`${chip} w-full`} onClick={resetParts}>Reset to the picked cut</button>
        {cap('Fix lip sync')}
        {slider('Voice delay (ms)', 'sync', -500, 500, 10)}
        <p className="text-xs text-muted">Applied when you export, not in this preview. If the mouth lags behind the voice, move it right; if the mouth is ahead, move it left. Try 100 first.</p>
      </>)}
      {tool === 'media' && (<>
        {itemPanel('image') || <div className="py-10 text-center"><p className="text-sm font-semibold text-ink">No selection</p><p className="mt-1 text-xs text-muted">Select an image to see its settings.</p></div>}
      </>)}
      {tool === 'audio' && (<>
        {slider('Original sound', 'orig', 0, 1, 0.1)}
        {s.audio.map((a) => (
          <div key={a.id} className="space-y-1 rounded-lg bg-paper3/60 p-3">
            <p className="truncate text-xs text-ink">{a.name}</p>
            {[['Volume', 'vol', 1], ['Fade in', 'fadeIn', 5], ['Fade out', 'fadeOut', 5]].map(([name, k, max]) => (
              <label key={k} className="block text-xs text-ink2">{name}<span className="float-right text-muted">{a[k].toFixed(1)}</span>
                <input type="range" className="w-full accent-orange-400" min={0} max={max} step={0.1} value={a[k]} onChange={(ev) => editAudio(a.id, { [k]: Number(ev.target.value) })} />
              </label>
            ))}
            <button type="button" className={`${chip} !text-danger`} onClick={() => setS((p) => ({ ...p, audio: p.audio.filter((x) => x.id !== a.id) }))}><Trash2 size={13} />Remove</button>
          </div>
        ))}
      </>)}
      {tool === 'text' && (<>
        {itemPanel('text') || <div className="py-10 text-center"><p className="text-sm font-semibold text-ink">No selection</p><p className="mt-1 text-xs text-muted">Select a text to see its settings.</p></div>}
      </>)}
      {tool === 'subs' && (<>
        <label className="flex items-center justify-between text-sm text-ink">Show captions
          <input type="checkbox" className="h-4 w-4 accent-brass" checked={s.subs} onChange={set('subs')} />
        </label>
        {cap('Change')}
        <div className="grid grid-cols-2 gap-1 rounded-lg bg-black/30 p-1">
          {[['line', 'This line'], ['all', 'All captions']].map(([v, name]) => (
            <button key={v} type="button" onClick={() => setScope(v)} className={`rounded-md py-1.5 text-xs ${scope === v ? 'bg-[#24262b] text-ink' : 'text-muted'}`}>{name}</button>
          ))}
        </div>
        {scope === 'line' && <p className="text-xs text-muted">{line ? `Editing: ${line.map((w) => w.word).join(' ')}` : 'Tap a caption to style just that line. Until then, changes apply to all.'}</p>}
        {cap('Style')}
        <div className="grid grid-cols-2 gap-2">
          {Object.entries(PRESETS).filter(([id]) => id === 'stream').map(([id, p]) => (
            <button key={id} type="button" onClick={() => pickPreset(id)} style={{ fontFamily: p.font }}
              className={`rounded-lg bg-black py-3 text-sm ${id === 'invert' ? 'uppercase text-sky-200' : 'text-ink'} ${cs.preset === id ? 'ring-1 ring-brass' : ''}`}>{p.name}</button>
          ))}
        </div>
        {cap(cs.preset === 'glow' ? 'Key words (big, at the top)' : 'Key word')}
        {oneLine ? (
          <div className="flex flex-wrap gap-2">
            {line.map((w) => {
              const glow = cs.preset === 'glow'
              const on = glow ? !!cs.big?.includes(w.n) : (cs.preset === 'boxes' ? boxKey(cs, line) : cs.preset === 'reveal' ? keyWord(cs, line) : cs.em) === w.n
              const change = glow ? { big: on ? cs.big.filter((n) => n !== w.n) : [...(cs.big || []), w.n] } : { em: on ? -1 : w.n }
              return <button key={w.n} type="button" onClick={() => setCap(change)} className={`${chip} ${on ? 'ring-1 ring-brass' : ''}`}>{w.word}</button>
            })}
          </div>
        ) : <p className="text-xs text-muted">Choose This line and tap a caption to pick its key word.</p>}
        {cap('Font')}
        <div className="flex flex-wrap gap-2">
          {FONTS.map((f) => (
            <button key={f} type="button" onClick={() => setCap({ font: f })} style={{ fontFamily: f }}
              className={`rounded-md bg-[#1f2125] px-3 py-1.5 text-sm text-ink ${cs.font === f ? 'ring-1 ring-brass' : ''}`}>{f}</button>
          ))}
        </div>
        {cs.preset === 'invert' ? <p className="text-xs text-muted">Big invert takes its colour from the video, so it has no colour or glow.</p> : (<>
          {[['Text colour', 'ink'], ['Highlight colour', 'colour']].map(([name, k]) => {
            const now = k === 'ink' ? cs.ink || (cs.preset === 'yellow' ? cs.colour : '#ffffff') : cs.ink ? cs.colour : PRESETS[cs.preset].colour
            const put = (v) => setCap({ ink: cs.ink || PRESETS[cs.preset].ink, colour: cs.ink ? cs.colour : PRESETS[cs.preset].colour, [k]: v })
            return (
              <div key={k} className="space-y-2">
                {cap(name)}
                <div className="flex flex-wrap items-center gap-2">
                  {['#ffffff', '#ffe600', '#22d3ee', '#4ade80', '#f472b6', '#fb923c', '#e8402a'].map((v) => (
                    <button key={v} type="button" aria-label={v} onClick={() => put(v)} className={`h-7 w-7 rounded-full border-2 ${now === v ? 'border-brass' : 'border-white/10'}`} style={{ background: v }} />
                  ))}
                  <input type="color" value={now} onChange={(ev) => put(ev.target.value)} aria-label={`custom ${name}`} className="h-7 w-7 rounded bg-transparent" />
                </div>
              </div>
            )
          })}
          <label className="block text-xs text-ink2">Glow<span className="float-right text-muted">{Math.round((cs.glow ?? (cs.preset === 'glow' ? 1 : 0)) * 100)}%</span>
            <input type="range" className="w-full accent-brass" min={0} max={2} step={0.1} value={cs.glow ?? (cs.preset === 'glow' ? 1 : 0)} onChange={(ev) => setCap({ glow: Number(ev.target.value) })} />
          </label>
        </>)}
        {[['Size', 'size', 28, 320], ['Left to right', 'x', 0, 100], ['Top to bottom', 'y', 0, 100]].map(([name, k, min, max]) => (
          <label key={k} className="block text-xs text-ink2">{name}<span className="float-right text-muted">{Math.round(cs[k])}</span>
            <input type="range" className="w-full accent-brass" min={min} max={max} value={cs[k]} onChange={(ev) => setCap({ [k]: Number(ev.target.value) })} />
          </label>
        ))}
        {oneLine && line[0].cap && <button type="button" className={chip} onClick={() => setWords((p) => p.map((w, i) => (line.some((l) => l.n === i) ? { ...w, cap: undefined } : w)))}>Reset this line</button>}
      </>)}
      {tool === 'hook' && (<>
        {cap('Style')}
        {swatches(s.hookStyle, (k) => setS((p) => ({ ...p, hookStyle: k })))}
        {slider('Height on screen', 'hookY', 8, 85)}
        {slider('Text size', 'hookSize', 40, 100)}
        <p className="text-xs text-muted">Drag the orange bar on the timeline to choose when the hook shows and for how long.</p>
      </>)}
      {tool === 'fx' && <FxEdit s={s} setS={setS} id={picked} onPick={setPicked} />}
      {tool === 'looks' && (<>
        <button type="button" className={`${chip} w-full`} onClick={saveLook}><Plus size={13} />Save current style as a Look</button>
      </>)}
    </div>
  )

  const [muted, setMuted] = useState(false)   // preview only, never changes the export
  const stage = useRef(null)
  const seek = (t) => { if (video.current) video.current.currentTime = Math.min(Math.max(t, 0), total) }
  const selItem = (tool === 'text' && item?.type === 'text') || (tool === 'media' && item?.type === 'image')
  const selAudio = tool === 'audio' && s.audio.some((a) => a.id === picked)
  const selHook = tool === 'hook' && s.hook.trim()
  const remove = () => setS((p) => (selItem ? { ...p, items: p.items.filter((it) => it.id !== picked) }
    : selAudio ? { ...p, audio: p.audio.filter((a) => a.id !== picked) }
      : selHook ? { ...p, hook: '' } : p))
  const TITLES = { moments: ['Moments', 'Transcribe, find and cut moments'], clip: ['Video', 'Cut, reorder and add clips'], fx: ['Effects', 'Transitions, effects and stickers'], media: ['Media', 'Images on top of the video'], audio: ['Audio', 'Music and sound effects'], text: ['Text', 'Titles and labels'], subs: ['Captions', 'Edit the words and lines'], hook: ['Hook', 'The opening headline'], looks: ['Looks', 'Saved styles'] }
  const card = 'min-h-0 overflow-hidden rounded-xl border border-[#222428] bg-[#17181b]'
  const icon = (label, Icon, onClick, disabled) => (
    <button type="button" aria-label={label} title={label} onClick={onClick} disabled={disabled}
      className="shrink-0 rounded-lg p-2 text-ink2 hover:bg-white/10 disabled:opacity-30"><Icon size={17} /></button>
  )
  const divider = <span className="h-5 w-px shrink-0 bg-[#2a2d32]" />

  const timeline = (
    <Timeline {...{ s, setS, words, setWords, total, zoom, setZoom, video, playhead, step, retime, dragPart, dragOver, dragHook, dragItem, dragAudio, dragFx, changeParts, duplicateVideo, moveVideo, splitOver, removePart }}
      pickPart={(id) => { setTool('clip'); setPartId(id) }}
      addClip={() => pick('clip')}
      caps={captions()}
      pick={(id, itemId) => select(id, itemId)()}
      pickCap={(n) => { setTool('subs'); setCapLine(n) }}
      addText={() => { pick('text'); addItem({ type: 'text', text: 'your text', style: 'white', size: 70 }) }} />
  )

  const toolButton = (id, name, Icon, wide) => (
    <button key={id} type="button" onClick={() => pick(id)}
      className={`flex shrink-0 flex-col items-center gap-1.5 rounded-lg py-2.5 text-[11px] ${wide ? 'w-14 xl:w-16' : 'w-14'} ${tool === id && (wide || sheet) ? 'bg-brass/10 text-brass' : 'text-muted hover:bg-white/5 hover:text-ink'}`}>
      <Icon size={18} strokeWidth={1.6} />{name}
    </button>
  )
  const heading = (title, sub) => (
    <div className="shrink-0 border-b border-[#222428] px-4 py-3">
      <h2 className="text-sm font-semibold text-ink">{title}</h2>
      {sub && <p className="text-xs text-muted">{sub}</p>}
    </div>
  )

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-[#0f1012] font-body text-ink">
      <header className="grid shrink-0 grid-cols-[1fr_auto] items-center gap-2 border-b border-[#222428] bg-[#17181b] px-3 py-1.5 md:grid-cols-[1fr_auto_1fr]">
        <span className={`hidden truncate text-xs md:block ${saved === 'saved' ? 'text-muted' : 'text-warn'}`}>{saved}</span>
        <span className="min-w-0 truncate text-sm font-medium md:max-w-md">{clip.title}</span>
        <div className="flex items-center justify-end gap-1">
          <a href="#" aria-label="Back to clips" className="rounded-lg p-2 text-ink2 hover:bg-white/10 md:hidden"><Home size={17} /></a>
          {link ? (
            <a href={link} className="inline-flex items-center gap-1.5 rounded-lg bg-brass px-3 py-1.5 text-sm font-semibold text-brassink"><Download size={15} />Download</a>
          ) : (
            <button type="button" disabled={busy} onClick={exportClip} className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-semibold text-ink hover:bg-white/10 disabled:opacity-60"><Download size={15} />{busy ? 'Exporting' : 'Export'}</button>
          )}
        </div>
      </header>
      {(status || saved.startsWith('not') || saved.startsWith('could')) && <p className="shrink-0 bg-[#1f2125] px-3 py-1 text-center text-xs text-ink2">{status || saved}</p>}

      <div className="flex min-h-0 grow">
        <nav className="hidden w-11 shrink-0 flex-col items-center gap-1 border-r border-[#222428] bg-[#17181b] py-2 md:flex">
          <a href="#" aria-label="Back to clips" title="Back to clips" className="rounded-lg p-2 text-ink2 hover:bg-white/10"><Home size={17} /></a>
          {icon('Undo', Undo2, () => step(-1))}
          {icon('Redo', Redo2, () => step(1))}
        </nav>
        <div className="flex min-h-0 min-w-0 grow flex-col gap-2 p-2">
          <div className="flex min-h-0 grow gap-2">
            <aside className={`${card} hidden w-[290px] shrink-0 md:flex lg:w-[320px] xl:w-[380px]`}>
              <nav className="flex w-16 shrink-0 flex-col xl:w-[76px] items-center gap-1 overflow-y-auto border-r border-[#222428] py-2">{TOOLS.map(([id, name, Icon]) => toolButton(id, name, Icon, true))}</nav>
              <div className="flex min-w-0 grow flex-col">
                {heading(...TITLES[tool])}
                <div className="min-h-0 grow overflow-y-auto p-3">{panel}</div>
              </div>
            </aside>

            <main className={`${card} flex min-w-0 grow flex-col`}>
              {heading('Player')}
              <div ref={stage} className="flex min-h-0 grow justify-center bg-[#0f1012] p-2">
                <div className="relative overflow-hidden bg-black" style={{ height: '100%', aspectRatio: (s.shape || '9:16').replace(':', ' / '), maxWidth: '100%' }}>
                  <div ref={fxBox} className="absolute inset-0">
                  {[...new Set(s.parts.map(urlOf))].map((url) => (
                    <video key={url} ref={(el) => player.attach(url, el)} src={url} playsInline preload="auto" muted={muted} className="absolute inset-0 h-full w-full opacity-0"
                      onLoadedMetadata={() => player.go(player.currentTime)} />
                  ))}
                  {[...s.over].sort((a, b) => a.track - b.track).map((o) => (
                    <video key={o.id} ref={(el) => player.attachOver(o.id, el)} src={urlOf(o)} playsInline preload="auto" muted={muted} className="pointer-events-none absolute opacity-0"
                      style={{ left: `${o.x - o.size / 2}%`, top: `${o.y - o.size / 2}%`, width: `${o.size}%`, height: `${o.size}%`, objectFit: o.fill ? 'cover' : 'contain' }} />
                  ))}
                  </div>
                  <canvas ref={fxCanvas} width={270} height={H / 4} className="pointer-events-none absolute inset-0 h-full w-full" />
                  <canvas ref={canvas} width={W} height={H} className="absolute inset-0 h-full w-full cursor-pointer touch-none" onPointerDown={press} />
                </div>
              </div>
              <div className="flex shrink-0 items-center justify-center gap-2 border-t border-[#222428] px-2 py-1.5">
                <span ref={timeRef} className="mr-auto whitespace-nowrap font-mono text-xs text-ink2">0:00 / {fmt(length)}</span>
                {icon('Go to start', SkipBack, () => seek(0))}
                <button type="button" aria-label={playing ? 'Pause' : 'Play'} onClick={togglePlay} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#24262b] text-ink hover:bg-white/15">
                  {playing ? <Pause size={16} /> : <Play size={16} />}
                </button>
                {icon('Go to end', SkipForward, () => seek(s.end - 0.05))}
                <span className="ml-auto flex items-center">
                  {icon(muted ? 'Unmute preview' : 'Mute preview', muted ? VolumeX : Volume2, () => setMuted(!muted))}
                  <select aria-label="Video shape" title="Video shape" value={s.shape || '9:16'} onChange={(e) => setS((p) => ({ ...p, shape: e.target.value }))} className="rounded-lg bg-[#1f2125] px-2 py-1 text-xs text-ink2">{Object.keys(SHAPES).map((v) => <option key={v}>{v}</option>)}</select>
                  {icon('Full screen', Maximize, () => stage.current.requestFullscreen?.())}
                </span>
              </div>
            </main>

            <aside className={`${card} hidden w-64 shrink-0 flex-col lg:flex xl:w-72`}>
              {heading('Inspector', TITLES[tool][0])}
              <div className="min-h-0 grow overflow-y-auto p-3">{inspector}</div>
            </aside>
          </div>

          <div className={`${card} h-[36vh] shrink-0 md:h-[32vh]`}>
            <div className={sheet ? 'hidden h-full md:block' : 'h-full'}>{timeline}</div>
            {sheet && <div className="h-full space-y-3 overflow-y-auto p-3 md:hidden">{panel}{inspector}</div>}
          </div>
          {/* Tablet widths have no room for a third column, so the inspector sits under the timeline. */}
          <div className={`${card} hidden h-40 shrink-0 overflow-y-auto p-3 md:block lg:hidden`}>{inspector}</div>
        </div>
      </div>
      <nav className="flex shrink-0 gap-1 overflow-x-auto border-t border-[#222428] bg-[#17181b] px-2 py-1 md:hidden">
        <button type="button" onClick={() => setSheet(false)} className={`flex w-14 shrink-0 flex-col items-center gap-1.5 rounded-lg py-2.5 text-[11px] ${sheet ? 'text-muted' : 'bg-brass/10 text-brass'}`}><Layers size={18} />Timeline</button>
        {TOOLS.map(([id, name, Icon]) => toolButton(id, name, Icon, false))}
      </nav>
    </div>
  )
}
