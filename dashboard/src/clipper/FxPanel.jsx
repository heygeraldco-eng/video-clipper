import { useState } from 'react'
import { Trash2 } from 'lucide-react'
import { KINDS, COMBOS, TONE_LIST, make } from './fx'
import { offsets, tracked } from './sequence'

const chip = 'inline-flex items-center justify-center gap-1.5 rounded-md bg-[#1f2125] px-3 py-1.5 text-xs text-ink2 hover:bg-white/10 disabled:opacity-40'
const title = (t) => <p className="pt-2 text-xs font-semibold text-ink">{t}</p>

// Where one picture changes to another: joins on the main track and where added videos start.
const cutsOf = (s) => [...new Set([...offsets(s.parts).slice(1, -1), ...s.over.map((o) => o.from)].map((t) => Math.round(t * 100) / 100))].filter((t) => t > 0.1 && t < s.end - 0.1).sort((a, b) => a - b)

// The whole edit in one tap: full screen, film colour, a slow push on every shot, a transition on every other cut.
function cinematic(s) {
  const parts = s.parts.map((p) => ({ ...p, fill: true }))
  const all = (kind, extra) => ({ ...make(kind, 0, s.end), from: 0, to: s.end, ...extra })
  const edges = [0, ...cutsOf(s), s.end]
  const shots = edges.slice(0, -1).map((from, i) => ({ ...make('push', from, s.end), id: `push${i}-${Date.now()}`, from, to: edges[i + 1] }))
  const kinds = ['whip', 'zoomThrough', 'flashWhite']
  const joins = cutsOf(s).filter((_, i) => i % 2 === 0).map((c, i) => {
    const kind = kinds[i % kinds.length]
    return { ...make(kind, c, s.end), id: `join${i}-${Date.now()}`, k: 0.8 }
  })
  return { ...s, parts, fx: insert([], [all('crop'), all('grade', { tone: 'cine' }), all('vignette', { k: 0.35 }), ...shots, ...joins]) }
}

// New bars go on the first track where they do not cover another one.
function insert(list, items) {
  const all = tracked(list)
  for (const f of items) {
    let k = 0
    while (all.some((o) => o.track === k && o.from < f.to - 0.01 && o.to > f.from + 0.01)) k += 1
    all.push({ ...f, track: k })
  }
  return all
}

export function FxAdd({ s, setS, now, onPick }) {
  const add = (items) => { setS((p) => ({ ...p, fx: insert(p.fx || [], items) })); if (items[0]) onPick(items[0].id) }
  const cuts = cutsOf(s)
  // A transition snaps to a cut within a second of the playhead.
  const place = (kind) => {
    const t = now(), near = cuts.filter((c) => Math.abs(c - t) < 1).sort((a, b) => Math.abs(a - t) - Math.abs(b - t))[0]
    add([make(kind, KINDS[kind].group === 'Transitions' && near !== undefined ? near : t, s.end)])
  }
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted">Tap to add at the playhead. Each one is a bar on the timeline: move it, stretch it, or change it on the right.</p>
      {['Transitions', 'Effects', 'Stickers'].map((group) => (
        <div key={group} className="space-y-1">
          {title(group)}
          <div className="grid grid-cols-2 gap-1">
            {Object.entries(KINDS).filter(([, k]) => k.group === group).map(([id, k]) => <button key={id} type="button" className={chip} onClick={() => place(id)}>{k.name}</button>)}
          </div>
        </div>
      ))}
      {title('Templates')}
      <button type="button" className={`${chip} w-full`} onClick={() => { if (!s.fx?.length || window.confirm('Replace the effects on this video?')) setS(cinematic) }}>Cinematic action</button>
      <p className="text-xs text-muted">Cut and order your shots on the beat first, then tap. It replaces the current effects.</p>
      {title('Ready mixes')}
      <div className="grid gap-1">
        {COMBOS.map(([name, parts]) => (
          <button key={name} type="button" className={chip} onClick={() => { const t = now(); add(parts.map(([kind, after, extra]) => ({ ...make(kind, t + after + KINDS[kind].dur * (KINDS[kind].lead || 0), s.end), ...extra }))) }}>{name}</button>
        ))}
      </div>
    </div>
  )
}

export function FxEdit({ s, setS, id, onPick }) {
  const [typed, setTyped] = useState(null)
  const f = (s.fx || []).find((o) => o.id === id)
  if (!f) return <p className="text-xs text-muted">Pick a bar on the timeline, or add one from the list.</p>
  const k = KINDS[f.kind]
  const edit = (change) => setS((p) => ({ ...p, fx: p.fx.map((o) => (o.id === id ? { ...o, ...change } : o)) }))
  const slider = (name, value, min, max, step, set) => (
    <label key={name} className="block text-xs text-ink2">{name}<span className="float-right text-muted">{Math.round(value * 100) / 100}</span>
      <input type="range" className="w-full accent-brass" min={min} max={max} step={step} value={value} onChange={(ev) => set(Number(ev.target.value))} />
    </label>
  )
  const cuts = cutsOf(s)
  const everyCut = () => setS((p) => {
    const same = (p.fx || []).filter((o) => o.kind !== f.kind), len = f.to - f.from
    const copies = cuts.map((c, i) => { const from = Math.max(0, c - len * (k.lead || 0)); return { ...f, id: `${f.id}-${i}`, track: undefined, from, to: Math.min(p.end, from + len) } })
    onPick(copies[0].id)
    return { ...p, fx: insert(same, copies) }
  })
  return (
    <div className="space-y-2">
      <p className="text-sm text-ink">{k.name}</p>
      {slider('Length (s)', f.to - f.from, 0.1, Math.max(8, f.to - f.from), 0.05, (v) => edit({ to: Math.min(s.end, f.from + v) }))}
      {k.fields.map((o) => slider(o.label, f[o.key], o.min, o.max, o.step, (v) => edit({ [o.key]: v })))}
      {f.tone && <div className="grid grid-cols-2 gap-1">{TONE_LIST.map(([v, name]) => <button key={v} type="button" className={`${chip} ${f.tone === v ? 'ring-1 ring-brass' : ''}`} onClick={() => edit({ tone: v })}>{name}</button>)}</div>}
      {k.choices && <div className="flex flex-wrap gap-1">{k.choices.map((e) => <button key={e} type="button" className={`${chip} text-lg ${f.text === e ? 'ring-1 ring-brass' : ''}`} onClick={() => edit({ text: e })}>{e}</button>)}</div>}
      {f.text !== undefined && (
        <input className="w-full rounded-lg border border-[#2a2d32] bg-[#1f2125] px-2 py-1.5 text-sm text-ink outline-none focus:border-brass" aria-label="Sticker text" maxLength={40}
          value={typed?.id === id ? typed.v : f.text} onChange={(ev) => { setTyped({ id, v: ev.target.value }); edit({ text: ev.target.value }) }} />
      )}
      {f.color && <label className="flex items-center justify-between text-xs text-ink2">Colour<input type="color" value={f.color} onChange={(ev) => edit({ color: ev.target.value })} /></label>}
      <div className="flex flex-wrap gap-2">
        {k.group === 'Transitions' && <button type="button" className={chip} disabled={!cuts.length} onClick={everyCut}>Put on every cut ({cuts.length})</button>}
        <button type="button" className={chip} onClick={() => { const len = f.to - f.from, from = Math.min(f.to, s.end - 0.2), nid = `${Date.now()}`; setS((p) => ({ ...p, fx: insert(p.fx, [{ ...f, id: nid, from, to: Math.min(p.end, from + len) }]) })); onPick(nid) }}>Duplicate</button>
        <button type="button" className={`${chip} !text-danger`} onClick={() => setS((p) => ({ ...p, fx: p.fx.filter((o) => o.id !== id) }))}><Trash2 size={13} />Delete</button>
      </div>
    </div>
  )
}
