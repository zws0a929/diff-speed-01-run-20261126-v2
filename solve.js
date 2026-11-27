// Fast drop-in for makefun-diff 1.0.0, written from the rule in its header.
//
// Strategy: intern each distinct line of the middle slices to a small integer
// id (one Map pass), then run Myers's greedy search on integer ids. The
// forward search runs in a small WebAssembly function (hand-written WAT,
// source below, compiled to the base64 blob in WASM_BASE64); the snapshots it
// writes stay in the module's linear memory and the edit script is rebuilt
// by backtracking in JS. A plain-JS implementation of the same search
// (jsEditRuns) is kept as the fallback for middle slices too large for the
// 16-bit snapshots (n + 2 > 65535) and for runtimes without WebAssembly.
// No objects are allocated per diagonal, no strings are compared after
// interning, and the patch is assembled with one join.
//
// The Wasm function follows the header's rule exactly: for d = 0, 1, 2, ...
// and each diagonal k = x - y from -d to d in steps of 2, the furthest point
// is one old line past the (d-1)-point on k - 1 (a deletion) or one new line
// past the (d-1)-point on k + 1 (an insertion), whichever lies further into
// the old text, deletion on a tie; no move past either text's end; no edge
// diagonal is pruned; every run of equal lines is followed to its end. The
// first path to reach both ends is the edit script.
//
// WAT source of the embedded module (compiled with wabt; the blob below is
// the binary of exactly this source):
//
// (module
//   (memory (export "mem") 256)
//   (func (export "myers") (param $a i32) (param $b i32) (param $n i32)
//         (param $m i32) (param $snap i32) (result i32 i32)
//     ;; Locals: $d $k $i $x $y $vd $vi $byDel $byIns $po $co $need $have
//     ;; $off $poff $vcarry (see myers16.wat for the full commented source).
//     ;; Layer d's snapshots live at snap + (d*d + 4*d)*2 bytes; diagonal k
//     ;; at index k+d+2 (uint16 units) stores (old position after the snake)
//     ;; + 2, or 0 when the diagonal holds no path. Each row is cleared
//     ;; with memory.fill before it is written, so slots this search never
//     ;; writes still read 0 even when the memory holds an earlier search.
//     ;; Returns (D, kFinal), the first layer reaching both ends.
//     ...)

import { setFlagsFromString } from 'node:v8';

// Ask V8 to tier the Wasm function up to the optimizing compiler eagerly, so
// even the first search runs optimized instead of in the baseline compiler.
try { setFlagsFromString('--wasm-eager-tier-up-function=0'); } catch { /* keep going without it */ }

const KEEP = 0;
const DEL = 1;
const INS = 2;
const CONTEXT = 3;
const NONE = -2; // no candidate from a diagonal; real byDel is >= 0, byIns >= -1

/** Line ids, shared by every run() call in this process (see run()). */
const lineIds = new Map();
let nextLineId = 0;

/** The embedded Wasm module (base64 of the binary compiled from the WAT above). */
const WASM_BASE64 = 'AGFzbQEAAAABCwFgBX9/f39/An9/AwIBAAUEAQCAAgcPAgNtZW0CAAVteWVycwAACrcEAbQEARB/IARBAEEK/AsAQX8hCEF/IQkCQANAIAhBAWogAk4NASAJQQFqIANODQEgACAIQQFqQQRsaigCACABIAlBAWpBBGxqKAIARw0BIAhBAWohCCAJQQFqIQkMAAsLIARBBGogCEECajsBACAIQQFqIAJOIAlBAWogA05xBEBBAEEADwtBASEFAkADQCAFIAVsQQQgBWxqIRIgBUEBayAFQQFrbEEEIAVBAWtsaiETIAQgEkECIAVsakEFakECbGohED8AQYCABGwhESAQIBFLBEAgECARa0H//wNqQYCABG5AABoLIAQgE0ECbGohDiAEIBJBAmxqIQ8gD0EAQQIgBWxBBWpBAmz8CwAgDi8BACEUQQIhBwJAA0AgByAFa0ECayEGIBQhCiAOIAdBAmxqLwEAIQsgCyEUQX4hDEF+IQ0gCkEARyAKQQFrIAJIcQRAIApBAWshDAsgC0EARyALQQJrIAZrIANIcQRAIAtBAmshDQsgDEF+RyANQX5HcgRAIAwgDU4EfyAMBSANCyEIIAggBmshCQJAA0AgCEEBaiACTg0BIAlBAWogA04NASAAIAhBAWpBBGxqKAIAIAEgCUEBakEEbGooAgBHDQEgCEEBaiEIIAlBAWohCQwACwsgDyAHQQJsaiAIQQJqOwEAIAhBAWogAk4gCUEBaiADTnEEQCAFIAYPCwsgB0ECaiEHIAdBAiAFbEECakwNAAsLIAVBAWohBSAFIAIgA2pMDQALCwAL';

/** The compiled Wasm instance, or null when WebAssembly is unavailable. */
let wasm = null;
try {
  const module = new WebAssembly.Module(Buffer.from(WASM_BASE64, 'base64'));
  wasm = new WebAssembly.Instance(module, {}).exports;
} catch {
  wasm = null;
}

/** Split a text after every '\n'; a last line without '\n' is a line too. */
function tokenize(text) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const lines = new Array(parts.length);
  let count = 0;
  for (let i = 0; i < last; i++) lines[count++] = parts[i] + '\n';
  if (parts[last] !== '') lines[count++] = parts[last];
  lines.length = count;
  return lines;
}

/**
 * Myers search on the middle slices, returning the edit runs [{kind,count}].
 * a, b: Int32Array of line ids of the middle slices; n, m: their lengths.
 * Layer d is Vs[d], an Int32Array of length 2d+5; diagonal k lives at index
 * k+d+2 and stores (old position after the snake) + 2, or 0 when the diagonal
 * holds no path. The two padding slots at each end stay 0.
 */
function jsEditRuns(a, b, n, m) {
  if (n === 0) return m === 0 ? [] : [{ kind: INS, count: m }];
  if (m === 0) return [{ kind: DEL, count: n }];

  const Vs = [];
  // d = 0: the snake from (-1, -1) on diagonal 0.
  let cur = new Int32Array(5);
  let x = -1;
  let y = -1;
  while (x + 1 < n && y + 1 < m && a[x + 1] === b[y + 1]) { x++; y++; }
  cur[2] = x + 2;
  Vs.push(cur);
  if (x + 1 >= n && y + 1 >= m) return x >= 0 ? [{ kind: KEEP, count: x + 1 }] : [];

  let D = 0;
  let kFinal = 0;
  outer: for (let d = 1; d <= n + m; d++) {
    const prev = Vs[d - 1];
    cur = new Int32Array(2 * d + 5);
    Vs.push(cur);
    // i = k + d + 2 runs 2, 4, ..., 2d+2; predecessors are prev[i-2] (deletion,
    // diagonal k-1) and prev[i] (insertion, diagonal k+1), always in range.
    for (let i = 2; i <= 2 * d + 2; i += 2) {
      const k = i - d - 2;
      const vd = prev[i - 2];
      const vi = prev[i];
      let byDel = NONE;
      let byIns = NONE;
      if (vd !== 0 && vd - 1 < n) byDel = vd - 1;
      if (vi !== 0 && vi - 2 - k < m) byIns = vi - 2;
      if (byDel === NONE && byIns === NONE) continue;
      // Tie-break: deletion wins when both reach the same old position.
      x = byDel >= byIns ? byDel : byIns;
      y = x - k;
      while (x + 1 < n && y + 1 < m && a[x + 1] === b[y + 1]) { x++; y++; }
      cur[i] = x + 2;
      if (x + 1 >= n && y + 1 >= m) { D = d; kFinal = k; break outer; }
    }
  }

  // Backtrack from (D, kFinal), rebuilding the runs in reverse.
  const rev = [];
  let k = kFinal;
  for (let d = D; d >= 1; d--) {
    const prev = Vs[d - 1];
    const i = k + d + 2;
    const curV = Vs[d][i] - 2;
    const vd = prev[i - 2];
    const vi = prev[i];
    let byDel = NONE;
    let byIns = NONE;
    if (vd !== 0 && vd - 1 < n) byDel = vd - 1;
    if (vi !== 0 && vi - 2 - k < m) byIns = vi - 2;
    const isDel = byDel >= byIns;
    const stepX = isDel ? byDel : byIns; // old position just after the edit step
    const common = curV - stepX; // snake length after the step
    if (common > 0) rev.push({ kind: KEEP, count: common });
    rev.push({ kind: isDel ? DEL : INS, count: 1 });
    k = isDel ? k - 1 : k + 1;
  }
  // d = 0 snake.
  const x0 = Vs[0][2] - 2;
  if (x0 >= 0) rev.push({ kind: KEEP, count: x0 + 1 });
  rev.reverse();
  // Merge adjacent runs of the same kind.
  const runs = [];
  for (const r of rev) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  return runs;
}

/**
 * The same search with the forward pass in Wasm. Snapshots are uint16s in
 * the module's memory (layer d at snap + (d*d + 4*d) uint16s, diagonal k at
 * index k+d+2, value (old position after the snake) + 2, 0 when no path);
 * backtracking reads them through a fresh Uint16Array view (the memory may
 * have grown during the search, which detaches earlier views).
 */
function wasmEditRuns(a, b, n, m) {
  const mem = wasm.mem;
  const aPtr = 1024;
  const bPtr = 1024 + 4 * n;
  const snapPtr = bPtr + 4 * m + 64;
  const view = new Int32Array(mem.buffer);
  view.set(a, aPtr / 4);
  view.set(b, bPtr / 4);
  const [D, kFinal] = wasm.myers(aPtr, bPtr, n, m, snapPtr);
  const S = new Uint16Array(mem.buffer);
  const sb = snapPtr / 2;
  if (D === 0) {
    const x0 = S[sb + 2] - 2;
    return x0 >= 0 ? [{ kind: KEEP, count: x0 + 1 }] : [];
  }
  const rev = [];
  let k = kFinal;
  for (let d = D; d >= 1; d--) {
    const i = k + d + 2;
    const base = sb + d * d + 4 * d;
    const pbase = sb + (d - 1) * (d - 1) + 4 * (d - 1);
    const curV = S[base + i] - 2;
    const vd = S[pbase + (i - 2)];
    const vi = S[pbase + i];
    let byDel = NONE;
    let byIns = NONE;
    if (vd !== 0 && vd - 1 < n) byDel = vd - 1;
    if (vi !== 0 && vi - 2 - k < m) byIns = vi - 2;
    const isDel = byDel >= byIns;
    const stepX = isDel ? byDel : byIns;
    const common = curV - stepX;
    if (common > 0) rev.push({ kind: KEEP, count: common });
    rev.push({ kind: isDel ? DEL : INS, count: 1 });
    k = isDel ? k - 1 : k + 1;
  }
  const x0 = S[sb + 2] - 2;
  if (x0 >= 0) rev.push({ kind: KEEP, count: x0 + 1 });
  rev.reverse();
  const runs = [];
  for (const r of rev) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  return runs;
}

/** Myers search, Wasm when it fits, JS otherwise. */
function editRuns(a, b, n, m) {
  if (n === 0) return m === 0 ? [] : [{ kind: INS, count: m }];
  if (m === 0) return [{ kind: DEL, count: n }];
  if (wasm !== null && n + 2 <= 65535) return wasmEditRuns(a, b, n, m);
  return jsEditRuns(a, b, n, m);
}

/**
 * Push a patch line as separate pieces (op, line, and '\n%\n' when the line
 * had no newline) so the final join does the concatenation instead of one
 * string concat per line. Joined with '', this is exactly op + line, with
 * the "%" line after a line that ends its text without a newline.
 */
function pushLine(out, op, line) {
  if (line.charCodeAt(line.length - 1) === 10) out.push(op, line);
  else out.push(op, line, '\n%\n');
}

export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const aStr = tokenize(input.old);
  const bStr = tokenize(input.new);
  const n = aStr.length;
  const m = bStr.length;

  // Longest common prefix, then longest common suffix of what is left.
  // String equality is the same relation as id equality, so this runs on the
  // raw lines and only the middle slices need interning.
  let prefix = 0;
  while (prefix < n && prefix < m && aStr[prefix] === bStr[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && aStr[n - 1 - suffix] === bStr[m - 1 - suffix]) suffix++;
  const nMid = n - prefix - suffix;
  const mMid = m - prefix - suffix;

  // Intern the middle lines to integer ids with a single Map shared by all
  // cases of this process: lines repeat heavily across cases, so reusing the
  // map skips re-inserting them (ids only need to agree within one case,
  // and a shared map agrees everywhere). The map is module-level state and
  // holds no run output, only line strings.
  const a = new Int32Array(nMid);
  const b = new Int32Array(mMid);
  for (let i = 0; i < nMid; i++) {
    const s = aStr[prefix + i];
    let id = lineIds.get(s);
    if (id === undefined) { id = nextLineId++; lineIds.set(s, id); }
    a[i] = id;
  }
  for (let i = 0; i < mMid; i++) {
    const s = bStr[prefix + i];
    let id = lineIds.get(s);
    if (id === undefined) { id = nextLineId++; lineIds.set(s, id); }
    b[i] = id;
  }

  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  const mid = editRuns(a, b, nMid, mMid);
  for (const r of mid) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  if (suffix > 0) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === KEEP) last.count += suffix;
    else runs.push({ kind: KEEP, count: suffix });
  }

  // Change runs: stretches of deletions/insertions between kept lines.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) { o += r.count; p += r.count; continue; }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DEL) { c.dels += r.count; o += r.count; deleted += r.count; }
    else { c.ins += r.count; p += r.count; inserted += r.count; }
  }

  // Hunks: change runs at most 2*CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) pushLine(out, '=', aStr[at]);
      for (let i = 0; i < c.dels; i++) pushLine(out, '-', aStr[c.o + i]);
      for (let i = 0; i < c.ins; i++) pushLine(out, '+', bStr[c.p + i]);
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) pushLine(out, '=', aStr[at]);
  }
  return out.join('');
}
