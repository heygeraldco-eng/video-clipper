import { presign } from './s3.js';

const SESSION_DAYS = 30;
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });
const fail = (status, message) => json({ error: message }, status);

async function sign(secret, text) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(text));
  return btoa(String.fromCharCode(...new Uint8Array(sig)));
}
function same(a, b) {
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i % (b.length || 1));
  return diff === 0;
}
async function signedIn(request, env) {
  const m = /(?:^|;\s*)session=(\d+)\.([^;]+)/.exec(request.headers.get('cookie') || '');
  return !!m && Number(m[1]) > Date.now() && same(m[2], await sign(env.DASHBOARD_PASSWORD, m[1]));
}

async function github(env, path, init = {}) {
  const r = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${env.GITHUB_TOKEN}`,
      accept: 'application/vnd.github+json',
      'user-agent': 'video-clipper-dashboard',
    },
  });
  if (!r.ok) throw new Error(`GitHub said ${r.status}. Check GITHUB_TOKEN.`);
  return r.status === 204 ? null : r.json();
}

async function list(env, prefix, delimiter) {
  const query = { 'list-type': '2', prefix, ...(delimiter ? { delimiter } : {}) };
  const r = await fetch(await presign(env, 'GET', '', { query }));
  if (!r.ok) throw new Error(`Storage said ${r.status}. Check the B2 secrets.`);
  const xml = await r.text();
  const re = delimiter ? /<CommonPrefixes>\s*<Prefix>([^<]+)<\/Prefix>/g : /<Key>([^<]+)<\/Key>/g;
  return [...xml.matchAll(re)].map((m) => m[1]);
}
async function readJson(env, key) {
  const r = await fetch(await presign(env, 'GET', key));
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Storage said ${r.status}: ${(await r.text()).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160)}`);
  return r.json();
}

// A plain delete on B2 only hides a file, so every stored version is removed by its id.
// A Worker may make only 50 requests at a time: work stops at the budget and the dashboard asks again.
async function versions(env, prefix, tigris = false) {
  const t = tigris || (!!env.ASSETS_BUCKET && prefix.startsWith('assets/'));
  const query = t ? { 'list-type': '2', prefix } : { versions: '', prefix };
  const r = await fetch(await presign(env, 'GET', '', { query, tigris: t }));
  if (!r.ok) throw new Error(`Listing ${t ? 'Tigris' : 'B2'} failed (${r.status})`);
  return [...(await r.text()).matchAll(/<(Contents|Version|DeleteMarker)>([\s\S]*?)<\/\1>/g)].map(([, kind, x]) => {
    const tag = (n) => new RegExp(`<${n}>([^<]*)</${n}>`).exec(x)?.[1];
    return { key: tag('Key'), version: tag('VersionId'), latest: tag('IsLatest') === 'true', marker: kind === 'DeleteMarker', size: Number(tag('Size') || 0), tigris: t };
  });
}
async function erase(env, files, budget) {
  // Hide markers go last, so an old version never comes back halfway through.
  for (const f of [...files].sort((a, b) => a.marker - b.marker)) {
    if (budget.left-- <= 0) return false;
    const query = f.version && !f.tigris ? { versionId: f.version } : {};
    const r = await fetch(await presign(env, 'DELETE', f.key, { tigris: f.tigris, query }), { method: 'DELETE' });
    if (!r.ok && r.status !== 404) throw new Error(`Could not delete ${f.key} (${r.status}). Check that the storage key allows deleting.`);
  }
  return true;
}
async function wipe(env, prefix, budget, tigris) {
  budget.left--;
  const files = await versions(env, prefix, tigris);
  return await erase(env, files, budget) && files.length < 1000;
}

// Job folders are named <date>-<time>-<GitHub run id>.
async function listJobs(env) {
  const [{ workflow_runs: runs }, folders] = await Promise.all([
    github(env, '/actions/workflows/cut.yml/runs?per_page=20'),
    list(env, 'jobs/', '/'),
  ]);
  const jobs = new Map();
  for (const run of runs) {
    const state = run.status !== 'completed' ? 'running' : run.conclusion === 'success' ? 'done' : 'failed';
    jobs.set(String(run.id), { run: String(run.id), state, created: run.created_at, id: null });
  }
  for (const folder of folders) {
    const id = folder.split('/')[1];
    const [day, time, run] = id.split('-');
    const created = `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}T${time.slice(0, 2)}:${time.slice(2, 4)}:${time.slice(4)}Z`;
    jobs.set(run, { run, state: 'done', created, ...jobs.get(run), id });
  }
  // A successful run without a folder was deleted from the dashboard.
  return [...jobs.values()].filter((j) => j.id || j.state !== 'done')
    .sort((a, b) => b.created.localeCompare(a.created));
}

// YouTube links wait in one small file on Tigris until the laptop helper fetches them.
const isYouTube = (u) => /^https?:\/\/([a-z0-9-]+\.)?(youtube\.com|youtu\.be)\//i.test(u);
const hasTigris = (env) => !!(env.TIGRIS_KEY_ID && env.TIGRIS_SECRET && env.TIGRIS_BUCKET);
async function readQueue(env) {
  if (!hasTigris(env)) return [];
  const r = await fetch(await presign(env, 'GET', 'queue.json', { tigris: true }));
  if (r.status === 404) return [];
  if (!r.ok) throw new Error(`Tigris said ${r.status}. Check the TIGRIS secrets.`);
  return r.json();
}
async function writeQueue(env, items) {
  const r = await fetch(await presign(env, 'PUT', 'queue.json', { tigris: true }), { method: 'PUT', body: JSON.stringify(items) });
  if (!r.ok) throw new Error(`Tigris said ${r.status}`);
}
const TYPES = ['general', 'podcast', 'movie', 'tv', 'streamer', 'trailer'];
// Podcasts, movies, shows and streams are transcribed first; the clips are cut once the times come back.
// Only sent when it is not the usual shape.
const shaped = (shape) => (shape === '3:4' ? { shape } : {});
const dispatchCut = (env, video_url, content_type = 'general', extra = {}) => github(env, '/actions/workflows/cut.yml/dispatches', {
  method: 'POST', body: JSON.stringify({ ref: 'main', inputs: {
    video_url, content_type, task: ['podcast', 'movie', 'tv', 'streamer'].includes(content_type) ? 'transcribe' : 'clips', ...extra } }),
});

// Reads lines like "0:12:05 - 0:13:20 | title | hook | caption" out of a chat answer.
function parseTimes(text) {
  const after = String(text).split(/^\W*CLIPS\W*$/m).pop();
  const time = '((?:\\d+:)?\\d{1,2}:\\d{2}(?:\\.\\d+)?)';
  const line = new RegExp(`^(?:\\D{0,12}\\d{1,2}[.)]\\s+)?\\D{0,12}?${time}\\s*(?:-|–|—|to)\\s*${time}(.*)$`);
  const seconds = (t) => t.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
  return after.split('\n').flatMap((row) => {
    const m = line.exec(row.trim());
    if (!m) return [];
    const [title = '', hook = '', caption = ''] = m[3].split('|').map((s) => s.replace(/\*\*/g, '').trim()).filter(Boolean);
    const start = seconds(m[1]), end = seconds(m[2]);
    return end - start >= 3 && end - start <= 600 ? [{ start, end, title: title.slice(0, 120), hook: hook.slice(0, 120), caption: caption.slice(0, 400) }] : [];
  });
}
async function helper(request, env, path) {
  const token = (request.headers.get('authorization') || '').replace(/^Bearer /, '');
  if (!env.HELPER_TOKEN || !same(token, env.HELPER_TOKEN)) return fail(401, 'Wrong helper token');
  if (!hasTigris(env)) return fail(500, 'Missing TIGRIS secrets');
  const items = await readQueue(env);
  if (path === '/helper/next') {
    // A download left unfinished for 2 hours is handed out again.
    const item = items.find((i) => i.state === 'waiting' || (i.state === 'downloading' && Date.now() - i.claimed > 216e5));
    if (!item) return json({});
    Object.assign(item, { state: 'downloading', claimed: Date.now() });
    await writeQueue(env, items);
    return json({ id: item.id, url: item.url, upload: await presign(env, 'PUT', `yt/${item.id}.mp4`, { tigris: true, expires: 6 * 3600 }) });
  }
  const { id, ok, error } = await request.json();
  const item = items.find((i) => i.id === id);
  if (!item) return json({ ok: true });
  if (ok) await dispatchCut(env, `tigris:yt/${id}.mp4`, item.type, shaped(item.shape));
  else Object.assign(item, { state: 'failed', error: String(error).slice(0, 200) });
  await writeQueue(env, ok ? items.filter((i) => i !== item) : items);
  return json({ ok: true });
}

async function runStep(env, run) {
  const { jobs } = await github(env, `/actions/runs/${run}/jobs`);
  const steps = jobs[0]?.steps || [];
  const current = steps.find((s) => s.status === 'in_progress');
  return { step: current?.name || 'waiting for a runner', done: steps.filter((s) => s.status === 'completed').length, total: steps.length };
}

// The same link for 6 hours at a time, so the browser can reuse a video it already has instead of downloading it again.
async function viewUrl(env, key) {
  const now = new Date(Math.floor(Date.now() / 21600000) * 21600000);
  return presign(env, 'GET', key, { expires: 43200, now, query: { 'response-cache-control': 'private, max-age=21600' } });
}
async function proxyFile(request, env, key, filename) {
  const headers = request.headers.get('range') ? { range: request.headers.get('range') } : {};
  const r = await fetch(await viewUrl(env, key), { headers, cf: { cacheEverything: true, cacheTtl: 86400 } });
  const out = new Headers();
  for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag']) if (r.headers.get(h)) out.set(h, r.headers.get(h));
  out.set('cache-control', 'private, max-age=21600');
  out.set('x-cache', r.headers.get('cf-cache-status') || 'none');
  if (filename) out.set('content-disposition', `attachment; filename="${filename}"`);
  return new Response(r.body, { status: r.status, headers: out });
}
async function jobDetail(env, id) {
  const manifest = await readJson(env, `jobs/${id}/manifest.json`);
  if (!manifest) return null;
  const clips = await Promise.all(manifest.clips.map(async (c) => {
    const base = `jobs/${id}/${c.id}`;
    const data = await readJson(env, `${base}/clip.json`);
    return {
      ...c,
      in: data.in,
      out: data.out,
      hooks: data.hooks,
      words: data.words,
      shape: data.shape,
      master_duration: data.master_duration,
      description: data.description_tiktok,
      video: `/api/media/${id}/${c.id}/master.mp4`,
      thumb: `/api/media/${id}/${c.id}/thumb.jpg`,
      download: `/api/media/${id}/${c.id}/master.mp4?dl=1`,
    };
  }));
  return { id, clips };
}

async function api(request, env, url) {
  const path = url.pathname.slice('/api'.length);
  const method = request.method;
  const needed = ['DASHBOARD_PASSWORD', 'GITHUB_TOKEN', 'B2_KEY_ID', 'B2_APPLICATION_KEY', 'B2_BUCKET', 'B2_ENDPOINT'];
  const missing = needed.filter((n) => !env[n]);
  if (missing.length) return fail(500, `Missing Worker secrets: ${missing.join(', ')}`);

  if ((path === '/helper/next' || path === '/helper/done') && method === 'POST') return helper(request, env, path);

  if (path === '/login' && method === 'POST') {
    const { password = '' } = await request.json().catch(() => ({}));
    if (!same(await sign(env.DASHBOARD_PASSWORD, String(password)), await sign(env.DASHBOARD_PASSWORD, env.DASHBOARD_PASSWORD))) {
      await new Promise((r) => setTimeout(r, 1500));
      return fail(401, 'Wrong password');
    }
    const expires = String(Date.now() + SESSION_DAYS * 864e5);
    const cookie = `session=${expires}.${await sign(env.DASHBOARD_PASSWORD, expires)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}`;
    return json({ ok: true }, 200, { 'set-cookie': cookie });
  }
  if (!(await signedIn(request, env))) return fail(401, 'Please log in');

  // Videos and thumbnails pass through here so Cloudflare can keep a copy: later plays and seeks cost Backblaze nothing.
  const media = /^\/media\/(\d{8}-\d{6}-\d+)\/(clip_\d+)\/(master\.mp4|thumb\.jpg)$/.exec(path);
  if (media && method === 'GET') {
    const [, jobId, clipId, file] = media;
    return proxyFile(request, env, `jobs/${jobId}/${clipId}/${file}`, url.searchParams.get('dl') ? `${jobId}_${clipId}.mp4` : '');
  }
  // Videos you add to the editor's track yourself.
  if (path === '/own' && method === 'GET') return json({ items: (await list(env, 'own/')).map((k) => /^own\/(\d+)\.mp4$/.exec(k)?.[1]).filter(Boolean).reverse() });
  if (path === '/own' && method === 'POST') {
    const id = String(Date.now());
    return json({ id, url: await presign(env, 'PUT', `own/${id}.mp4`, { expires: 6 * 3600 }) });
  }
  // The words of an uploaded video, made by transcribe.yml.
  const said = /^\/own\/(\d+)\/words$/.exec(path);
  if (said) {
    const key = `own/${said[1]}.json`;
    if (method === 'POST') {
      await github(env, '/actions/workflows/transcribe.yml/dispatches', { method: 'POST', body: JSON.stringify({ ref: 'main', inputs: { id: said[1] } }) });
      return json({ ok: true });
    }
    return json({ words: (await list(env, key)).length ? (await readJson(env, key)).words : null });
  }
  const own = /^\/own\/(\d+)$/.exec(path);
  if (own && method === 'GET') return proxyFile(request, env, `own/${own[1]}.mp4`, '');
  // One uploaded video and its words. The dot keeps the prefix to this upload only.
  if (own && method === 'DELETE') return json({ more: !await wipe(env, `own/${own[1]}.`, { left: 35 }) });
  const af = /^\/audio-file\/(\d+)$/.exec(path);
  if (af && method === 'PUT') {
    const r = await fetch(await presign(env, 'PUT', `assets/audio/${af[1]}`), { method: 'PUT', body: await request.arrayBuffer() });
    return r.ok ? json({ ok: true }) : fail(502, `Storage said ${r.status}`);
  }
  if (af && method === 'GET') return proxyFile(request, env, `assets/audio/${af[1]}`, '');
  if (path === '/looks') {
    if (method === 'PUT') {
      const body = await request.text();
      if (body.length > 100000) return fail(400, 'Too many Looks');
      const r = await fetch(await presign(env, 'PUT', 'looks.json'), { method: 'PUT', body });
      return r.ok ? json({ ok: true }) : fail(502, `Storage said ${r.status}`);
    }
    return json({ looks: (await readJson(env, 'looks.json')) || [] });
  }

  if (path === '/transcripts' && method === 'GET') {
    const ids = (await list(env, 'transcripts/', '/')).map((f) => f.split('/')[1]);
    return json({ items: ids.sort().reverse() });
  }
  const tr = /^\/transcripts\/(\d{8}-\d{6}-\d+-(podcast|movie|tv|streamer))(\/file)?$/.exec(path);
  if (tr) {
    const [, id, kind, file] = tr;
    if (file && method === 'GET') return proxyFile(request, env, `transcripts/${id}/transcript.txt`, `${kind}_transcript_${id.slice(0, 15)}.txt`);
    if (method === 'DELETE') {
      return json({ more: !await wipe(env, `transcripts/${id}/`, { left: 35 }) });
    }
    if (method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const clips = parseTimes(body.times || '');
      if (!clips.length) return fail(400, 'No times found. Each line should look like 0:12:05 - 0:13:20 | title');
      if (clips.length > 30) return fail(400, 'Cut at most 30 clips at a time');
      const source = await readJson(env, `transcripts/${id}/source.json`);
      if (!source) return fail(404, 'This transcript is gone');
      await dispatchCut(env, source.video_url, kind, { task: 'times', from_job: id, times: JSON.stringify(clips), ...shaped(body.shape) });
      return json({ ok: true, count: clips.length });
    }
  }

  if (path === '/jobs' && method === 'GET') {
    const queued = (await readQueue(env).catch(() => [])).map((i) => ({ run: `yt-${i.id}`, queue: i.id, state: i.state, error: i.error, created: new Date(Number(i.id)).toISOString(), id: null }));
    return json({ jobs: [...queued.reverse(), ...await listJobs(env)] });
  }
  const qd = /^\/queue\/(\d+)$/.exec(path);
  if (qd && method === 'DELETE') {
    await writeQueue(env, (await readQueue(env)).filter((i) => i.id !== qd[1]));
    await wipe(env, `yt/${qd[1]}.mp4`, { left: 30 }, true);
    return json({ ok: true });
  }

  if (path === '/jobs' && method === 'POST') {
    const { video_url = '', type = 'general', shape } = await request.json().catch(() => ({}));
    if (!TYPES.includes(type)) return fail(400, 'That type is not built yet');
    if (!/^(https?:\/\/|b2:sources\/)/.test(video_url)) return fail(400, 'Give a video link or upload a file');
    if (isYouTube(video_url)) {
      if (!hasTigris(env) || !env.HELPER_TOKEN) return fail(400, 'YouTube is not set up yet (Tigris secrets and HELPER_TOKEN)');
      await writeQueue(env, [...await readQueue(env), { id: String(Date.now()), url: video_url, type, shape, state: 'waiting' }]);
    } else await dispatchCut(env, video_url, type, shaped(shape));
    return json({ ok: true });
  }

  if (path === '/uploads' && method === 'POST') {
    const key = `sources/${Date.now()}.mp4`;
    return json({ source: `b2:${key}`, url: await presign(env, 'PUT', key, { expires: 6 * 3600 }) });
  }

  const ed = /^\/edits\/(\d{8}-\d{6}-\d+)\/(clip_\d+)$/.exec(path);
  if (ed) {
    const key = `edits/${ed[1]}/${ed[2]}.json`;
    if (method === 'PUT') {
      const body = await request.text();
      if (body.length > 500000) return fail(400, 'Edit is too large');
      const r = await fetch(await presign(env, 'PUT', key), { method: 'PUT', body });
      return r.ok ? json({ ok: true }) : fail(502, `Storage said ${r.status}`);
    }
    if (!(await list(env, key)).length) return json({ edit: null });
    return json({ edit: await readJson(env, key) });
  }

  // The assets library: the files in assets/ plus their names in assets/library.json.
  const lib = /^\/library(?:\/(image|audio)\/(\d+))?$/.exec(path);
  if (lib) {
    const names = await readJson(env, 'assets/library.json') || {};
    if (method === 'GET') {
      const items = (await list(env, 'assets/')).flatMap((key) => {
        const m = /^assets\/(?:(\d+)\.json|audio\/(\d+))$/.exec(key);
        if (!m) return [];
        const id = m[1] || m[2], kind = m[1] ? 'image' : 'audio';
        return [{ id, kind, name: names[id] || `${kind} ${new Date(Number(id)).toISOString().slice(0, 10)}` }];
      });
      return json({ items: items.sort((a, b) => b.id - a.id) });
    }
    const [, kind, id] = lib;
    if (method === 'DELETE' && id) {
      await wipe(env, kind === 'image' ? `assets/${id}.json` : `assets/audio/${id}`, { left: 30 });
      delete names[id];
    } else {
      const body = await request.json().catch(() => ({}));
      if (!/^\d+$/.test(body.id)) return fail(400, 'Bad asset');
      names[body.id] = String(body.name || '').slice(0, 80);
    }
    const r = await fetch(await presign(env, 'PUT', 'assets/library.json'), { method: 'PUT', body: JSON.stringify(names) });
    return r.ok ? json({ ok: true }) : fail(502, `Storage said ${r.status}`);
  }

  if (path === '/assets' && method === 'POST') {
    const body = await request.text();
    if (body.length > 8000000 || !body.startsWith('{"data":"data:image/png;base64,')) return fail(400, 'Image is too large or not supported');
    const id = String(Date.now());
    const r = await fetch(await presign(env, 'PUT', `assets/${id}.json`), { method: 'PUT', body });
    return r.ok ? json({ id }) : fail(502, `Storage said ${r.status}`);
  }
  const as = /^\/assets\/(\d+)$/.exec(path);
  if (as && method === 'GET') return proxyFile(request, env, `assets/${as[1]}.json`, '');

  if (path === '/audio' && method === 'POST') {
    const id = String(Date.now());
    // With Tigris the sound goes through the Worker, so the bucket needs no CORS rules.
    return json({ id, url: env.ASSETS_BUCKET ? `/api/audio-file/${id}` : await presign(env, 'PUT', `assets/audio/${id}`) });
  }
  const au = /^\/audio\/(\d+)$/.exec(path);
  if (au && method === 'GET') return json({ url: `/api/audio-file/${au[1]}` });

  if (path === '/exports' && method === 'POST') {
    const { job, clip, start, end, durations, audio = [], orig = 1, sync = 0, invert = false, parts = [], over = [], fx = [], shape } = await request.json().catch(() => ({}));
    if (!/^\d{8}-\d{6}-\d+$/.test(job) || !/^clip_\d+$/.test(clip) || !(start >= 0 && end > start) ||
        !Array.isArray(durations) || !durations.length || durations.length > 900 || !durations.every((d) => d > 0)) {
      return fail(400, 'Bad export request');
    }
    const num = (v, max) => Number.isFinite(v) && v >= 0 && v <= max;
    if (!num(orig, 1) || !(Math.abs(sync) <= 1000) || !Array.isArray(audio) || audio.length > 20 || !audio.every((a) => /^\d+$/.test(a.asset) &&
        [a.from, a.to, a.offset, a.fadeIn, a.fadeOut].every((v) => num(v, 36000)) && num(a.vol, 1))) {
      return fail(400, 'Bad sound settings');
    }
    // The video track. Every value ends up in a shell script, so only plain ids and numbers pass.
    if (!Array.isArray(parts) || parts.length > 80 || !parts.every((p) => num(p.in, 36000) && num(p.out, 36000) && p.out - p.in > 0.1 &&
        num(p.z ?? 1, 3) && num(p.px ?? 50, 100) && num(p.py ?? 50, 100) && num(p.speed ?? 1, 3) && (p.speed ?? 1) >= 0.25 && (p.z ?? 1) >= 0.5 &&
        (p.blank || (p.own ? /^\d+$/.test(p.own) : /^\d{8}-\d{6}-\d+$/.test(p.job) && /^clip_\d+$/.test(p.clip))))) {
      return fail(400, 'Bad video track');
    }
    if (!Array.isArray(over) || over.length > 12 || (over.length && !parts.length) || !over.every((p) => num(p.in, 36000) && num(p.out, 36000) && p.out - p.in > 0.05 &&
        num(p.from, 36000) && num(p.x, 100) && num(p.y, 100) && num(p.vol, 1) && p.size >= 10 && p.size <= 100 &&
        (p.own ? /^\d+$/.test(p.own) : /^\d{8}-\d{6}-\d+$/.test(p.job) && /^clip_\d+$/.test(p.clip)))) {
      return fail(400, 'Bad video on a second track');
    }
    if (!Array.isArray(fx) || fx.length > 20000 || (fx.length && !parts.length) || !fx.every((r) => Array.isArray(r) && r.length === 18 && r.every((v) => Number.isFinite(v) && Math.abs(v) <= 100000))) {
      return fail(400, 'Bad effects');
    }
    const source = (p) => (p.own ? `own/${p.own}.mp4` : `jobs/${p.job}/${p.clip}/master.mp4`);
    // One piece of this clip is a plain trim. Anything else is joined into one video first.
    const one = parts.length === 1 && !parts[0].blank && !parts[0].own && parts[0].job === job && parts[0].clip === clip ? parts[0] : null;
    const framed = one && (one.fill || (one.z ?? 1) !== 1 || (one.speed ?? 1) !== 1 || (one.px ?? 50) !== 50 || (one.py ?? 50) !== 50);
    const joined = parts.length > 0 && (!one || framed || over.length > 0 || fx.length > 0);
    // Times become relative to the trimmed clip. Input 0 is the video, 1 the overlay, then the sounds.
    const chains = [], ids = [];
    for (const a of audio) {
      const at = Math.max(0, a.from - start), skip = a.offset + Math.max(0, start - a.from);
      const len = Math.min(a.to, end) - start - at;
      if (len <= 0.05) continue;
      const fade = (type, d, st) => (d > 0 ? `,afade=t=${type}:st=${st.toFixed(3)}:d=${Math.min(d, len).toFixed(3)}` : '');
      chains.push(`[${ids.length + 2}:a]atrim=start=${skip.toFixed(3)}:duration=${len.toFixed(3)},asetpts=PTS-STARTPTS,aresample=48000,volume=${a.vol}` +
        `${fade('in', a.fadeIn, 0)}${fade('out', a.fadeOut, Math.max(0, len - a.fadeOut))},adelay=${Math.round(at * 1000)}:all=1[s${ids.length}]`);
      ids.push(a.asset);
    }
    // "Big invert" captions: each overlay picture is twice as tall, with a letter mask in the
    // lower half. Where the mask is white the video is inverted with extra contrast (barely blurred, to hide compression blocks).
    const inverted = "'clip((127-val)*1.35+158,0,255)'";
    const lift = `gblur=sigma=0.8,lutrgb=r=${inverted}:g=${inverted}:b=${inverted}`;
    let filter = !invert ? '[0:v][1:v]overlay=0:0:eof_action=repeat,format=yuv420p[v]'
      : '[1:v]format=rgba,split[o1][o2];[o1]crop=1080:1920:0:0[top];[o2]crop=1080:1920:0:1920,alphaextract,format=gbrp[mask];' +
        `[0:v]scale=1080:1920,format=gbrp,split[b1][b2];[b2]${lift}[inv];[b1][inv][mask]maskedmerge[mix];` +
        '[mix][top]overlay=0:0:eof_action=repeat,format=yuv420p[v]';
    const tall = { '3:4': 1440, '4:5': 1350, '1:1': 1080 }[shape] || 1920;
    filter = filter.replaceAll('1920', String(tall));
    const mix = ids.length > 0 || orig !== 1 || sync !== 0;
    // sync > 0 delays the speech (use when the mouth lags the voice); sync < 0 brings it forward.
    const nudge = sync > 0 ? `,adelay=${Math.round(sync)}:all=1` : sync < 0 ? `,atrim=start=${(-sync / 1000).toFixed(3)},asetpts=PTS-STARTPTS` : '';
    if (mix) {
      filter += `;[0:a]aresample=48000,volume=${over.length ? 1 : orig}${nudge}[o];${chains.map((c) => `${c};`).join('')}[o]${ids.map((_, i) => `[s${i}]`).join('')}` +
        `amix=inputs=${ids.length + 1}:duration=first:normalize=0,alimiter=limit=0.95:level=false[a]`;
    }
    const id = String(Date.now());
    const name = (i) => `f${String(i).padStart(4, '0')}.png`;
    const put = async (key, body) => {
      const r = await fetch(await presign(env, 'PUT', key), { method: 'PUT', body });
      if (!r.ok) throw new Error(`Storage said ${r.status}`);
    };
    await put(`projects/${id}/trim.txt`, `${Number(joined ? 0 : one ? one.in : start)} ${(end - start).toFixed(3)}\n`);
    if (joined) await put(`projects/${id}/parts.txt`, parts.map((p) =>
      `${p.blank ? '-' : source(p)} ${Number(p.in).toFixed(3)} ${(p.out - p.in).toFixed(3)} ${p.fill ? 1 : 0} ${Number(p.z ?? 1)} ${Number(p.px ?? 50) / 100} ${Number(p.py ?? 50) / 100} ${Number(p.speed ?? 1)}\n`).join(''));
    // Videos on their own tracks, lowest first: box size and centre in pixels. Their sound is mixed in here,
    // so the "original sound" setting is applied to the main video at the same step.
    if (fx.length) await put(`projects/${id}/fx.json`, JSON.stringify(fx));
    if (over.length) {
      const even = (v) => 2 * Math.round(v / 2);
      await put(`projects/${id}/over.txt`, over.map((p) => `${source(p)} ${Number(p.in).toFixed(3)} ${(p.out - p.in).toFixed(3)} ${Number(p.from).toFixed(3)} ` +
        `${even(10.8 * p.size)} ${even((tall * p.size) / 100)} ${Math.round(10.8 * p.x)} ${Math.round((tall * p.y) / 100)} ${p.fill ? 1 : 0} ${Number(p.vol)} ${Math.round(p.from * 1000)}\n`).join(''));
      await put(`projects/${id}/orig.txt`, `${orig}\n`);
    }
    await put(`projects/${id}/size.txt`, `${tall}\n`);
    await put(`projects/${id}/filter.txt`, filter);
    await put(`projects/${id}/audio.txt`, ids.map((a) => `${a}\n`).join(''));
    await put(`projects/${id}/amap.txt`, mix ? '[a]' : '0:a?');
    await put(`projects/${id}/list.txt`, durations.map((d, i) => `file '${name(i)}'\nduration ${Number(d)}\n`).join('') + `file '${name(durations.length - 1)}'\n`);
    const frames = await Promise.all(durations.map((_, i) => presign(env, 'PUT', `projects/${id}/${name(i)}`)));
    return json({ id, frames });
  }

  let e = /^\/exports\/(\d+)$/.exec(path);
  if (e) {
    const q = method === 'POST' ? await request.json().catch(() => ({})) : Object.fromEntries(url.searchParams);
    if (!/^\d{8}-\d{6}-\d+$/.test(q.job) || !/^clip_\d+$/.test(q.clip)) return fail(400, 'Bad export request');
    if (method === 'POST') {
      await github(env, '/actions/workflows/render.yml/dispatches', {
        method: 'POST', body: JSON.stringify({ ref: 'main', inputs: { job: q.job, clip: q.clip, export_id: e[1] } }),
      });
      return json({ ok: true });
    }
    const key = `exports/${q.job}/${q.clip}/${e[1]}.mp4`;
    if ((await list(env, key)).length) {
      return json({ url: await presign(env, 'GET', key, { expires: 6 * 3600, query: { 'response-content-disposition': `attachment; filename="${q.job}_${q.clip}_final.mp4"` } }) });
    }
    const { workflow_runs: runs } = await github(env, '/actions/workflows/render.yml/runs?per_page=20');
    const run = runs.find((r) => r.display_title === `Export ${e[1]}`);
    return json({ failed: run?.status === 'completed' && run.conclusion !== 'success' });
  }

  let m = /^\/runs\/(\d+)$/.exec(path);
  if (m && method === 'GET') return json(await runStep(env, m[1]));

  m = /^\/jobs\/(\d{8}-\d{6}-\d+)$/.exec(path);
  if (m && method === 'GET') {
    const detail = await jobDetail(env, m[1]);
    return detail ? json(detail) : fail(404, 'No clips were saved for this job');
  }
  if (m && method === 'DELETE') {
    const id = m[1], budget = { left: 34 };
    const exported = await versions(env, `exports/${id}/`);
    for (const file of exported) {
      const n = /(\d+)\.mp4$/.exec(file.key)?.[1];
      if (budget.left <= 0 || (n && !await wipe(env, `projects/${n}/`, budget)) || !await erase(env, [file], budget)) return json({ more: true });
    }
    for (const prefix of [`exports/${id}/`, `edits/${id}/`, `jobs/${id}/`]) {
      if (budget.left <= 0 || !await wipe(env, prefix, budget)) return json({ more: true });
    }
    await github(env, `/actions/runs/${id.split('-')[2]}`, { method: 'DELETE' }).catch(() => {});
    return json({ ok: true });
  }
  const dr = /^\/runs\/(\d+)$/.exec(path);
  if (dr && method === 'DELETE') {
    await github(env, `/actions/runs/${dr[1]}`, { method: 'DELETE' });
    return json({ ok: true });
  }
  const areas = { sources: 'sources/', exports: 'exports/', projects: 'projects/', clips: 'jobs/', own: 'own/', yt: 'yt/' };
  if (path === '/storage' && method === 'GET') {
    const names = Object.keys(areas).filter((a) => a !== 'yt' || hasTigris(env));
    return json({ areas: await Promise.all(names.map(async (area) => {
      const files = await versions(env, areas[area], area === 'yt');
      return { area, count: files.length, bytes: files.reduce((n, f) => n + f.size, 0) };
    })) });
  }
  const st = /^\/storage\/(sources|exports|projects|own|yt|hidden)$/.exec(path);
  if (st && method === 'DELETE') {
    const budget = { left: 35 };
    if (st[1] !== 'hidden') return json({ more: !await wipe(env, areas[st[1]], budget, st[1] === 'yt') });
    const old = (await versions(env, '')).filter((f) => f.marker || !f.latest);
    return json({ more: !await erase(env, old, budget) });
  }
  return fail(404, 'Not found');
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    try {
      return await api(request, env, url);
    } catch (e) {
      return fail(502, e.message);
    }
  },
};
