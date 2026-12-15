/* RCAD Walkthrough – background decoding (keeps the UI thread free).
   Messages in:  {id, kind:'cloud'|'cube'|'depth', ...}
   Messages out: {id, ok, ...result} or {id, progress:{loaded,total}} */

async function fetchBlob(url, id) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  const total = +res.headers.get('content-length') || 0;
  if (!res.body || !total) return await res.blob();
  const reader = res.body.getReader(); const parts = []; let loaded = 0, last = 0;
  for (;;) {
    const { done, value } = await reader.read(); if (done) break;
    parts.push(value); loaded += value.length;
    const now = performance.now();
    if (now - last > 120) { last = now; self.postMessage({ id, progress: { loaded, total } }); }
  }
  self.postMessage({ id, progress: { loaded: total, total } });
  return new Blob(parts);
}

async function pixels(blob) {
  const bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none', imageOrientation: 'none' });
  const cv = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0); bmp.close();
  return { w: cv.width, h: cv.height, px: ctx.getImageData(0, 0, cv.width, cv.height).data };
}

async function decodeCloud(msg) {
  const { base, cloud } = msg;
  const bytes = new Uint8Array(cloud.files.reduce((a, f) => a + f.bytes, 0));
  let o = 0;
  for (const f of cloud.files) {
    const { px } = await pixels(await fetchBlob(base + f.file, msg.id));
    for (let i = 0, j = 0; j < f.bytes; i += 4) {
      bytes[o + j++] = px[i]; if (j < f.bytes) bytes[o + j++] = px[i + 1]; if (j < f.bytes) bytes[o + j++] = px[i + 2];
    }
    o += f.bytes;
  }
  const total = cloud.count, cells = [], transfer = [];
  const q = new DataView(bytes.buffer);
  let qOff = 0, cOff = total * 6;
  for (const c of cloud.cells) {
    const n = c.count, pos = new Float32Array(n * 3), col = new Uint8Array(n * 3);
    const mn = c.min, sp = [c.max[0] - c.min[0], c.max[1] - c.min[1], c.max[2] - c.min[2]];
    for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++)
      pos[i * 3 + a] = mn[a] + q.getUint16(qOff + (i * 3 + a) * 2, true) / 65535 * sp[a];
    col.set(bytes.subarray(cOff, cOff + n * 3));
    qOff += n * 6; cOff += n * 3;
    cells.push({ pos, col, min: c.min, max: c.max, count: n }); transfer.push(pos.buffer, col.buffer);
  }
  return [{ cells }, transfer];
}

async function decodeCube(msg) {
  const blob = await fetchBlob(msg.url, msg.id);
  const full = await createImageBitmap(blob, { imageOrientation: 'none', premultiplyAlpha: 'none' });
  const N = full.width, faces = [];
  for (let k = 0; k < 6; k++) faces.push(await createImageBitmap(full, 0, k * N, N, N, { imageOrientation: 'none', premultiplyAlpha: 'none' }));
  full.close();
  return [{ faces, size: N }, faces];
}

async function decodeDepth(msg) {
  const { w, h, px } = await pixels(await fetchBlob(msg.url, msg.id));
  const n = w * h, r = new Float32Array(n), sc = msg.scale;
  for (let i = 0; i < n; i++) r[i] = (px[i * 4] * 256 + px[i * 4 + 1]) * sc;
  // transition mesh: (GW+1) x (GH+1) grid in the scanner frame, median range per block
  const GW = msg.meshW || 256, GH = GW / 2;
  const nv = (GW + 1) * (GH + 1), pos = new Float32Array(nv * 3), rr = new Float32Array(nv);
  const bw = Math.max(1, Math.round(w / GW)), bh = Math.max(1, Math.round(h / GH)), buf = [];
  for (let j = 0; j <= GH; j++) for (let i = 0; i <= GW; i++) {
    const u = i / GW, v = j / GH;
    const cx = Math.min(w - 1, Math.floor(u * w)), cy = Math.min(h - 1, Math.floor(v * h));
    buf.length = 0;
    for (let y = Math.max(0, cy - (bh >> 1)); y < Math.min(h, cy + (bh >> 1) + 1); y++)
      for (let x = cx - (bw >> 1); x <= cx + (bw >> 1); x++) { const val = r[y * w + ((x + w) % w)]; if (val > 0) buf.push(val); }
    let rv = 0;
    if (buf.length) { buf.sort((a, b) => a - b); rv = buf[buf.length >> 1]; }
    const az = (0.5 - u) * 2 * Math.PI, el = (0.5 - v) * Math.PI, ce = Math.cos(el), k = j * (GW + 1) + i;
    rr[k] = rv;
    const rad = rv > 0 ? rv : 60;
    pos[k * 3] = ce * Math.cos(az) * rad; pos[k * 3 + 1] = ce * Math.sin(az) * rad; pos[k * 3 + 2] = Math.sin(el) * rad;
  }
  const idx = [];
  const ok = (a, b, c) => {
    const ra = rr[a], rb = rr[b], rc = rr[c];
    if (!(ra > 0 && rb > 0 && rc > 0)) return false;
    const mx = Math.max(ra, rb, rc), mn = Math.min(ra, rb, rc);
    return mx / mn < 1.18 || mx - mn < 0.08;
  };
  for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) {
    const a = j * (GW + 1) + i, b = a + 1, c = a + GW + 1, d = c + 1;
    if (ok(a, c, b)) idx.push(a, c, b);
    if (ok(b, c, d)) idx.push(b, c, d);
  }
  const index = new Uint32Array(idx);
  return [{ w, h, r, pos, index }, [r.buffer, pos.buffer, index.buffer]];
}

self.onmessage = async (e) => {
  const msg = e.data;
  try {
    const fn = { cloud: decodeCloud, cube: decodeCube, depth: decodeDepth }[msg.kind];
    const [result, transfer] = await fn(msg);
    self.postMessage({ id: msg.id, ok: true, ...result }, transfer);
  } catch (err) {
    self.postMessage({ id: msg.id, ok: false, error: String(err && err.message || err) });
  }
};
