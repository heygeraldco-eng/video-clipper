// Signs short-lived Tigris links (AWS Signature V4, query string).
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const uri = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

async function hmac(key, text) {
  const k = await crypto.subtle.importKey('raw', typeof key === 'string' ? enc.encode(key) : key,
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', k, enc.encode(text));
}

export async function presign(env, method, key, { query = {}, expires = 3600, now = new Date() } = {}) {
  // Everything is on Tigris. Files under assets/ use their own account once ASSETS_BUCKET is set.
  const assets = !!env.ASSETS_BUCKET && (key || query.prefix || '').startsWith('assets/');
  const account = assets ? 'ASSETS' : 'TIGRIS';
  const bucket = env[`${account}_BUCKET`].trim();
  const keyId = env[`${account}_KEY_ID`].trim();
  const secret = env[`${account}_SECRET`].trim();
  const endpoint = new URL(`https://${bucket}.t3.storage.dev`);
  const region = 'auto';
  const amzDate = now.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const day = amzDate.slice(0, 8);
  const scope = `${day}/${region}/s3/aws4_request`;
  const path = '/' + (key ? key.split('/') : []).map(uri).join('/');
  const params = {
    ...query,
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${keyId}/${scope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(expires),
    'X-Amz-SignedHeaders': 'host',
  };
  const qs = Object.keys(params).sort().map((k) => `${uri(k)}=${uri(params[k])}`).join('&');
  const canonical = [method, path, qs, `host:${endpoint.host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const hashed = hex(await crypto.subtle.digest('SHA-256', enc.encode(canonical)));
  let signing = 'AWS4' + secret;
  for (const part of [day, region, 's3', 'aws4_request']) signing = await hmac(signing, part);
  const signature = hex(await hmac(signing, ['AWS4-HMAC-SHA256', amzDate, scope, hashed].join('\n')));
  return `${endpoint.origin}${path}?${qs}&X-Amz-Signature=${signature}`;
}
