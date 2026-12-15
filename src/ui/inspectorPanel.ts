// Parametric 3D shape geometry inspector ("形状修改") + "Create by Parameters" dialog
import type { App } from '../app';
import {
  cellsToMeters,
  metersToCells,
  metersToZPx,
  zPxToMeters,
  type ViewRotation,
} from '../core/isoMath';
import {
  cloneShape,
  computeZPxForTargetMinZ,
  createDefaultShape,
  getShapeTiltedZRange,
  hasActiveVerticalTilt,
  normalizeTiltDeg,
  normalizeYawPivot,
  SHAPE_LABELS,
  type ParametricShape,
  type ShapeKind,
  type TiltPivot,
  type TriPrismCut,
  type YawPivot,
} from '../core/isoRenderer';
import { createArchPresetNodes } from '../core/arch';
import type { StairLayout, StairStyle, TorusProfile } from '../core/archShapes';
import { hasActiveColumnSections, isColumnSectionShape, syncColumnSectionsEdgeCount } from '../core/columnSections';
import { createDefaultRingSections, ensureActiveLoftSection } from '../core/loft';
import { createRevolvePresetNodes } from '../core/revolve';
import { tr } from '../core/i18n';
import { sanitizeFaceTexturesForShape } from '../core/textures';
import { buildArchInspectorSection } from './archEditor';
import { buildColumnInspectorSection } from './columnSectionEditor';
import { h, openSheet, rangeRow, select, toast, toggle } from './dom';
import { buildLoftInspectorSection } from './loftEditor';
import { buildGeneralMaterialSection } from './materialPanel';
import { buildRevolveInspectorSection } from './revolveEditor';

const SHAPE_OPTIONS: { id: ShapeKind; label: string }[] = [
  { id: 'box', label: '立方体 / 长方体' },
  { id: 'right_tri_prism', label: '直角三棱柱 (半立方体)' },
  { id: 'stairs', label: '阶梯 / 台阶 (直线 / L转角)' },
  { id: 'hip_roof', label: '四坡屋顶 / 屋脊顶 (支持翘檐与孟莎顶)' },
  { id: 'arch', label: '拱形 / 拱券 (躺卧半圆柱)' },
  { id: 'ring', label: '圈型 / 横柱 (闭合拱 · 控制面)' },
  { id: 'torus', label: '圆环 / 弧形弯管 (Torus)' },
  { id: 'sector', label: '弧形墙 / 扇形柱 (街角圆弧)' },
  { id: 'revolve', label: '旋转体 / 旋转曲面 (洋葱顶 / 冷却塔 / 亭顶)' },
  { id: 'cylinder', label: '圆柱体' },
  { id: 'loft', label: '曲面柱体 (多控制面放样)' },
  { id: 'prism', label: '多棱柱 (3~12边)' },
  { id: 'wedge', label: '楔形 / 坡屋顶' },
  { id: 'pyramid', label: '四棱锥 / 四棱台' },
  { id: 'cone', label: '圆锥体 / 圆台' },
  { id: 'dome', label: '穹顶 / 半球' },
  { id: 'sphere', label: '球体 / 椭球体' },
  { id: 'theotown_base', label: 'TheoTown 绿地底座' },
];

function makeDualUnitInput(
  label: string,
  initialNative: number,
  toMeters: (v: number) => number,
  fromMeters: (m: number) => number,
  unitLabel: string,
  stepNative: number,
  minNative: number,
  onCommit: (v: number) => void,
) {
  let curMinNative = minNative;
  const nIn = h('input', {
    type: 'number',
    class: 'num dual',
    step: String(stepNative),
    min: String(curMinNative),
    value: String(Math.round(initialNative * 1000) / 1000),
  }) as HTMLInputElement;
  const mIn = h('input', {
    type: 'number',
    class: 'num dual',
    step: '0.1',
    min: String(Math.round(toMeters(curMinNative) * 100) / 100),
    value: String(Math.round(toMeters(initialNative) * 100) / 100),
  }) as HTMLInputElement;

  nIn.onchange = () => {
    const v = Math.max(curMinNative, +nIn.value || 0);
    const rv = Math.round(v * 1000) / 1000;
    nIn.value = String(rv);
    mIn.value = String(Math.round(toMeters(rv) * 100) / 100);
    onCommit(rv);
  };
  mIn.onchange = () => {
    const m = Math.max(toMeters(curMinNative), +mIn.value || 0);
    const nv = Math.max(curMinNative, fromMeters(m));
    const rv = stepNative >= 1 ? Math.round(nv) : Math.round(nv * 16) / 16;
    nIn.value = String(rv);
    mIn.value = String(Math.round(toMeters(rv) * 100) / 100);
    onCommit(rv);
  };

  return {
    el: h(
      'div',
      { class: 'dual-row' },
      h('span', { class: 'rl' }, label),
      nIn,
      h('span', { class: 'unit-tag' }, unitLabel),
      mIn,
      h('span', { class: 'unit-tag' }, 'm'),
    ),
    setNative(v: number) {
      nIn.value = String(Math.round(v * 1000) / 1000);
      mIn.value = String(Math.round(toMeters(v) * 100) / 100);
    },
    setMin(nextMin: number) {
      curMinNative = nextMin;
      nIn.min = String(curMinNative);
      mIn.min = String(Math.round(toMeters(curMinNative) * 100) / 100);
    },
  };
}

export function buildShapeForm(
  shape: ParametricShape,
  app: App,
  opts: {
    allowChangeType: boolean;
    includeMaterial?: boolean;
    beforeMutate: (label: string) => void;
    afterMutate: (options?: { needsResort?: boolean; live?: boolean }) => void;
    onTypeChanged?: (kind: ShapeKind) => void;
    targetLayerId?: number;
  },
): HTMLElement {
  const wrap = h('div', { class: 'shape-form' });
  const isBase = shape.shapeType === 'theotown_base';

  if (opts.allowChangeType) {
    wrap.append(
      h(
        'div',
        { class: 'range-row' },
        h('span', { class: 'rl' }, '立体类型'),
        select(SHAPE_OPTIONS, shape.shapeType, (k) => {
          opts.beforeMutate(`切换为 ${SHAPE_LABELS[k]}`);
          shape.shapeType = k;
          if (k === 'theotown_base') {
            shape.heightPx = 0;
            shape.sizeU = Math.max(1, Math.round(shape.sizeU));
            shape.sizeV = Math.max(1, Math.round(shape.sizeV));
            delete shape.flipZ;
            delete shape.tiltUDeg;
            delete shape.tiltVDeg;
            delete shape.tiltPivot;
            delete shape.yawDeg;
            delete shape.yawPivot;
            delete shape.colSections;
            delete shape.colInterp;
            delete shape.activeColSectionId;
          } else {
            if (shape.heightPx <= 0) shape.heightPx = k === 'sphere' || k === 'ring' ? 18 : 24;
            if (k === 'loft' || k === 'ring') {
              if (k === 'ring' && (!shape.loftSections || shape.loftSections.length === 0)) {
                shape.loftSections = createDefaultRingSections();
                shape.loftHollow = true;
              } else {
                ensureActiveLoftSection(shape);
              }
              shape.loftInterp = shape.loftInterp ?? 'smooth';
              shape.loftHollow = shape.loftHollow ?? (k === 'ring');
            }
            if (k === 'arch') {
              if (!shape.archNodes || shape.archNodes.length < 2) {
                shape.archNodes = createArchPresetNodes('semicircle');
              }
              shape.archHollow = shape.archHollow ?? false;
              shape.archHollowStyle = shape.archHollowStyle ?? 'shell';
              shape.archInnerMode = shape.archInnerMode ?? 'parallel';
              shape.archThickness = shape.archThickness ?? 0.28;
            }
            if (k === 'stairs') {
              shape.stairSteps = shape.stairSteps ?? 6;
              shape.stairStyle = shape.stairStyle ?? 'solid';
              shape.stairLayout = shape.stairLayout ?? 'straight';
            }
            if (k === 'hip_roof') {
              shape.roofRidgeRatio = shape.roofRidgeRatio ?? 0.5;
              shape.roofTopTrunc = shape.roofTopTrunc ?? 0;
              shape.roofCurve = shape.roofCurve ?? 0;
            }
            if (k === 'torus') {
              shape.torusArcDeg = shape.torusArcDeg ?? 360;
              shape.torusTubeRatio = shape.torusTubeRatio ?? 0.28;
              shape.torusProfile = shape.torusProfile ?? 'circle';
              shape.torusSegs = shape.torusSegs ?? 32;
            }
            if (k === 'revolve') {
              if (!shape.revolveNodes || shape.revolveNodes.length < 2) {
                shape.revolveNodes = createRevolvePresetNodes('onion_dome');
              }
              shape.revolveSides = shape.revolveSides ?? 24;
              shape.revolveHollow = shape.revolveHollow ?? false;
              shape.revolveThickness = shape.revolveThickness ?? 0.22;
            }
            if (k === 'sector') {
              shape.sectorStartDeg = shape.sectorStartDeg ?? 0;
              shape.sectorSpanDeg = shape.sectorSpanDeg ?? 90;
              shape.sectorHollow = shape.sectorHollow ?? false;
              shape.sectorThickness = shape.sectorThickness ?? 0.28;
            }
            if (isColumnSectionShape(shape)) {
              syncColumnSectionsEdgeCount(shape);
            } else {
              delete shape.colSections;
              delete shape.colInterp;
              delete shape.activeColSectionId;
            }
          }
          sanitizeFaceTexturesForShape(shape);
          opts.afterMutate({ needsResort: true });
          opts.onTypeChanged?.(k);
        }),
      ),
    );
  }

  // Spatial dimensions (Grid / px <-> Meter)
  wrap.append(h('div', { class: 'menu-sec' }, '位置与尺寸（格/像素 ⇄ TheoTown 米）'));

  const uRow = makeDualUnitInput('U 起点', shape.u, cellsToMeters, metersToCells, '格', 0.25, -16, (v) => {
    opts.beforeMutate('修改 U 位置');
    shape.u = v;
    opts.afterMutate({ needsResort: true });
  });
  const vRow = makeDualUnitInput('V 起点', shape.v, cellsToMeters, metersToCells, '格', 0.25, -16, (v) => {
    opts.beforeMutate('修改 V 位置');
    shape.v = v;
    opts.afterMutate({ needsResort: true });
  });
  const suRow = makeDualUnitInput('U 宽度', shape.sizeU, cellsToMeters, metersToCells, '格', isBase ? 1 : 0.25, isBase ? 1 : 0.125, (v) => {
    opts.beforeMutate('修改 U 宽度');
    shape.sizeU = isBase ? Math.max(1, Math.round(v)) : v;
    opts.afterMutate({ needsResort: true });
  });
  const svRow = makeDualUnitInput('V 深度', shape.sizeV, cellsToMeters, metersToCells, '格', isBase ? 1 : 0.25, isBase ? 1 : 0.125, (v) => {
    opts.beforeMutate('修改 V 深度');
    shape.sizeV = isBase ? Math.max(1, Math.round(v)) : v;
    opts.afterMutate({ needsResort: true });
  });
  const zRow = makeDualUnitInput(
    '离地 Z',
    shape.zPx,
    zPxToMeters,
    metersToZPx,
    'px',
    1,
    !isBase && hasActiveVerticalTilt(shape) ? -512 : 0,
    (v) => {
      opts.beforeMutate('修改离地高度 Z');
      shape.zPx = Math.round(v);
      opts.afterMutate({ needsResort: true });
    },
  );

  wrap.append(uRow.el, vRow.el, suRow.el, svRow.el, zRow.el);

  if (!isBase) {
    const hRow = makeDualUnitInput('立体高度', shape.heightPx, zPxToMeters, metersToZPx, 'px', 1, 1, (v) => {
      opts.beforeMutate('修改立体高度');
      shape.heightPx = Math.max(1, Math.round(v));
      opts.afterMutate({ needsResort: true });
    });
    wrap.append(hRow.el);

    wrap.append(
      h(
        'div',
        { class: 'preset-row' },
        ...[
          { px: 6, label: '3.2m (6px)' },
          { px: 12, label: '6.4m (12px)' },
          { px: 18, label: '9.6m (18px)' },
          { px: 36, label: '19.2m (36px)' },
        ].map((p) =>
          h(
            'button',
            {
              class: 'btn small',
              onclick: () => {
                opts.beforeMutate(`高度设为 ${p.px}px`);
                shape.heightPx = p.px;
                hRow.setNative(p.px);
                opts.afterMutate({ needsResort: true });
              },
            },
            p.label,
          ),
        ),
        h(
          'button',
          {
            class: 'btn small accent',
            title: '自动计算正下方物体顶面并叠放上去',
            onclick: () => {
              const wf = app.doc.getShapeWorldFootprint(shape);
              const topZ = app.doc.getTopElevationAt(wf.u0, wf.v0, wf.u1 - wf.u0, wf.v1 - wf.v0, opts.targetLayerId);
              const nextZ = computeZPxForTargetMinZ(shape, topZ);
              opts.beforeMutate('叠放到下方顶面');
              shape.zPx = nextZ;
              zRow.setNative(nextZ);
              opts.afterMutate({ needsResort: true });
              toast(`🧱 已叠放至 Z = ${Math.round(topZ)}px (${zPxToMeters(topZ).toFixed(2)}m)`);
            },
          },
          '🧱 叠放到顶面',
        ),
      ),
    );

    if (shape.shapeType === 'sphere') {
      const applyEllipsoidRatio = (ratio: number, label: string) => {
        const avgCell = (shape.sizeU + shape.sizeV) * 0.5;
        const nextH = Math.max(2, Math.min(1024, Math.round(avgCell * 18 * ratio)));
        opts.beforeMutate(label);
        shape.heightPx = nextH;
        hRow.setNative(nextH);
        opts.afterMutate({ needsResort: true });
      };
      wrap.append(
        h(
          'div',
          { class: 'preset-row' },
          h(
            'button',
            {
              type: 'button',
              class: 'btn small',
              title: '按当前 U/V 宽度匹配正球体高度 (1格 = 18px)',
              onclick: () => applyEllipsoidRatio(1.0, '匹配正球体比例'),
            },
            '⚪ 正球高度 (1:1)',
          ),
          h(
            'button',
            {
              type: 'button',
              class: 'btn small',
              title: '将高度设为扁平椭球比例 (0.5×)',
              onclick: () => applyEllipsoidRatio(0.5, '设为扁椭球'),
            },
            '🛸 扁椭球 (0.5×)',
          ),
          h(
            'button',
            {
              type: 'button',
              class: 'btn small',
              title: '将高度设为竖直长椭球比例 (1.5×)',
              onclick: () => applyEllipsoidRatio(1.5, '设为长椭球'),
            },
            '🥚 长椭球 (1.5×)',
          ),
        ),
        h('div', { class: 'hint' }, '提示：独立调整 U 宽度、V 深度与立体高度即可自由塑造任意三轴椭球体。'),
      );
    }

    wrap.append(
      toggle('↕ 上下翻转（倒置形状）', Boolean(shape.flipZ), (v) => {
        opts.beforeMutate(v ? '上下翻转图形' : '恢复图形正向');
        if (v) shape.flipZ = true;
        else delete shape.flipZ;
        sanitizeFaceTexturesForShape(shape);
        opts.afterMutate({ needsResort: true });
      }),
    );

    // Unified 3D rotation section: horizontal Z-axis yaw + vertical-plane U-Z / V-Z tilt
    wrap.append(h('div', { class: 'menu-sec' }, '3D 旋转（水平旋转 & 竖直倾角）'));
    const yawRow = rangeRow(
      '水平旋转 (°)',
      -180,
      180,
      normalizeTiltDeg(shape.yawDeg),
      (v) => {
        const nv = normalizeTiltDeg(v);
        if (nv !== 0) shape.yawDeg = nv;
        else delete shape.yawDeg;
        opts.afterMutate({ live: true });
      },
      1,
      {
        onBegin: () => opts.beforeMutate('调整水平旋转角度'),
        onCommit: () => {
          opts.afterMutate({ needsResort: true, live: false });
        },
      },
    );
    const applyYawPreset = (deg: number, label: string) => {
      opts.beforeMutate(label);
      const nv = normalizeTiltDeg(deg);
      if (nv !== 0) shape.yawDeg = nv;
      else delete shape.yawDeg;
      yawRow.set(nv);
      opts.afterMutate({ needsResort: true });
    };

    type CornerPivotId = Exclude<YawPivot, 'center'>;
    const initPivot = normalizeYawPivot(shape.yawPivot);
    let lastCornerPivot: CornerPivotId = initPivot === 'center' ? 'corner_00' : initPivot;
    const cornerOptions: { id: CornerPivotId; label: string; title: string }[] = [
      { id: 'corner_00', label: '↖ 后角 (0,0)', title: '绕局部起点边角 (0, 0) 旋转' },
      { id: 'corner_10', label: '↗ 右角 (+U)', title: '绕局部 +U 边角 (1, 0) 旋转' },
      { id: 'corner_11', label: '↘ 前角 (+U,+V)', title: '绕局部对角 (1, 1) 旋转' },
      { id: 'corner_01', label: '↙ 左角 (+V)', title: '绕局部 +V 边角 (0, 1) 旋转' },
    ];
    const cornerBtns: { id: CornerPivotId; btn: HTMLButtonElement }[] = [];
    const cornerRow = h('div', { class: 'preset-row' });
    const syncCornerRow = () => {
      const cur = normalizeYawPivot(shape.yawPivot);
      const isCorner = cur !== 'center';
      cornerRow.style.display = isCorner ? '' : 'none';
      for (const item of cornerBtns) {
        item.btn.classList.toggle('active', item.id === cur);
      }
    };
    for (const cOpt of cornerOptions) {
      const btn = h(
        'button',
        {
          type: 'button',
          class: 'btn small',
          title: cOpt.title,
          onclick: () => {
            if (normalizeYawPivot(shape.yawPivot) === cOpt.id) return;
            opts.beforeMutate(`切换水平旋转边角为 ${cOpt.label}`);
            lastCornerPivot = cOpt.id;
            shape.yawPivot = cOpt.id;
            syncCornerRow();
            opts.afterMutate({ needsResort: true });
          },
        },
        cOpt.label,
      ) as HTMLButtonElement;
      cornerBtns.push({ id: cOpt.id, btn });
      cornerRow.append(btn);
    }
    syncCornerRow();

    let tiltDragWasOnGround = false;
    const isShapeOnGround = () => Math.abs(getShapeTiltedZRange(shape).minZ) <= 1.05;
    const syncGroundAfterTilt = (wasOnGround: boolean) => {
      const activeTilt = hasActiveVerticalTilt(shape);
      zRow.setMin(activeTilt ? -512 : 0);
      if (!activeTilt) {
        if (shape.zPx < 0 || (app.settings.keepGroundedOnTilt && wasOnGround)) {
          shape.zPx = 0;
          zRow.setNative(0);
        }
        return;
      }
      if (!app.settings.keepGroundedOnTilt) return;
      const { minZ } = getShapeTiltedZRange(shape);
      if (wasOnGround || minZ < -1e-4) {
        const nextZ = computeZPxForTargetMinZ(shape, 0);
        if (nextZ !== shape.zPx) {
          shape.zPx = nextZ;
          zRow.setNative(nextZ);
        }
      }
    };
    const tiltURow = rangeRow(
      'U-Z 倾角 (°)',
      -180,
      180,
      shape.tiltUDeg ?? 0,
      (v) => {
        const nv = normalizeTiltDeg(v);
        if (nv !== 0) shape.tiltUDeg = nv;
        else delete shape.tiltUDeg;
        syncGroundAfterTilt(tiltDragWasOnGround);
        opts.afterMutate({ live: true });
      },
      1,
      {
        onBegin: () => {
          tiltDragWasOnGround = isShapeOnGround();
          opts.beforeMutate('调整 U-Z 倾斜角度');
        },
        onCommit: () => {
          syncGroundAfterTilt(tiltDragWasOnGround);
          sanitizeFaceTexturesForShape(shape);
          opts.afterMutate({ needsResort: true, live: false });
        },
      },
    );
    const tiltVRow = rangeRow(
      'V-Z 倾角 (°)',
      -180,
      180,
      shape.tiltVDeg ?? 0,
      (v) => {
        const nv = normalizeTiltDeg(v);
        if (nv !== 0) shape.tiltVDeg = nv;
        else delete shape.tiltVDeg;
        syncGroundAfterTilt(tiltDragWasOnGround);
        opts.afterMutate({ live: true });
      },
      1,
      {
        onBegin: () => {
          tiltDragWasOnGround = isShapeOnGround();
          opts.beforeMutate('调整 V-Z 倾斜角度');
        },
        onCommit: () => {
          syncGroundAfterTilt(tiltDragWasOnGround);
          sanitizeFaceTexturesForShape(shape);
          opts.afterMutate({ needsResort: true, live: false });
        },
      },
    );
    const applyTiltPreset = (tu: number, tv: number, label: string, resetYaw = false) => {
      const wasOnGround = isShapeOnGround();
      opts.beforeMutate(label);
      const ntu = normalizeTiltDeg(tu);
      const ntv = normalizeTiltDeg(tv);
      if (ntu !== 0) shape.tiltUDeg = ntu;
      else delete shape.tiltUDeg;
      if (ntv !== 0) shape.tiltVDeg = ntv;
      else delete shape.tiltVDeg;
      if (resetYaw) {
        delete shape.yawDeg;
        yawRow.set(0);
      }
      tiltURow.set(ntu);
      tiltVRow.set(ntv);
      syncGroundAfterTilt(wasOnGround);
      sanitizeFaceTexturesForShape(shape);
      opts.afterMutate({ needsResort: true });
    };
    wrap.append(
      yawRow.row,
      tiltURow.row,
      tiltVRow.row,
      h(
        'div',
        { class: 'preset-row' },
        h('button', { type: 'button', class: 'btn small', onclick: () => applyTiltPreset(0, 0, '复位全部旋转角度', true) }, '0° 复位'),
        h('button', { type: 'button', class: 'btn small', onclick: () => applyYawPreset(-45, '水平旋转 -45°') }, '水平 -45°'),
        h('button', { type: 'button', class: 'btn small', onclick: () => applyYawPreset(45, '水平旋转 +45°') }, '水平 +45°'),
        h('button', { type: 'button', class: 'btn small', onclick: () => applyYawPreset(90, '水平旋转 +90°') }, '水平 +90°'),
        h('button', { type: 'button', class: 'btn small', onclick: () => applyTiltPreset(45, 0, 'U-Z 倾斜 45°') }, 'U +45°'),
        h('button', { type: 'button', class: 'btn small', onclick: () => applyTiltPreset(90, 0, '沿 U-Z 放平 90°') }, 'U +90° 放平'),
        h('button', { type: 'button', class: 'btn small', onclick: () => applyTiltPreset(0, 90, '沿 V-Z 放平 90°') }, 'V +90° 放平'),
        h(
          'button',
          {
            type: 'button',
            class: 'btn small accent',
            title: '自动调整离地高度 Z，使倾斜后形体的最低点刚好贴齐地面 (Z = 0)',
            onclick: () => {
              const nextZ = computeZPxForTargetMinZ(shape, 0);
              opts.beforeMutate('倾斜底部贴齐地面');
              shape.zPx = nextZ;
              zRow.setNative(nextZ);
              opts.afterMutate({ needsResort: true });
              toast(`⬇ 已将倾斜底部贴齐地面 (Z = ${nextZ}px)`);
            },
          },
          '⬇ 底部贴地',
        ),
      ),
      h(
        'div',
        { class: 'range-row' },
        h('span', { class: 'rl' }, '水平旋转模式'),
        select<'center' | 'corner'>(
          [
            { id: 'center', label: '绕自身中心轴 (默认)' },
            { id: 'corner', label: '绕边角旋转' },
          ],
          initPivot === 'center' ? 'center' : 'corner',
          (mode) => {
            opts.beforeMutate(mode === 'corner' ? '切换为绕边角水平旋转' : '切换为绕中心轴水平旋转');
            if (mode === 'corner') {
              shape.yawPivot = lastCornerPivot;
            } else {
              delete shape.yawPivot;
            }
            syncCornerRow();
            opts.afterMutate({ needsResort: true });
          },
        ),
      ),
      cornerRow,
      h(
        'div',
        { class: 'range-row' },
        h('span', { class: 'rl' }, '倾斜旋转支点'),
        select<TiltPivot>(
          [
            { id: 'center', label: '几何中心 (默认)' },
            { id: 'bottom', label: '底面贴合 (基座不沉底)' },
          ],
          shape.tiltPivot ?? 'center',
          (v) => {
            const wasOnGround = isShapeOnGround();
            opts.beforeMutate('修改倾斜旋转支点');
            if (v === 'bottom') shape.tiltPivot = 'bottom';
            else delete shape.tiltPivot;
            syncGroundAfterTilt(wasOnGround);
            opts.afterMutate({ needsResort: true });
          },
        ),
      ),
      toggle('🧲 倾斜时自动贴地（防止穿入地下）', app.settings.keepGroundedOnTilt, (v) => {
        app.settings.keepGroundedOnTilt = v;
        app.saveSettings();
        if (v && hasActiveVerticalTilt(shape) && getShapeTiltedZRange(shape).minZ < -1e-4) {
          opts.beforeMutate('倾斜底部贴齐地面');
          shape.zPx = computeZPxForTargetMinZ(shape, 0);
          zRow.setNative(shape.zPx);
          opts.afterMutate({ needsResort: true });
        }
      }),
      h('div', { class: 'hint' }, '支持在 -180°~180° 内水平旋转（自身中心轴 / 边角）及竖直平面倾斜放平（±90° 躺卧），严格保持 TheoTown 物理比例。'),
    );
  }

  // Geometry sub-options
  if (shape.shapeType === 'prism') {
    wrap.append(
      rangeRow(
        '棱柱边数',
        3,
        12,
        shape.prismSides,
        (v) => {
          shape.prismSides = Math.round(v);
          syncColumnSectionsEdgeCount(shape);
          sanitizeFaceTexturesForShape(shape);
          opts.afterMutate({ live: true });
        },
        1,
        {
          onBegin: () => opts.beforeMutate('修改棱柱边数'),
          onCommit: () => {
            syncColumnSectionsEdgeCount(shape);
            sanitizeFaceTexturesForShape(shape);
            opts.afterMutate({ live: false });
            if (hasActiveColumnSections(shape)) opts.onTypeChanged?.(shape.shapeType);
          },
        },
      ).row,
    );
  }
  if (shape.shapeType === 'right_tri_prism') {
    wrap.append(
      h(
        'div',
        { class: 'range-row' },
        h('span', { class: 'rl' }, '切分方向'),
        select<TriPrismCut>(
          [
            { id: 'vertical', label: '竖直对角切半 (直角底面)' },
            { id: 'slope', label: '水平对角切半 (直角坡体)' },
          ],
          shape.triPrismCut ?? 'vertical',
          (v) => {
            opts.beforeMutate('修改三棱柱切分方向');
            shape.triPrismCut = v;
            if (v !== 'vertical') {
              delete shape.colSections;
              delete shape.colInterp;
              delete shape.activeColSectionId;
            }
            sanitizeFaceTexturesForShape(shape);
            opts.afterMutate({ needsResort: true });
            opts.onTypeChanged?.(shape.shapeType);
          },
        ),
      ),
    );
  }
  if (shape.shapeType === 'wedge') {
    wrap.append(
      h(
        'div',
        { class: 'range-row' },
        h('span', { class: 'rl' }, '楔形形态'),
        select<'ramp' | 'gable'>(
          [
            { id: 'ramp', label: '单坡斜面 (Ramp)' },
            { id: 'gable', label: '双坡人字屋顶 (Gable)' },
          ],
          shape.wedgeMode,
          (v) => {
            opts.beforeMutate('修改屋顶形态');
            shape.wedgeMode = v;
            sanitizeFaceTexturesForShape(shape);
            opts.afterMutate();
          },
        ),
      ),
    );
  }
  if (shape.shapeType === 'dome') {
    wrap.append(
      h(
        'div',
        { class: 'range-row' },
        h('span', { class: 'rl' }, '球体形态'),
        select<'dome' | 'sphere'>(
          [
            { id: 'dome', label: '半球穹顶 (Dome)' },
            { id: 'sphere', label: '完整球体 (Sphere)' },
          ],
          shape.domeMode,
          (v) => {
            opts.beforeMutate('修改穹顶形态');
            shape.domeMode = v;
            opts.afterMutate();
          },
        ),
      ),
    );
  }
  if (shape.shapeType === 'pyramid' || shape.shapeType === 'cone') {
    wrap.append(
      rangeRow(
        '顶面截断 (%)',
        0,
        95,
        Math.round((shape.topTrunc ?? 0) * 100),
        (v) => {
          const frac = Math.round(v) / 100;
          if (frac > 1e-4) shape.topTrunc = frac;
          else delete shape.topTrunc;
          sanitizeFaceTexturesForShape(shape);
          opts.afterMutate({ live: true });
        },
        1,
        {
          onBegin: () => opts.beforeMutate('调整顶面截断比例'),
          onCommit: () => {
            sanitizeFaceTexturesForShape(shape);
            opts.afterMutate({ needsResort: true, live: false });
          },
        },
      ).row,
      h('div', { class: 'hint' }, '0% = 尖顶；调高即可平滑变为平顶四棱台 / 圆台（城墙收分、灯塔、烟囱、金字塔基座）。'),
    );
  }
  if (shape.shapeType === 'stairs') {
    wrap.append(
      h('div', { class: 'menu-sec' }, '阶梯参数'),
      rangeRow(
        '台阶阶数',
        2,
        32,
        shape.stairSteps ?? 6,
        (v) => {
          shape.stairSteps = Math.max(2, Math.min(32, Math.round(v)));
          opts.afterMutate({ live: true });
        },
        1,
        {
          onBegin: () => opts.beforeMutate('调整台阶阶数'),
          onCommit: () => opts.afterMutate({ needsResort: true, live: false }),
        },
      ).row,
      h(
        'div',
        { class: 'range-row' },
        h('span', { class: 'rl' }, '结构样式'),
        select<StairStyle>(
          [
            { id: 'solid', label: '实心基座台阶' },
            { id: 'open', label: '镂空悬空踏板' },
          ],
          shape.stairStyle ?? 'solid',
          (v) => {
            opts.beforeMutate('切换阶梯结构样式');
            shape.stairStyle = v;
            opts.afterMutate({ needsResort: true });
          },
        ),
      ),
      h(
        'div',
        { class: 'range-row' },
        h('span', { class: 'rl' }, '走向布局'),
        select<StairLayout>(
          [
            { id: 'straight', label: '直线阶梯' },
            { id: 'l_turn', label: 'L 型转角阶梯' },
          ],
          shape.stairLayout ?? 'straight',
          (v) => {
            opts.beforeMutate('切换阶梯走向布局');
            shape.stairLayout = v;
            opts.afterMutate({ needsResort: true });
          },
        ),
      ),
    );
  }
  if (shape.shapeType === 'hip_roof') {
    const ridgeRow = rangeRow(
      '屋脊长度 (%)',
      0,
      100,
      Math.round((shape.roofRidgeRatio ?? 0.5) * 100),
      (v) => {
        shape.roofRidgeRatio = Math.max(0, Math.min(1, v / 100));
        opts.afterMutate({ live: true });
      },
      1,
      {
        onBegin: () => opts.beforeMutate('调整屋脊长度比例'),
        onCommit: () => opts.afterMutate({ needsResort: true, live: false }),
      },
    );
    const truncRow = rangeRow(
      '顶面平切 (%)',
      0,
      92,
      Math.round((shape.roofTopTrunc ?? 0) * 100),
      (v) => {
        shape.roofTopTrunc = Math.max(0, Math.min(0.92, v / 100));
        opts.afterMutate({ live: true });
      },
      1,
      {
        onBegin: () => opts.beforeMutate('调整屋顶平切比例'),
        onCommit: () => opts.afterMutate({ needsResort: true, live: false }),
      },
    );
    const curveRow = rangeRow(
      '坡面曲率 (%)',
      -50,
      50,
      Math.round((shape.roofCurve ?? 0) * 100),
      (v) => {
        shape.roofCurve = Math.max(-0.5, Math.min(0.5, v / 100));
        opts.afterMutate({ live: true });
      },
      1,
      {
        onBegin: () => opts.beforeMutate('调整屋顶坡面曲率'),
        onCommit: () => opts.afterMutate({ needsResort: true, live: false }),
      },
    );
    const applyRoofPreset = (ridge: number, trunc: number, curve: number, label: string) => {
      opts.beforeMutate(label);
      shape.roofRidgeRatio = ridge;
      shape.roofTopTrunc = trunc;
      shape.roofCurve = curve;
      ridgeRow.set(Math.round(ridge * 100));
      truncRow.set(Math.round(trunc * 100));
      curveRow.set(Math.round(curve * 100));
      opts.afterMutate({ needsResort: true });
    };
    wrap.append(
      h('div', { class: 'menu-sec' }, '四坡屋顶与曲面参数'),
      ridgeRow.row,
      truncRow.row,
      curveRow.row,
      h(
        'div',
        { class: 'preset-row' },
        h('button', { type: 'button', class: 'btn small', onclick: () => applyRoofPreset(0.5, 0, 0, '套用标准四坡顶') }, '标准四坡'),
        h('button', { type: 'button', class: 'btn small', onclick: () => applyRoofPreset(0.55, 0, -0.32, '套用中式翘檐庑殿顶') }, '中式翘檐'),
        h('button', { type: 'button', class: 'btn small', onclick: () => applyRoofPreset(0.35, 0.52, 0, '套用法式孟莎平顶') }, '法式孟莎顶'),
        h('button', { type: 'button', class: 'btn small', onclick: () => applyRoofPreset(0.45, 0.25, 0.28, '套用凸弧穹脊顶') }, '凸弧钟顶'),
      ),
      h('div', { class: 'hint' }, '负曲率形成中式/日式微凹翘檐，正曲率形成凸弧钟顶；调高顶面平切即成欧式孟莎顶。'),
    );
  }
  if (shape.shapeType === 'torus') {
    const arcRow = rangeRow(
      '圆心张角 (°)',
      15,
      360,
      Math.round(shape.torusArcDeg ?? 360),
      (v) => {
        shape.torusArcDeg = Math.max(15, Math.min(360, Math.round(v)));
        opts.afterMutate({ live: true });
      },
      1,
      {
        onBegin: () => opts.beforeMutate('调整圆环张角'),
        onCommit: () => opts.afterMutate({ needsResort: true, live: false }),
      },
    );
    wrap.append(
      h('div', { class: 'menu-sec' }, '圆环 / 弧形弯管参数'),
      arcRow.row,
      h(
        'div',
        { class: 'preset-row' },
        ...[90, 180, 270, 360].map((deg) =>
          h(
            'button',
            {
              type: 'button',
              class: 'btn small',
              onclick: () => {
                opts.beforeMutate(`圆环张角设为 ${deg}°`);
                shape.torusArcDeg = deg;
                arcRow.set(deg);
                opts.afterMutate({ needsResort: true });
              },
            },
            `${deg}°`,
          ),
        ),
      ),
      rangeRow(
        '管壁粗细 (%)',
        8,
        48,
        Math.round((shape.torusTubeRatio ?? 0.28) * 100),
        (v) => {
          shape.torusTubeRatio = Math.max(0.08, Math.min(0.48, v / 100));
          opts.afterMutate({ live: true });
        },
        1,
        {
          onBegin: () => opts.beforeMutate('调整圆环管壁粗细'),
          onCommit: () => opts.afterMutate({ needsResort: true, live: false }),
        },
      ).row,
      h(
        'div',
        { class: 'range-row' },
        h('span', { class: 'rl' }, '管截面形态'),
        select<TorusProfile>(
          [
            { id: 'circle', label: '光滑圆管 (Circle)' },
            { id: 'square', label: '矩形廊道 (Square)' },
            { id: 'octagon', label: '八角截面 (Octagon)' },
          ],
          shape.torusProfile ?? 'circle',
          (v) => {
            opts.beforeMutate('切换圆环截面形态');
            shape.torusProfile = v;
            opts.afterMutate({ needsResort: true });
          },
        ),
      ),
      rangeRow(
        '环形分段数',
        12,
        64,
        shape.torusSegs ?? 32,
        (v) => {
          shape.torusSegs = Math.max(12, Math.min(64, Math.round(v)));
          opts.afterMutate({ live: true });
        },
        1,
        {
          onBegin: () => opts.beforeMutate('调整圆环分段数'),
          onCommit: () => opts.afterMutate({ needsResort: true, live: false }),
        },
      ).row,
    );
  }
  if (shape.shapeType === 'sector') {
    const spanRow = rangeRow(
      '扇形张角 (°)',
      15,
      360,
      Math.round(shape.sectorSpanDeg ?? 90),
      (v) => {
        shape.sectorSpanDeg = Math.max(15, Math.min(360, Math.round(v)));
        opts.afterMutate({ live: true });
      },
      1,
      {
        onBegin: () => opts.beforeMutate('调整扇形张角'),
        onCommit: () => opts.afterMutate({ needsResort: true, live: false }),
      },
    );
    const thickRowWrap = rangeRow(
      '弧墙厚度 (%)',
      6,
      90,
      Math.round((shape.sectorThickness ?? 0.28) * 100),
      (v) => {
        shape.sectorThickness = Math.max(0.06, Math.min(0.90, v / 100));
        opts.afterMutate({ live: true });
      },
      1,
      {
        onBegin: () => opts.beforeMutate('调整弧形墙厚度'),
        onCommit: () => opts.afterMutate({ needsResort: true, live: false }),
      },
    );
    thickRowWrap.row.style.display = shape.sectorHollow ? '' : 'none';
    wrap.append(
      h('div', { class: 'menu-sec' }, '弧形墙 / 扇形柱参数'),
      rangeRow(
        '起始角度 (°)',
        -180,
        180,
        Math.round(shape.sectorStartDeg ?? 0),
        (v) => {
          shape.sectorStartDeg = normalizeTiltDeg(v);
          opts.afterMutate({ live: true });
        },
        1,
        {
          onBegin: () => opts.beforeMutate('调整扇形起始角度'),
          onCommit: () => opts.afterMutate({ needsResort: true, live: false }),
        },
      ).row,
      spanRow.row,
      h(
        'div',
        { class: 'preset-row' },
        ...[45, 90, 180, 270].map((deg) =>
          h(
            'button',
            {
              type: 'button',
              class: 'btn small',
              onclick: () => {
                opts.beforeMutate(`扇形张角设为 ${deg}°`);
                shape.sectorSpanDeg = deg;
                spanRow.set(deg);
                opts.afterMutate({ needsResort: true });
              },
            },
            `${deg}°`,
          ),
        ),
      ),
      toggle('🧱 空心弧形墙（可调墙厚）', Boolean(shape.sectorHollow), (v) => {
        opts.beforeMutate(v ? '切换为空心弧形墙' : '切换为实心扇形柱');
        shape.sectorHollow = v;
        thickRowWrap.row.style.display = v ? '' : 'none';
        opts.afterMutate({ needsResort: true });
      }),
      thickRowWrap.row,
    );
  }
  if (
    shape.shapeType === 'right_tri_prism' ||
    shape.shapeType === 'stairs' ||
    shape.shapeType === 'hip_roof' ||
    shape.shapeType === 'torus' ||
    shape.shapeType === 'sector' ||
    shape.shapeType === 'revolve' ||
    shape.shapeType === 'arch' ||
    shape.shapeType === 'ring' ||
    shape.shapeType === 'wedge' ||
    shape.shapeType === 'prism' ||
    shape.shapeType === 'loft'
  ) {
    wrap.append(
      h(
        'div',
        { class: 'range-row' },
        h('span', { class: 'rl' }, '局部朝向'),
        select<'0' | '1' | '2' | '3'>(
          [
            { id: '0', label: '0° (+U 朝前)' },
            { id: '1', label: '90° (+V 朝前)' },
            { id: '2', label: '180° (-U 朝前)' },
            { id: '3', label: '270° (-V 朝前)' },
          ],
          String(shape.ori) as '0' | '1' | '2' | '3',
          (v) => {
            opts.beforeMutate('旋转图形朝向');
            shape.ori = Number(v) as ViewRotation;
            opts.afterMutate();
          },
        ),
      ),
    );
  }
  if (shape.shapeType === 'arch') {
    wrap.append(
      buildArchInspectorSection(shape, app, {
        targetLayerId: opts.targetLayerId,
        beforeMutate: opts.beforeMutate,
        afterMutate: opts.afterMutate,
      }),
    );
  }
  if (shape.shapeType === 'revolve') {
    wrap.append(
      buildRevolveInspectorSection(shape, app, {
        targetLayerId: opts.targetLayerId,
        beforeMutate: opts.beforeMutate,
        afterMutate: opts.afterMutate,
      }),
    );
  }
  if (shape.shapeType === 'loft' || shape.shapeType === 'ring') {
    wrap.append(
      buildLoftInspectorSection(shape, app, {
        targetLayerId: opts.targetLayerId,
        beforeMutate: opts.beforeMutate,
        afterMutate: opts.afterMutate,
      }),
    );
  }
  if (
    shape.shapeType === 'box' ||
    shape.shapeType === 'cylinder' ||
    shape.shapeType === 'prism' ||
    shape.shapeType === 'right_tri_prism'
  ) {
    wrap.append(
      buildColumnInspectorSection(shape, app, {
        targetLayerId: opts.targetLayerId,
        beforeMutate: opts.beforeMutate,
        afterMutate: opts.afterMutate,
      }),
    );
  }

  if (opts.includeMaterial) {
    wrap.append(
      buildGeneralMaterialSection(shape, app, {
        beforeMutate: opts.beforeMutate,
        afterMutate: opts.afterMutate,
        onRebuild: (k) => opts.onTypeChanged?.(k),
      }),
    );
  }

  return wrap;
}

export class InspectorPanel {
  el: HTMLElement;
  private body: HTMLElement;
  private titleEl: HTMLElement;
  private suppressRefresh = false;

  constructor(private app: App, private onOpenParamCreate: () => void) {
    this.titleEl = h('b', {}, '形状修改');
    this.body = h('div', { class: 'inspector-body' });
    const head = h(
      'div',
      { class: 'panel-head' },
      this.titleEl,
      h(
        'button',
        { class: 'btn small primary', onclick: () => this.onOpenParamCreate() },
        '+ 填参数生成',
      ),
    );
    this.el = h('div', { class: 'inspector-section' }, head, this.body);
    this.refresh();
  }

  refresh(force = false) {
    if (!force && this.suppressRefresh) return;
    this.body.innerHTML = '';
    const d = this.app.doc;
    const active = d.layer;

    if (this.app.tool === 'create' || !active || active.kind !== 'shape' || !active.shape) {
      this.titleEl.textContent = tr('新建立体预设参数');
      this.body.append(
        h('div', { class: 'hint', style: 'margin-bottom:6px' },
          this.app.tool === 'create'
            ? '在画布拖拽底面即可按以下预设生成图形；也可点击右上角直接填参数生成。'
            : active?.kind === 'raster'
              ? `当前选中参考图层「${active.name}」（以下为新图形默认参数）`
              : '未选中立体图层（以下为新图形默认参数）'),
        buildShapeForm(this.app.createPreset, this.app, {
          allowChangeType: true,
          beforeMutate: () => {},
          afterMutate: (options) => {
            if (!options?.live) {
              this.suppressRefresh = true;
              try {
                this.app.emit('preset');
              } finally {
                this.suppressRefresh = false;
              }
            }
          },
          onTypeChanged: () => this.refresh(true),
        }),
      );
      return;
    }

    const shape = active.shape;
    const activeId = active.id;
    this.titleEl.textContent = tr(`选中: ${active.name}`);

    this.body.append(
      buildShapeForm(shape, this.app, {
        allowChangeType: true,
        targetLayerId: activeId,
        beforeMutate: (label) => {
          this.suppressRefresh = true;
          try {
            this.app.pushHistory(label);
          } finally {
            this.suppressRefresh = false;
          }
        },
        afterMutate: (options) => {
          const liveDoc = this.app.doc;
          if (options?.needsResort && this.app.settings.autoSortOnEdit) {
            liveDoc.sortLayersByIsoDepth();
          }
          const liveLayer = liveDoc.layers.find((l) => l.id === activeId);
          if (liveLayer) liveDoc.rerenderShapeLayer(liveLayer);
          if (options?.live) {
            this.app.emit('doc_live');
          } else {
            this.suppressRefresh = true;
            try {
              this.app.emit('doc');
              this.app.emit('layers');
            } finally {
              this.suppressRefresh = false;
            }
          }
        },
        onTypeChanged: () => this.refresh(true),
      }),
    );
  }
}

export function openParamCreateDialog(app: App) {
  const draft = cloneShape(app.createPreset);
  let customName = '';
  const nameIn = h('input', {
    type: 'text',
    class: 'text-input',
    placeholder: '图层名称（留空则自动命名）',
    oninput: () => { customName = nameIn.value; },
  }) as HTMLInputElement;

  const formHost = h('div', {});
  const rebuildForm = () => {
    formHost.innerHTML = '';
    formHost.append(
      buildShapeForm(draft, app, {
        allowChangeType: true,
        includeMaterial: true,
        beforeMutate: () => {},
        afterMutate: () => {},
        onTypeChanged: () => rebuildForm(),
      }),
    );
  };
  rebuildForm();

  const body = h(
    'div',
    { style: 'display:flex;flex-direction:column;gap:8px' },
    h('div', { class: 'range-row' }, h('span', { class: 'rl' }, '图层名'), nameIn),
    formHost,
  );

  let close = () => {};
  close = openSheet('🧱 填入参数生成立体图形', body, {
    wide: true,
    actions: [
      h('button', { class: 'btn', onclick: () => close() }, '取消'),
      h(
        'button',
        {
          class: 'btn primary',
          onclick: () => {
            app.createPreset = cloneShape(draft);
            const created = app.addShapeLayer(draft, customName);
            app.setTool('select');
            close();
            toast(`✨ 已按参数生成「${created.name}」`);
          },
        },
        '✓ 立即生成到画布',
      ),
    ],
  });
}
