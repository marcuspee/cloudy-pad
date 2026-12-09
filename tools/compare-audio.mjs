// Compare pads by measured character. Usage:
//   ffmpeg -i clip.m4a -ac 2 -ar 48000 -f f32le clip.f32       (decode a reference)
//   node tools/compare-audio.mjs ref=clip.f32:3:8 ours=ours.f32:4:12
// Each argument is name=file:startSeconds:endSeconds (raw interleaved stereo f32, 48 kHz).
// ROOT_HZ (default 130.81, C3) sets the root the note rows are measured around.
// Prints brightness, octave-band balance, note levels, stereo width, level dips and drift.
import { readFileSync } from 'node:fs';
const SR = 48000, hz = SR / (1 << 18);
const db = (x) => 20 * Math.log10(x + 1e-12), pdb = (x) => 10 * Math.log10(x + 1e-30);
function fft(re, im) { const N = re.length; for (let i = 1, j = 0; i < N; i++) { let b = N >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } } for (let len = 2; len <= N; len <<= 1) { const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang); for (let i = 0; i < N; i += len) { let cr = 1, ci = 0; for (let k = 0; k < len / 2; k++) { const a = i + k, b = a + len / 2; const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr; re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi; const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t; } } } }
function spectrum(a, s, e) { const N = 1 << 18, len = Math.min(e - s, N), re = new Float64Array(N), im = new Float64Array(N); for (let i = 0; i < len; i++) re[i] = a[s + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (len - 1))); fft(re, im); const p = new Float64Array(N / 2); for (let i = 0; i < N / 2; i++) p[i] = re[i] * re[i] + im[i] * im[i]; return p; }
const rms = (a, s, e) => { let acc = 0; for (let i = s; i < e; i++) acc += a[i] * a[i]; return Math.sqrt(acc / (e - s)); };
const ROOT = +process.env.ROOT_HZ || 130.81;
const NOTES = Object.fromEntries(Object.entries({ root: 0, fifth: 7, octave: 12, third_up_oct: 16, fifth_up: 19, oct2: 24, oct2_fifth: 31 }).map(([n, semis]) => [n, ROOT * 2 ** (semis / 12)]));

function metrics(path, from, to) {
  const raw = readFileSync(path), f = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4), n = f.length / 2;
  const L = new Float64Array(n), R = new Float64Array(n), mid = new Float64Array(n), side = new Float64Array(n);
  for (let i = 0; i < n; i++) { L[i] = f[2 * i]; R[i] = f[2 * i + 1]; mid[i] = (L[i] + R[i]) / 2; side[i] = (L[i] - R[i]) / 2; }
  const t0 = Math.round(from * SR), t1 = Math.min(n, Math.round(to * SR));
  const P = spectrum(mid, t0, t1), m = {};
  const bandSum = (lo, hi) => { let s = 0; for (let i = Math.ceil(lo / hz); i < Math.floor(hi / hz); i++) s += P[i]; return s; };
  const total = bandSum(40, 12000);
  m.centroid = 0; for (let i = Math.ceil(40 / hz); i < Math.floor(12000 / hz); i++) m.centroid += P[i] * i * hz; m.centroid = Math.round(m.centroid / total);
  for (const k of [1000, 2000, 4000]) m['above' + k / 1000 + 'k'] = pdb(bandSum(k, 12000) / total);
  [[40, 80], [80, 160], [160, 320], [320, 640], [640, 1280], [1280, 2560], [2560, 5120], [5120, 10240]].forEach(([lo, hi]) => (m[`${lo}-${hi}`] = pdb(bandSum(lo, hi) / total)));
  const lv = {}; let top = 0;
  for (const [name, f0] of Object.entries(NOTES)) { let best = 0; for (let i = Math.floor(f0 * 0.985 / hz); i <= Math.ceil(f0 * 1.015 / hz); i++) best = Math.max(best, P[i]); lv[name] = best; top = Math.max(top, best); }
  for (const name of Object.keys(NOTES)) m['note ' + name] = pdb(lv[name] / top);
  let ll = 0, rr = 0, lr = 0; for (let i = t0; i < t1; i++) { ll += L[i] * L[i]; rr += R[i] * R[i]; lr += L[i] * R[i]; }
  m.corr = lr / Math.sqrt(ll * rr); m.sideMid = db(rms(side, t0, t1)) - db(rms(mid, t0, t1));
  const w = []; for (let s = t0; s + 2400 <= t1; s += 2400) w.push(db(rms(mid, s, s + 2400)));
  const sw = [...w].sort((a, b) => a - b), med = sw[Math.floor(w.length / 2)]; m.dip50 = sw[0] - med;
  const cens = []; for (let s = t0; s + SR / 2 <= t1; s += SR / 2) { const Q = spectrum(mid, s, s + SR / 2); let c = 0, a = 0; for (let i = Math.ceil(40 / hz); i < Math.floor(8000 / hz); i++) { c += Q[i] * i * hz; a += Q[i]; } cens.push(c / a); }
  const cm = cens.reduce((a, b) => a + b, 0) / cens.length; m.wander = 100 * (Math.max(...cens) - Math.min(...cens)) / 2 / cm;
  m.rms = db(rms(mid, t0, t1)); let pk = 0; for (let i = t0; i < t1; i++) pk = Math.max(pk, Math.abs(L[i]), Math.abs(R[i])); m.peak = db(pk);
  return m;
}
const cols = process.argv.slice(2).map((a) => { const [name, rest] = a.split('='); const [p, s, e] = rest.split(':'); return [name, metrics(p, +s, +e)]; });
const rows = Object.keys(cols[0][1]);
console.log('metric'.padEnd(16) + cols.map(([n]) => n.padStart(11)).join(''));
for (const r of rows) console.log(r.padEnd(16) + cols.map(([, m]) => (typeof m[r] === 'number' ? m[r].toFixed(Math.abs(m[r]) >= 100 ? 0 : 1) : '').padStart(11)).join(''));
