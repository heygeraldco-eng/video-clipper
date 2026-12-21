export class LoggedOut extends Error {}

export async function api(path, method = 'GET', body) {
  const r = await fetch('/api' + path, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = await r.json().catch(() => ({}))
  if (r.status === 401 && path !== '/login') throw new LoggedOut()
  if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`)
  return data
}

// XMLHttpRequest because fetch cannot report upload progress.
export function upload(url, file, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest()
    x.open('PUT', url)
    x.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100))
    x.onload = () => (x.status < 300 ? resolve() : reject(new Error(`Upload failed (${x.status})`)))
    x.onerror = () => reject(new Error('Upload failed. Check your connection.'))
    x.send(file)
  })
}
