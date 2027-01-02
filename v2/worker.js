// Secrets: DASHBOARD_PASSWORD, TIGRIS_KEY_ID, TIGRIS_SECRET, TIGRIS_BUCKET, GITHUB_TOKEN (Actions: write)
const te = new TextEncoder();
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const enc = s => encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const hmac = async (k, d) => crypto.subtle.sign('HMAC', await crypto.subtle.importKey('raw', k, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), te.encode(d));

async function sign(env, method, key, extra = {}) {
  const host = `${env.TIGRIS_BUCKET}.${env.HOST}`;
  const now = new Date().toISOString().replace(/[-:]|\.\d{3}/g, '');
  const scope = `${now.slice(0, 8)}/auto/s3/aws4_request`;
  const q = { ...extra, 'X-Amz-Algorithm': 'AWS4-HMAC-SHA256', 'X-Amz-Credential': `${env.TIGRIS_KEY_ID}/${scope}`, 'X-Amz-Date': now, 'X-Amz-Expires': '43200', 'X-Amz-SignedHeaders': 'host' };
  const qs = Object.keys(q).sort().map(k => `${enc(k)}=${enc(String(q[k]))}`).join('&');
  const path = '/' + key.split('/').map(enc).join('/');
  const canon = [method, path, qs, `host:${host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', now, scope, hex(await crypto.subtle.digest('SHA-256', te.encode(canon)))].join('\n');
  let k = te.encode('AWS4' + env.TIGRIS_SECRET);
  for (const part of scope.split('/')) k = await hmac(k, part);
  return `https://${host}${path}?${qs}&X-Amz-Signature=${hex(await hmac(k, toSign))}`;
}
async function s3(env, method, key, q, body) {
  const r = await fetch(await sign(env, method, key, q), { method, body });
  const text = await r.text();
  if (!r.ok) throw new Error(`Storage ${r.status}: ${text.slice(0, 200)}`);
  return text;
}
const all = (xml, tag) => [...xml.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g'))].map(m => m[1]);
const list = async (env, prefix) => all(await s3(env, 'GET', '', { 'list-type': '2', prefix }), 'Key');
async function parts(env, key, uploadId) {
  let out = [], marker = '0', more = true;
  while (more) {
    const x = await s3(env, 'GET', key, { uploadId, 'part-number-marker': marker });
    for (const p of all(x, 'Part')) out.push({ n: +all(p, 'PartNumber')[0], etag: all(p, 'ETag')[0] });
    more = all(x, 'IsTruncated')[0] === 'true';
    marker = all(x, 'NextPartNumberMarker')[0];
  }
  return out;
}

export default {
  async fetch(req, env) {
    if (new URL(req.url).pathname !== '/api') return env.ASSETS.fetch(req);
    if (!env.DASHBOARD_PASSWORD || req.headers.get('x-key') !== env.DASHBOARD_PASSWORD) return Response.json({ error: 'Wrong password' }, { status: 401 });
    try {
      const b = await req.json();
      if (b.key && !/^videos\/[a-z0-9]+\/[\w./-]+$/.test(b.key)) throw new Error('Bad key');
      let out = {};
      if (b.op === 'create') {
        const id = Date.now().toString(36);
        const key = `videos/${id}/source.mp4`;
        await s3(env, 'PUT', `videos/${id}/meta.json`, {}, JSON.stringify({ name: b.name }));
        out = { id, key, uploadId: all(await s3(env, 'POST', key, { uploads: '' }), 'UploadId')[0] };
      } else if (b.op === 'part') out.url = await sign(env, 'PUT', b.key, { partNumber: b.n, uploadId: b.uploadId });
      else if (b.op === 'parts') out.parts = (await parts(env, b.key, b.uploadId)).map(p => p.n);
      else if (b.op === 'complete') {
        const xml = (await parts(env, b.key, b.uploadId)).map(p => `<Part><PartNumber>${p.n}</PartNumber><ETag>${p.etag}</ETag></Part>`).join('');
        await s3(env, 'POST', b.key, { uploadId: b.uploadId }, `<CompleteMultipartUpload>${xml}</CompleteMultipartUpload>`);
      } else if (b.op === 'list') out.keys = await list(env, 'videos/');
      else if (b.op === 'url') out.url = await sign(env, 'GET', b.key);
      else if (b.op === 'save') await s3(env, 'PUT', b.key, {}, JSON.stringify(b.data));
      else if (b.op === 'prepare') {
        const r = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/prepare-v2.yml/dispatches`, {
          method: 'POST', headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, 'User-Agent': 'clipper', Accept: 'application/vnd.github+json' },
          body: JSON.stringify({ ref: env.BRANCH, inputs: { key: b.key } }) });
        if (!r.ok) throw new Error(`GitHub ${r.status}`);
      }
      return Response.json(out);
    } catch (e) { return Response.json({ error: e.message }, { status: 500 }); }
  }
};
