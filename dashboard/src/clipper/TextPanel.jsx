import { useEffect, useState } from 'react'
import { BASE, FONTS, LOOKS, loadTextFonts } from './textfx'

const box = 'rounded-md bg-[#1f2125] px-2.5 py-1.5 text-xs text-ink2 hover:bg-white/10'
const on = (v) => `${box} ${v ? 'ring-1 ring-brass' : ''}`
const useFonts = () => useEffect(() => { loadTextFonts([]) }, [])

export function TextStyles({ add }) {
  useFonts()
  return (
    <div className="grid grid-cols-2 gap-2">
      {Object.entries(LOOKS).map(([name, v]) => (
        <button key={name} type="button" onClick={() => add({ ...BASE, ...v })} className="rounded-lg bg-black py-3 text-base hover:ring-1 hover:ring-brass"
          style={{ fontFamily: v.font, color: v.hollow ? 'transparent' : v.box || v.fill || '#fff', WebkitTextStroke: v.hollow ? '1px #fff' : undefined, textShadow: v.glow ? `0 0 10px ${v.glowColour}` : v.depth ? `3px 3px 0 ${v.depthColour}` : undefined }}>{name}</button>
      ))}
    </div>
  )
}

export default function TextPanel({ item, change }) {
  useFonts()
  const [group, setGroup] = useState('Bold')
  const v = { ...BASE, ...item }
  // The first edit of an older text gives it a font, which switches it to these settings.
  const set = (c) => change(item.font ? c : { ...BASE, ...c })
  const slide = (name, k, min, max, step = 1) => (
    <label className="block text-xs text-ink2">{name}<span className="float-right text-muted">{v[k]}</span>
      <input type="range" className="w-full accent-brass" min={min} max={max} step={step} value={v[k]} onChange={(e) => set({ [k]: Number(e.target.value) })} />
    </label>
  )
  const colour = (name, k, off) => (
    <div className="flex items-center justify-between text-xs text-ink2">{name}
      <span className="flex items-center gap-2">
        {off && v[k] ? <button type="button" className={box} onClick={() => set({ [k]: '' })}>Off</button> : null}
        <input type="color" aria-label={name} value={v[k] || '#000000'} onChange={(e) => set({ [k]: e.target.value })} className="h-7 w-9 rounded bg-transparent" />
      </span>
    </div>
  )
  const picks = (k, list) => <div className="flex flex-wrap gap-1.5">{list.map(([val, name]) => <button key={val} type="button" className={on(v[k] === val)} onClick={() => set({ [k]: val })}>{name}</button>)}</div>
  const section = (name, body, open) => (
    <details open={open} className="rounded-lg border border-[#2a2d32] px-2.5 py-2">
      <summary className="cursor-pointer text-xs font-semibold text-ink">{name}</summary>
      <div className="mt-2 space-y-2">{body}</div>
    </details>
  )
  return (
    <div className="space-y-2">
      <textarea className="w-full rounded-lg border border-[#2a2d32] bg-[#1f2125] px-2 py-1.5 text-sm text-ink outline-none focus:border-brass" rows={2} value={item.text} onChange={(e) => change({ text: e.target.value })} />
      {section('Font', <>
        <div className="flex flex-wrap gap-1.5">{Object.keys(FONTS).map((g) => <button key={g} type="button" className={on(group === g)} onClick={() => setGroup(g)}>{g}</button>)}</div>
        <div className="grid grid-cols-2 gap-1.5">{FONTS[group].map((f) => <button key={f} type="button" className={`${on(v.font === f)} truncate !text-sm`} style={{ fontFamily: f }} onClick={() => set({ font: f })}>{f}</button>)}</div>
        <div className="flex flex-wrap gap-1.5">
          {[['bold', 'Bold'], ['italic', 'Italic'], ['upper', 'CAPS'], ['hollow', 'Hollow']].map(([k, name]) => <button key={k} type="button" className={on(v[k])} onClick={() => set({ [k]: !v[k] })}>{name}</button>)}
        </div>
        {picks('align', [['left', 'Left'], ['center', 'Centre'], ['right', 'Right']])}
        {slide('Letter spacing', 'spacing', -5, 40)}{slide('Line height', 'leading', 0.8, 2, 0.05)}{slide('Opacity', 'opacity', 0.1, 1, 0.05)}
      </>, true)}
      {section('Fill', <>{colour('Colour', 'fill')}{colour('Gradient to', 'fill2', true)}</>)}
      {section('Strokes', <>{slide('Stroke', 'strokeW', 0, 30)}{colour('Stroke colour', 'stroke')}{slide('Outer stroke', 'stroke2W', 0, 30)}{colour('Outer colour', 'stroke2')}</>)}
      {section('Glow, shadow, 3D', <>{slide('Glow', 'glow', 0, 2, 0.1)}{colour('Glow colour', 'glowColour')}{slide('Shadow', 'shadow', 0, 40)}{colour('Shadow colour', 'shadowColour')}{slide('3D depth', 'depth', 0, 40)}{colour('3D colour', 'depthColour')}</>)}
      {section('Background', <>{colour('Box colour', 'box', true)}{slide('Padding', 'boxPad', 0, 80)}{slide('Roundness', 'radius', 0, 80)}</>)}
      {section('Effects and animation', <>
        {picks('fx', [['none', 'None'], ['glitch', 'Glitch'], ['flicker', 'Flicker'], ['shake', 'Shake'], ['pulse', 'Pulse'], ['float', 'Float'], ['rainbow', 'Rainbow']])}
        {slide('Strength', 'amount', 0.2, 3, 0.1)}{slide('Speed', 'speed', 0.25, 3, 0.25)}
        <p className="text-xs text-muted">Entrance</p>
        {picks('anim', [['none', 'None'], ['fade', 'Fade'], ['pop', 'Pop'], ['rise', 'Rise'], ['type', 'Typewriter']])}
      </>)}
    </div>
  )
}
