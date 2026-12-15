export type StairStyle = 'solid' | 'open';
export type StairLayout = 'straight' | 'l_turn';
export type TorusProfile = 'circle' | 'square' | 'octagon';

export interface LocalMeshTri {
  a: [number, number, number];
  b: [number, number, number];
  c: [number, number, number];
  nA?: [number, number, number];
  nB?: [number, number, number];
  nC?: [number, number, number];
  tag: 'top' | 'outer' | 'inner' | 'bottom';
}

export interface LocalShapeMesh {
  tris: LocalMeshTri[];
  canSelfShadow: boolean;
}

export interface RevolveProfilePt {
  r: number;
  h: number;
  sharp: boolean;
}

type Vec3Tuple = [number, number, number];
type TriTag = LocalMeshTri['tag'];

const METRIC_PX_PER_CELL = 18;
const DEGENERATE_AREA_EPS = 1e-8;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function normalize3(x: number, y: number, z: number, fallback: Vec3Tuple = [0, 0, 1]): Vec3Tuple {
  const len = Math.hypot(x, y, z);
  if (len < 1e-12) return fallback;
  const inv = 1 / len;
  return [x * inv, y * inv, z * inv];
}

function avgNormals3(a: Vec3Tuple, b: Vec3Tuple, c: Vec3Tuple, fallback: Vec3Tuple): Vec3Tuple {
  const sx = a[0] + b[0] + c[0];
  const sy = a[1] + b[1] + c[1];
  const sz = a[2] + b[2] + c[2];
  return normalize3(sx, sy, sz, fallback);
}

/**
 * Push a single triangle in normalized local [lu, lv, hFrac] space,
 * automatically enforcing Blender Meow's outward winding invariant:
 *   e1 = B - A, e2 = C - A, outward = -(e1 x e2)
 * so that dot(outward, refOutwardMetric) >= 0 and front-facing screen area2 < 0.
 * Degenerate zero-area triangles are skipped.
 */
function pushTri(
  tris: LocalMeshTri[],
  a: Vec3Tuple,
  b: Vec3Tuple,
  c: Vec3Tuple,
  refOutwardMetric: Vec3Tuple,
  lsu: number,
  lsv: number,
  heightPx: number,
  tag: TriTag,
  nA?: Vec3Tuple,
  nB?: Vec3Tuple,
  nC?: Vec3Tuple,
): void {
  const sx = Math.max(1e-6, lsu) * METRIC_PX_PER_CELL;
  const sy = Math.max(1e-6, lsv) * METRIC_PX_PER_CELL;
  const sz = Math.max(1e-6, heightPx);

  const e1x = (b[0] - a[0]) * sx;
  const e1y = (b[1] - a[1]) * sy;
  const e1z = (b[2] - a[2]) * sz;
  const e2x = (c[0] - a[0]) * sx;
  const e2y = (c[1] - a[1]) * sy;
  const e2z = (c[2] - a[2]) * sz;

  const nx = -(e1y * e2z - e1z * e2y);
  const ny = -(e1z * e2x - e1x * e2z);
  const nz = -(e1x * e2y - e1y * e2x);
  if (Math.hypot(nx, ny, nz) < DEGENERATE_AREA_EPS) return;

  const dot = nx * refOutwardMetric[0] + ny * refOutwardMetric[1] + nz * refOutwardMetric[2];
  let outB = b;
  let outC = c;
  let outNB = nB;
  let outNC = nC;
  if (dot < 0) {
    outB = c;
    outC = b;
    outNB = nC;
    outNC = nB;
  }

  const tri: LocalMeshTri = { a, b: outB, c: outC, tag };
  if (nA && outNB && outNC) {
    tri.nA = nA;
    tri.nB = outNB;
    tri.nC = outNC;
  }
  tris.push(tri);
}

/**
 * Split a perimeter-ordered quad (p0 -> p1 -> p2 -> p3) into two consistently
 * outward-wound triangles using pushTri.
 */
function pushQuad(
  tris: LocalMeshTri[],
  p0: Vec3Tuple,
  p1: Vec3Tuple,
  p2: Vec3Tuple,
  p3: Vec3Tuple,
  refOutwardMetric: Vec3Tuple,
  lsu: number,
  lsv: number,
  heightPx: number,
  tag: TriTag,
  n0?: Vec3Tuple,
  n1?: Vec3Tuple,
  n2?: Vec3Tuple,
  n3?: Vec3Tuple,
): void {
  const ref1 = n0 && n1 && n2 ? avgNormals3(n0, n1, n2, refOutwardMetric) : refOutwardMetric;
  const ref2 = n0 && n2 && n3 ? avgNormals3(n0, n2, n3, refOutwardMetric) : refOutwardMetric;
  pushTri(tris, p0, p1, p2, ref1, lsu, lsv, heightPx, tag, n0, n1, n2);
  pushTri(tris, p0, p2, p3, ref2, lsu, lsv, heightPx, tag, n0, n2, n3);
}

interface BoxFaceOpts {
  emitNegU?: boolean;
  emitPosU?: boolean;
  emitNegV?: boolean;
  emitPosV?: boolean;
  emitTop?: boolean;
  emitBottom?: boolean;
  negUH0?: number;
  negVH0?: number;
  posVH0?: number;
}

function pushAxisBox(
  tris: LocalMeshTri[],
  u0: number,
  u1: number,
  v0: number,
  v1: number,
  h0: number,
  h1: number,
  lsu: number,
  lsv: number,
  heightPx: number,
  faces?: BoxFaceOpts,
): void {
  if (u1 - u0 < 1e-7 || v1 - v0 < 1e-7 || h1 - h0 < 1e-7) return;

  const emitTop = faces?.emitTop ?? true;
  const emitBottom = faces?.emitBottom ?? true;
  const emitNegU = faces?.emitNegU ?? true;
  const emitPosU = faces?.emitPosU ?? true;
  const emitNegV = faces?.emitNegV ?? true;
  const emitPosV = faces?.emitPosV ?? true;

  if (emitTop) {
    pushQuad(
      tris,
      [u0, v0, h1],
      [u0, v1, h1],
      [u1, v1, h1],
      [u1, v0, h1],
      [0, 0, 1],
      lsu,
      lsv,
      heightPx,
      'top',
    );
  }
  if (emitBottom) {
    pushQuad(
      tris,
      [u0, v0, h0],
      [u1, v0, h0],
      [u1, v1, h0],
      [u0, v1, h0],
      [0, 0, -1],
      lsu,
      lsv,
      heightPx,
      'bottom',
    );
  }
  if (emitNegU) {
    const startH = faces?.negUH0 ?? h0;
    if (h1 - startH > 1e-7) {
      pushQuad(
        tris,
        [u0, v0, startH],
        [u0, v1, startH],
        [u0, v1, h1],
        [u0, v0, h1],
        [-1, 0, 0],
        lsu,
        lsv,
        heightPx,
        'outer',
      );
    }
  }
  if (emitPosU) {
    pushQuad(
      tris,
      [u1, v0, h0],
      [u1, v0, h1],
      [u1, v1, h1],
      [u1, v1, h0],
      [1, 0, 0],
      lsu,
      lsv,
      heightPx,
      'outer',
    );
  }
  if (emitNegV) {
    const startH = faces?.negVH0 ?? h0;
    if (h1 - startH > 1e-7) {
      pushQuad(
        tris,
        [u0, v0, startH],
        [u0, v0, h1],
        [u1, v0, h1],
        [u1, v0, startH],
        [0, -1, 0],
        lsu,
        lsv,
        heightPx,
        'outer',
      );
    }
  }
  if (emitPosV) {
    const startH = faces?.posVH0 ?? h0;
    if (h1 - startH > 1e-7) {
      pushQuad(
        tris,
        [u0, v1, startH],
        [u1, v1, startH],
        [u1, v1, h1],
        [u0, v1, h1],
        [0, 1, 0],
        lsu,
        lsv,
        heightPx,
        'outer',
      );
    }
  }
}

export function buildStairsMesh(opts: {
  steps: number;
  style: StairStyle;
  layout: StairLayout;
  lsu: number;
  lsv: number;
  heightPx: number;
}): LocalShapeMesh {
  const { style, layout, lsu, lsv, heightPx } = opts;
  const steps = clamp(Math.round(opts.steps), 2, 32);
  const tris: LocalMeshTri[] = [];
  const slabH = Math.min(1 / steps, Math.max(0.60 / steps, 2.5 / Math.max(4, heightPx)));

  if (layout === 'straight') {
    for (let i = 0; i < steps; i++) {
      const u0 = i / steps;
      const u1 = (i + 1) / steps;
      const hTop = (i + 1) / steps;
      if (style === 'solid') {
        const prevHTop = i / steps;
        pushAxisBox(tris, u0, u1, 0, 1, 0, hTop, lsu, lsv, heightPx, {
          negUH0: prevHTop,
          emitPosU: i === steps - 1,
        });
      } else {
        const hBot = Math.max(0, hTop - slabH);
        pushAxisBox(tris, u0, u1, 0, 1, hBot, hTop, lsu, lsv, heightPx);
      }
    }
  } else {
    // L-shaped 90-degree turn staircase opening cleanly toward default isometric camera:
    // Leg 1 ascends from front-left (lv=1 -> lv=runW) along lu in [0, runW],
    // Corner landing sits at [0, runW] x [0, runW],
    // Leg 2 ascends along +lu (lu=runW -> lu=1) along lv in [0, runW].
    const runW = 0.45;
    const n1 = Math.max(1, Math.floor(steps / 2));
    const n2 = Math.max(0, steps - 1 - n1);

    // Leg 1: step indices 0 .. n1 - 1 (ascending from lv = 1 toward lv = runW)
    for (let i = 0; i < n1; i++) {
      const v1 = 1 - (i / n1) * (1 - runW);
      const v0 = 1 - ((i + 1) / n1) * (1 - runW);
      const hTop = (i + 1) / steps;
      if (style === 'solid') {
        const prevHTop = i / steps;
        pushAxisBox(tris, 0, runW, v0, v1, 0, hTop, lsu, lsv, heightPx, {
          posVH0: prevHTop,
          emitNegV: false, // Adjacent to next leg1 step or corner landing (always taller)
        });
      } else {
        const hBot = Math.max(0, hTop - slabH);
        pushAxisBox(tris, 0, runW, v0, v1, hBot, hTop, lsu, lsv, heightPx);
      }
    }

    // Corner square landing: step index n1 at [0, runW] x [0, runW]
    {
      const hTop = (n1 + 1) / steps;
      if (style === 'solid') {
        const prevHTop = n1 / steps;
        pushAxisBox(tris, 0, runW, 0, runW, 0, hTop, lsu, lsv, heightPx, {
          posVH0: prevHTop,
          emitPosU: n2 === 0, // Occluded by leg 2's first step when n2 > 0
        });
      } else {
        const hBot = Math.max(0, hTop - slabH);
        pushAxisBox(tris, 0, runW, 0, runW, hBot, hTop, lsu, lsv, heightPx);
      }
    }

    // Leg 2: step indices n1 + 1 .. steps - 1 (ascending from lu = runW toward lu = 1)
    for (let k = 0; k < n2; k++) {
      const sIdx = n1 + 1 + k;
      const u0 = runW + (k / n2) * (1 - runW);
      const u1 = runW + ((k + 1) / n2) * (1 - runW);
      const hTop = (sIdx + 1) / steps;
      if (style === 'solid') {
        const prevHTop = sIdx / steps;
        pushAxisBox(tris, u0, u1, 0, runW, 0, hTop, lsu, lsv, heightPx, {
          negUH0: prevHTop,
          emitPosU: k === n2 - 1,
        });
      } else {
        const hBot = Math.max(0, hTop - slabH);
        pushAxisBox(tris, u0, u1, 0, runW, hBot, hTop, lsu, lsv, heightPx);
      }
    }
  }

  return { tris, canSelfShadow: true };
}

export function buildHipRoofMesh(opts: {
  ridgeRatio: number;
  topTrunc: number;
  curve: number;
  lsu: number;
  lsv: number;
  heightPx: number;
}): LocalShapeMesh {
  const { lsu, lsv, heightPx } = opts;
  const ridgeRatio = clamp(opts.ridgeRatio, 0, 1);
  const topTrunc = clamp(opts.topTrunc, 0, 0.92);
  const curve = clamp(opts.curve, -0.5, 0.5);

  const topSpanU = clamp(ridgeRatio + (1 - ridgeRatio) * topTrunc, 0, 1);
  const topSpanV = clamp(topTrunc, 0, 1);
  const topU0 = 0.5 - topSpanU * 0.5;
  const topU1 = 0.5 + topSpanU * 0.5;
  const topV0 = 0.5 - topSpanV * 0.5;
  const topV1 = 0.5 + topSpanV * 0.5;

  const isCurved = Math.abs(curve) >= 1e-3;
  const rings = isCurved ? 12 : 1;
  const sx = Math.max(1e-6, lsu) * METRIC_PX_PER_CELL;
  const sy = Math.max(1e-6, lsv) * METRIC_PX_PER_CELL;
  const sz = Math.max(1e-6, heightPx);

  const heightAt = (s: number): number => clamp(s + curve * 1.1 * s * (1 - s), 0, 1);
  const dHeightDs = (s: number): number => 1 + curve * 1.1 * (1 - 2 * s);

  const tris: LocalMeshTri[] = [];

  // Bottom cap at h = 0
  pushQuad(tris, [0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, -1], lsu, lsv, heightPx, 'bottom');

  // Optional flat top plateau when truncated
  if (topSpanU > 1e-4 && topSpanV > 1e-4) {
    pushQuad(
      tris,
      [topU0, topV0, 1],
      [topU0, topV1, 1],
      [topU1, topV1, 1],
      [topU1, topV0, 1],
      [0, 0, 1],
      lsu,
      lsv,
      heightPx,
      'top',
    );
  }

  interface SlopeDef {
    b0: [number, number];
    b1: [number, number];
    t0: [number, number];
    t1: [number, number];
    isVertical: boolean;
    normalAt: (s: number) => Vec3Tuple;
  }

  const slopes: SlopeDef[] = [
    // -V slope
    {
      b0: [0, 0],
      b1: [1, 0],
      t0: [topU0, topV0],
      t1: [topU1, topV0],
      isVertical: topV0 <= 1e-6,
      normalAt: (s) =>
        topV0 <= 1e-6 ? [0, -1, 0] : normalize3(0, -dHeightDs(s) * sz, topV0 * sy, [0, -1, 0]),
    },
    // +V slope
    {
      b0: [1, 1],
      b1: [0, 1],
      t0: [topU1, topV1],
      t1: [topU0, topV1],
      isVertical: 1 - topV1 <= 1e-6,
      normalAt: (s) =>
        1 - topV1 <= 1e-6 ? [0, 1, 0] : normalize3(0, dHeightDs(s) * sz, (1 - topV1) * sy, [0, 1, 0]),
    },
    // -U slope (or vertical gable wall when topU0 === 0)
    {
      b0: [0, 1],
      b1: [0, 0],
      t0: [topU0, topV1],
      t1: [topU0, topV0],
      isVertical: topU0 <= 1e-6,
      normalAt: (s) =>
        topU0 <= 1e-6 ? [-1, 0, 0] : normalize3(-dHeightDs(s) * sz, 0, topU0 * sx, [-1, 0, 0]),
    },
    // +U slope (or vertical gable wall when topU1 === 1)
    {
      b0: [1, 0],
      b1: [1, 1],
      t0: [topU1, topV0],
      t1: [topU1, topV1],
      isVertical: 1 - topU1 <= 1e-6,
      normalAt: (s) =>
        1 - topU1 <= 1e-6 ? [1, 0, 0] : normalize3(dHeightDs(s) * sz, 0, (1 - topU1) * sx, [1, 0, 0]),
    },
  ];

  for (const slope of slopes) {
    const useSmoothNormals = isCurved && !slope.isVertical;
    for (let i = 0; i < rings; i++) {
      const s0 = i / rings;
      const s1 = (i + 1) / rings;
      const h0 = heightAt(s0);
      const h1 = heightAt(s1);

      const p00: Vec3Tuple = [lerp(slope.b0[0], slope.t0[0], s0), lerp(slope.b0[1], slope.t0[1], s0), h0];
      const p10: Vec3Tuple = [lerp(slope.b1[0], slope.t1[0], s0), lerp(slope.b1[1], slope.t1[1], s0), h0];
      const p11: Vec3Tuple = [lerp(slope.b1[0], slope.t1[0], s1), lerp(slope.b1[1], slope.t1[1], s1), h1];
      const p01: Vec3Tuple = [lerp(slope.b0[0], slope.t0[0], s1), lerp(slope.b0[1], slope.t0[1], s1), h1];

      const refN = slope.normalAt((s0 + s1) * 0.5);
      const n0 = useSmoothNormals ? slope.normalAt(s0) : undefined;
      const n1 = useSmoothNormals ? slope.normalAt(s1) : undefined;

      const topCollapsed = Math.hypot(p11[0] - p01[0], p11[1] - p01[1]) < 1e-7;
      if (topCollapsed) {
        pushTri(tris, p00, p10, p11, refN, lsu, lsv, heightPx, 'outer', n0, n0, n1);
      } else {
        pushQuad(tris, p00, p10, p11, p01, refN, lsu, lsv, heightPx, 'outer', n0, n0, n1, n1);
      }
    }
  }

  return { tris, canSelfShadow: curve < -0.05 };
}

export function buildTorusMesh(opts: {
  arcDeg: number;
  tubeRatio: number;
  profile: TorusProfile;
  segs: number;
  lsu: number;
  lsv: number;
  heightPx: number;
}): LocalShapeMesh {
  const { profile, lsu, lsv, heightPx } = opts;
  const arcDeg = clamp(opts.arcDeg, 15, 360);
  const isFull = arcDeg >= 359.5;
  const arcRad = isFull ? Math.PI * 2 : (arcDeg * Math.PI) / 180;
  const tubeRatio = clamp(opts.tubeRatio, 0.08, 0.48);
  const baseSegs = clamp(Math.round(opts.segs), 12, 64);
  const majorSteps = isFull
    ? baseSegs
    : Math.max(Math.min(6, baseSegs), Math.ceil(baseSegs * (arcDeg / 360)));

  const rMajor = 0.5 * (1 - tubeRatio);
  const rH = 0.5 * tubeRatio;
  const rZ = 0.5;

  const sx = Math.max(1e-6, lsu) * METRIC_PX_PER_CELL;
  const sy = Math.max(1e-6, lsv) * METRIC_PX_PER_CELL;
  const sz = Math.max(1e-6, heightPx);

  interface ProfileVert {
    cr: number;
    cz: number;
    edgeTag: TriTag;
  }

  let profVerts: ProfileVert[];
  const isCircle = profile === 'circle';
  if (isCircle) {
    const profSegs = 16;
    profVerts = [];
    for (let k = 0; k < profSegs; k++) {
      const phi = (2 * Math.PI * k) / profSegs;
      profVerts.push({ cr: Math.cos(phi), cz: Math.sin(phi), edgeTag: 'outer' });
    }
  } else if (profile === 'square') {
    profVerts = [
      { cr: 1, cz: -1, edgeTag: 'outer' }, // outer vertical wall
      { cr: 1, cz: 1, edgeTag: 'top' },    // flat top
      { cr: -1, cz: 1, edgeTag: 'inner' }, // inner vertical wall
      { cr: -1, cz: -1, edgeTag: 'bottom' }, // flat bottom
    ];
  } else {
    // Octagon aligned so top, bottom, outer, and inner walls are axis-flat and fit [-1, 1]^2 exactly
    const invCos = 1 / Math.cos(Math.PI / 8);
    const octTags: TriTag[] = ['outer', 'top', 'inner', 'inner', 'inner', 'bottom', 'outer', 'outer'];
    profVerts = [];
    for (let k = 0; k < 8; k++) {
      const phi = (2 * Math.PI * (k + 0.5)) / 8;
      profVerts.push({
        cr: Math.cos(phi) * invCos,
        cz: Math.sin(phi) * invCos,
        edgeTag: octTags[k],
      });
    }
  }

  const profCount = profVerts.length;
  const ringCount = isFull ? majorSteps : majorSteps + 1;
  const thetas: number[] = [];
  const ringsPts: Vec3Tuple[][] = [];
  const ringsNorms: Vec3Tuple[][] | null = isCircle ? [] : null;

  for (let i = 0; i < ringCount; i++) {
    const theta = isFull ? (2 * Math.PI * i) / majorSteps : (arcRad * i) / majorSteps;
    thetas.push(theta);
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);

    const pts: Vec3Tuple[] = [];
    const norms: Vec3Tuple[] = [];
    for (let k = 0; k < profCount; k++) {
      const pv = profVerts[k];
      const radial = rMajor + rH * pv.cr;
      pts.push([0.5 + radial * cosT, 0.5 + radial * sinT, 0.5 + rZ * pv.cz]);
      if (isCircle) {
        // Exact analytical metric normal for anisotropic elliptic torus
        norms.push(
          normalize3(
            (rZ * pv.cr * cosT) / sx,
            (rZ * pv.cr * sinT) / sy,
            (rH * pv.cz) / sz,
          ),
        );
      }
    }
    ringsPts.push(pts);
    if (ringsNorms) ringsNorms.push(norms);
  }

  const tris: LocalMeshTri[] = [];

  for (let i = 0; i < majorSteps; i++) {
    const nextI = isFull ? (i + 1) % majorSteps : i + 1;
    const t0 = thetas[i];
    const t1 = isFull && i === majorSteps - 1 ? Math.PI * 2 : thetas[nextI];
    const tMid = (t0 + t1) * 0.5;
    const cosMid = Math.cos(tMid);
    const sinMid = Math.sin(tMid);

    const pts0 = ringsPts[i];
    const pts1 = ringsPts[nextI];
    const nms0 = ringsNorms ? ringsNorms[i] : null;
    const nms1 = ringsNorms ? ringsNorms[nextI] : null;

    for (let k = 0; k < profCount; k++) {
      const nextK = (k + 1) % profCount;
      const pv0 = profVerts[k];
      const pv1 = profVerts[nextK];

      const p00 = pts0[k];
      const p10 = pts1[k];
      const p11 = pts1[nextK];
      const p01 = pts0[nextK];

      if (isCircle && nms0 && nms1) {
        const refN = normalize3(
          (rZ * (pv0.cr + pv1.cr) * 0.5 * cosMid) / sx,
          (rZ * (pv0.cr + pv1.cr) * 0.5 * sinMid) / sy,
          (rH * (pv0.cz + pv1.cz) * 0.5) / sz,
        );
        pushQuad(
          tris,
          p00,
          p10,
          p11,
          p01,
          refN,
          lsu,
          lsv,
          heightPx,
          'outer',
          nms0[k],
          nms1[k],
          nms1[nextK],
          nms0[nextK],
        );
      } else {
        // Outward normal in (r, z) plane perpendicular to CCW profile edge (dcr, dcz)
        const outR = pv1.cz - pv0.cz;
        const outZ = -(pv1.cr - pv0.cr);
        const refN = normalize3(
          (outR * rZ * cosMid) / sx,
          (outR * rZ * sinMid) / sy,
          (outZ * rH) / sz,
        );
        pushQuad(tris, p00, p10, p11, p01, refN, lsu, lsv, heightPx, pv0.edgeTag);
      }
    }
  }

  // Flat end caps when arc is open
  if (!isFull) {
    const startCenter: Vec3Tuple = [0.5 + rMajor, 0.5, 0.5];
    const startRef: Vec3Tuple = [0, -1, 0];
    const startRing = ringsPts[0];
    for (let k = 0; k < profCount; k++) {
      const nextK = (k + 1) % profCount;
      pushTri(tris, startCenter, startRing[k], startRing[nextK], startRef, lsu, lsv, heightPx, 'outer');
    }

    const endTheta = arcRad;
    const endCenter: Vec3Tuple = [0.5 + rMajor * Math.cos(endTheta), 0.5 + rMajor * Math.sin(endTheta), 0.5];
    const endRef = normalize3(-Math.sin(endTheta) * sy, Math.cos(endTheta) * sx, 0, [0, 1, 0]);
    const endRing = ringsPts[majorSteps];
    for (let k = 0; k < profCount; k++) {
      const nextK = (k + 1) % profCount;
      pushTri(tris, endCenter, endRing[k], endRing[nextK], endRef, lsu, lsv, heightPx, 'outer');
    }
  }

  return { tris, canSelfShadow: true };
}

export function buildSectorMesh(opts: {
  startDeg: number;
  spanDeg: number;
  hollow: boolean;
  thickness: number;
  lsu: number;
  lsv: number;
  heightPx: number;
}): LocalShapeMesh {
  const { hollow, lsu, lsv, heightPx } = opts;
  const startDeg = clamp(opts.startDeg, -180, 180);
  const spanDeg = clamp(opts.spanDeg, 15, 360);
  const thickness = clamp(opts.thickness, 0.06, 0.9);
  const isFull = spanDeg >= 359.5;
  const startRad = (startDeg * Math.PI) / 180;
  const spanRad = isFull ? Math.PI * 2 : (spanDeg * Math.PI) / 180;

  const rOut = 0.5;
  const rIn = hollow ? 0.5 * (1 - thickness) : 0;
  const steps = Math.max(8, Math.ceil((spanDeg / 360) * 36));

  const sx = Math.max(1e-6, lsu) * METRIC_PX_PER_CELL;
  const sy = Math.max(1e-6, lsv) * METRIC_PX_PER_CELL;

  const outRadialNorm = (theta: number): Vec3Tuple =>
    normalize3(Math.cos(theta) / sx, Math.sin(theta) / sy, 0);
  const inRadialNorm = (theta: number): Vec3Tuple =>
    normalize3(-Math.cos(theta) / sx, -Math.sin(theta) / sy, 0);

  const count = isFull ? steps : steps + 1;
  const outBot: Vec3Tuple[] = [];
  const outTop: Vec3Tuple[] = [];
  const inBot: Vec3Tuple[] = [];
  const inTop: Vec3Tuple[] = [];
  const outNorms: Vec3Tuple[] = [];
  const inNorms: Vec3Tuple[] = [];

  for (let i = 0; i < count; i++) {
    const theta = startRad + (spanRad * i) / steps;
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);

    outBot.push([0.5 + rOut * cosT, 0.5 + rOut * sinT, 0]);
    outTop.push([0.5 + rOut * cosT, 0.5 + rOut * sinT, 1]);
    outNorms.push(outRadialNorm(theta));

    if (hollow) {
      inBot.push([0.5 + rIn * cosT, 0.5 + rIn * sinT, 0]);
      inTop.push([0.5 + rIn * cosT, 0.5 + rIn * sinT, 1]);
      inNorms.push(inRadialNorm(theta));
    }
  }

  const tris: LocalMeshTri[] = [];
  const centerTop: Vec3Tuple = [0.5, 0.5, 1];
  const centerBot: Vec3Tuple = [0.5, 0.5, 0];

  for (let i = 0; i < steps; i++) {
    const nextI = isFull ? (i + 1) % steps : i + 1;
    const thetaMid = startRad + (spanRad * (i + 0.5)) / steps;

    // Smooth curved outer wall
    pushQuad(
      tris,
      outBot[i],
      outBot[nextI],
      outTop[nextI],
      outTop[i],
      outRadialNorm(thetaMid),
      lsu,
      lsv,
      heightPx,
      'outer',
      outNorms[i],
      outNorms[nextI],
      outNorms[nextI],
      outNorms[i],
    );

    if (hollow) {
      // Smooth curved inner wall
      pushQuad(
        tris,
        inBot[i],
        inBot[nextI],
        inTop[nextI],
        inTop[i],
        inRadialNorm(thetaMid),
        lsu,
        lsv,
        heightPx,
        'inner',
        inNorms[i],
        inNorms[nextI],
        inNorms[nextI],
        inNorms[i],
      );

      // Annular top & bottom caps
      pushQuad(tris, inTop[i], outTop[i], outTop[nextI], inTop[nextI], [0, 0, 1], lsu, lsv, heightPx, 'top');
      pushQuad(tris, inBot[i], outBot[i], outBot[nextI], inBot[nextI], [0, 0, -1], lsu, lsv, heightPx, 'bottom');
    } else {
      // Fan top & bottom caps
      pushTri(tris, centerTop, outTop[i], outTop[nextI], [0, 0, 1], lsu, lsv, heightPx, 'top');
      pushTri(tris, centerBot, outBot[i], outBot[nextI], [0, 0, -1], lsu, lsv, heightPx, 'bottom');
    }
  }

  // Flat radial end walls when span < 360 deg
  if (!isFull) {
    const startRef = normalize3(Math.sin(startRad) * sy, -Math.cos(startRad) * sx, 0);
    const endRad = startRad + spanRad;
    const endRef = normalize3(-Math.sin(endRad) * sy, Math.cos(endRad) * sx, 0);

    const startInnerBot: Vec3Tuple = hollow ? inBot[0] : centerBot;
    const startInnerTop: Vec3Tuple = hollow ? inTop[0] : centerTop;
    pushQuad(tris, startInnerBot, outBot[0], outTop[0], startInnerTop, startRef, lsu, lsv, heightPx, 'outer');

    const endInnerBot: Vec3Tuple = hollow ? inBot[steps] : centerBot;
    const endInnerTop: Vec3Tuple = hollow ? inTop[steps] : centerTop;
    pushQuad(tris, endInnerBot, outBot[steps], outTop[steps], endInnerTop, endRef, lsu, lsv, heightPx, 'outer');
  }

  return { tris, canSelfShadow: hollow || spanDeg > 180 };
}

export function buildRevolveMeshFromProfile(opts: {
  outerPts: RevolveProfilePt[];
  innerPts?: RevolveProfilePt[] | null;
  sides: number;
  lsu: number;
  lsv: number;
  heightPx: number;
}): LocalShapeMesh {
  const { lsu, lsv, heightPx } = opts;
  if (!opts.outerPts || opts.outerPts.length < 2) {
    return { tris: [], canSelfShadow: false };
  }

  const sides = clamp(Math.round(opts.sides), 3, 48);
  const isSmooth = sides >= 14;
  const startAngle = sides < 14 ? Math.PI / sides : 0;

  const sx = Math.max(1e-6, lsu) * METRIC_PX_PER_CELL;
  const sy = Math.max(1e-6, lsv) * METRIC_PX_PER_CELL;
  const sz = Math.max(1e-6, heightPx);

  const normalizeProfile = (raw: RevolveProfilePt[]): RevolveProfilePt[] => {
    const list = raw.map((p) => ({
      r: Math.max(0, p.r),
      h: p.h,
      sharp: Boolean(p.sharp),
    }));
    if (list.length >= 2 && list[list.length - 1].h < list[0].h) {
      list.reverse();
    }
    return list;
  };

  const outerPts = normalizeProfile(opts.outerPts);
  const innerPts = opts.innerPts && opts.innerPts.length >= 2 ? normalizeProfile(opts.innerPts) : null;

  const thetas: number[] = [];
  const cosTs: number[] = [];
  const sinTs: number[] = [];
  for (let j = 0; j < sides; j++) {
    const th = startAngle + (2 * Math.PI * j) / sides;
    thetas.push(th);
    cosTs.push(Math.cos(th));
    sinTs.push(Math.sin(th));
  }

  const ringPoint = (r: number, h: number, j: number): Vec3Tuple => [
    0.5 + 0.5 * r * cosTs[j],
    0.5 + 0.5 * r * sinTs[j],
    h,
  ];

  // Exact metric normal for revolved meridian segment (dr, dh) at azimuth theta.
  // sign = +1 for outward-facing outer surface, -1 for inward-facing hollow surface.
  const segNormal = (dr: number, dh: number, cosT: number, sinT: number, sign: number): Vec3Tuple =>
    normalize3(
      (sign * dh * cosT) / sx,
      (sign * dh * sinT) / sy,
      (sign * -0.5 * dr) / sz,
    );

  const tris: LocalMeshTri[] = [];

  const emitRevolveSurface = (pts: RevolveProfilePt[], inward: boolean, tag: TriTag): void => {
    const sign = inward ? -1 : 1;
    const m = pts.length;

    const getVertexNormal = (
      segIdx: number,
      atEnd: boolean,
      cosT: number,
      sinT: number,
    ): Vec3Tuple => {
      const dr = pts[segIdx + 1].r - pts[segIdx].r;
      const dh = pts[segIdx + 1].h - pts[segIdx].h;
      const nCurr = segNormal(dr, dh, cosT, sinT, sign);

      const vIdx = atEnd ? segIdx + 1 : segIdx;
      const pt = pts[vIdx];
      // Pole smoothing: rounded pole points purely vertically; sharp pole keeps slope normal
      if (pt.r <= 1e-5) {
        if (!pt.sharp) {
          const zDir = atEnd ? (dr <= 0 ? 1 : -1) : (dr >= 0 ? -1 : 1);
          return [0, 0, sign * zDir];
        }
        return nCurr;
      }

      if (pt.sharp) return nCurr;
      const adjIdx = atEnd ? segIdx + 1 : segIdx - 1;
      if (adjIdx < 0 || adjIdx >= m - 1) return nCurr;

      const adjDr = pts[adjIdx + 1].r - pts[adjIdx].r;
      const adjDh = pts[adjIdx + 1].h - pts[adjIdx].h;
      if (Math.hypot(adjDr, adjDh) < 1e-7) return nCurr;

      const nAdj = segNormal(adjDr, adjDh, cosT, sinT, sign);
      return normalize3(nCurr[0] + nAdj[0], nCurr[1] + nAdj[1], nCurr[2] + nAdj[2], nCurr);
    };

    for (let k = 0; k < m - 1; k++) {
      const p0 = pts[k];
      const p1 = pts[k + 1];
      const dr = p1.r - p0.r;
      const dh = p1.h - p0.h;
      if (Math.hypot(dr, dh) < 1e-7) continue;

      const pole0 = p0.r <= 1e-5;
      const pole1 = p1.r <= 1e-5;
      if (pole0 && pole1) continue;

      for (let j = 0; j < sides; j++) {
        const nextJ = (j + 1) % sides;
        const thMid = thetas[j] + Math.PI / sides;
        const cosMid = Math.cos(thMid);
        const sinMid = Math.sin(thMid);
        const refN = segNormal(dr, dh, cosMid, sinMid, sign);

        if (pole0) {
          const apex: Vec3Tuple = [0.5, 0.5, p0.h];
          const b = ringPoint(p1.r, p1.h, j);
          const c = ringPoint(p1.r, p1.h, nextJ);
          if (isSmooth) {
            const nApex = getVertexNormal(k, false, cosMid, sinMid);
            const nB = getVertexNormal(k, true, cosTs[j], sinTs[j]);
            const nC = getVertexNormal(k, true, cosTs[nextJ], sinTs[nextJ]);
            pushTri(tris, apex, b, c, refN, lsu, lsv, heightPx, tag, nApex, nB, nC);
          } else {
            pushTri(tris, apex, b, c, refN, lsu, lsv, heightPx, tag);
          }
        } else if (pole1) {
          const a = ringPoint(p0.r, p0.h, j);
          const b = ringPoint(p0.r, p0.h, nextJ);
          const apex: Vec3Tuple = [0.5, 0.5, p1.h];
          if (isSmooth) {
            const nA = getVertexNormal(k, false, cosTs[j], sinTs[j]);
            const nB = getVertexNormal(k, false, cosTs[nextJ], sinTs[nextJ]);
            const nApex = getVertexNormal(k, true, cosMid, sinMid);
            pushTri(tris, a, b, apex, refN, lsu, lsv, heightPx, tag, nA, nB, nApex);
          } else {
            pushTri(tris, a, b, apex, refN, lsu, lsv, heightPx, tag);
          }
        } else {
          const a = ringPoint(p0.r, p0.h, j);
          const b = ringPoint(p0.r, p0.h, nextJ);
          const c = ringPoint(p1.r, p1.h, nextJ);
          const d = ringPoint(p1.r, p1.h, j);
          if (isSmooth) {
            const nA = getVertexNormal(k, false, cosTs[j], sinTs[j]);
            const nB = getVertexNormal(k, false, cosTs[nextJ], sinTs[nextJ]);
            const nC = getVertexNormal(k, true, cosTs[nextJ], sinTs[nextJ]);
            const nD = getVertexNormal(k, true, cosTs[j], sinTs[j]);
            pushQuad(tris, a, b, c, d, refN, lsu, lsv, heightPx, tag, nA, nB, nC, nD);
          } else {
            pushQuad(tris, a, b, c, d, refN, lsu, lsv, heightPx, tag);
          }
        }
      }
    }
  };

  const emitDisk = (r: number, h: number, normalZ: 1 | -1, tag: TriTag): void => {
    if (r <= 1e-4) return;
    const center: Vec3Tuple = [0.5, 0.5, h];
    const ref: Vec3Tuple = [0, 0, normalZ];
    for (let j = 0; j < sides; j++) {
      const nextJ = (j + 1) % sides;
      pushTri(tris, center, ringPoint(r, h, j), ringPoint(r, h, nextJ), ref, lsu, lsv, heightPx, tag);
    }
  };

  // Emit outer revolved surface
  emitRevolveSurface(outerPts, false, 'outer');

  const outFirst = outerPts[0];
  const outLast = outerPts[outerPts.length - 1];

  if (innerPts) {
    // Emit hollow inner surface
    emitRevolveSurface(innerPts, true, 'inner');

    const inFirst = innerPts[0];
    const inLast = innerPts[innerPts.length - 1];

    // Top annular rim connecting outer top ring to inner top ring
    const drRim = inLast.r - outLast.r;
    const dhRim = inLast.h - outLast.h;
    if (Math.hypot(drRim, dhRim) > 1e-4) {
      for (let j = 0; j < sides; j++) {
        const nextJ = (j + 1) % sides;
        const thMid = thetas[j] + Math.PI / sides;
        const refN =
          Math.abs(dhRim) < 1e-6
            ? ([0, 0, 1] as Vec3Tuple)
            : segNormal(drRim, dhRim, Math.cos(thMid), Math.sin(thMid), 1);

        if (inLast.r <= 1e-5) {
          pushTri(
            tris,
            ringPoint(outLast.r, outLast.h, j),
            ringPoint(outLast.r, outLast.h, nextJ),
            [0.5, 0.5, inLast.h],
            refN,
            lsu,
            lsv,
            heightPx,
            'top',
          );
        } else if (outLast.r <= 1e-5) {
          pushTri(
            tris,
            [0.5, 0.5, outLast.h],
            ringPoint(inLast.r, inLast.h, j),
            ringPoint(inLast.r, inLast.h, nextJ),
            refN,
            lsu,
            lsv,
            heightPx,
            'top',
          );
        } else {
          pushQuad(
            tris,
            ringPoint(outLast.r, outLast.h, j),
            ringPoint(outLast.r, outLast.h, nextJ),
            ringPoint(inLast.r, inLast.h, nextJ),
            ringPoint(inLast.r, inLast.h, j),
            refN,
            lsu,
            lsv,
            heightPx,
            'top',
          );
        }
      }
    }

    // Closed inner floor at innerPts[0].h + closed outer bottom disk at outerPts[0].h
    emitDisk(inFirst.r, inFirst.h, 1, 'inner');
    emitDisk(outFirst.r, outFirst.h, -1, 'bottom');
  } else {
    // Solid caps
    emitDisk(outFirst.r, outFirst.h, -1, 'bottom');
    emitDisk(outLast.r, outLast.h, 1, 'top');
  }

  return { tris, canSelfShadow: true };
}
