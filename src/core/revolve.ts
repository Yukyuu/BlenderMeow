// Pure 2D half-profile curve math, architectural lathe presets, and metric-uniform hollow wall offset for Revolve / Lathe 3D shapes
import { clamp } from './color';

export type RevolveNodeMode = 'smooth' | 'corner' | 'bezier';

export interface RevolveNode {
  /** Normalized radial distance from central Z axis in [0, 1] (0 = center axis, 1 = outer footprint radius) */
  r: number;
  /** Normalized vertical height in [0, 1] (0 = bottom z0, 1 = top z1) */
  h: number;
  mode: RevolveNodeMode;
  inDr?: number;
  inDh?: number;
  outDr?: number;
  outDh?: number;
}

export type RevolvePresetId =
  | 'onion_dome'
  | 'pagoda_spire'
  | 'cooling_tower'
  | 'pavilion_roof'
  | 'water_tower'
  | 'lantern'
  | 'vase';

export const REVOLVE_PRESETS: { id: RevolvePresetId; label: string }[] = [
  { id: 'onion_dome', label: '洋葱顶' },
  { id: 'pagoda_spire', label: '宝塔葫芦顶' },
  { id: 'cooling_tower', label: '冷却塔' },
  { id: 'pavilion_roof', label: '攒尖亭顶' },
  { id: 'water_tower', label: '蘑菇水塔' },
  { id: 'lantern', label: '灯笼/鼓体' },
  { id: 'vase', label: '古典花瓶' },
];

export interface RevolveProfilePoint {
  r: number;
  h: number;
  sharp: boolean;
}

export interface RevolveShapeLike {
  shapeType?: string;
  sizeU: number;
  sizeV: number;
  heightPx: number;
  ori?: number;
  revolveNodes?: RevolveNode[];
  revolveSides?: number;
  revolveHollow?: boolean;
  revolveThickness?: number;
}

export interface RevolveBezierSegment {
  p0: [number, number];
  c1: [number, number];
  c2: [number, number];
  p1: [number, number];
}

export function cloneRevolveNode(n: RevolveNode): RevolveNode {
  const copy: RevolveNode = {
    r: n.r,
    h: n.h,
    mode: n.mode,
  };
  if (Number.isFinite(n.inDr)) copy.inDr = n.inDr;
  if (Number.isFinite(n.inDh)) copy.inDh = n.inDh;
  if (Number.isFinite(n.outDr)) copy.outDr = n.outDr;
  if (Number.isFinite(n.outDh)) copy.outDh = n.outDh;
  return copy;
}

export function cloneRevolveNodes(nodes?: RevolveNode[]): RevolveNode[] {
  if (!Array.isArray(nodes)) return [];
  return nodes
    .filter((n): n is RevolveNode => Boolean(n && typeof n === 'object'))
    .map(cloneRevolveNode);
}

export function createRevolvePresetNodes(preset: RevolvePresetId): RevolveNode[] {
  switch (preset) {
    case 'onion_dome':
      // Bulbous lower belly peaking near r=0.98 @ h=0.35, ogee inflection shoulder, sharp finial tip (r=0, h=1)
      return [
        { r: 0.62, h: 0, mode: 'bezier', inDr: 0, inDh: 0, outDr: 0.28, outDh: 0.08 },
        { r: 0.98, h: 0.35, mode: 'bezier', inDr: 0.04, inDh: -0.18, outDr: -0.02, outDh: 0.22 },
        { r: 0.42, h: 0.72, mode: 'bezier', inDr: 0.22, inDh: -0.1, outDr: -0.22, outDh: 0.1 },
        { r: 0, h: 1, mode: 'bezier', inDr: 0.02, inDh: -0.16, outDr: 0, outDh: 0 },
      ];

    case 'pagoda_spire':
      // Tiered gourd/finial silhouette: wide lotus base -> neck -> lower sphere -> upper pearl -> sharp needle tip
      return [
        { r: 0.88, h: 0, mode: 'corner' },
        { r: 0.38, h: 0.14, mode: 'corner' },
        { r: 0.78, h: 0.34, mode: 'bezier', inDr: 0.04, inDh: -0.13, outDr: 0.02, outDh: 0.12 },
        { r: 0.28, h: 0.54, mode: 'corner' },
        { r: 0.5, h: 0.7, mode: 'bezier', inDr: 0.03, inDh: -0.09, outDr: -0.02, outDh: 0.09 },
        { r: 0.1, h: 0.83, mode: 'corner' },
        { r: 0, h: 1, mode: 'corner' },
      ];

    case 'cooling_tower':
      // Iconic industrial hyperboloid: wide base r=0.95 -> pinched waist r=0.58 @ h=0.68 -> flared rim r=0.72 @ h=1
      return [
        { r: 0.95, h: 0, mode: 'bezier', inDr: 0, inDh: 0, outDr: -0.15, outDh: 0.24 },
        { r: 0.58, h: 0.68, mode: 'bezier', inDr: 0.01, inDh: -0.22, outDr: -0.01, outDh: 0.14 },
        { r: 0.72, h: 1, mode: 'bezier', inDr: -0.07, inDh: -0.1, outDr: 0, outDh: 0 },
      ];

    case 'pavilion_roof':
      // Classic East Asian concave upturned eaves sweeping inward to a crisp finial tip
      return [
        { r: 1, h: 0, mode: 'bezier', inDr: 0, inDh: 0, outDr: -0.34, outDh: 0.06 },
        { r: 0.36, h: 0.44, mode: 'bezier', inDr: 0.24, inDh: -0.18, outDr: -0.14, outDh: 0.14 },
        { r: 0.09, h: 0.8, mode: 'corner' },
        { r: 0, h: 1, mode: 'corner' },
      ];

    case 'water_tower':
      // Narrow cylindrical shaft (r=0.28, h=0..0.48), crisp flare to rounded mushroom tank (r=0.95 @ h=0.74), domed top
      return [
        { r: 0.28, h: 0, mode: 'corner' },
        { r: 0.28, h: 0.48, mode: 'corner' },
        { r: 0.95, h: 0.74, mode: 'bezier', inDr: -0.02, inDh: -0.16, outDr: 0, outDh: 0.14 },
        { r: 0.72, h: 0.93, mode: 'bezier', inDr: 0.15, inDh: -0.03, outDr: -0.22, outDh: 0.05 },
        { r: 0, h: 1, mode: 'bezier', inDr: 0.26, inDh: 0, outDr: 0, outDh: 0 },
      ];

    case 'lantern':
      // Symmetrical slightly flattened lantern / drum body (r=0.42 ends, r=0.96 smooth equator)
      return [
        { r: 0.42, h: 0, mode: 'bezier', inDr: 0, inDh: 0, outDr: 0.34, outDh: 0.06 },
        { r: 0.96, h: 0.5, mode: 'bezier', inDr: 0, inDh: -0.28, outDr: 0, outDh: 0.28 },
        { r: 0.42, h: 1, mode: 'bezier', inDr: 0.34, inDh: -0.06, outDr: 0, outDh: 0 },
      ];

    case 'vase':
      // Classical pedestal base -> plump belly -> slender neck -> gracefully flared rim (r=0.62 @ h=1)
      return [
        { r: 0.48, h: 0, mode: 'corner' },
        { r: 0.36, h: 0.09, mode: 'corner' },
        { r: 0.92, h: 0.42, mode: 'bezier', inDr: 0.06, inDh: -0.2, outDr: -0.02, outDh: 0.2 },
        { r: 0.34, h: 0.76, mode: 'bezier', inDr: 0.04, inDh: -0.14, outDr: -0.01, outDh: 0.1 },
        { r: 0.62, h: 1, mode: 'bezier', inDr: -0.14, inDh: -0.06, outDr: 0, outDh: 0 },
      ];
  }
}

export function sanitizeRevolveNodesInPlace(nodes: RevolveNode[]): void {
  let writeIdx = 0;
  for (let i = 0; i < nodes.length; i++) {
    const raw = nodes[i] as RevolveNode | null | undefined;
    if (raw && typeof raw === 'object') {
      nodes[writeIdx++] = raw;
    }
  }
  nodes.length = writeIdx;

  if (nodes.length < 2) {
    const def = createRevolvePresetNodes('onion_dome');
    nodes.splice(0, nodes.length, ...def);
    return;
  }

  for (let i = 0; i < nodes.length; i++) {
    const nd = nodes[i];
    const fallbackH = i / Math.max(1, nodes.length - 1);
    nd.r = clamp(Number.isFinite(nd.r) ? nd.r : 0.6, 0, 1);
    nd.h = clamp(Number.isFinite(nd.h) ? nd.h : fallbackH, 0, 1);
    if (nd.mode !== 'smooth' && nd.mode !== 'corner' && nd.mode !== 'bezier') {
      nd.mode = 'smooth';
    }
    if (nd.mode === 'bezier') {
      nd.inDr = clamp(Number.isFinite(nd.inDr) ? nd.inDr! : 0, -0.8, 0.8);
      nd.inDh = clamp(Number.isFinite(nd.inDh) ? nd.inDh! : -0.1, -0.8, 0.8);
      nd.outDr = clamp(Number.isFinite(nd.outDr) ? nd.outDr! : 0, -0.8, 0.8);
      nd.outDh = clamp(Number.isFinite(nd.outDh) ? nd.outDh! : 0.1, -0.8, 0.8);
    }
  }

  // Ensure non-decreasing vertical height h (stable sort preserves horizontal shelves with equal h)
  let needsSort = false;
  for (let i = 1; i < nodes.length; i++) {
    if (nodes[i].h < nodes[i - 1].h) {
      needsSort = true;
      break;
    }
  }
  if (needsSort) {
    nodes.sort((a, b) => a.h - b.h);
  }

  nodes[0].h = 0;
  nodes[nodes.length - 1].h = 1;
  for (let i = 1; i < nodes.length - 1; i++) {
    if (nodes[i].h < nodes[i - 1].h) {
      nodes[i].h = nodes[i - 1].h;
    }
  }
}

export function normalizeRevolveNodes(nodes?: RevolveNode[]): RevolveNode[] {
  const cloned = cloneRevolveNodes(nodes);
  if (cloned.length < 2) {
    return createRevolvePresetNodes('onion_dome');
  }
  sanitizeRevolveNodesInPlace(cloned);
  return cloned;
}

export function computeRevolveSmoothHandles(
  nodes: RevolveNode[],
  idx: number,
): { inDr: number; inDh: number; outDr: number; outDh: number } {
  const n = nodes.length;
  if (n < 2) return { inDr: 0, inDh: -0.1, outDr: 0, outDh: 0.1 };
  if (idx <= 0) {
    const dr = (nodes[1].r - nodes[0].r) / 3;
    const dh = (nodes[1].h - nodes[0].h) / 3;
    return { inDr: 0, inDh: 0, outDr: dr, outDh: dh };
  }
  if (idx >= n - 1) {
    const dr = (nodes[n - 1].r - nodes[n - 2].r) / 3;
    const dh = (nodes[n - 1].h - nodes[n - 2].h) / 3;
    return { inDr: -dr, inDh: -dh, outDr: 0, outDh: 0 };
  }
  const tr = (nodes[idx + 1].r - nodes[idx - 1].r) / 6;
  const th = (nodes[idx + 1].h - nodes[idx - 1].h) / 6;
  return { inDr: -tr, inDh: -th, outDr: tr, outDh: th };
}

export function evaluateRevolveBezierSegments(rawNodes?: RevolveNode[]): RevolveBezierSegment[] {
  const nodes = normalizeRevolveNodes(rawNodes);
  const n = nodes.length;
  if (n < 2) return [];

  const tangents: [number, number][] = new Array(n);
  for (let i = 0; i < n; i++) {
    if (i === 0) {
      tangents[i] = [nodes[1].r - nodes[0].r, nodes[1].h - nodes[0].h];
    } else if (i === n - 1) {
      tangents[i] = [nodes[n - 1].r - nodes[n - 2].r, nodes[n - 1].h - nodes[n - 2].h];
    } else {
      tangents[i] = [
        (nodes[i + 1].r - nodes[i - 1].r) * 0.5,
        (nodes[i + 1].h - nodes[i - 1].h) * 0.5,
      ];
    }
  }

  const segs: RevolveBezierSegment[] = [];
  for (let i = 0; i < n - 1; i++) {
    const a = nodes[i];
    const b = nodes[i + 1];
    const p0: [number, number] = [a.r, a.h];
    const p1: [number, number] = [b.r, b.h];

    let c1: [number, number];
    if (a.mode === 'corner') {
      c1 = [a.r + (b.r - a.r) / 3, a.h + (b.h - a.h) / 3];
    } else if (a.mode === 'bezier') {
      c1 = [a.r + (a.outDr ?? 0), a.h + (a.outDh ?? 0)];
    } else {
      c1 = [a.r + tangents[i][0] / 3, a.h + tangents[i][1] / 3];
    }

    let c2: [number, number];
    if (b.mode === 'corner') {
      c2 = [b.r - (b.r - a.r) / 3, b.h - (b.h - a.h) / 3];
    } else if (b.mode === 'bezier') {
      c2 = [b.r + (b.inDr ?? 0), b.h + (b.inDh ?? 0)];
    } else {
      c2 = [b.r - tangents[i + 1][0] / 3, b.h - tangents[i + 1][1] / 3];
    }

    segs.push({ p0, c1, c2, p1 });
  }

  return segs;
}

function evalCubicBezier(seg: RevolveBezierSegment, t: number): [number, number] {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  const r =
    mt2 * mt * seg.p0[0] +
    3 * mt2 * t * seg.c1[0] +
    3 * mt * t2 * seg.c2[0] +
    t2 * t * seg.p1[0];
  const h =
    mt2 * mt * seg.p0[1] +
    3 * mt2 * t * seg.c1[1] +
    3 * mt * t2 * seg.c2[1] +
    t2 * t * seg.p1[1];
  return [r, h];
}

function isNodeSharp(nodes: RevolveNode[], segs: RevolveBezierSegment[], idx: number): boolean {
  if (idx <= 0 || idx >= nodes.length - 1) return true;
  if (nodes[idx].mode === 'corner') return true;
  const prevSeg = segs[idx - 1];
  const nextSeg = segs[idx];
  if (!prevSeg || !nextSeg) return true;

  let inTr = prevSeg.p1[0] - prevSeg.c2[0];
  let inTh = prevSeg.p1[1] - prevSeg.c2[1];
  let inLen = Math.hypot(inTr, inTh);
  if (inLen < 1e-5) {
    inTr = prevSeg.p1[0] - prevSeg.p0[0];
    inTh = prevSeg.p1[1] - prevSeg.p0[1];
    inLen = Math.hypot(inTr, inTh);
  }

  let outTr = nextSeg.c1[0] - nextSeg.p0[0];
  let outTh = nextSeg.c1[1] - nextSeg.p0[1];
  let outLen = Math.hypot(outTr, outTh);
  if (outLen < 1e-5) {
    outTr = nextSeg.p1[0] - nextSeg.p0[0];
    outTh = nextSeg.p1[1] - nextSeg.p0[1];
    outLen = Math.hypot(outTr, outTh);
  }

  if (inLen > 1e-5 && outLen > 1e-5) {
    const cosA = (inTr * outTr + inTh * outTh) / (inLen * outLen);
    if (cosA < 0.965) return true;
  }
  return false;
}

/**
 * Evaluates a revolve half-profile into ordered points from bottom (h=0) to top (h=1).
 * Smooth/bezier spans are subdivided by arc length; corner-to-corner segments stay crisp.
 */
export function sampleRevolveProfile(nodes?: RevolveNode[], totalSamples = 48): RevolveProfilePoint[] {
  const norm = normalizeRevolveNodes(nodes);
  const segs = evaluateRevolveBezierSegments(norm);
  if (segs.length === 0) {
    return [
      { r: 0.6, h: 0, sharp: true },
      { r: 0.6, h: 1, sharp: true },
    ];
  }

  const targetTotal = Math.max(8, Math.round(totalSamples));
  const segCount = segs.length;
  const isStraight = new Array<boolean>(segCount);
  const segLengths = new Float64Array(segCount);
  let curvedTotalLen = 0;
  let straightCount = 0;

  for (let i = 0; i < segCount; i++) {
    const a = norm[i];
    const b = norm[i + 1];
    const straight = a.mode === 'corner' && b.mode === 'corner';
    isStraight[i] = straight;
    if (straight) {
      segLengths[i] = Math.hypot(b.r - a.r, b.h - a.h);
      straightCount++;
    } else {
      let len = 0;
      let [pr, ph] = segs[i].p0;
      const probeSteps = 16;
      for (let k = 1; k <= probeSteps; k++) {
        const [qr, qh] = evalCubicBezier(segs[i], k / probeSteps);
        len += Math.hypot(qr - pr, qh - ph);
        pr = qr;
        ph = qh;
      }
      segLengths[i] = len;
      curvedTotalLen += len;
    }
  }

  const curvedBudget = Math.max(segCount - straightCount, targetTotal - straightCount);
  const out: RevolveProfilePoint[] = [
    { r: clamp(norm[0].r, 0, 1), h: 0, sharp: true },
  ];

  for (let i = 0; i < segCount; i++) {
    const endSharp = isNodeSharp(norm, segs, i + 1);
    const endR = clamp(norm[i + 1].r, 0, 1);
    const endH = i === segCount - 1 ? 1 : clamp(norm[i + 1].h, 0, 1);

    if (isStraight[i]) {
      out.push({ r: endR, h: endH, sharp: endSharp });
      continue;
    }

    const share = curvedTotalLen > 1e-6 ? segLengths[i] / curvedTotalLen : 1 / Math.max(1, segCount - straightCount);
    const steps = Math.max(3, Math.round(curvedBudget * share));
    for (let k = 1; k < steps; k++) {
      const [sr, sh] = evalCubicBezier(segs[i], k / steps);
      out.push({
        r: clamp(sr, 0, 1),
        h: clamp(sh, 0, 1),
        sharp: false,
      });
    }
    out.push({ r: endR, h: endH, sharp: endSharp });
  }

  // Enforce strict endpoints and bounds
  out[0].h = 0;
  out[0].sharp = true;
  out[out.length - 1].h = 1;
  out[out.length - 1].sharp = true;
  return out;
}

/**
 * Computes a metric-uniform inward normal offset of the outer revolve profile for hollow shells
 * (such as cooling towers, vases, planters, and open drums).
 * Clamps inner radii so hollow shells never self-intersect or invert past the central axis.
 */
export function sampleRevolveInnerProfile(
  outerPts: RevolveProfilePoint[],
  thickness: number,
  radiusMetric: number,
  heightMetric: number,
): RevolveProfilePoint[] {
  const n = outerPts.length;
  if (n < 2) {
    return outerPts.map((p) => {
      const maxR = Math.max(0, p.r - 0.02);
      const minR = Math.min(0.04, maxR);
      return {
        r: clamp(p.r - clamp(thickness, 0.04, 0.8), minR, maxR),
        h: clamp(p.h, 0, 1),
        sharp: p.sharp,
      };
    });
  }

  const R = Math.max(2, Number.isFinite(radiusMetric) ? radiusMetric : 18);
  const H = Math.max(2, Number.isFinite(heightMetric) ? heightMetric : 24);
  const thick = clamp(Number.isFinite(thickness) ? thickness : 0.22, 0.04, 0.82);
  // Metric-uniform physical wall depth D (in vertical-equivalent pixels)
  const D = thick * Math.min(R, H);

  // Compute per-segment inward unit normals in physical (R_phys, Z_phys) coordinates.
  // Moving upward along profile: tangent = (dR, dZ), inward normal = (-dZ, dR) / len.
  const segNx = new Float64Array(n - 1);
  const segNy = new Float64Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    const dR = (outerPts[i + 1].r - outerPts[i].r) * R;
    const dZ = (outerPts[i + 1].h - outerPts[i].h) * H;
    const len = Math.hypot(dR, dZ);
    if (len > 1e-6) {
      segNx[i] = -dZ / len;
      segNy[i] = dR / len;
    } else {
      segNx[i] = -1;
      segNy[i] = 0;
    }
  }

  const inner: RevolveProfilePoint[] = new Array(n);

  for (let i = 0; i < n; i++) {
    const pt = outerPts[i];
    let nx: number;
    let ny: number;
    let miter = 1;

    if (i === 0) {
      nx = segNx[0];
      ny = segNy[0];
    } else if (i === n - 1) {
      nx = segNx[n - 2];
      ny = segNy[n - 2];
    } else {
      const ax = segNx[i - 1];
      const ay = segNy[i - 1];
      const bx = segNx[i];
      const by = segNy[i];
      const sx = ax + bx;
      const sy = ay + by;
      const sLen = Math.hypot(sx, sy);
      if (sLen > 1e-5) {
        nx = sx / sLen;
        ny = sy / sLen;
        const dot = nx * ax + ny * ay;
        miter = dot > 0.35 ? clamp(1 / dot, 1, 1.5) : 1;
      } else {
        nx = -1;
        ny = 0;
      }
    }

    let rawR: number;
    let rawH: number;
    if (i === 0) {
      // Pin bottom edge to h = 0 for a clean flat standing ring
      const horizFactor = Math.abs(nx) > 0.35 ? clamp(1 / Math.abs(nx), 1, 1.5) : 1;
      rawR = pt.r - (D * horizFactor) / R;
      rawH = 0;
    } else if (i === n - 1) {
      // Pin top rim to h = 1 for a clean open rim ring
      const horizFactor = Math.abs(nx) > 0.35 ? clamp(1 / Math.abs(nx), 1, 1.5) : 1;
      rawR = pt.r - (D * horizFactor) / R;
      rawH = 1;
    } else {
      rawR = pt.r + (nx * D * miter) / R;
      rawH = pt.h + (ny * D * miter) / H;
    }

    // Clamp radial coordinate to [0.04, outerR - 0.02] (gracefully clamping to [0, max(0, outerR - 0.02)] near axis tips)
    const maxInnerR = Math.max(0, pt.r - 0.02);
    const minInnerR = Math.min(0.04, maxInnerR);
    const clampedR = clamp(rawR, minInnerR, maxInnerR);
    const clampedH = i === 0 ? 0 : i === n - 1 ? 1 : clamp(rawH, 0.005, 0.995);

    inner[i] = {
      r: clampedR,
      h: clampedH,
      sharp: pt.sharp,
    };
  }

  // Prevent vertical self-intersection along the inner cavity wall by enforcing non-decreasing h
  for (let i = 1; i < n - 1; i++) {
    if (inner[i].h < inner[i - 1].h) {
      inner[i].h = inner[i - 1].h;
    }
  }
  inner[0].h = 0;
  inner[n - 1].h = 1;

  return inner;
}
