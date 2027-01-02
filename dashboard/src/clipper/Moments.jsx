import { useEffect, useState } from 'react'
import { Copy, FileText, Loader2, Plus, Scissors, Trash2 } from 'lucide-react'
import { api, ownWords } from './api'

const hms = (t) => new Date(t * 1000).toISOString().slice(11, 19)
const secs = (t) => t.split(':').reduce((n, x) => n * 60 + Number(x), 0)
const read = (key) => { try { return JSON.parse(localStorage.getItem(key)) } catch { return null } }
const write = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)) } catch { /* private window */ } }
const BIN = 'rounded-lg p-2 text-muted hover:bg-danger/15 hover:text-danger'
const MAIN = 'inline-flex items-center justify-center gap-1.5 rounded-lg bg-brass px-4 py-2 text-sm font-semibold text-brassink disabled:opacity-50'
const BTN = 'inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#1f2125] px-3 py-1.5 text-xs text-ink2 hover:bg-white/10 disabled:opacity-40'
const FIELD = 'w-full min-w-0 rounded-lg border border-[#2a2d32] bg-[#1f2125] px-3 py-2 text-sm text-ink outline-none focus:border-brass'
const PROMPT = 'These are timestamped lines from a stream. Pick the best moments for short clips. Reply only with lines like: HH:MM:SS - HH:MM:SS | title'

// One block of transcript per hour, small enough to paste into an AI.
function blocks(words) {
  const lines = []
  for (const w of words) {
    const last = lines[lines.length - 1]
    if (last && w.start - last.start < 8) last.text += ` ${w.word}`
    else lines.push({ start: w.start, text: w.word })
  }
  const hours = []
  for (const l of lines) (hours[Math.floor(l.start / 3600)] ||= []).push(`[${hms(l.start)}] ${l.text}`)
  return hours
}

function Transcribe({ own, onWords, onError }) {
  const [words, setWords] = useState(null)
  const [status, setStatus] = useState('')
  useEffect(() => { api(`/own/${own}/words`).then((d) => setWords(d.words || []), onError) }, [own, onError])
  const start = async () => {
    setStatus('Starting')
    try {
      const found = await ownWords(own, setStatus)
      setWords(found)
      onWords(found)
      setStatus(found.length ? '' : 'Still working. Come back later and open this tab again.')
    } catch (err) { setStatus(''); onError(err) }
  }
  if (!words) return <Loader2 className="animate-spin text-muted" />
  return (
    <div className="space-y-2">
      {!words.length && <button type="button" className={MAIN} disabled={status === 'Starting' || status.startsWith('Transcribing')} onClick={start}><FileText size={16} /> Transcribe this video</button>}
      {status && <p className="text-sm text-muted">{status}</p>}
      {blocks(words).map((lines, h) => lines && (
        <button key={h} type="button" className={BTN} onClick={() => navigator.clipboard.writeText(`${PROMPT}\n\n${lines.join('\n')}`).then(() => setStatus(`Hour ${h + 1} copied`), onError)}><Copy size={13} /> Copy hour {h + 1} for AI</button>
      ))}
    </div>
  )
}

function Moments({ own, onError }) {
  const [list, setList] = useState(() => read(`moments:${own}`) || [])
  const [text, setText] = useState('')
  const keep = (next) => { setList(next); write(`moments:${own}`, next) }
  const add = () => {
    const found = [...text.matchAll(/(\d+:\d\d:\d\d)\s*[-–]\s*(\d+:\d\d:\d\d)[ \t]*(?:\|[ \t]*(.*))?/g)]
      .map((m) => ({ a: secs(m[1]), b: secs(m[2]), title: (m[3] || 'Moment').trim() })).filter((m) => m.b > m.a)
    if (!found.length) return onError(new Error('No moments found. Use lines like 00:12:35 - 00:13:20 | title'))
    keep([...new Map([...list, ...found].map((m) => [m.a, m])).values()].sort((x, y) => x.a - y.a))
    setText('')
  }
  return (
    <div className="space-y-2">
      <a className={BTN} href={`#editor/${own}/0`}><Scissors size={13} /> Whole video on the timeline</a>
      <textarea className={FIELD} rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder="Paste moments: 00:12:35 - 00:13:20 | title" />
      <button type="button" className={BTN} onClick={add}><Plus size={13} /> Add moments</button>
      {list.map((m) => (
        <div key={m.a} className="flex items-center gap-2 text-sm text-ink2">
          <a className={BTN} href={`#editor/${own}/${Math.floor(m.a) + 1}`}>Edit</a>
          <span className="grow">{hms(m.a)} to {hms(m.b)}: {m.title}</span>
          <button type="button" className={BIN} aria-label={`Remove ${m.title}`} onClick={() => keep(list.filter((x) => x !== m))}><Trash2 size={14} /></button>
        </div>
      ))}
    </div>
  )
}


export default function MomentsPanel({ own, onWords }) {
  const [error, setError] = useState('')
  const onError = (err) => setError(err.message)
  return (
    <div className="space-y-4">
      {error && <p className="text-sm text-danger">{error}</p>}
      <Transcribe own={own} onWords={onWords} onError={onError} />
      <Moments own={own} onError={onError} />
    </div>
  )
}
