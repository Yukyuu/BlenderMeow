// PNG export, 4-direction sprite strip export, and .bmeow native parametric project serialization
import { normalizeArchNodes } from './arch';
import { normalizeRevolveNodes } from './revolve';
import {
  ensureActiveColumnSection,
  isColumnSectionShape,
  normalizeColumnSections,
} from './columnSections';
import { parseColorCode, toHex8 } from './color';
import { tr } from './i18n';
import {
  DEFAULT_GROUND_SHADOW_COLOR,
  cloneGroundShadowConfig,
} from './groundShadow';
import {
  BuilderDocument,
  BuilderLayer,
  normalizeRotationMode,
  type BlendMode,
  type PlotFrameConfig,
  type ViewRotationMode,
} from './document';
import { getDocumentContentBounds } from './psd';
import { clampShadeContrast, cloneShape, normalizeShadeSteps, normalizeTiltDeg, normalizeYawPivot, type ParametricShape } from './isoRenderer';
import type { ViewRotation } from './isoMath';
import { ensureActiveLoftSection, normalizeLoftSections } from './loft';
import {
  BUILTIN_PRESET_GROUP_ID,
  DEFAULT_USER_GROUP_ID,
  collectReferencedTextureAssetIds,
  getPersistableTextureGroups,
  getTextureAsset,
  registerSerializedTextureAssets,
  registerSerializedTextureGroups,
  resolveAssetGroupId,
  sanitizeFaceTexturesForShape,
  serializeTextureAsset,
  type SerializedTextureAsset,
  type TextureGroup,
} from './textures';

export interface PngExportOptions {
  scale?: number;
  trim?: boolean;
  includeRasters?: boolean;
  includeGroundShadow?: boolean;
  includeInterBlockShadow?: boolean;
}

export function renderDocumentToPngCanvas(doc: BuilderDocument, opts: PngExportOptions = {}): HTMLCanvasElement {
  const scale = Math.max(1, Math.round(opts.scale ?? 1));
  const includeRasters = opts.includeRasters ?? true;
  const withShadow = (opts.includeGroundShadow ?? doc.groundShadow.enabled) && doc.groundShadow.color.a > 0;
  const withInterBlock =
    (opts.includeInterBlockShadow ?? Boolean(doc.groundShadow.interBlockEnabled)) && doc.groundShadow.color.a > 0;
  const prevShadowEnabled = doc.groundShadow.enabled;
  const prevInterBlockEnabled = doc.groundShadow.interBlockEnabled;
  doc.groundShadow.enabled = withShadow;
  doc.groundShadow.interBlockEnabled = withInterBlock;
  try {
    const rendered = doc.render(includeRasters);
    const bounds = opts.trim
      ? getDocumentContentBounds(doc, includeRasters, false, withShadow) ?? { x: 0, y: 0, w: doc.width, h: doc.height }
      : { x: 0, y: 0, w: doc.width, h: doc.height };

    const out = document.createElement('canvas');
    out.width = bounds.w * scale;
    out.height = bounds.h * scale;
    const ctx = out.getContext('2d')!;
    ctx.imageSmoothingEnabled = false;
    if (rendered) {
      ctx.drawImage(rendered, bounds.x, bounds.y, bounds.w, bounds.h, 0, 0, out.width, out.height);
    }
    return out;
  } finally {
    doc.groundShadow.enabled = prevShadowEnabled;
    doc.groundShadow.interBlockEnabled = prevInterBlockEnabled;
  }
}

export function canvasToPngBlob(c: HTMLCanvasElement): Promise<Blob> {
  return new Promise((res, rej) => {
    c.toBlob((b) => (b ? res(b) : rej(new Error('PNG 编码失败'))), 'image/png');
  });
}

/**
 * Exports all 4 isometric 90° viewpoints (0°, 90°, 180°, 270°) into a single horizontal sprite strip PNG.
 */
export function renderFourViewStripCanvas(doc: BuilderDocument, opts: PngExportOptions = {}): HTMLCanvasElement {
  const origRot = doc.viewRotation;
  const origOffsetX = doc.viewOffsetX;
  const origOffsetY = doc.viewOffsetY;
  const origOrder = [...doc.layers];
  const origActiveLayer = doc.layer;
  const prevShadowEnabled = doc.groundShadow.enabled;
  const prevInterBlockEnabled = doc.groundShadow.interBlockEnabled;
  const scale = Math.max(1, Math.round(opts.scale ?? 1));
  const includeRasters = opts.includeRasters ?? false;
  const withShadow = (opts.includeGroundShadow ?? doc.groundShadow.enabled) && doc.groundShadow.color.a > 0;
  const withInterBlock =
    (opts.includeInterBlockShadow ?? Boolean(doc.groundShadow.interBlockEnabled)) && doc.groundShadow.color.a > 0;
  const panels: HTMLCanvasElement[] = [];

  try {
    doc.groundShadow.enabled = withShadow;
    doc.groundShadow.interBlockEnabled = withInterBlock;
    for (let r = 0; r < 4; r++) {
      doc.setViewRotation(((origRot + r) % 4) as ViewRotation);
      panels.push(
        renderDocumentToPngCanvas(doc, {
          scale,
          trim: opts.trim,
          includeRasters,
          includeGroundShadow: withShadow,
          includeInterBlockShadow: withInterBlock,
        }),
      );
    }
  } finally {
    doc.viewRotation = origRot;
    doc.viewOffsetX = origOffsetX;
    doc.viewOffsetY = origOffsetY;
    doc.layers = origOrder;
    doc.active = origActiveLayer
      ? Math.max(0, origOrder.indexOf(origActiveLayer))
      : Math.max(0, Math.min(doc.active, origOrder.length - 1));
    doc.groundShadow.enabled = prevShadowEnabled;
    doc.groundShadow.interBlockEnabled = prevInterBlockEnabled;
    doc.rerenderAllShapes();
  }

  const maxH = Math.max(...panels.map((p) => p.height));
  const totalW = panels.reduce((acc, p) => acc + p.width, 0);
  const strip = document.createElement('canvas');
  strip.width = Math.max(1, totalW);
  strip.height = Math.max(1, maxH);
  const ctx = strip.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;
  let x = 0;
  for (const p of panels) {
    ctx.drawImage(p, x, maxH - p.height);
    x += p.width;
  }
  return strip;
}

// -------- Native .bmeow Parametric Project JSON Format --------

export interface SerializedBmeowLayer {
  name: string;
  kind: 'shape' | 'raster';
  rasterRole: 'underlay' | 'overlay';
  shape?: ParametricShape;
  pngDataUrl?: string;
  opacity: number;
  visible: boolean;
  locked: boolean;
  blend: BlendMode;
}

export interface SerializedBmeowProject {
  format: 'bmeow-v1';
  name: string;
  width: number;
  height: number;
  plotU: number;
  plotV: number;
  bottomMarginPx: number;
  viewRotation: ViewRotation;
  rotationMode?: ViewRotationMode;
  viewOffsetX?: number;
  viewOffsetY?: number;
  autoSortOnRotate: boolean;
  plotFrame?: PlotFrameConfig;
  groundShadow?: { enabled: boolean; interBlockEnabled?: boolean; colorHex8: string };
  shadeSteps?: number;
  depthOverrides?: Array<{ frontIdx: number; backIdx: number; viewRotation?: ViewRotation }>;
  active: number;
  layers: SerializedBmeowLayer[];
  textureAssets?: SerializedTextureAsset[];
  textureGroups?: TextureGroup[];
}

export function serializeBmeowProject(doc: BuilderDocument, name: string): string {
  const refAssetIds = collectReferencedTextureAssetIds(doc.layers.map((l) => l.shape));
  const serializedAssets: SerializedTextureAsset[] = [];
  const refGroupIds = new Set<string>();
  for (const id of refAssetIds) {
    const asset = getTextureAsset(id);
    if (asset && !asset.builtIn) {
      serializedAssets.push(serializeTextureAsset(asset));
      const gid = resolveAssetGroupId(asset);
      if (gid !== BUILTIN_PRESET_GROUP_ID && gid !== DEFAULT_USER_GROUP_ID) {
        refGroupIds.add(gid);
      }
    }
  }
  const serializedGroups = refGroupIds.size > 0
    ? getPersistableTextureGroups().filter((g) => refGroupIds.has(g.id))
    : [];
  doc.pruneDepthOverrides();
  const idToIdx = new Map<number, number>();
  doc.layers.forEach((l, idx) => idToIdx.set(l.id, idx));
  const serializedOverrides = doc.depthOverrides
    .map((r) => {
      const frontIdx = idToIdx.get(r.frontLayerId);
      const backIdx = idToIdx.get(r.backLayerId);
      if (frontIdx === undefined || backIdx === undefined || frontIdx === backIdx) return null;
      return r.viewRotation === undefined
        ? { frontIdx, backIdx }
        : { frontIdx, backIdx, viewRotation: r.viewRotation };
    })
    .filter((x): x is { frontIdx: number; backIdx: number; viewRotation?: ViewRotation } => x !== null);
  const payload: SerializedBmeowProject = {
    format: 'bmeow-v1',
    name,
    width: doc.width,
    height: doc.height,
    plotU: doc.plotU,
    plotV: doc.plotV,
    bottomMarginPx: doc.bottomMarginPx,
    viewRotation: doc.viewRotation,
    rotationMode: doc.rotationMode,
    ...(doc.viewOffsetX !== 0 ? { viewOffsetX: doc.viewOffsetX } : {}),
    ...(doc.viewOffsetY !== 0 ? { viewOffsetY: doc.viewOffsetY } : {}),
    autoSortOnRotate: doc.autoSortOnRotate,
    plotFrame: { ...doc.plotFrame },
    groundShadow: {
      enabled: doc.groundShadow.enabled,
      ...(doc.groundShadow.interBlockEnabled ? { interBlockEnabled: true } : {}),
      colorHex8: toHex8(doc.groundShadow.color),
    },
    shadeSteps: doc.shadeSteps,
    ...(serializedOverrides.length > 0 ? { depthOverrides: serializedOverrides } : {}),
    active: doc.active,
    layers: doc.layers.map((l) => ({
      name: l.name,
      kind: l.kind,
      rasterRole: l.rasterRole,
      shape: l.shape ? cloneShape(l.shape) : undefined,
      pngDataUrl: l.kind === 'raster' && l.canvas ? l.canvas.toDataURL('image/png') : undefined,
      opacity: l.opacity,
      visible: l.visible,
      locked: l.locked,
      blend: l.blend,
    })),
    ...(serializedAssets.length > 0 ? { textureAssets: serializedAssets } : {}),
    ...(serializedGroups.length > 0 ? { textureGroups: serializedGroups } : {}),
  };
  return JSON.stringify(payload, null, 2);
}

function loadImgFromUrl(url: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error('无法读取图层图像'));
    img.src = url;
  });
}

export async function deserializeBmeowProject(jsonText: string): Promise<{ doc: BuilderDocument; name: string }> {
  const parsed = JSON.parse(jsonText) as SerializedBmeowProject;
  if (parsed.format !== 'bmeow-v1') {
    throw new Error('不支持的 .bmeow 工程版本');
  }
  if (Array.isArray(parsed.textureGroups) && parsed.textureGroups.length > 0) {
    registerSerializedTextureGroups(parsed.textureGroups);
  }
  const assetRemap = Array.isArray(parsed.textureAssets) && parsed.textureAssets.length > 0
    ? await registerSerializedTextureAssets(parsed.textureAssets)
    : new Map<string, string>();
  const doc = new BuilderDocument(
    parsed.width,
    parsed.height,
    parsed.plotU,
    parsed.plotV,
    parsed.bottomMarginPx ?? 16,
  );
  doc.viewRotation = parsed.viewRotation ?? 0;
  doc.rotationMode = normalizeRotationMode(parsed.rotationMode);
  const hasSavedOffset = typeof parsed.viewOffsetX === 'number' || typeof parsed.viewOffsetY === 'number';
  doc.viewOffsetX = typeof parsed.viewOffsetX === 'number' && Number.isFinite(parsed.viewOffsetX)
    ? Math.round(parsed.viewOffsetX)
    : 0;
  doc.viewOffsetY = typeof parsed.viewOffsetY === 'number' && Number.isFinite(parsed.viewOffsetY)
    ? Math.round(parsed.viewOffsetY)
    : 0;
  doc.autoSortOnRotate = parsed.autoSortOnRotate ?? true;
  if (parsed.plotFrame && typeof parsed.plotFrame === 'object') {
    doc.plotFrame = {
      visible: parsed.plotFrame.visible ?? true,
      u: Number.isFinite(parsed.plotFrame.u) ? parsed.plotFrame.u : 0,
      v: Number.isFinite(parsed.plotFrame.v) ? parsed.plotFrame.v : 0,
      sizeU: Math.max(0.25, Number.isFinite(parsed.plotFrame.sizeU) ? parsed.plotFrame.sizeU : doc.plotU),
      sizeV: Math.max(0.25, Number.isFinite(parsed.plotFrame.sizeV) ? parsed.plotFrame.sizeV : doc.plotV),
    };
  }
  if (parsed.groundShadow && typeof parsed.groundShadow === 'object') {
    const parsedCol = typeof parsed.groundShadow.colorHex8 === 'string'
      ? parseColorCode(parsed.groundShadow.colorHex8)
      : null;
    const resolvedCol = parsedCol
      ? parsedCol.hasAlpha
        ? parsedCol.rgba
        : { ...parsedCol.rgba, a: DEFAULT_GROUND_SHADOW_COLOR.a }
      : DEFAULT_GROUND_SHADOW_COLOR;
    doc.groundShadow = cloneGroundShadowConfig({
      enabled: Boolean(parsed.groundShadow.enabled),
      interBlockEnabled: Boolean(parsed.groundShadow.interBlockEnabled),
      color: resolvedCol,
    });
  } else {
    doc.groundShadow = cloneGroundShadowConfig({ enabled: false });
  }
  doc.shadeSteps = normalizeShadeSteps(parsed.shadeSteps ?? 0);

  for (const sl of parsed.layers) {
    if (sl.shape) {
      if (!sl.shape.triPrismCut) sl.shape.triPrismCut = 'vertical';
      if (sl.shape.flipZ && sl.shape.shapeType !== 'theotown_base') {
        sl.shape.flipZ = true;
      } else {
        delete sl.shape.flipZ;
      }
      if (sl.shape.shapeType !== 'theotown_base') {
        const tu = normalizeTiltDeg(sl.shape.tiltUDeg);
        const tv = normalizeTiltDeg(sl.shape.tiltVDeg);
        const yaw = normalizeTiltDeg(sl.shape.yawDeg);
        const yp = normalizeYawPivot(sl.shape.yawPivot);
        if (tu !== 0) sl.shape.tiltUDeg = tu;
        else delete sl.shape.tiltUDeg;
        if (tv !== 0) sl.shape.tiltVDeg = tv;
        else delete sl.shape.tiltVDeg;
        if (sl.shape.tiltPivot === 'bottom') sl.shape.tiltPivot = 'bottom';
        else delete sl.shape.tiltPivot;
        if (yaw !== 0) sl.shape.yawDeg = yaw;
        else delete sl.shape.yawDeg;
        if (yp !== 'center') sl.shape.yawPivot = yp;
        else delete sl.shape.yawPivot;
      } else {
        delete sl.shape.tiltUDeg;
        delete sl.shape.tiltVDeg;
        delete sl.shape.tiltPivot;
        delete sl.shape.yawDeg;
        delete sl.shape.yawPivot;
      }
      sl.shape.shadeContrast = clampShadeContrast(sl.shape.shadeContrast);
      if (sl.shape.shapeType === 'loft' || sl.shape.shapeType === 'ring') {
        const isRing = sl.shape.shapeType === 'ring';
        sl.shape.loftSections = normalizeLoftSections(sl.shape.loftSections, isRing);
        if (!sl.shape.loftInterp) sl.shape.loftInterp = 'smooth';
        sl.shape.loftHollow = sl.shape.loftHollow !== undefined ? Boolean(sl.shape.loftHollow) : isRing;
        if (sl.shape.loftFloorT && Number.isFinite(sl.shape.loftFloorT) && sl.shape.loftFloorT > 0) {
          sl.shape.loftFloorT = Math.max(0, Math.min(0.90, sl.shape.loftFloorT));
        } else {
          delete sl.shape.loftFloorT;
        }
        ensureActiveLoftSection(sl.shape);
      } else {
        delete sl.shape.loftSections;
        delete sl.shape.loftInterp;
        delete sl.shape.loftHollow;
        delete sl.shape.loftFloorT;
        delete sl.shape.activeLoftSectionId;
      }
      if (sl.shape.shapeType === 'arch') {
        sl.shape.archNodes = normalizeArchNodes(sl.shape.archNodes, false);
        sl.shape.archHollow = Boolean(sl.shape.archHollow);
        sl.shape.archHollowStyle = sl.shape.archHollowStyle === 'portal' ? 'portal' : 'shell';
        const im = sl.shape.archInnerMode;
        sl.shape.archInnerMode =
          im === 'proportional' || im === 'equal_vertical' || im === 'custom' ? im : 'parallel';
        sl.shape.archThickness = Number.isFinite(sl.shape.archThickness)
          ? Math.max(0.06, Math.min(0.78, sl.shape.archThickness!))
          : 0.28;
        if (sl.shape.archInnerNodes && Array.isArray(sl.shape.archInnerNodes) && sl.shape.archInnerNodes.length >= 2) {
          sl.shape.archInnerNodes = normalizeArchNodes(sl.shape.archInnerNodes, true);
        } else {
          delete sl.shape.archInnerNodes;
        }
      } else {
        delete sl.shape.archNodes;
        delete sl.shape.archInnerNodes;
        delete sl.shape.archHollow;
        delete sl.shape.archHollowStyle;
        delete sl.shape.archInnerMode;
        delete sl.shape.archThickness;
      }
      if (sl.shape.shapeType === 'pyramid' || sl.shape.shapeType === 'cone') {
        const tt = Number.isFinite(sl.shape.topTrunc) ? Math.max(0, Math.min(0.95, sl.shape.topTrunc!)) : 0;
        if (tt > 1e-4) sl.shape.topTrunc = Math.round(tt * 1000) / 1000;
        else delete sl.shape.topTrunc;
      } else {
        delete sl.shape.topTrunc;
      }
      if (sl.shape.shapeType === 'stairs') {
        sl.shape.stairSteps = Math.max(2, Math.min(32, Math.round(sl.shape.stairSteps ?? 6)));
        sl.shape.stairStyle = sl.shape.stairStyle === 'open' ? 'open' : 'solid';
        sl.shape.stairLayout = sl.shape.stairLayout === 'l_turn' ? 'l_turn' : 'straight';
      } else {
        delete sl.shape.stairSteps;
        delete sl.shape.stairStyle;
        delete sl.shape.stairLayout;
      }
      if (sl.shape.shapeType === 'hip_roof') {
        sl.shape.roofRidgeRatio = Math.max(0, Math.min(1, Number.isFinite(sl.shape.roofRidgeRatio) ? sl.shape.roofRidgeRatio! : 0.5));
        sl.shape.roofTopTrunc = Math.max(0, Math.min(0.92, Number.isFinite(sl.shape.roofTopTrunc) ? sl.shape.roofTopTrunc! : 0));
        sl.shape.roofCurve = Math.max(-0.5, Math.min(0.5, Number.isFinite(sl.shape.roofCurve) ? sl.shape.roofCurve! : 0));
      } else {
        delete sl.shape.roofRidgeRatio;
        delete sl.shape.roofTopTrunc;
        delete sl.shape.roofCurve;
      }
      if (sl.shape.shapeType === 'torus') {
        sl.shape.torusArcDeg = Math.max(15, Math.min(360, Number.isFinite(sl.shape.torusArcDeg) ? sl.shape.torusArcDeg! : 360));
        sl.shape.torusTubeRatio = Math.max(0.08, Math.min(0.48, Number.isFinite(sl.shape.torusTubeRatio) ? sl.shape.torusTubeRatio! : 0.28));
        sl.shape.torusProfile = sl.shape.torusProfile === 'square' || sl.shape.torusProfile === 'octagon' ? sl.shape.torusProfile : 'circle';
        sl.shape.torusSegs = Math.max(12, Math.min(64, Math.round(sl.shape.torusSegs ?? 32)));
      } else {
        delete sl.shape.torusArcDeg;
        delete sl.shape.torusTubeRatio;
        delete sl.shape.torusProfile;
        delete sl.shape.torusSegs;
      }
      if (sl.shape.shapeType === 'revolve') {
        sl.shape.revolveNodes = normalizeRevolveNodes(sl.shape.revolveNodes);
        sl.shape.revolveSides = Math.max(3, Math.min(48, Math.round(sl.shape.revolveSides ?? 24)));
        sl.shape.revolveHollow = Boolean(sl.shape.revolveHollow);
        sl.shape.revolveThickness = Math.max(0.06, Math.min(0.78, Number.isFinite(sl.shape.revolveThickness) ? sl.shape.revolveThickness! : 0.22));
      } else {
        delete sl.shape.revolveNodes;
        delete sl.shape.revolveSides;
        delete sl.shape.revolveHollow;
        delete sl.shape.revolveThickness;
      }
      if (sl.shape.shapeType === 'sector') {
        sl.shape.sectorStartDeg = normalizeTiltDeg(sl.shape.sectorStartDeg ?? 0);
        sl.shape.sectorSpanDeg = Math.max(15, Math.min(360, Number.isFinite(sl.shape.sectorSpanDeg) ? sl.shape.sectorSpanDeg! : 90));
        sl.shape.sectorHollow = Boolean(sl.shape.sectorHollow);
        sl.shape.sectorThickness = Math.max(0.06, Math.min(0.90, Number.isFinite(sl.shape.sectorThickness) ? sl.shape.sectorThickness! : 0.28));
      } else {
        delete sl.shape.sectorStartDeg;
        delete sl.shape.sectorSpanDeg;
        delete sl.shape.sectorHollow;
        delete sl.shape.sectorThickness;
      }
      if (isColumnSectionShape(sl.shape) && Array.isArray(sl.shape.colSections) && sl.shape.colSections.length >= 1) {
        sl.shape.colSections = normalizeColumnSections(
          sl.shape.colSections,
          sl.shape.shapeType,
          sl.shape.prismSides,
        );
        sl.shape.colInterp = sl.shape.colInterp === 'linear' ? 'linear' : 'smooth';
        ensureActiveColumnSection(sl.shape);
      } else {
        delete sl.shape.colSections;
        delete sl.shape.colInterp;
        delete sl.shape.activeColSectionId;
      }
      if (assetRemap.size > 0 && sl.shape.faceTextures) {
        for (const slot of Object.values(sl.shape.faceTextures)) {
          if (!slot) continue;
          if (slot.assetId && assetRemap.has(slot.assetId)) {
            slot.assetId = assetRemap.get(slot.assetId);
          }
          if (Array.isArray(slot.items)) {
            for (const it of slot.items) {
              if (it.assetId && assetRemap.has(it.assetId)) {
                it.assetId = assetRemap.get(it.assetId)!;
              }
            }
          }
        }
      }
      sanitizeFaceTexturesForShape(sl.shape);
    }
    const layer = new BuilderLayer(doc.width, doc.height, sl.name, sl.kind, sl.shape);
    layer.opacity = sl.opacity ?? 1;
    layer.visible = sl.visible ?? true;
    layer.locked = sl.locked ?? false;
    layer.blend = sl.blend ?? 'normal';
    layer.rasterRole = sl.rasterRole ?? 'underlay';
    if (sl.kind === 'shape') {
      doc.rerenderShapeLayer(layer);
    } else if (sl.pngDataUrl) {
      const img = await loadImgFromUrl(sl.pngDataUrl);
      layer.drawImage(img, 0, 0);
    }
    doc.layers.push(layer);
  }
  if (!hasSavedOffset && doc.viewRotation !== 0) {
    doc.syncViewOffsetForCurrentRotation();
    doc.rerenderAllShapes();
  }
  if (Array.isArray(parsed.depthOverrides)) {
    for (const r of parsed.depthOverrides) {
      if (!r || typeof r !== 'object') continue;
      const fi = Math.trunc(Number(r.frontIdx));
      const bi = Math.trunc(Number(r.backIdx));
      if (!Number.isFinite(fi) || !Number.isFinite(bi) || fi === bi) continue;
      const fLayer = doc.layers[fi];
      const bLayer = doc.layers[bi];
      if (!fLayer || !bLayer) continue;
      const vr = typeof r.viewRotation === 'number' && Number.isFinite(r.viewRotation)
        ? ((((Math.round(r.viewRotation) % 4) + 4) % 4) as ViewRotation)
        : undefined;
      doc.setDepthOverride(fLayer.id, bLayer.id, vr);
    }
  }
  doc.active = Math.max(0, Math.min(parsed.active ?? 0, Math.max(0, doc.layers.length - 1)));
  return { doc, name: parsed.name || tr('未命名工程') };
}
