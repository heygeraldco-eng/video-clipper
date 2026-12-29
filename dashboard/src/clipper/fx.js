// Effects, transitions and stickers. Each is one bar on the timeline: { id, kind, from, to, track, ...settings }.
// The same numbers drive the preview and the export: look(t) here, applied by fx.py on the server.

const TONES = {   // colour, strength of the wash, saturation, contrast, brightness, sepia
  red: { label: 'Red drama', tint: [170, 0, 10], a: 0.42, sat: 0.8, con: 1.15, bri: 0.92 },
  gold: { label: 'Warm gold', tint: [255, 170, 40], a: 0.14, sat: 1.1, sepia: 0.3 },
  cine: { label: 'Deep cinema', sat: 0.95, cine: 1 },
  cold: { label: 'Cold blue', tint: [30, 110, 255], a: 0.14, sat: 1.05, con: 1.08 },
  bw: { label: 'Black & white', sat: 0, con: 1.15 },
  old: { label: 'Old film', sepia: 0.8, con: 0.95 },
  vivid: { label: 'Vivid', sat: 1.45, con: 1.12, bri: 1.03 },
}
export const TONE_LIST = Object.entries(TONES).map(([id, t]) => [id, t.label])

const S = (key, label, min, max, step, value) => ({ key, label, min, max, step, value })
const strength = S('k', 'Strength', 0.2, 2, 0.1, 1)
const focus = [S('x', 'Focus left to right', 0, 100, 1, 50), S('y', 'Focus top to bottom', 0, 100, 1, 40)]
const spot = (y, size) => [S('x', 'Left to right', 0, 100, 1, 50), S('y', 'Top to bottom', 0, 100, 1, y), S('size', 'Size', 8, 100, 1, size)]

export const KINDS = {
  flashColor: { group: 'Transitions', name: 'Colour flash', dur: 0.35, lead: 0, fields: [strength], color: '#c8000a' },
  flashWhite: { group: 'Transitions', name: 'White flash', dur: 0.4, lead: 0.5, fields: [strength] },
  zoomThrough: { group: 'Transitions', name: 'Zoom blur', dur: 0.4, lead: 0.5, fields: [strength, ...focus] },
  whip: { group: 'Transitions', name: 'Whip', dur: 0.35, lead: 0.5, fields: [strength] },
  dip: { group: 'Transitions', name: 'Dip to black', dur: 0.5, lead: 0.5, fields: [strength] },
  crop: { group: 'Effects', name: 'Crop black bars', dur: 3, fields: [S('size', 'Zoom', 100, 170, 1, 135)] },
  punch: { group: 'Effects', name: 'Punch zoom', dur: 1.2, fields: [strength, ...focus] },
  push: { group: 'Effects', name: 'Slow push', dur: 3, fields: [strength, ...focus] },
  shake: { group: 'Effects', name: 'Shake', dur: 0.6, fields: [strength] },
  grade: { group: 'Effects', name: 'Colour mood', dur: 2, fields: [strength], tone: 'red' },
  blur: { group: 'Effects', name: 'Blur', dur: 1, fields: [strength] },
  vignette: { group: 'Effects', name: 'Dark edges', dur: 2, fields: [strength] },
  frame: { group: 'Effects', name: 'Blurred frame', dur: 3, fields: [S('size', 'Picture height', 25, 90, 1, 45)] },
  circle: { group: 'Stickers', name: 'Circle', dur: 1.5, fields: spot(45, 35), color: '#ff1f1f' },
  arrow: { group: 'Stickers', name: 'Arrow', dur: 1.5, fields: [...spot(30, 18), S('rot', 'Turn', -180, 180, 5, 0)], color: '#ff1f1f' },
  emoji: { group: 'Stickers', name: 'Emoji', dur: 1.5, fields: spot(52, 20), text: '💀', choices: ['💀', '😭', '😂', '❓', '💧', '🔥', '😳', '🤯', '👀', '💯'] },
  label: { group: 'Stickers', name: 'Action label', dur: 1.8, fields: spot(20, 30), text: '*LANDED*', color: '#7dff3a' },
  badge: { group: 'Stickers', name: 'Banner', dur: 2.5, fields: spot(50, 30), text: 'LAST CHANCE •••', color: '#b3121f' },
}
export const isSticker = (f) => KINDS[f.kind].group === 'Stickers'

export function make(kind, at, end) {
  const k = KINDS[kind], from = Math.max(0, Math.min(at - k.dur * (k.lead || 0), end - 0.2))
  const f = { id: `${Date.now()}${Math.floor(Math.random() * 1e4)}`, kind, from, to: Math.min(end, from + k.dur) }
  k.fields.forEach((o) => { f[o.key] = o.value })
  for (const key of ['color', 'text', 'tone']) if (k[key]) f[key] = k[key]
  return f
}

export const COMBOS = [
  ['Dramatic moment', [['punch', 0], ['grade', 0, { tone: 'red', k: 1 }], ['vignette', 0]]],
  ['Shock', [['flashWhite', 0], ['shake', 0], ['emoji', 0.1, { text: '💀' }]]],
  ['Caught it', [['punch', 0, { k: 1.5 }], ['circle', 0], ['label', 0, { text: '*WAIT WHAT?!*', color: '#ff2a2a' }]]],
]

const clamp = (v) => Math.min(1, Math.max(0, v))
const bell = (p) => Math.sin(Math.PI * clamp(p))
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
export const NEUTRAL = { z: 1, ox: 50, oy: 50, dx: 0, dy: 0, blur: 0, bri: 1, con: 1, sat: 1, sep: 0, r: 0, g: 0, b: 0, a: 0, vig: 0, frame: 0, cine: 0 }

// How the picture should look at time t. dx, dy, ox, oy are percentages; blur is in pixels of a 1080 wide video.
export function look(list, t) {
  const v = { ...NEUTRAL }
  let widest = 1
  const zoom = (z, f) => { v.z *= z; if (z > widest) { widest = z; v.ox = f.x ?? 50; v.oy = f.y ?? 50 } }
  const tint = (color, a) => { if (a > v.a) { [v.r, v.g, v.b] = color; v.a = clamp(a) } }
  const blur = (n) => { v.blur = Math.max(v.blur, n) }
  for (const f of list) {
    if (t < f.from || t >= f.to || !KINDS[f.kind]) continue
    const p = (t - f.from) / (f.to - f.from), k = f.k ?? 1, q = 1 - p
    if (f.kind === 'flashColor') { tint(rgb(f.color), 0.85 * k * q ** 1.4); blur(22 * q * k); zoom(1 + 0.15 * q * k, {}) }
    else if (f.kind === 'flashWhite') { tint([255, 255, 255], bell(p) ** 1.5 * k); v.bri *= 1 + 0.6 * bell(p) * k; blur(26 * bell(p) * k) }
    else if (f.kind === 'zoomThrough') { zoom(1 + 0.55 * bell(p) * k, f); blur(30 * bell(p) * k) }
    else if (f.kind === 'whip') { v.dx += (p < 0.5 ? -p : 1 - p) * 60 * k; zoom(1 + 0.6 * bell(p) * k, {}); blur(36 * bell(p) * k) }
    else if (f.kind === 'dip') tint([0, 0, 0], bell(p) * k)
    else if (f.kind === 'crop') zoom(f.size / 100, { x: 50, y: 50 })
    else if (f.kind === 'punch') { const e = clamp(Math.min(t - f.from, f.to - t) / 0.12); zoom(1 + 0.22 * k * (1 - (1 - e) ** 3), f) }
    else if (f.kind === 'push') zoom(1 + 0.18 * k * p, f)
    else if (f.kind === 'shake') { const d = (1 - p * 0.6) * k; v.dx += Math.sin(t * 83) * 2.2 * d; v.dy += Math.cos(t * 97) * 1.6 * d; zoom(1 + 0.07 * k, {}) }
    else if (f.kind === 'grade') {
      const c = TONES[f.tone] || TONES.red, e = clamp(Math.min(t - f.from, f.to - t) / 0.15) * k, mix = (x) => 1 + ((x ?? 1) - 1) * e
      v.sat *= Math.max(0, mix(c.sat)); v.con *= mix(c.con); v.bri *= mix(c.bri); v.sep = Math.max(v.sep, clamp((c.sepia || 0) * e)); v.cine = Math.max(v.cine, clamp((c.cine || 0) * e))
      if (c.tint) tint(c.tint, c.a * e)
    } else if (f.kind === 'blur') blur(24 * k * clamp(Math.min(t - f.from, f.to - t) / 0.2))
    else if (f.kind === 'vignette') v.vig = Math.max(v.vig, clamp(0.65 * k * Math.min(1, (t - f.from) / 0.2, (f.to - t) / 0.2)))
    else if (f.kind === 'frame') v.frame = f.size
  }
  return v
}

// One row for every 1/30 s that is not plain, for the server.
export function rows(list, end) {
  const out = []
  if (!list.some((f) => !isSticker(f))) return out
  const effects = list.filter((f) => !isSticker(f))
  for (let n = 0; n / 30 < end; n += 1) {
    const v = look(effects, n / 30 + 0.001)
    if (Object.keys(NEUTRAL).some((k) => k !== 'ox' && k !== 'oy' && v[k] !== NEUTRAL[k])) {
      out.push([n, v.z, v.ox, v.oy, v.dx, v.dy, v.blur, v.bri, v.con, v.sat, v.sep, v.r, v.g, v.b, v.a, v.vig, v.frame, v.cine].map((x) => Math.round(x * 1000) / 1000))
    }
  }
  return out
}

// Deep cinema colour, measured from the reference: crushed blacks, olive-warm middle, gold highlights.
// Output for inputs 0, 0.1, 0.25, 0.5, 0.75, 1. fx.py holds the same numbers.
const CURVE_AT = [0, 0.1, 0.25, 0.5, 0.75, 1]
const CURVES = { R: [0, 0.045, 0.18, 0.53, 0.82, 1], G: [0, 0.045, 0.175, 0.5, 0.8, 0.97], B: [0, 0.025, 0.12, 0.39, 0.7, 0.9] }
const lerp = (x, ys) => { const i = Math.max(1, CURVE_AT.findIndex((a) => a >= x)); return ys[i - 1] + ((ys[i] - ys[i - 1]) * (x - CURVE_AT[i - 1])) / (CURVE_AT[i] - CURVE_AT[i - 1]) }
function cineFilter(k) {
  let svg = document.getElementById('cine-svg')
  if (!svg) {
    svg = document.body.appendChild(document.createElementNS('http://www.w3.org/2000/svg', 'svg'))
    svg.id = 'cine-svg'; svg.style.cssText = 'position:absolute;width:0;height:0'
    svg.innerHTML = '<filter id="cine" color-interpolation-filters="sRGB"><feComponentTransfer><feFuncR type="table"/><feFuncG type="table"/><feFuncB type="table"/></feComponentTransfer></filter>'
  }
  for (const c of 'RGB') {
    const table = Array.from({ length: 21 }, (_, i) => (i / 20 + (lerp(i / 20, CURVES[c]) - i / 20) * k).toFixed(4)).join(' ')
    const el = svg.querySelector(`feFunc${c}`)
    if (el.getAttribute('tableValues') !== table) el.setAttribute('tableValues', table)
  }
  return 'url(#cine)'
}

// The preview: moves and filters the video box, and paints wash, edges and blurred frame on its own canvas.
export function paint(box, canvas, v, source) {
  if (!box || !canvas) return
  box.style.transformOrigin = `${v.ox}% ${v.oy}%`
  box.style.transform = v.z !== 1 || v.dx || v.dy ? `translate(${v.dx}%, ${v.dy}%) scale(${v.z})` : ''
  const px = (v.blur * box.clientWidth) / 1080
  const filter = [v.bri !== 1 && `brightness(${v.bri})`, v.con !== 1 && `contrast(${v.con})`, v.sat !== 1 && `saturate(${v.sat})`, v.sep && `sepia(${v.sep})`, v.cine && cineFilter(v.cine), px && `blur(${px}px)`].filter(Boolean).join(' ')
  box.style.filter = filter
  const c = canvas.getContext('2d'), W = canvas.width, H = canvas.height
  c.clearRect(0, 0, W, H)
  if (v.frame && source?.videoWidth) {
    // the whole picture, blurred and dimmed, with a sharp strip of it across the middle
    const small = paint.small || (paint.small = document.createElement('canvas'))
    small.width = 27; small.height = 48
    small.getContext('2d').drawImage(source, 0, 0, 27, 48)
    c.drawImage(small, 0, 0, W, H)
    c.fillStyle = 'rgba(0,0,0,.3)'; c.fillRect(0, 0, W, H)
    const h = (H * v.frame) / 100, sh = (source.videoHeight * v.frame) / 100
    c.drawImage(source, 0, (source.videoHeight - sh) / 2, source.videoWidth, sh, 0, (H - h) / 2, W, h)
  }
  if (v.a) { c.fillStyle = `rgba(${v.r},${v.g},${v.b},${v.a})`; c.fillRect(0, 0, W, H) }
  if (v.vig) {
    c.save(); c.scale(W / 2, H / 2); c.translate(1, 1)
    const g = c.createRadialGradient(0, 0, 0.45, 0, 0, 1.35)
    g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, `rgba(0,0,0,${v.vig})`)
    c.fillStyle = g; c.fillRect(-1, -1, 2, 2); c.restore()
  }
}

const pop = (age) => { const p = clamp(age / 0.22); return p < 1 ? 1 + 2.7 * (p - 1) ** 3 + 1.7 * (p - 1) ** 2 : 1 }
// Times the export needs a new overlay picture for.
export const stickerMarks = (list) => list.filter(isSticker).flatMap((f) => {
  const out = [f.from, f.to]
  for (let t = f.from; t < Math.min(f.from + 0.4, f.to); t += 1 / 30) out.push(t)
  if (f.kind === 'arrow') for (let t = f.from + 0.4; t < f.to; t += 0.1) out.push(t)
  return out
})

export function drawStickers(ctx, list, t, W, H) {
  for (const f of list) {
    if (!isSticker(f) || t < f.from || t >= f.to) continue
    const age = t - f.from, size = (W * f.size) / 100
    ctx.save()
    ctx.translate((W * f.x) / 100, (H * f.y) / 100)
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineCap = 'round'; ctx.lineJoin = 'round'
    if (f.kind === 'circle') {   // draws itself, a little past the full turn like a pen
      ctx.strokeStyle = f.color; ctx.lineWidth = 12; ctx.shadowColor = f.color; ctx.shadowBlur = 18
      ctx.beginPath(); ctx.ellipse(0, 0, size / 2, size / 2, -0.3, -1.9, -1.9 + Math.PI * 2.15 * clamp(age / 0.35)); ctx.stroke()
    } else if (f.kind === 'arrow') {
      ctx.rotate((f.rot * Math.PI) / 180); ctx.scale((size / 100) * pop(age), (size / 100) * pop(age))
      ctx.translate(0, Math.sin(age * 9) * 9)
      ctx.beginPath()
      ;[[-18, -60], [18, -60], [18, 0], [46, 0], [0, 58], [-46, 0], [-18, 0]].forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)))
      ctx.closePath(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 9; ctx.stroke(); ctx.fillStyle = f.color; ctx.fill()
    } else {
      ctx.scale(pop(age), pop(age))
      if (f.kind === 'emoji') { ctx.font = `${size}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`; ctx.fillText(f.text, 0, 0) }
      else {
        const px = size * 0.22
        ctx.font = `italic 900 ${px}px "Inter", sans-serif`
        const wide = ctx.measureText(f.text).width, fit = Math.min(1, (W - 60) / (wide + px))
        ctx.scale(fit, fit)
        if (f.kind === 'badge') {
          ctx.fillStyle = f.color
          ctx.beginPath(); [[-wide / 2 - px * 0.5, -px * 0.75], [wide / 2 + px * 0.8, -px * 0.75], [wide / 2 + px * 0.5, px * 0.75], [-wide / 2 - px * 0.8, px * 0.75]].forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.fill()
          ctx.fillStyle = '#fff'
        } else {
          ctx.strokeStyle = 'rgba(0,0,0,.85)'; ctx.lineWidth = px * 0.18; ctx.strokeText(f.text, 0, 0)
          ctx.fillStyle = f.color; ctx.shadowColor = f.color; ctx.shadowBlur = px * 0.35
        }
        ctx.fillText(f.text, 0, 0)
      }
    }
    ctx.restore()
  }
}
