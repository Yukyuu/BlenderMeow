// Interactive 2D half-profile lathe editor (central Z-axis, mirrored silhouette ghost, solid/hollow preview & modal)
import type { App } from '../app';
import { clamp } from '../core/color';
import { tr } from '../core/i18n';
import { cellsToMeters, zPxToMeters } from '../core/isoMath';
import {
  REVOLVE_PRESETS,
  computeRevolveSmoothHandles,
  createRevolvePresetNodes,
  evaluateRevolveBezierSegments,
  sampleRevolveInnerProfile,
  sampleRevolveProfile,
  sanitizeRevolveNodesInPlace,
  type RevolveNode,
  type RevolveNodeMode,
  type RevolveShapeLike,
} from '../core/revolve';
import { h, openSheet, rangeRow, toast, toggle } from './dom';

export interface RevolveMutateOpts {
  targetLayerId?: number;
  beforeMutate: (label: string) => void;
  afterMutate: (options?: { needsResort?: boolean; live?: boolean }) => void;
}

interface RevolveModalDraftContext {
  shape: RevolveShapeLike;
  opts: RevolveMutateOpts;
  initSelectedIdx?: number;
}

function getShapeRevolveMetrics(shape: RevolveShapeLike): {
  radiusCells: number;
  radiusMetric: number;
  heightMetric: number;
} {
  const avgCells = Math.max(0.125, ((shape.sizeU || 1) + (shape.sizeV || 1)) * 0.5);
  const radiusCells = avgCells * 0.5;
  const radiusMetric = Math.max(4, radiusCells * 18);
  const heightMetric = Math.max(4, shape.heightPx || 24);
  return { radiusCells, radiusMetric, heightMetric };
}

function ensureRevolveNodes(shape: RevolveShapeLike): RevolveNode[] {
  if (!shape.revolveNodes || !Array.isArray(shape.revolveNodes) || shape.revolveNodes.length < 2) {
    shape.revolveNodes = createRevolvePresetNodes('onion_dome');
  }
  sanitizeRevolveNodesInPlace(shape.revolveNodes);
  return shape.revolveNodes;
}

function getRevolveSides(shape: RevolveShapeLike): number {
  const raw = shape.revolveSides;
  return clamp(Math.round(Number.isFinite(raw) ? raw! : 24), 3, 48);
}

function getRevolveThickness(shape: RevolveShapeLike): number {
  const raw = shape.revolveThickness;
  return Math.round(clamp(Number.isFinite(raw) ? raw! : 0.22, 0.06, 0.78) * 100) / 100;
}

function distPointToSeg(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-8) return Math.hypot(px - x1, py - y1);
  const t = clamp(((px - x1) * dx + (py - y1) * dy) / len2, 0, 1);
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

type DragState =
  | { kind: 'none' }
  | {
      kind: 'node';
      idx: number;
      historyPushed: boolean;
      didMutate: boolean;
      startX: number;
      startY: number;
    }
  | {
      kind: 'handle';
      idx: number;
      side: 'in' | 'out';
      historyPushed: boolean;
      didMutate: boolean;
      startX: number;
      startY: number;
    };

function createRevolveCanvasController(
  widthPx: number,
  heightPx: number,
  getShape: () => RevolveShapeLike,
  opts: RevolveMutateOpts,
  onSyncExternal: () => void,
  initSelectedIdx = 1,
) {
  const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
  const canvas = h('canvas', {
    width: String(Math.round(widthPx * dpr)),
    height: String(Math.round(heightPx * dpr)),
    tabIndex: '0',
    class: 'loft-curve-canvas',
    style: `width:${widthPx}px;max-width:100%;height:auto;aspect-ratio:${widthPx} / ${heightPx};`,
  }) as HTMLCanvasElement;

  let selectedIdx = initSelectedIdx;
  let drag: DragState = { kind: 'none' };
  let activePointerId: number | null = null;
  let lastClickIdx = -1;
  let lastClickAt = 0;

  const getBoxLayout = () => {
    const shape = getShape();
    const padX = Math.round(widthPx * 0.08);
    const padTop = Math.round(heightPx * 0.13);
    const padBot = Math.round(heightPx * 0.14);
    const maxW = widthPx - padX * 2;
    const maxH = heightPx - padTop - padBot;
    const { radiusMetric, heightMetric } = getShapeRevolveMetrics(shape);
    const diamMetric = radiusMetric * 2;
    // Keep proportions readable while ensuring the editable right half always has comfortable drag width
    const aspect = clamp(diamMetric / Math.max(4, heightMetric), 0.95, 1.85);
    let boxW = maxW;
    let boxH = boxW / aspect;
    if (boxH > maxH) {
      boxH = maxH;
      boxW = boxH * aspect;
    }
    const left = (widthPx - boxW) * 0.5;
    const top = padTop + (maxH - boxH) * 0.5;
    const axisX = left + boxW * 0.5;
    const halfW = boxW * 0.5;
    return { left, top, boxW, boxH, axisX, halfW, padTop, padBot };
  };

  /** Maps signed radial offset r in [-1, 1] and height h in [0, 1] to canvas CSS px */
  const toCanvas = (r: number, hv: number): [number, number] => {
    const { axisX, halfW, top, boxH } = getBoxLayout();
    return [axisX + r * halfW, top + (1 - hv) * boxH];
  };

  /** Maps canvas CSS px back to right-side profile (r in [0, 1], h in [0, 1]) */
  const toLocal = (cx: number, cy: number): [number, number] => {
    const { axisX, halfW, top, boxH } = getBoxLayout();
    return [(cx - axisX) / Math.max(1, halfW), 1 - (cy - top) / Math.max(1, boxH)];
  };

  const clampSelectedIdx = (nodes: RevolveNode[]) => {
    if (nodes.length === 0) {
      selectedIdx = 0;
    } else {
      selectedIdx = clamp(selectedIdx, 0, nodes.length - 1);
    }
    return selectedIdx;
  };

  const toggleNodeSmoothCorner = (idx: number) => {
    const shape = getShape();
    const nodes = ensureRevolveNodes(shape);
    const nd = nodes[idx];
    if (!nd) return;
    opts.beforeMutate('切换旋转节点光滑/折角');
    if (nd.mode === 'corner') {
      nd.mode = 'smooth';
      delete nd.inDr;
      delete nd.inDh;
      delete nd.outDr;
      delete nd.outDh;
    } else {
      nd.mode = 'corner';
      delete nd.inDr;
      delete nd.inDh;
      delete nd.outDr;
      delete nd.outDh;
    }
    sanitizeRevolveNodesInPlace(nodes);
    selectedIdx = idx;
    opts.afterMutate({ needsResort: true, live: false });
    drawCanvas();
    onSyncExternal();
  };

  const setSelectedNodeMode = (mode: RevolveNodeMode) => {
    const shape = getShape();
    const nodes = ensureRevolveNodes(shape);
    const idx = clampSelectedIdx(nodes);
    const nd = nodes[idx];
    if (!nd || nd.mode === mode) return;
    opts.beforeMutate(`切换旋转节点为${mode === 'corner' ? '折角' : mode === 'bezier' ? '贝塞尔' : '光滑'}`);
    if (mode === 'bezier') {
      const auto = computeRevolveSmoothHandles(nodes, idx);
      nd.mode = 'bezier';
      nd.inDr = Math.round(auto.inDr * 1000) / 1000;
      nd.inDh = Math.round(auto.inDh * 1000) / 1000;
      nd.outDr = Math.round(auto.outDr * 1000) / 1000;
      nd.outDh = Math.round(auto.outDh * 1000) / 1000;
    } else {
      nd.mode = mode;
      delete nd.inDr;
      delete nd.inDh;
      delete nd.outDr;
      delete nd.outDh;
    }
    sanitizeRevolveNodesInPlace(nodes);
    opts.afterMutate({ needsResort: true, live: false });
    drawCanvas();
    onSyncExternal();
  };

  const insertMidpointNode = () => {
    const shape = getShape();
    const nodes = ensureRevolveNodes(shape);
    const idx = clampSelectedIdx(nodes);
    const segIdx = idx < nodes.length - 1 ? idx : Math.max(0, nodes.length - 2);
    const segs = evaluateRevolveBezierSegments(nodes);
    const seg = segs[segIdx];
    let mr: number;
    let mh: number;
    if (seg) {
      const t = 0.5;
      const mt = 0.5;
      mr =
        mt ** 3 * seg.p0[0] +
        3 * mt ** 2 * t * seg.c1[0] +
        3 * mt * t ** 2 * seg.c2[0] +
        t ** 3 * seg.p1[0];
      mh =
        mt ** 3 * seg.p0[1] +
        3 * mt ** 2 * t * seg.c1[1] +
        3 * mt * t ** 2 * seg.c2[1] +
        t ** 3 * seg.p1[1];
    } else {
      mr = (nodes[segIdx].r + nodes[segIdx + 1].r) * 0.5;
      mh = (nodes[segIdx].h + nodes[segIdx + 1].h) * 0.5;
    }
    opts.beforeMutate('旋转轮廓插入控制点');
    const inserted: RevolveNode = {
      r: Math.round(clamp(mr, 0, 1) * 1000) / 1000,
      h: Math.round(clamp(mh, 0.01, 0.99) * 1000) / 1000,
      mode: 'smooth',
    };
    nodes.splice(segIdx + 1, 0, inserted);
    sanitizeRevolveNodesInPlace(nodes);
    selectedIdx = Math.max(0, nodes.indexOf(inserted));
    opts.afterMutate({ needsResort: true, live: false });
    drawCanvas();
    onSyncExternal();
  };

  const deleteSelectedNode = () => {
    const shape = getShape();
    const nodes = ensureRevolveNodes(shape);
    const idx = clampSelectedIdx(nodes);
    if (nodes.length <= 2) {
      toast('至少保留 2 个轮廓端点（底端与顶端）');
      return;
    }
    if (idx === 0 || idx === nodes.length - 1) {
      toast('底端 (H=0) 与顶端 (H=1) 端点不可删除');
      return;
    }
    opts.beforeMutate('删除旋转轮廓控制点');
    nodes.splice(idx, 1);
    sanitizeRevolveNodesInPlace(nodes);
    selectedIdx = clamp(idx - 1, 0, nodes.length - 1);
    opts.afterMutate({ needsResort: true, live: false });
    drawCanvas();
    onSyncExternal();
  };

  const nudgeSelectedNode = (dr: number, dh: number, pushHistory = true): boolean => {
    const shape = getShape();
    const nodes = ensureRevolveNodes(shape);
    const idx = clampSelectedIdx(nodes);
    const nd = nodes[idx];
    if (!nd) return false;
    const isFirst = idx === 0;
    const isLast = idx === nodes.length - 1;
    const nextR = Math.round(clamp(nd.r + dr, 0, 1) * 1000) / 1000;
    let nextH = nd.h;
    if (!isFirst && !isLast) {
      const minH = Math.max(0.005, nodes[idx - 1].h);
      const maxH = Math.min(0.995, nodes[idx + 1].h);
      nextH = Math.round(clamp(nd.h + dh, minH, maxH) * 1000) / 1000;
    }
    if (Math.abs(nextR - nd.r) < 1e-6 && Math.abs(nextH - nd.h) < 1e-6) return false;
    if (pushHistory) opts.beforeMutate('微调旋转轮廓控制点');
    nd.r = nextR;
    nd.h = nextH;
    sanitizeRevolveNodesInPlace(nodes);
    const newIdx = nodes.indexOf(nd);
    if (newIdx >= 0) selectedIdx = newIdx;
    drawCanvas();
    onSyncExternal();
    return true;
  };

  const drawCanvas = () => {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const shape = getShape();
    const nodes = ensureRevolveNodes(shape);
    const selIdx = clampSelectedIdx(nodes);
    const isHollow = Boolean(shape.revolveHollow);
    const thickness = getRevolveThickness(shape);
    const { radiusMetric, heightMetric } = getShapeRevolveMetrics(shape);
    const { left, top, boxW, boxH, axisX, halfW, padTop, padBot } = getBoxLayout();

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, widthPx, heightPx);
    ctx.fillStyle = '#14111f';
    ctx.fillRect(0, 0, widthPx, heightPx);

    // Subtle editable-side grid (right half: r in [0..1], h in [0..1])
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.lineWidth = 1;
    for (let k = 0; k <= 4; k++) {
      const f = k / 4;
      const [vx0, vy0] = toCanvas(f, 0);
      const [vx1, vy1] = toCanvas(f, 1);
      ctx.beginPath();
      ctx.moveTo(vx0, vy0);
      ctx.lineTo(vx1, vy1);
      ctx.stroke();

      const [hx0, hy0] = toCanvas(-1, f);
      const [hx1, hy1] = toCanvas(1, f);
      ctx.beginPath();
      ctx.moveTo(hx0, hy0);
      ctx.lineTo(hx1, hy1);
      ctx.stroke();
    }

    // Outer nominal bounding frame (full mirrored width [-1..1] x [0..1])
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.22)';
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(left, top, boxW, boxH);
    ctx.setLineDash([]);

    // Ground baseline h = 0
    const yGround = top + boxH;
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.55)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(Math.max(8, left - 12), yGround);
    ctx.lineTo(Math.min(widthPx - 8, left + boxW + 12), yGround);
    ctx.stroke();

    // Sample outer (and optional hollow inner) profile curves
    const outerPts = sampleRevolveProfile(nodes, 48);
    const innerPts = isHollow
      ? sampleRevolveInnerProfile(outerPts, thickness, radiusMetric, heightMetric)
      : null;

    // 1. Mirrored faint ghost silhouette on the left side (-r)
    if (outerPts.length >= 2) {
      ctx.beginPath();
      if (isHollow && innerPts && innerPts.length >= 2) {
        for (let i = 0; i < outerPts.length; i++) {
          const [gx, gy] = toCanvas(-outerPts[i].r, outerPts[i].h);
          if (i === 0) ctx.moveTo(gx, gy);
          else ctx.lineTo(gx, gy);
        }
        for (let i = innerPts.length - 1; i >= 0; i--) {
          const [gx, gy] = toCanvas(-innerPts[i].r, innerPts[i].h);
          ctx.lineTo(gx, gy);
        }
        ctx.closePath();
        ctx.fillStyle = 'rgba(52, 211, 153, 0.10)';
        ctx.fill();
      } else {
        const [a0x, a0y] = toCanvas(0, 0);
        ctx.moveTo(a0x, a0y);
        for (let i = 0; i < outerPts.length; i++) {
          const [gx, gy] = toCanvas(-outerPts[i].r, outerPts[i].h);
          ctx.lineTo(gx, gy);
        }
        const [a1x, a1y] = toCanvas(0, 1);
        ctx.lineTo(a1x, a1y);
        ctx.closePath();
        ctx.fillStyle = 'rgba(52, 211, 153, 0.08)';
        ctx.fill();
      }

      // Faint mirrored outer outline
      ctx.strokeStyle = 'rgba(52, 211, 153, 0.34)';
      ctx.lineWidth = 1.3;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      for (let i = 0; i < outerPts.length; i++) {
        const [gx, gy] = toCanvas(-outerPts[i].r, outerPts[i].h);
        if (i === 0) ctx.moveTo(gx, gy);
        else ctx.lineTo(gx, gy);
      }
      ctx.stroke();

      // Faint mirrored inner outline in hollow mode
      if (isHollow && innerPts && innerPts.length >= 2) {
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.28)';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        for (let i = 0; i < innerPts.length; i++) {
          const [gx, gy] = toCanvas(-innerPts[i].r, innerPts[i].h);
          if (i === 0) ctx.moveTo(gx, gy);
          else ctx.lineTo(gx, gy);
        }
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }

    // 2. Editable solid/hollow right half fill (+r)
    if (outerPts.length >= 2) {
      ctx.beginPath();
      if (isHollow && innerPts && innerPts.length >= 2) {
        for (let i = 0; i < outerPts.length; i++) {
          const [px, py] = toCanvas(outerPts[i].r, outerPts[i].h);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        for (let i = innerPts.length - 1; i >= 0; i--) {
          const [px, py] = toCanvas(innerPts[i].r, innerPts[i].h);
          ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fillStyle = 'rgba(52, 211, 153, 0.23)';
        ctx.fill();
      } else {
        const [a0x, a0y] = toCanvas(0, 0);
        ctx.moveTo(a0x, a0y);
        for (let i = 0; i < outerPts.length; i++) {
          const [px, py] = toCanvas(outerPts[i].r, outerPts[i].h);
          ctx.lineTo(px, py);
        }
        const [a1x, a1y] = toCanvas(0, 1);
        ctx.lineTo(a1x, a1y);
        ctx.closePath();
        ctx.fillStyle = 'rgba(52, 211, 153, 0.19)';
        ctx.fill();
      }
    }

    // 3. Central vertical dashed Z-axis (r = 0)
    ctx.strokeStyle = 'rgba(244, 114, 182, 0.78)';
    ctx.lineWidth = 1.4;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(axisX, Math.max(12, top - 8));
    ctx.lineTo(axisX, Math.min(heightPx - 10, yGround + 6));
    ctx.stroke();
    ctx.setLineDash([]);

    // 4. Right-side hollow inner wall dashed cyan curve
    if (isHollow && innerPts && innerPts.length >= 2) {
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      for (let i = 0; i < innerPts.length; i++) {
        const [ix, iy] = toCanvas(innerPts[i].r, innerPts[i].h);
        if (i === 0) ctx.moveTo(ix, iy);
        else ctx.lineTo(ix, iy);
      }
      ctx.stroke();
      ctx.setLineDash([]);

      // Top rim cap indicator connecting outer top to inner top
      const outerTop = outerPts[outerPts.length - 1];
      const innerTop = innerPts[innerPts.length - 1];
      const [otx, oty] = toCanvas(outerTop.r, outerTop.h);
      const [itx, ity] = toCanvas(innerTop.r, innerTop.h);
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(itx, ity);
      ctx.lineTo(otx, oty);
      ctx.stroke();
    }

    // 5. Right-side active outer Bezier profile curve
    const segs = evaluateRevolveBezierSegments(nodes);
    if (segs.length > 0) {
      ctx.beginPath();
      const [s0x, s0y] = toCanvas(segs[0].p0[0], segs[0].p0[1]);
      ctx.moveTo(s0x, s0y);
      for (const seg of segs) {
        const [c1x, c1y] = toCanvas(seg.c1[0], seg.c1[1]);
        const [c2x, c2y] = toCanvas(seg.c2[0], seg.c2[1]);
        const [p1x, p1y] = toCanvas(seg.p1[0], seg.p1[1]);
        ctx.bezierCurveTo(c1x, c1y, c2x, c2y, p1x, p1y);
      }
      ctx.strokeStyle = '#34d399';
      ctx.lineWidth = 2.2;
      ctx.stroke();
    }

    // Horizontal radius guide for selected node
    const selNode = nodes[selIdx];
    if (selNode) {
      const [ax, ay] = toCanvas(0, selNode.h);
      const [nx, ny] = toCanvas(selNode.r, selNode.h);
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.45)';
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 2]);
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(nx, ny);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 6. Bezier handles for selected bezier node
    if (selNode && selNode.mode === 'bezier') {
      const [nx, ny] = toCanvas(selNode.r, selNode.h);
      const drawHandle = (dr: number, dh: number, color: string) => {
        const [hx, hy] = toCanvas(selNode.r + dr, selNode.h + dh);
        ctx.strokeStyle = 'rgba(251, 191, 36, 0.72)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(nx, ny);
        ctx.lineTo(hx, hy);
        ctx.stroke();

        ctx.fillStyle = color;
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(hx, hy, 3.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      };
      if (selIdx > 0) drawHandle(selNode.inDr ?? 0, selNode.inDh ?? -0.1, '#fbbf24');
      if (selIdx < nodes.length - 1) drawHandle(selNode.outDr ?? 0, selNode.outDh ?? 0.1, '#38bdf8');
    }

    // 7. Control nodes on right-side curve
    for (let i = 0; i < nodes.length; i++) {
      const nd = nodes[i];
      const [nx, ny] = toCanvas(nd.r, nd.h);
      const isSel = i === selIdx;
      const isEnd = i === 0 || i === nodes.length - 1;
      const rad = isSel ? 5.2 : 4.0;
      ctx.fillStyle = isSel ? '#fbbf24' : isEnd ? '#f472b6' : '#34d399';
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      if (nd.mode === 'corner') {
        ctx.rect(nx - rad, ny - rad, rad * 2, rad * 2);
      } else {
        ctx.arc(nx, ny, rad, 0, Math.PI * 2);
      }
      ctx.fill();
      ctx.stroke();
    }

    // Labels
    ctx.fillStyle = 'rgba(148, 163, 184, 0.78)';
    ctx.font = '600 10px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const topLabel = isHollow
      ? `Z 轴 · 镂空薄壳 (${Math.round(thickness * 100)}%)`
      : 'Z 轴 · 右侧拖拽轮廓 · 左侧镜像预览';
    ctx.fillText(tr(topLabel), widthPx * 0.5, Math.max(9, padTop * 0.48));
    ctx.fillText(tr('底面基准线 (H=0) · R=0→100%'), widthPx * 0.5, heightPx - Math.max(8, padBot * 0.42));

    // Tiny left/right tags
    ctx.fillStyle = 'rgba(148, 163, 184, 0.55)';
    ctx.font = '500 9px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(tr('镜像预览'), left + 4, top + 10);
    ctx.textAlign = 'right';
    ctx.fillText(tr('可编辑半轮廓'), left + halfW * 2 - 4, top + 10);
  };

  const getPointerPos = (e: MouseEvent): [number, number] => {
    const r = canvas.getBoundingClientRect();
    const innerLeft = r.left + canvas.clientLeft;
    const innerTop = r.top + canvas.clientTop;
    const innerW = canvas.clientWidth || r.width || 1;
    const innerH = canvas.clientHeight || r.height || 1;
    return [
      ((e.clientX - innerLeft) / Math.max(1, innerW)) * widthPx,
      ((e.clientY - innerTop) / Math.max(1, innerH)) * heightPx,
    ];
  };

  canvas.onpointerdown = (e) => {
    if (activePointerId !== null && activePointerId !== e.pointerId) return;
    e.preventDefault();
    try {
      canvas.focus({ preventScroll: true });
    } catch {
      // Ignore focus errors
    }
    activePointerId = e.pointerId;
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer events
    }

    const shape = getShape();
    const nodes = ensureRevolveNodes(shape);
    const selIdx = clampSelectedIdx(nodes);
    const [sx, sy] = getPointerPos(e);
    const isTouch = e.pointerType === 'touch' || e.pointerType === 'pen';
    const handleHitR = isTouch ? 18 : 10;
    const nodeHitR = isTouch ? 20 : 12;
    const curveHitR = isTouch ? 14 : 10;

    // 1. Hit-test Bezier handles of currently selected node
    const selNode = nodes[selIdx];
    if (selNode && selNode.mode === 'bezier') {
      if (selIdx > 0) {
        const [hx, hy] = toCanvas(selNode.r + (selNode.inDr ?? 0), selNode.h + (selNode.inDh ?? -0.1));
        if (Math.hypot(sx - hx, sy - hy) <= handleHitR) {
          opts.beforeMutate('调整旋转贝塞尔手柄');
          drag = {
            kind: 'handle',
            idx: selIdx,
            side: 'in',
            historyPushed: true,
            didMutate: false,
            startX: sx,
            startY: sy,
          };
          drawCanvas();
          return;
        }
      }
      if (selIdx < nodes.length - 1) {
        const [hx, hy] = toCanvas(selNode.r + (selNode.outDr ?? 0), selNode.h + (selNode.outDh ?? 0.1));
        if (Math.hypot(sx - hx, sy - hy) <= handleHitR) {
          opts.beforeMutate('调整旋转贝塞尔手柄');
          drag = {
            kind: 'handle',
            idx: selIdx,
            side: 'out',
            historyPushed: true,
            didMutate: false,
            startX: sx,
            startY: sy,
          };
          drawCanvas();
          return;
        }
      }
    }

    // 2. Hit-test control nodes
    let hitNodeIdx = -1;
    let bestNodeD = nodeHitR;
    for (let i = 0; i < nodes.length; i++) {
      const [nx, ny] = toCanvas(nodes[i].r, nodes[i].h);
      const d = Math.hypot(sx - nx, sy - ny);
      if (d <= bestNodeD) {
        bestNodeD = d;
        hitNodeIdx = i;
      }
    }

    if (hitNodeIdx >= 0) {
      const now = Date.now();
      if (hitNodeIdx === lastClickIdx && now - lastClickAt < 340) {
        // Double-click toggles smooth / corner
        lastClickIdx = -1;
        lastClickAt = 0;
        drag = { kind: 'none' };
        toggleNodeSmoothCorner(hitNodeIdx);
        return;
      }
      lastClickIdx = hitNodeIdx;
      lastClickAt = now;
      selectedIdx = hitNodeIdx;
      opts.beforeMutate('调整旋转轮廓控制点');
      drag = {
        kind: 'node',
        idx: hitNodeIdx,
        historyPushed: true,
        didMutate: false,
        startX: sx,
        startY: sy,
      };
      drawCanvas();
      onSyncExternal();
      return;
    }

    // 3. Hit-test profile curve to insert a new node
    const segs = evaluateRevolveBezierSegments(nodes);
    let bestSegIdx = -1;
    let bestSegD = curveHitR;
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      let [px, py] = toCanvas(seg.p0[0], seg.p0[1]);
      for (let st = 1; st <= 18; st++) {
        const t = st / 18;
        const mt = 1 - t;
        const cr =
          mt ** 3 * seg.p0[0] +
          3 * mt ** 2 * t * seg.c1[0] +
          3 * mt * t ** 2 * seg.c2[0] +
          t ** 3 * seg.p1[0];
        const ch =
          mt ** 3 * seg.p0[1] +
          3 * mt ** 2 * t * seg.c1[1] +
          3 * mt * t ** 2 * seg.c2[1] +
          t ** 3 * seg.p1[1];
        const [qx, qy] = toCanvas(cr, ch);
        const d = distPointToSeg(sx, sy, px, py, qx, qy);
        if (d < bestSegD) {
          bestSegD = d;
          bestSegIdx = i;
        }
        px = qx;
        py = qy;
      }
    }

    if (bestSegIdx >= 0) {
      const [lr, lh] = toLocal(sx, sy);
      const minH = Math.max(0.01, nodes[bestSegIdx].h);
      const maxH = Math.min(0.99, nodes[bestSegIdx + 1].h);
      const inserted: RevolveNode = {
        r: Math.round(clamp(lr, 0, 1) * 1000) / 1000,
        h: Math.round(clamp(lh, minH, maxH) * 1000) / 1000,
        mode: 'smooth',
      };
      opts.beforeMutate('旋转轮廓插入控制点');
      nodes.splice(bestSegIdx + 1, 0, inserted);
      sanitizeRevolveNodesInPlace(nodes);
      const actualIdx = Math.max(0, nodes.indexOf(inserted));
      selectedIdx = actualIdx;
      lastClickIdx = -1;
      lastClickAt = 0;
      drag = {
        kind: 'node',
        idx: actualIdx,
        historyPushed: true,
        didMutate: true,
        startX: sx,
        startY: sy,
      };
      drawCanvas();
      onSyncExternal();
      opts.afterMutate({ live: true });
    }
  };

  canvas.onpointermove = (e) => {
    if (activePointerId !== null && e.pointerId !== activePointerId) return;
    if (drag.kind === 'none') return;
    e.preventDefault();
    const shape = getShape();
    const nodes = ensureRevolveNodes(shape);
    const [sx, sy] = getPointerPos(e);
    const [lr, lh] = toLocal(sx, sy);

    if (drag.kind === 'handle') {
      const nd = nodes[drag.idx];
      if (!nd || nd.mode !== 'bezier') return;
      const dr = Math.round(clamp(lr - nd.r, -0.8, 0.8) * 1000) / 1000;
      const dh = Math.round(clamp(lh - nd.h, -0.8, 0.8) * 1000) / 1000;
      if (drag.side === 'in') {
        nd.inDr = dr;
        nd.inDh = dh;
      } else {
        nd.outDr = dr;
        nd.outDh = dh;
      }
      drag.didMutate = true;
      drawCanvas();
      onSyncExternal();
      opts.afterMutate({ live: true });
      return;
    }

    if (drag.kind === 'node') {
      const nd = nodes[drag.idx];
      if (!nd) return;
      if (!drag.didMutate && Math.hypot(sx - drag.startX, sy - drag.startY) < 2) return;
      const isFirst = drag.idx === 0;
      const isLast = drag.idx === nodes.length - 1;
      nd.r = Math.round(clamp(lr, 0, 1) * 1000) / 1000;
      if (isFirst) {
        nd.h = 0;
      } else if (isLast) {
        nd.h = 1;
      } else {
        const minH = Math.max(0.005, nodes[drag.idx - 1].h);
        const maxH = Math.min(0.995, nodes[drag.idx + 1].h);
        nd.h = Math.round(clamp(lh, minH, maxH) * 1000) / 1000;
      }
      sanitizeRevolveNodesInPlace(nodes);
      const newIdx = nodes.indexOf(nd);
      if (newIdx >= 0) {
        drag.idx = newIdx;
        selectedIdx = newIdx;
      }
      drag.didMutate = true;
      drawCanvas();
      onSyncExternal();
      opts.afterMutate({ live: true });
    }
  };

  const finishPointer = (e: PointerEvent) => {
    if (activePointerId !== null && e.pointerId !== activePointerId) return;
    const prevDrag = drag;
    drag = { kind: 'none' };
    activePointerId = null;
    try {
      canvas.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore release errors
    }
    if (prevDrag.kind !== 'none' && prevDrag.didMutate) {
      opts.afterMutate({ needsResort: true, live: false });
      drawCanvas();
      onSyncExternal();
    }
  };

  canvas.onpointerup = finishPointer;
  canvas.onpointercancel = finishPointer;

  return {
    canvas,
    drawCanvas,
    get selectedIdx() {
      return selectedIdx;
    },
    setSelectedIdx(idx: number) {
      selectedIdx = idx;
      drawCanvas();
    },
    setSelectedNodeMode,
    insertMidpointNode,
    deleteSelectedNode,
    nudgeSelectedNode,
  };
}

function buildRevolveEditorCore(
  getShape: () => RevolveShapeLike,
  opts: RevolveMutateOpts,
  config: {
    canvasW: number;
    canvasH: number;
    large?: boolean;
    initSelectedIdx?: number;
    onExtraSync?: () => void;
  },
) {
  let syncAll = () => {};
  const ctrl = createRevolveCanvasController(
    config.canvasW,
    config.canvasH,
    getShape,
    opts,
    () => syncAll(),
    config.initSelectedIdx ?? 1,
  );

  // 1. Preset buttons row (all 7 presets)
  const presetWrap = h(
    'div',
    { class: 'loft-preset-grid' },
    ...REVOLVE_PRESETS.map((p) =>
      h(
        'button',
        {
          class: 'btn small',
          onclick: () => {
            const shape = getShape();
            opts.beforeMutate(`套用旋转体预设：${p.label}`);
            shape.revolveNodes = createRevolvePresetNodes(p.id);
            ctrl.setSelectedIdx(Math.min(1, shape.revolveNodes.length - 1));
            opts.afterMutate({ needsResort: true, live: false });
            syncAll();
          },
        },
        p.label,
      ),
    ),
  );

  // 2. Revolve sides slider (3..48)
  const sidesRow = rangeRow(
    '旋转边数',
    3,
    48,
    getRevolveSides(getShape()),
    (v) => {
      const shape = getShape();
      shape.revolveSides = clamp(Math.round(v), 3, 48);
      opts.afterMutate({ live: true });
      syncAll();
    },
    1,
    {
      onBegin: () => opts.beforeMutate('调整旋转边数'),
      onCommit: () => opts.afterMutate({ needsResort: false, live: false }),
    },
  );
  const sidesHint = h(
    'div',
    { class: 'hint', style: 'margin-top:-2px' },
    '低边数 4/6/8 可做攒尖亭顶，高边数 24~48 为光滑旋转曲面',
  );

  // 3. Hollow toggle + conditional thickness (%) slider
  const hollowToggleWrap = h('div', { style: 'width:100%' });
  const thicknessWrap = h('div', { style: 'width:100%' });
  let thicknessRow = rangeRow(
    '壁厚比例 (%)',
    6,
    78,
    Math.round(getRevolveThickness(getShape()) * 100),
    (pct) => {
      const shape = getShape();
      shape.revolveThickness = Math.round(clamp(pct, 6, 78)) / 100;
      ctrl.drawCanvas();
      opts.afterMutate({ live: true });
    },
    1,
    {
      onBegin: () => opts.beforeMutate('调整旋转体壁厚比例'),
      onCommit: () => opts.afterMutate({ needsResort: true, live: false }),
    },
  );
  thicknessWrap.append(thicknessRow.row);

  const renderHollowControls = () => {
    const shape = getShape();
    const isHollow = Boolean(shape.revolveHollow);
    hollowToggleWrap.innerHTML = '';
    hollowToggleWrap.append(
      toggle('🕳️ 镂空薄壳（顶部开口，如冷却塔/花瓶）', isHollow, (checked) => {
        const s = getShape();
        opts.beforeMutate(checked ? '开启旋转体镂空薄壳' : '关闭旋转体镂空薄壳');
        s.revolveHollow = checked;
        if (s.revolveThickness === undefined) s.revolveThickness = 0.22;
        opts.afterMutate({ needsResort: true, live: false });
        syncAll();
      }),
    );
    thicknessWrap.style.display = isHollow ? '' : 'none';
    thicknessRow.set(Math.round(getRevolveThickness(shape) * 100));
  };

  // 4. Node mode / insert / delete toolbar
  const nodeBadge = h('span', { class: 'hint', style: 'margin:0;white-space:nowrap' });
  const smoothBtn = h(
    'button',
    {
      class: 'btn small',
      title: '切换选中节点为光滑曲线',
      onclick: () => ctrl.setSelectedNodeMode('smooth'),
    },
    '光滑',
  );
  const cornerBtn = h(
    'button',
    {
      class: 'btn small',
      title: '切换选中节点为折角（双击节点亦可切换）',
      onclick: () => ctrl.setSelectedNodeMode('corner'),
    },
    '折角',
  );
  const bezierBtn = h(
    'button',
    {
      class: 'btn small',
      title: '启用贝塞尔独立切线手柄',
      onclick: () => ctrl.setSelectedNodeMode('bezier'),
    },
    '贝塞尔',
  );
  const addNodeBtn = h(
    'button',
    {
      class: 'btn small',
      title: '在当前节点后插入新控制点（亦可直接点击曲线插入）',
      onclick: () => ctrl.insertMidpointNode(),
    },
    '+ 插点',
  );
  const delNodeBtn = h(
    'button',
    {
      class: 'btn small danger',
      title: '删除选中的中间控制点',
      onclick: () => ctrl.deleteSelectedNode(),
    },
    '删点',
  );

  const nodeBar = h(
    'div',
    { class: 'loft-mode-bar', style: 'flex-wrap:wrap;gap:4px' },
    nodeBadge,
    smoothBtn,
    cornerBtn,
    bezierBtn,
    addNodeBtn,
    delNodeBtn,
  );

  const coordBadge = h('span', { class: 'hint', style: 'margin:0;font-variant-numeric:tabular-nums' });

  const makeNudgeBtn = (label: string, dr: number, dh: number, title: string) =>
    h(
      'button',
      {
        class: 'btn small',
        title,
        onclick: () => {
          if (ctrl.nudgeSelectedNode(dr, dh, true)) {
            opts.afterMutate({ needsResort: true, live: false });
          }
        },
      },
      label,
    );

  const fineTuneBar = h(
    'div',
    { class: 'fine-tune-bar' },
    coordBadge,
    h(
      'div',
      { class: 'nudge-pad' },
      makeNudgeBtn('←', -0.01, 0, '半径减小 1%'),
      makeNudgeBtn('↑', 0, 0.01, '高度升高 1%'),
      makeNudgeBtn('↓', 0, -0.01, '高度降低 1%'),
      makeNudgeBtn('→', 0.01, 0, '半径增大 1%'),
    ),
  );

  const canvasHint = h(
    'div',
    { class: 'hint', style: 'margin-top:-2px' },
    '拖拽节点改轮廓 · 点击曲线插点 · 双击节点切换光滑/折角',
  );

  syncAll = () => {
    const shape = getShape();
    const nodes = ensureRevolveNodes(shape);
    const selIdx = clamp(ctrl.selectedIdx, 0, Math.max(0, nodes.length - 1));
    const nd = nodes[selIdx];
    const isEnd = selIdx === 0 || selIdx === nodes.length - 1;

    sidesRow.set(getRevolveSides(shape));
    renderHollowControls();

    nodeBadge.textContent = tr(`#${selIdx + 1}/${nodes.length}${isEnd ? '(端)' : ''}`);
    smoothBtn.classList.toggle('primary', nd?.mode === 'smooth');
    cornerBtn.classList.toggle('primary', nd?.mode === 'corner');
    bezierBtn.classList.toggle('primary', nd?.mode === 'bezier');
    (delNodeBtn as HTMLButtonElement).disabled = isEnd || nodes.length <= 2;

    coordBadge.textContent = nd
      ? tr(`R=${Math.round(nd.r * 100)}% · H=${Math.round(nd.h * 100)}%`)
      : tr('未选节点');

    ctrl.drawCanvas();
    config.onExtraSync?.();
  };

  syncAll();

  return {
    ctrl,
    presetWrap,
    sidesRow: sidesRow.row,
    sidesHint,
    hollowToggleWrap,
    thicknessWrap,
    nodeBar,
    canvasWrap: h('div', { class: `loft-curve-wrap${config.large ? ' large' : ''}` }, ctrl.canvas),
    canvasHint,
    fineTuneBar,
    syncAll,
  };
}

/**
 * Opens the large-screen interactive revolve profile modal for a layer (or active layer / draft shape).
 */
export function openRevolveCurveModal(
  app: App,
  layerId?: number,
  draftContext?: RevolveModalDraftContext,
): void {
  const resolvedLayerId =
    typeof layerId === 'number'
      ? layerId
      : draftContext
        ? draftContext.opts.targetLayerId
        : app.doc.layer?.id;

  const findLiveLayer = () =>
    typeof resolvedLayerId === 'number'
      ? app.doc.layers.find((l) => l.id === resolvedLayerId)
      : undefined;

  const getShape = (): RevolveShapeLike | null => {
    const layer = findLiveLayer();
    if (layer && layer.kind === 'shape' && layer.shape) {
      return layer.shape as unknown as RevolveShapeLike;
    }
    if (draftContext) return draftContext.shape;
    return null;
  };

  const initialShape = getShape();
  if (!initialShape) {
    toast('当前没有可编辑的旋转体图层');
    return;
  }
  ensureRevolveNodes(initialShape);

  const modalOpts: RevolveMutateOpts =
    typeof resolvedLayerId === 'number'
      ? {
          targetLayerId: resolvedLayerId,
          beforeMutate: (label: string) => {
            app.pushHistory(label);
          },
          afterMutate: (mutOpts) => {
            const liveLayer = findLiveLayer();
            if (!liveLayer || liveLayer.kind !== 'shape') return;
            app.doc.rerenderShapeLayer(liveLayer);
            if (mutOpts?.needsResort && app.settings.autoSortOnEdit && !mutOpts?.live) {
              app.doc.sortLayersByIsoDepth();
              app.emit('layers');
            }
            app.emit('doc');
          },
        }
      : draftContext!.opts;

  const infoTitle = h('div', { class: 'hint', style: 'margin-bottom:2px' });

  const undoBtn = h(
    'button',
    {
      class: 'btn small',
      onclick: () => {
        const lbl = app.undo();
        if (lbl) toast(`已撤回: ${lbl}`);
        refreshModal();
      },
    },
    '↶ 撤回',
  ) as HTMLButtonElement;

  const redoBtn = h(
    'button',
    {
      class: 'btn small',
      onclick: () => {
        const lbl = app.redo();
        if (lbl) toast(`已恢复: ${lbl}`);
        refreshModal();
      },
    },
    '↷ 重做',
  ) as HTMLButtonElement;

  const historyBar = h(
    'div',
    { class: 'loft-mode-bar', style: 'width:100%;justify-content:space-between' },
    h('span', { class: 'hint', style: 'margin:0' }, '实时联动 3D 预览 · 支持方向键微调选中节点'),
    h('div', { style: 'display:flex;gap:4px' }, undoBtn, redoBtn),
  );

  let close = () => {};
  const core = buildRevolveEditorCore(
    () => getShape() ?? initialShape,
    modalOpts,
    {
      canvasW: 400,
      canvasH: 292,
      large: true,
      initSelectedIdx: draftContext?.initSelectedIdx ?? 1,
      onExtraSync: () => {
        const s = getShape();
        if (!s) return;
        const nodes = ensureRevolveNodes(s);
        const { radiusCells } = getShapeRevolveMetrics(s);
        const diamCells = radiusCells * 2;
        infoTitle.textContent = tr(
          `直径 ${diamCells.toFixed(2)}格 (${cellsToMeters(diamCells).toFixed(1)}m) · 高度 ${s.heightPx}px (${zPxToMeters(s.heightPx).toFixed(2)}m) · ${getRevolveSides(s)}边 · 控制点 ${nodes.length}个`,
        );
        undoBtn.disabled = !app.history.canUndo;
        redoBtn.disabled = !app.history.canRedo;
      },
    },
  );

  const refreshModal = () => {
    const live = getShape();
    if (!live) {
      close();
      return;
    }
    core.syncAll();
  };

  refreshModal();

  const onKeyDown = (e: KeyboardEvent) => {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) {
        const lbl = app.redo();
        if (lbl) toast(`已恢复: ${lbl}`);
      } else {
        const lbl = app.undo();
        if (lbl) toast(`已撤回: ${lbl}`);
      }
      refreshModal();
      return;
    }
    const step = e.shiftKey ? 0.04 : 0.01;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (core.ctrl.nudgeSelectedNode(-step, 0, true)) modalOpts.afterMutate({ needsResort: true, live: false });
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      if (core.ctrl.nudgeSelectedNode(step, 0, true)) modalOpts.afterMutate({ needsResort: true, live: false });
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (core.ctrl.nudgeSelectedNode(0, step, true)) modalOpts.afterMutate({ needsResort: true, live: false });
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (core.ctrl.nudgeSelectedNode(0, -step, true)) modalOpts.afterMutate({ needsResort: true, live: false });
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      core.ctrl.deleteSelectedNode();
    }
  };
  window.addEventListener('keydown', onKeyDown);

  const body = h(
    'div',
    { style: 'display:flex;flex-direction:column;gap:8px;align-items:center;width:100%' },
    typeof resolvedLayerId === 'number' ? historyBar : null,
    infoTitle,
    h('div', { style: 'width:100%' }, core.presetWrap),
    h('div', { style: 'width:100%' }, core.sidesRow, core.sidesHint),
    core.hollowToggleWrap,
    core.thicknessWrap,
    core.nodeBar,
    core.canvasWrap,
    core.canvasHint,
    core.fineTuneBar,
  );

  const unsubDoc = app.on((what) => {
    if (!body.isConnected) {
      unsubDoc();
      return;
    }
    if (what === 'doc' || what === 'layers' || what === 'history' || what === 'preset') {
      refreshModal();
    }
  });

  let closed = false;
  close = openSheet('🌀 大屏精细编辑旋转轮廓', body, {
    wide: true,
    onClose: () => {
      if (closed) return;
      closed = true;
      window.removeEventListener('keydown', onKeyDown);
      unsubDoc();
      app.emit('doc');
    },
    actions: [
      h(
        'button',
        {
          class: 'btn primary',
          onclick: () => close(),
        },
        '完成',
      ),
    ],
  });
}

/**
 * Builds the inspector panel section for Revolve / Lathe 3D shapes.
 */
export function buildRevolveInspectorSection(
  shape: RevolveShapeLike,
  app: App,
  opts: RevolveMutateOpts,
): HTMLElement {
  ensureRevolveNodes(shape);
  const root = h('div', { class: 'prop-block loft-editor-box' });

  const core = buildRevolveEditorCore(() => shape, opts, {
    canvasW: 236,
    canvasH: 184,
    large: false,
  });

  const expandModalBtn = h(
    'button',
    {
      class: 'btn small accent',
      style: 'width:100%;justify-content:center',
      onclick: () =>
        openRevolveCurveModal(app, opts.targetLayerId, {
          shape,
          opts,
          initSelectedIdx: core.ctrl.selectedIdx,
        }),
    },
    '🔍 大屏精细编辑旋转轮廓',
  );

  root.append(
    h('div', { class: 'menu-sec' }, '旋转体轮廓与参数（绕 Z 轴旋转成型）'),
    core.presetWrap,
    core.sidesRow,
    core.sidesHint,
    core.hollowToggleWrap,
    core.thicknessWrap,
    core.nodeBar,
    core.canvasWrap,
    core.canvasHint,
    core.fineTuneBar,
    expandModalBtn,
  );

  return root;
}
