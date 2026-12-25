// Draws one text layer, centred on 0,0. Preview and export both use it.
export const FONTS = {
  Bold: ['Montserrat', 'Anton', 'Archivo Black', 'Bebas Neue', 'Oswald', 'Poppins', 'Black Ops One', 'Bungee'],
  Clean: ['Inter', 'Nunito', 'Roboto Slab', 'Playfair Display', 'Cinzel', 'Abril Fatface'],
  Script: ['Pacifico', 'Lobster', 'Caveat', 'Dancing Script', 'Satisfy', 'Permanent Marker'],
  Fun: ['Bangers', 'Luckiest Guy', 'Shrikhand', 'Righteous', 'Creepster', 'Monoton'],
  Tech: ['Orbitron', 'Press Start 2P', 'VT323', 'Rubik Glitch', 'Special Elite'],
}
const WEIGHTS = ['Montserrat', 'Oswald', 'Poppins', 'Inter', 'Nunito', 'Roboto Slab', 'Playfair Display', 'Cinzel', 'Caveat', 'Dancing Script', 'Orbitron']
const url = 'https://fonts.googleapis.com/css2?' + Object.values(FONTS).flat().map((f) => `family=${f.replace(/ /g, '+')}${WEIGHTS.includes(f) ? ':wght@400;700' : ''}`).join('&') + '&display=swap'
let sheet
const styles = () => (sheet = sheet || new Promise((done) => {
  const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: url, onload: done, onerror: done })
  document.head.append(link)
}))
const face = (o, size) => `${o.italic ? 'italic ' : ''}${o.bold ? 700 : 400} ${size}px "${o.font}"`
const seen = new Set()
function need(o) {
  const f = face(o, 40)
  if (seen.has(f)) return
  seen.add(f)
  styles().then(() => document.fonts.load(f))
}
export const BASE = { font: 'Montserrat', bold: true, italic: false, upper: false, align: 'center', spacing: 0, leading: 1.2, fill: '#ffffff', fill2: '', hollow: false,
  strokeW: 0, stroke: '#000000', stroke2W: 0, stroke2: '#ffffff', glow: 0, glowColour: '#22d3ee', shadow: 0, shadowColour: '#000000', depth: 0, depthColour: '#7c2d12',
  box: '', boxPad: 30, radius: 24, opacity: 1, fx: 'none', amount: 1, speed: 1, anim: 'none' }
export const LOOKS = {
  Neon: { font: 'Righteous', fill: '#ffffff', glow: 1.4, glowColour: '#ff2bd6', strokeW: 3, stroke: '#ff2bd6', fx: 'flicker' },
  Glitch: { font: 'Archivo Black', upper: true, fx: 'glitch', anim: 'fade' },
  Comic: { font: 'Bangers', fill: '#ffe600', strokeW: 10, stroke2W: 8, anim: 'pop' },
  '3D block': { font: 'Anton', upper: true, fill: '#fff7ed', depth: 18, depthColour: '#ea580c', strokeW: 3 },
  Chrome: { font: 'Orbitron', fill: '#f8fafc', fill2: '#64748b', strokeW: 4, stroke: '#0f172a', shadow: 14 },
  Gold: { font: 'Cinzel', fill: '#fde68a', fill2: '#b45309', glow: 0.4, glowColour: '#f59e0b', spacing: 6 },
  Hollow: { font: 'Bebas Neue', hollow: true, strokeW: 4, stroke: '#ffffff', spacing: 8 },
  Marker: { font: 'Permanent Marker', fill: '#111111', box: '#a3e635', radius: 4 },
  Typewriter: { font: 'Special Elite', bold: false, fill: '#111111', box: '#f5f0e1', radius: 0, anim: 'type' },
  Retro: { font: 'Shrikhand', fill: '#fbbf24', depth: 10, depthColour: '#be185d', stroke2W: 4, stroke2: '#fef3c7' },
  Horror: { font: 'Creepster', fill: '#dc2626', strokeW: 5, glow: 0.8, glowColour: '#7f1d1d', fx: 'shake' },
  Rainbow: { font: 'Luckiest Guy', strokeW: 9, fx: 'rainbow', anim: 'rise' },
}
const OLD = { white: ['#fff', '#111'], black: ['#111', '#fff'], yellow: ['#ffe600', '#111'], red: ['#e11d48', '#fff'], outline: ['', '#fff'] }
function settings(it, fallback) {
  if (it.font) return { ...BASE, ...it }
  const [box, fill] = OLD[it.style] || OLD.white
  return { ...BASE, ...it, font: fallback, box, fill, strokeW: box ? 0 : it.size / 10 }
}
const rand = (n) => { const x = Math.sin(n * 127.1) * 43758.5; return x - Math.floor(x) }

export function drawText(ctx, it, t, fallback) {
  const o = settings(it, fallback), size = o.size
  need(o)
  const p = o.anim === 'none' ? 1 : Math.min(1, t / 0.4), beat = Math.floor(t * 12 * o.speed)
  let text = o.upper ? o.text.toUpperCase() : o.text
  const full = text
  if (o.anim === 'type') text = [...text].slice(0, Math.floor(t * 20 * o.speed) + 1).join('')
  ctx.save()
  ctx.font = face(o, size); ctx.textBaseline = 'middle'; ctx.textAlign = 'left'; ctx.lineJoin = 'round'
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${o.spacing}px`
  const rows = []
  for (const para of full.split('\n')) {
    let row = ''
    for (const word of para.split(' ')) {
      const next = row ? `${row} ${word}` : word
      if (row && ctx.measureText(next).width > 940) { rows.push(row); row = word } else row = next
    }
    rows.push(row)
  }
  let left = text.length
  const shown = rows.map((r) => { const part = r.slice(0, Math.max(0, left)); left -= r.length + 1; return part })
  const widths = rows.map((r) => ctx.measureText(r).width), max = Math.max(...widths, 1), lh = size * o.leading
  const x = (i) => (o.align === 'left' ? -max / 2 : o.align === 'right' ? max / 2 - widths[i] : -widths[i] / 2)
  const y = (i) => (i - (rows.length - 1) / 2) * lh
  ctx.globalAlpha = o.opacity * (o.anim === 'fade' || o.anim === 'rise' ? p : 1) * (o.fx === 'flicker' && rand(beat) < 0.15 ? 0.45 : 1)
  if (o.anim === 'pop') ctx.scale(0.5 + 0.5 * p + Math.sin(p * Math.PI) * 0.15, 0.5 + 0.5 * p + Math.sin(p * Math.PI) * 0.15)
  if (o.anim === 'rise') ctx.translate(0, (1 - p) * 80)
  if (o.fx === 'pulse') { const k = 1 + Math.sin(t * 6 * o.speed) * 0.06 * o.amount; ctx.scale(k, k) }
  if (o.fx === 'float') ctx.translate(0, Math.sin(t * 3 * o.speed) * 18 * o.amount)
  if (o.fx === 'shake') ctx.translate((rand(beat) - 0.5) * 14 * o.amount, (rand(beat + 9) - 0.5) * 14 * o.amount)
  if (o.box) { ctx.fillStyle = o.box; ctx.beginPath(); ctx.roundRect(-max / 2 - o.boxPad, y(0) - lh / 2 - o.boxPad / 4, max + o.boxPad * 2, lh * rows.length + o.boxPad / 2, o.radius); ctx.fill() }
  const each = (fn) => shown.forEach((r, i) => fn(r, x(i), y(i)))
  const stroke = (colour, w) => { ctx.strokeStyle = colour; ctx.lineWidth = w * 2; each((r, a, b) => ctx.strokeText(r, a, b)) }
  const fill = (style) => { ctx.fillStyle = style; each((r, a, b) => ctx.fillText(r, a, b)) }
  let paint = o.fill
  if (o.fill2) { paint = ctx.createLinearGradient(0, y(0) - size / 2, 0, y(rows.length - 1) + size / 2); paint.addColorStop(0, o.fill); paint.addColorStop(1, o.fill2) }
  if (o.fx === 'rainbow') paint = `hsl(${(beat * 30) % 360} 95% 62%)`
  const all = () => {
    const outer = o.stroke2W ? o.strokeW + o.stroke2W : o.strokeW
    const edge = o.stroke2W ? o.stroke2 : o.stroke
    for (let d = o.depth; d > 0; d -= 2) { ctx.save(); ctx.translate(d, d); if (outer) stroke(o.depthColour, outer); fill(o.depthColour); ctx.restore() }
    if (o.glow || o.shadow) {
      ctx.save()
      ctx.shadowColor = o.glow ? o.glowColour : o.shadowColour; ctx.shadowBlur = o.glow ? 40 * o.glow : o.shadow
      if (!o.glow) { ctx.shadowOffsetX = o.shadow / 2; ctx.shadowOffsetY = o.shadow / 2 }
      for (let n = 0; n < (o.glow > 0.7 ? 3 : 1); n++) { if (outer) stroke(edge, outer); else fill(paint) }
      ctx.restore()
    }
    if (o.stroke2W) stroke(o.stroke2, outer)
    if (o.strokeW) stroke(o.stroke, o.strokeW)
    if (!o.hollow) fill(paint)
  }
  const burst = o.fx === 'glitch' && rand(beat) < 0.55
  if (burst) {
    const a = ctx.globalAlpha, d = 12 * o.amount
    ctx.globalAlpha = a * 0.8
    ctx.save(); ctx.translate(-d, 0); fill('#00f0ff'); ctx.restore()
    ctx.save(); ctx.translate(d, 0); fill('#ff0055'); ctx.restore()
    ctx.globalAlpha = a
  }
  all()
  if (burst) for (let n = 0; n < 3; n++) {
    const h = lh * rows.length
    ctx.save(); ctx.beginPath(); ctx.rect(-600, -h / 2 + rand(beat + n) * h, 1200, h * 0.09); ctx.clip()
    ctx.translate((rand(beat * 3 + n) - 0.5) * 90 * o.amount, 0); all(); ctx.restore()
  }
  ctx.restore()
}
// Extra export frames so animated text moves in the download too.
export function textMarks(s) {
  const moving = s.items.filter((it) => it.type === 'text' && ((it.fx && it.fx !== 'none') || (it.anim && it.anim !== 'none')))
  const spans = moving.map((it) => [it.from - s.start, !it.fx || it.fx === 'none' ? Math.min(it.to - it.from, it.anim === 'type' ? it.text.length / 20 / (it.speed || 1) : 0.45) : it.to - it.from])
  const step = Math.max(0.083, spans.reduce((a, [, d]) => a + d, 0) / 500)
  return spans.flatMap(([from, d]) => Array.from({ length: Math.ceil(d / step) + 1 }, (_, i) => from + i * step))
}
export async function loadTextFonts(items) {
  await styles()
  await Promise.all(items.filter((it) => it.type === 'text' && it.font).map((it) => document.fonts.load(face({ ...BASE, ...it }, 70))))
}
