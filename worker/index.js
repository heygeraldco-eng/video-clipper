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
  return r.ok ? r.json() : null;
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

async function runStep(env, run) {
  const { jobs } = await github(env, `/actions/runs/${run}/jobs`);
  const steps = jobs[0]?.steps || [];
  const current = steps.find((s) => s.status === 'in_progress');
  return { step: current?.name || 'waiting for a runner', done: steps.filter((s) => s.status === 'completed').length, total: steps.length };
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
      description: data.description_tiktok,
      video: await presign(env, 'GET', `${base}/master.mp4`, { expires: 6 * 3600 }),
      thumb: await presign(env, 'GET', `${base}/thumb.jpg`, { expires: 6 * 3600 }),
      download: await presign(env, 'GET', `${base}/master.mp4`, {
        expires: 6 * 3600,
        query: { 'response-content-disposition': `attachment; filename="${id}_${c.id}.mp4"` },
      }),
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

  if (path === '/jobs' && method === 'GET') return json({ jobs: await listJobs(env) });

  if (path === '/jobs' && method === 'POST') {
    const { video_url = '' } = await request.json().catch(() => ({}));
    if (!/^(https?:\/\/|b2:sources\/)/.test(video_url)) return fail(400, 'Give a video link or upload a file');
    await github(env, '/actions/workflows/cut.yml/dispatches', {
      method: 'POST', body: JSON.stringify({ ref: 'main', inputs: { video_url } }),
    });
    return json({ ok: true });
  }

  if (path === '/uploads' && method === 'POST') {
    const key = `sources/${Date.now()}.mp4`;
    return json({ source: `b2:${key}`, url: await presign(env, 'PUT', key, { expires: 6 * 3600 }) });
  }

  let m = /^\/runs\/(\d+)$/.exec(path);
  if (m && method === 'GET') return json(await runStep(env, m[1]));

  m = /^\/jobs\/(\d{8}-\d{6}-\d+)$/.exec(path);
  if (m && method === 'GET') {
    const detail = await jobDetail(env, m[1]);
    return detail ? json(detail) : fail(404, 'No clips were saved for this job');
  }
  if (m && method === 'DELETE') {
    for (const key of await list(env, `jobs/${m[1]}/`)) {
      await fetch(await presign(env, 'DELETE', key), { method: 'DELETE' });
    }
    return json({ ok: true });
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
