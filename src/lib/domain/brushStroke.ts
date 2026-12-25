import type { Point, Stroke } from '$lib/types';
import { isSmoothTurn } from './strokePath';

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const r1 = (n: number): number => Math.round(n);

interface CornerInfo { arc: number; strength: number; }

function subdivideStroke(rawPts: ReadonlyArray<Point> | null | undefined): { pts: Stroke; corners: CornerInfo[] } {
  const clean: Stroke = [];
  for (const p of rawPts || []) {
    if (!p || p.length < 2) continue;
    const x = Number(p[0]), y = Number(p[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (clean.length && Math.hypot(x - clean[clean.length - 1][0], y - clean[clean.length - 1][1]) < 1.5) continue;
    clean.push([x, y]);
  }
  if (!clean.length) return { pts: [], corners: [] };
  if (clean.length === 1) return { pts: [clean[0], [clean[0][0] + 12, clean[0][1] + 12]], corners: [] };

  const dense: Stroke = [clean[0]], corners: CornerInfo[] = [];
  let cx = clean[0][0], cy = clean[0][1], arc = 0;

  const pushDense = (nx: number, ny: number): void => {
    const prev = dense[dense.length - 1], d = Math.hypot(nx - prev[0], ny - prev[1]);
    if (d < 0.8) return;
    const segs = Math.max(1, Math.ceil(d / 36));
    for (let k = 1; k <= segs; k++) {
      const f = k / segs;
      arc += d / segs;
      dense.push([prev[0] + (nx - prev[0]) * f, prev[1] + (ny - prev[1]) * f]);
    }
  };

  if (clean.length === 2) {
    pushDense(clean[1][0], clean[1][1]);
  } else {
    for (let i = 1; i < clean.length - 1; i++) {
      const prev = clean[i - 1], cur = clean[i], next = clean[i + 1];
      const ax = cur[0] - prev[0], ay = cur[1] - prev[1], bx = next[0] - cur[0], by = next[1] - cur[1];
      const cos = (ax * bx + ay * by) / ((Math.hypot(ax, ay) || 1) * (Math.hypot(bx, by) || 1));
      if (isSmoothTurn(prev, cur, next)) {
        const mx = (cur[0] + next[0]) * 0.5, my = (cur[1] + next[1]) * 0.5;
        const approx = Math.hypot(cur[0] - cx, cur[1] - cy) + Math.hypot(mx - cur[0], my - cur[1]);
        const steps = Math.max(3, Math.min(10, Math.ceil(approx / 36)));
        for (let k = 1; k <= steps; k++) {
          const t = k / steps, mt = 1 - t;
          const qx = mt * mt * cx + 2 * mt * t * cur[0] + t * t * mx;
          const qy = mt * mt * cy + 2 * mt * t * cur[1] + t * t * my;
          const last = dense[dense.length - 1];
          arc += Math.hypot(qx - last[0], qy - last[1]);
          dense.push([qx, qy]);
        }
        if (cos < 0.62) corners.push({ arc: arc - approx * 0.45, strength: (0.65 - cos) * 0.6 });
        cx = mx; cy = my;
      } else {
        pushDense(cur[0], cur[1]);
        corners.push({ arc, strength: clamp(1.0 - cos * 0.5, 0.55, 1.15) });
        cx = cur[0]; cy = cur[1];
      }
    }
    pushDense(clean[clean.length - 1][0], clean[clean.length - 1][1]);
  }
  return { pts: dense, corners };
}

export function strokeToBrushPolygon(
  rawPts: ReadonlyArray<Point> | null | undefined,
  { baseHalfWidth = 31.5, contrast = 1.14, seed = 0 }: { baseHalfWidth?: number; contrast?: number; seed?: number } = {}
): string {
  const { pts, corners } = subdivideStroke(rawPts);
  const n = pts.length;
  if (n < 2) return '';

  const arcs = new Float64Array(n);
  for (let i = 1; i < n; i++) arcs[i] = arcs[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  const L = Math.max(1, arcs[n - 1]);

  const tailIdx = Math.max(0, n - 4);
  const ex = pts[n - 1][0] - pts[tailIdx][0], ey = pts[n - 1][1] - pts[tailIdx][1];
  const em = Math.hypot(ex, ey) || 1, ux = ex / em, uy = ey / em;
  const isDot = L < 178;
  const isPie = !isDot && ux < -0.22 && uy > 0.22;
  const isTi = !isDot && ux > 0.28 && uy < -0.22;
  const isNa = !isDot && L >= 200 && ux > 0.28 && uy > 0.28;
  const isHeng = !isDot && ux > 0.55 && Math.abs(uy) < 0.48;

  const txArr = new Float64Array(n), tyArr = new Float64Array(n), wArr = new Float64Array(n);
  const left: Point[] = [], right: Point[] = [];
  for (let i = 0; i < n; i++) {
    const i0 = Math.max(0, i - 1), i1 = Math.min(n - 1, i + 1);
    const dx = pts[i1][0] - pts[i0][0], dy = pts[i1][1] - pts[i0][1], dm = Math.hypot(dx, dy) || 1;
    txArr[i] = dx / dm; tyArr[i] = dy / dm;

    const t = arcs[i] / L;
    const dirW = 0.88 + 0.19 * Math.abs(tyArr[i]) + 0.06 * Math.abs(txArr[i] * 0.707 - tyArr[i] * 0.707);
    let profile = 1;
    if (isDot) {
      profile = t < 0.72 ? 0.46 + 0.92 * Math.pow(t / 0.72, 0.82) : 1.38 - 0.56 * Math.pow((t - 0.72) / 0.28, 1.35);
    } else if (isNa) {
      const tail = t > 0.76 ? 1 - 0.76 * Math.pow((t - 0.76) / 0.24, 1.15) : 1;
      profile = (0.94 + 0.14 * Math.exp(-((t / 0.11) ** 2)) - 0.15 * Math.sin(Math.PI * clamp(t / 0.68, 0, 1)) + 0.42 * Math.exp(-(((t - 0.74) / 0.13) ** 2))) * tail;
    } else if (isPie || isTi) {
      const taper = t > 0.58 ? 1 - 0.78 * Math.pow((t - 0.58) / 0.42, 1.3) : 1;
      profile = (0.98 + 0.30 * Math.exp(-(((t - 0.04) / 0.12) ** 2)) - 0.10 * Math.sin(Math.PI * clamp(t / 0.72, 0, 1))) * taper;
    } else if (isHeng) {
      const endRound = t > 0.94 ? 1 - 0.36 * ((t - 0.94) / 0.06) : 1;
      profile = (0.96 + 0.28 * Math.exp(-(((t - 0.04) / 0.11) ** 2)) - 0.22 * Math.sin(Math.PI * t) + 0.22 * Math.exp(-(((t - 0.91) / 0.085) ** 2))) * endRound;
    } else {
      const tail = t > 0.80 ? 1 - 0.54 * Math.pow((t - 0.80) / 0.20, 1.25) : 1;
      profile = (0.99 + 0.29 * Math.exp(-(((t - 0.04) / 0.11) ** 2)) - 0.16 * Math.sin(Math.PI * clamp(t / 0.88, 0, 1))) * tail;
    }

    let dwell = 0;
    for (const c of corners) { const dist = (arcs[i] - c.arc) / 38; dwell += 0.28 * c.strength * Math.exp(-dist * dist); }
    const ripple = 0.035 * Math.sin(t * Math.PI * 3.1 + seed * 1.7);
    const hw = clamp(baseHalfWidth * dirW * (1 + (profile - 1) * contrast + dwell + ripple), baseHalfWidth * 0.2, baseHalfWidth * 1.56);
    wArr[i] = hw;

    const tilt = i < 3 && !isDot ? Math.max(0, (1 - t * 6) * baseHalfWidth * 0.14) : 0;
    const sx = pts[i][0] - tilt * 0.4, sy = pts[i][1] - tilt * 0.3;
    left.push([sx - tyArr[i] * hw, sy + txArr[i] * hw]);
    right.push([sx + tyArr[i] * hw, sy - txArr[i] * hw]);
  }

  const relax = (arr: Point[]): Point[] =>
    arr.length < 4
      ? arr
      : [arr[0], ...arr.slice(1, -1).map((p, i): Point => [arr[i][0] * 0.18 + p[0] * 0.64 + arr[i + 2][0] * 0.18, arr[i][1] * 0.18 + p[1] * 0.64 + arr[i + 2][1] * 0.18]), arr[arr.length - 1]];
  const Lf = relax(left), Rt = relax(right);
  const p0 = pts[0], t0x = txArr[0], t0y = tyArr[0], n0x = -t0y, n0y = t0x, w0 = wArr[0];
  const pe = pts[n - 1], tex = txArr[n - 1], tey = tyArr[n - 1], nex = -tey, ney = tex, we = wArr[n - 1];
  const capE = isPie || isTi || isNa ? 1.35 : isDot ? 1.05 : 0.88;
  const capS = isDot ? 0.95 : 0.92;

  const poly: Point[] = [
    ...Lf,
    [pe[0] + (nex * 0.55 + tex * 0.85) * we, pe[1] + (ney * 0.55 + tey * 0.85) * we],
    [pe[0] + tex * we * capE, pe[1] + tey * we * capE],
    [pe[0] + (-nex * 0.55 + tex * 0.85) * we, pe[1] + (-ney * 0.55 + tey * 0.85) * we],
    ...Rt.reverse(),
    [p0[0] + (-n0x * 0.65 - t0x * 0.72) * w0, p0[1] + (-n0y * 0.65 - t0y * 0.72) * w0],
    [p0[0] - t0x * w0 * capS - n0x * w0 * (isDot ? 0 : 0.16), p0[1] - t0y * w0 * capS - n0y * w0 * (isDot ? 0 : 0.16)],
    [p0[0] + (n0x * 0.70 - t0x * 0.62) * w0, p0[1] + (n0y * 0.70 - t0y * 0.62) * w0],
  ];

  const m = poly.length;
  const mid = (a: Point, b: Point): Point => [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
  const f = mid(poly[m - 1], poly[0]);
  let d = `M ${r1(f[0])} ${r1(f[1])}`;
  for (let i = 0; i < m; i++) {
    const cur = poly[i], mp = mid(cur, poly[(i + 1) % m]);
    d += ` Q ${r1(cur[0])} ${r1(cur[1])} ${r1(mp[0])} ${r1(mp[1])}`;
  }
  return `${d} Z`;
}
