// Layer panel for managing 3D shape layers & reference raster layers (with depth auto-sort & drag reordering)
import type { App } from '../app';
import { clamp, toHex8 } from '../core/color';
import { tr } from '../core/i18n';
import { BLEND_MODES, type BlendMode, type BuilderLayer } from '../core/document';
import {
  DEFAULT_GROUND_SHADOW_COLOR,
  DEFAULT_GROUND_SHADOW_HEX,
  GROUND_SHADOW_LAYER_NAME,
  INTER_BLOCK_SHADOW_LAYER_NAME,
} from '../core/groundShadow';
import { cellsToMeters, zPxToMeters, type ViewRotation } from '../core/isoMath';
import { loadTemplateImage, THEOTOWN_TEMPLATES } from '../core/theotownAssets';
import { loadImage, pickFile } from '../platform';
import { h, icon, openSheet, prompt2, select, toast } from './dom';
import { buildRgbaColorPickerRow } from './materialPanel';
import {
  AlertTriangle,
  ArrowDown,
  ArrowDownWideNarrow,
  ArrowLeftRight,
  ArrowUp,
  ArrowUpDown,
  Copy,
  Eye,
  EyeOff,
  GripVertical,
  ImagePlus,
  Lock,
  LockOpen,
  Plus,
  Trash2,
} from 'lucide';

export class LayerPanel {
  el: HTMLElement;
  private list: HTMLElement;
  private props: HTMLElement;
  private conflictBanner: HTMLElement;
  private conflictBadge: HTMLElement;
  private thumbs = new Map<number, HTMLCanvasElement>();
  private shadowThumb: HTMLCanvasElement | null = null;
  private interBlockThumb: HTMLCanvasElement | null = null;
  private selectedShadowKind: 'none' | 'ground' | 'inter_block' = 'none';
  private dragActive = false;

  constructor(
    private app: App,
    private onOpenCreateParam: () => void,
  ) {
    this.list = h('div', { class: 'layer-list' });
    this.list.addEventListener('touchmove', (e) => {
      if (this.dragActive) e.preventDefault();
    }, { passive: false });
    this.props = h('div', { class: 'layer-props' });

    const tb = (ic: Parameters<typeof icon>[0], title: string, fn: () => void) =>
      h('button', { class: 'icon-btn sm', title, onclick: fn }, icon(ic, 16));

    const head = h(
      'div',
      { class: 'panel-head' },
      h('div', { class: 'panel-head-title' }, h('b', {}, '立体图层'), h('span', { class: 'hint' }, '按叠放遮挡排序')),
      h(
        'div',
        { class: 'panel-tools' },
        tb(Plus, '填参数新建图形', () => this.onOpenCreateParam()),
        tb(Copy, '复制图层', () => app.duplicateActiveLayer()),
        tb(ArrowUp, '上移一层', () => app.moveLayer(1)),
        tb(ArrowDown, '下移一层', () => app.moveLayer(-1)),
        tb(ArrowDownWideNarrow, '按当前视角深度自动排层', () => {
          const conflicts = app.sortByDepth();
          toast(conflicts > 0 ? `✨ 已排层（检测到 ${conflicts} 处深度冲突，可手动调整）` : '✨ 已按当前视角前后遮挡深度排层');
        }),
        (() => {
          this.conflictBadge = h('span', { class: 'depth-tool-badge', style: 'display:none' });
          return h(
            'button',
            {
              class: 'icon-btn sm depth-tool-btn',
              title: '深度冲突与手动排序规则',
              onclick: () => this.openDepthConflictDialog(),
            },
            icon(ArrowUpDown, 16),
            this.conflictBadge,
          );
        })(),
        tb(ImagePlus, '导入参考图 / TheoTown 底板', () => this.openImportRefDialog()),
        tb(Trash2, '删除图层', () => app.deleteActiveLayer()),
      ),
    );

    this.conflictBanner = h('div', {
      class: 'layer-conflict-banner',
      style: 'display:none',
      onclick: () => this.openDepthConflictDialog(),
    });

    this.el = h('div', { class: 'layer-section' }, head, this.conflictBanner, this.props, this.list);
    this.refresh();
  }

  private updateConflictIndicator() {
    const d = this.app.doc;
    const unresolved = d.getUnresolvedDepthConflictCount();
    const ruleCount = d.depthOverrides.length;
    if (unresolved > 0) {
      this.conflictBadge.style.display = '';
      this.conflictBadge.className = 'depth-tool-badge';
      this.conflictBadge.textContent = unresolved > 99 ? '99+' : String(unresolved);
      this.conflictBanner.style.display = '';
      this.conflictBanner.className = 'layer-conflict-banner';
      this.conflictBanner.innerHTML = '';
      const msg = ruleCount > 0
        ? `检测到 ${unresolved} 处深度冲突 · ${ruleCount} 条规则`
        : `检测到 ${unresolved} 处深度冲突`;
      this.conflictBanner.append(
        h('span', { class: 'banner-left' }, icon(AlertTriangle, 13), h('span', {}, msg)),
        h('span', { class: 'banner-action' }, '管理排序'),
      );
    } else if (ruleCount > 0) {
      this.conflictBadge.style.display = '';
      this.conflictBadge.className = 'depth-tool-badge rules-only';
      this.conflictBadge.textContent = '';
      this.conflictBanner.style.display = '';
      this.conflictBanner.className = 'layer-conflict-banner rules-only';
      this.conflictBanner.innerHTML = '';
      this.conflictBanner.append(
        h('span', { class: 'banner-left' }, icon(ArrowUpDown, 13), h('span', {}, `已启用 ${ruleCount} 条手动深度规则`)),
        h('span', { class: 'banner-action' }, '管理'),
      );
    } else {
      this.conflictBadge.style.display = 'none';
      this.conflictBanner.style.display = 'none';
    }
  }

  private makeLayerSwatch(l: BuilderLayer | undefined): HTMLElement {
    const c = l?.shape?.baseColor;
    const bg = c ? `rgb(${c.r},${c.g},${c.b})` : '#64748b';
    return h('span', { class: 'depth-swatch', style: `background:${bg}` });
  }

  openDepthConflictDialog() {
    const body = h('div', { class: 'depth-mgr-body' });
    let quickScope: 'current' | 'global' = 'current';
    let close = () => {};

    const renderBody = () => {
      const d = this.app.doc;
      const curRot = d.viewRotation;
      const curDeg = curRot * 90;
      const shapeLayers = d.layers.filter((l) => l.kind === 'shape' && l.shape && l.shape.shapeType !== 'theotown_base');
      const byId = new Map<number, BuilderLayer>();
      for (const l of d.layers) byId.set(l.id, l);
      const conflicts = d.analyzeDepthConflicts(curRot);
      const rules = d.depthOverrides;

      body.innerHTML = '';

      body.append(
        h(
          'div',
          { class: 'hint', style: 'line-height:1.45' },
          `当前视角：${curDeg}°。同底座且不穿插的体块已自动按像素深度判定前后；对于完全重合或相互穿插的图层，可在此手动指定靠前顺序（支持仅当前视角或全局 4 视角生效）。`,
        ),
      );

      // Section 1: Detected conflicts at current view
      const scopeSeg = h(
        'div',
        { class: 'depth-scope-seg' },
        h(
          'button',
          {
            type: 'button',
            class: quickScope === 'current' ? 'active' : '',
            onclick: () => { quickScope = 'current'; renderBody(); },
          },
          `仅当前 ${curDeg}°`,
        ),
        h(
          'button',
          {
            type: 'button',
            class: quickScope === 'global' ? 'active' : '',
            onclick: () => { quickScope = 'global'; renderBody(); },
          },
          '全局 4 视角',
        ),
      );

      body.append(
        h(
          'div',
          { class: 'depth-mgr-sec-head' },
          h('span', { class: 'depth-mgr-sec-title' }, `当前视角深度检测 (${conflicts.length})`),
          scopeSeg,
        ),
      );

      if (conflicts.length === 0) {
        body.append(
          h('div', { class: 'hint', style: 'padding:6px 2px' }, '✅ 当前视角未检测到同底座或重叠深度冲突。'),
        );
      } else {
        const listEl = h('div', { class: 'depth-conflict-list' });
        for (const c of conflicts) {
          const lA = byId.get(c.layerAId);
          const lB = byId.get(c.layerBId);
          if (!lA || !lB) continue;
          const isUnresolved = !c.activeRule && (c.kind === 'tied' || c.kind === 'interpenetrating');
          const tags = h('div', { class: 'depth-tags' });
          if (c.kind === 'tied') {
            tags.append(h('span', { class: 'depth-tag tied' }, '完全重合'));
          } else if (c.kind === 'interpenetrating') {
            tags.append(h('span', { class: 'depth-tag inter' }, '相互穿插'));
          } else {
            tags.append(h('span', { class: 'depth-tag auto' }, '已自动判定'));
          }
          if (c.sameFootprint) {
            tags.append(h('span', { class: 'depth-tag base' }, '同底座'));
          }
          if (c.activeRule) {
            const scopeLbl = c.activeRule.viewRotation === undefined ? '全局' : `${c.activeRule.viewRotation * 90}°`;
            tags.append(h('span', { class: 'depth-tag locked' }, `已锁定 · ${scopeLbl}`));
          }

          const aName = tr(lA.name);
          const bName = tr(lB.name);
          const totalPx = c.aFrontPx + c.bFrontPx + c.tiedPx;
          const statsParts: string[] = [];
          if (totalPx > 0) {
            statsParts.push(`${aName} ${tr('靠前')} ${c.aFrontPx}px`);
            statsParts.push(`${bName} ${tr('靠前')} ${c.bFrontPx}px`);
            if (c.tiedPx > 0) statsParts.push(`${tr('重合')} ${c.tiedPx}px`);
          }
          const targetScopeRot = quickScope === 'current' ? curRot : undefined;
          const aIsFront = c.currentFrontId === lA.id;

          const actions = h(
            'div',
            { class: 'depth-conflict-actions' },
            h(
              'button',
              {
                type: 'button',
                class: `btn small${aIsFront ? ' primary' : ''}`,
                onclick: () => {
                  this.app.setDepthOverride(lA.id, lB.id, targetScopeRot);
                  renderBody();
                },
              },
              h('span', { 'data-no-i18n': '1' }, aName),
              ' ',
              '在前',
            ),
            h(
              'button',
              {
                type: 'button',
                class: `btn small${!aIsFront ? ' primary' : ''}`,
                onclick: () => {
                  this.app.setDepthOverride(lB.id, lA.id, targetScopeRot);
                  renderBody();
                },
              },
              h('span', { 'data-no-i18n': '1' }, bName),
              ' ',
              '在前',
            ),
          );

          if (c.activeRule) {
            const ruleRef = c.activeRule;
            actions.append(
              h(
                'button',
                {
                  type: 'button',
                  class: 'btn small',
                  onclick: () => {
                    this.app.removeDepthOverride(lA.id, lB.id, 'exact', ruleRef.viewRotation);
                    renderBody();
                  },
                },
                '恢复自动',
              ),
            );
          }

          listEl.append(
            h(
              'div',
              { class: `depth-conflict-card${isUnresolved ? ' unresolved' : ''}` },
              h(
                'div',
                { class: 'depth-conflict-top' },
                h(
                  'div',
                  { class: 'depth-pair-names' },
                  this.makeLayerSwatch(lA),
                  h('span', { 'data-no-i18n': '1' }, aName),
                  h('span', { class: 'hint' }, 'vs'),
                  this.makeLayerSwatch(lB),
                  h('span', { 'data-no-i18n': '1' }, bName),
                ),
                tags,
              ),
              statsParts.length > 0
                ? h('div', { class: 'depth-conflict-stats', 'data-no-i18n': '1' }, statsParts.join(' · '))
                : null,
              actions,
            ),
          );
        }
        body.append(listEl);
      }

      // Section 2: Manually add a rule
      body.append(
        h('div', { class: 'depth-mgr-sec-head', style: 'margin-top:4px' }, h('span', { class: 'depth-mgr-sec-title' }, '手动添加深度规则')),
      );

      if (shapeLayers.length < 2) {
        body.append(h('div', { class: 'hint' }, '至少需要 2 个立体体块图层才能添加深度规则。'));
      } else {
        const orderedChoices = [...shapeLayers].reverse();
        const frontSel = h('select', { class: 'inp', 'data-no-i18n': '1' }) as HTMLSelectElement;
        const backSel = h('select', { class: 'inp', 'data-no-i18n': '1' }) as HTMLSelectElement;
        for (const sl of orderedChoices) {
          const label = tr(sl.name);
          frontSel.append(h('option', { value: String(sl.id), 'data-no-i18n': '1' }, label));
          backSel.append(h('option', { value: String(sl.id), 'data-no-i18n': '1' }, label));
        }
        const activeShape = d.layer && shapeLayers.some((s) => s.id === d.layer!.id) ? d.layer : orderedChoices[0];
        frontSel.value = String(activeShape.id);
        const otherChoice = orderedChoices.find((s) => s.id !== activeShape.id) ?? orderedChoices[0];
        backSel.value = String(otherChoice.id);

        const scopeSel = h('select', { class: 'inp' }) as HTMLSelectElement;
        const scopeOpts: Array<[string, string]> = [
          [String(curRot), `仅当前视角 (${curDeg}°)`],
          ['global', '全局（全部 4 视角）'],
          ...([0, 1, 2, 3] as ViewRotation[])
            .filter((r) => r !== curRot)
            .map((r): [string, string] => [String(r), `${r * 90}° 视角`]),
        ];
        for (const [val, text] of scopeOpts) {
          scopeSel.append(h('option', { value: val }, text));
        }

        const addBtn = h(
          'button',
          {
            type: 'button',
            class: 'btn small primary',
            onclick: () => {
              const fid = Number(frontSel.value);
              const bid = Number(backSel.value);
              if (fid === bid) {
                toast('请选择两个不同的图层');
                return;
              }
              const vr = scopeSel.value === 'global' ? undefined : (Number(scopeSel.value) as ViewRotation);
              this.app.setDepthOverride(fid, bid, vr);
              toast('✅ 已添加深度排序规则并重排');
              renderBody();
            },
          },
          '+ 添加规则',
        );

        body.append(
          h(
            'div',
            { class: 'depth-add-grid' },
            h('label', { class: 'depth-add-field' }, h('span', {}, '靠前图层（覆盖上方）'), frontSel),
            h('label', { class: 'depth-add-field' }, h('span', {}, '靠后图层（被遮挡）'), backSel),
          ),
          h(
            'div',
            { class: 'depth-add-row' },
            h('label', { class: 'depth-add-field', style: 'flex:1' }, h('span', {}, '生效视角'), scopeSel),
            addBtn,
          ),
        );
      }

      // Section 3: Saved manual rules
      body.append(
        h(
          'div',
          { class: 'depth-mgr-sec-head', style: 'margin-top:4px' },
          h('span', { class: 'depth-mgr-sec-title' }, `已保存的手动规则 (${rules.length})`),
          rules.length > 0
            ? h(
                'button',
                {
                  type: 'button',
                  class: 'btn small',
                  onclick: () => {
                    this.app.clearDepthOverrides();
                    toast('🧹 已清空全部手动深度规则');
                    renderBody();
                  },
                },
                '清空全部',
              )
            : null,
        ),
      );

      if (rules.length === 0) {
        body.append(h('div', { class: 'hint' }, '暂无手动深度规则。'));
      } else {
        const ruleList = h('div', { class: 'depth-conflict-list' });
        for (const r of rules) {
          const lf = byId.get(r.frontLayerId);
          const lb = byId.get(r.backLayerId);
          if (!lf || !lb) continue;
          const scopeLbl = r.viewRotation === undefined ? '全局' : `${r.viewRotation * 90}°`;
          ruleList.append(
            h(
              'div',
              { class: 'depth-rule-row' },
              h(
                'div',
                { class: 'depth-rule-desc' },
                this.makeLayerSwatch(lf),
                h('b', { 'data-no-i18n': '1' }, tr(lf.name)),
                h('span', { class: 'hint' }, '在前 →'),
                this.makeLayerSwatch(lb),
                h('span', { 'data-no-i18n': '1' }, tr(lb.name)),
                h('span', { class: 'depth-tag locked' }, scopeLbl),
              ),
              h(
                'div',
                { class: 'depth-rule-btns' },
                h(
                  'button',
                  {
                    type: 'button',
                    class: 'icon-btn sm',
                    title: '互换前后顺序',
                    onclick: () => {
                      this.app.setDepthOverride(r.backLayerId, r.frontLayerId, r.viewRotation);
                      renderBody();
                    },
                  },
                  icon(ArrowLeftRight, 14),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    class: 'icon-btn sm',
                    title: '删除此规则',
                    onclick: () => {
                      this.app.removeDepthOverride(r.frontLayerId, r.backLayerId, 'exact', r.viewRotation);
                      renderBody();
                    },
                  },
                  icon(Trash2, 14),
                ),
              ),
            ),
          );
        }
        body.append(ruleList);
      }
    };

    renderBody();
    const resortBtn = h(
      'button',
      {
        type: 'button',
        class: 'btn small',
        onclick: () => {
          this.app.sortByDepth();
          toast('✨ 已按当前视角与规则重排');
          renderBody();
        },
      },
      '↻ 立即重排',
    );
    const doneBtn = h(
      'button',
      {
        type: 'button',
        class: 'btn small primary',
        onclick: () => close(),
      },
      '完成',
    );
    close = openSheet('深度冲突与手动排序', body, { wide: true, actions: [resortBtn, doneBtn] });
  }

  private openImportRefDialog() {
    let close = () => {};
    const body = h(
      'div',
      { style: 'display:flex;flex-direction:column;gap:10px' },
      h('button', {
        class: 'btn primary',
        onclick: async () => {
          close();
          const f = await pickFile('image/*', 'document');
          if (!f) return;
          try {
            const img = await loadImage(f);
            this.app.addRasterLayer(img, f.name.replace(/\.[^.]+$/, '') || tr('参考图'), 'underlay');
            toast(`🖼️ 已导入参考图「${f.name}」`);
          } catch (e) {
            toast('导入参考图失败: ' + (e as Error).message);
          }
        },
      }, '📁 从本地选择 PNG / 参考底图'),
      h('div', { class: 'menu-sec' }, '共享 TheoTown 官方底板贴图模板'),
      h(
        'div',
        { class: 'preset-row' },
        ...THEOTOWN_TEMPLATES.map((tpl) =>
          h(
            'button',
            {
              class: 'btn small',
              onclick: async () => {
                try {
                  const img = await loadTemplateImage(tpl.url);
                  close();
                  this.app.addRasterLayer(img, tr(tpl.name), 'underlay');
                  toast(`🧩 已垫底导入 ${tpl.name}`);
                } catch (e) {
                  toast((e as Error).message);
                }
              },
            },
            `${tpl.size}×${tpl.size} (${tpl.width}×${tpl.height})`,
          ),
        ),
      ),
    );
    close = openSheet('导入垫底参考图 / TheoTown 贴图', body);
  }

  private drawThumbCanvas(src: HTMLCanvasElement | null, w: number, hPx: number, target: HTMLCanvasElement) {
    const ctx = target.getContext('2d')!;
    ctx.clearRect(0, 0, target.width, target.height);
    if (!src) return;
    ctx.imageSmoothingEnabled = false;
    const s = Math.min(target.width / Math.max(1, w), target.height / Math.max(1, hPx));
    const dw = Math.max(1, Math.round(w * s));
    const dh = Math.max(1, Math.round(hPx * s));
    ctx.drawImage(src, Math.floor((target.width - dw) / 2), Math.floor((target.height - dh) / 2), dw, dh);
  }

  private drawThumb(l: BuilderLayer, target: HTMLCanvasElement) {
    this.drawThumbCanvas(l.canvas, l.width, l.height, target);
  }

  refreshThumbsOnly() {
    for (const l of this.app.doc.layers) {
      const thumb = this.thumbs.get(l.id);
      if (thumb) this.drawThumb(l, thumb);
    }
    if (this.shadowThumb) {
      const d = this.app.doc;
      this.drawThumbCanvas(d.getGroundShadowCanvas(), d.width, d.height, this.shadowThumb);
    }
    if (this.interBlockThumb) {
      const d = this.app.doc;
      this.drawThumbCanvas(d.getInterBlockShadowCanvas(), d.width, d.height, this.interBlockThumb);
    }
  }

  private buildGroundShadowRow(): HTMLElement {
    const d = this.app.doc;
    const gs = d.groundShadow;
    if (!this.shadowThumb) {
      this.shadowThumb = h('canvas', { width: '36', height: '36', class: 'layer-thumb' }) as HTMLCanvasElement;
    }
    this.drawThumbCanvas(d.getGroundShadowCanvas(), d.width, d.height, this.shadowThumb);
    const pct = Math.round((gs.color.a / 255) * 100);
    const subtitle = `${toHex8(gs.color)} (${pct}%) · 1:1 正右投射`;
    const badge = h('span', { class: 'layer-kind-badge shadow' }, '阴影');

    return h(
      'div',
      {
        class: `layer-row shadow-row${this.selectedShadowKind === 'ground' ? ' active' : ''}${gs.enabled ? '' : ' hidden-layer'}`,
        title: '自动地面阴影（导出 PSD 时自动作为独立图层；位于底座之上、所有 3D 体块之下）',
        onclick: () => {
          this.selectedShadowKind = 'ground';
          this.refresh();
        },
      },
      h('span', { class: 'layer-grip', style: 'opacity:0.35;cursor:default' }, icon(GripVertical, 15)),
      this.shadowThumb,
      h(
        'div',
        { class: 'layer-meta' },
        h('div', { class: 'layer-title-line' }, badge, h('span', { class: 'layer-name' }, `${GROUND_SHADOW_LAYER_NAME} (自动)`)),
        h('div', { class: 'layer-sub' }, subtitle),
      ),
      h(
        'div',
        { class: 'layer-btns', onclick: (e: MouseEvent) => e.stopPropagation() },
        h(
          'button',
          {
            class: 'icon-btn sm',
            title: gs.enabled ? '关闭自动地面阴影' : '开启自动地面阴影',
            onclick: () => {
              this.app.setGroundShadow(
                { enabled: !gs.enabled },
                { pushHistory: !gs.enabled ? '启用自动地面阴影' : '隐藏自动地面阴影' },
              );
            },
          },
          icon(gs.enabled ? Eye : EyeOff, 15),
        ),
      ),
    );
  }

  private buildInterBlockShadowRow(): HTMLElement {
    const d = this.app.doc;
    const gs = d.groundShadow;
    const enabled = Boolean(gs.interBlockEnabled);
    if (!this.interBlockThumb) {
      this.interBlockThumb = h('canvas', { width: '36', height: '36', class: 'layer-thumb' }) as HTMLCanvasElement;
    }
    this.drawThumbCanvas(d.getInterBlockShadowCanvas(), d.width, d.height, this.interBlockThumb);
    const pct = Math.round((gs.color.a / 255) * 100);
    const subtitle = `${toHex8(gs.color)} (${pct}%) · 实验性体块投影`;
    const badge = h('span', { class: 'layer-kind-badge shadow' }, '实验');

    return h(
      'div',
      {
        class: `layer-row shadow-row${this.selectedShadowKind === 'inter_block' ? ' active' : ''}${enabled ? '' : ' hidden-layer'}`,
        title: '体块间投射阴影（实验性：高体块按 1:1 向右侧矮体块或台阶表面投射阴影，导出为独立「结构阴影」图层）',
        onclick: () => {
          this.selectedShadowKind = 'inter_block';
          this.refresh();
        },
      },
      h('span', { class: 'layer-grip', style: 'opacity:0.35;cursor:default' }, icon(GripVertical, 15)),
      this.interBlockThumb,
      h(
        'div',
        { class: 'layer-meta' },
        h('div', { class: 'layer-title-line' }, badge, h('span', { class: 'layer-name' }, `${INTER_BLOCK_SHADOW_LAYER_NAME} (体块间 · 实验)`)),
        h('div', { class: 'layer-sub' }, subtitle),
      ),
      h(
        'div',
        { class: 'layer-btns', onclick: (e: MouseEvent) => e.stopPropagation() },
        h(
          'button',
          {
            class: 'icon-btn sm',
            title: enabled ? '关闭体块间投射阴影' : '启用体块间投射阴影 (实验)',
            onclick: () => {
              this.app.setGroundShadow(
                { interBlockEnabled: !enabled },
                { pushHistory: !enabled ? '启用体块间投射阴影 (实验)' : '关闭体块间投射阴影' },
              );
            },
          },
          icon(enabled ? Eye : EyeOff, 15),
        ),
      ),
    );
  }

  refresh() {
    const d = this.app.doc;
    const activeLayer = d.layer;
    this.updateConflictIndicator();

    // Props bar for active shadow virtual layer or active normal layer
    this.props.innerHTML = '';
    if (this.selectedShadowKind !== 'none') {
      const gs = d.groundShadow;
      const initPct = Math.round((gs.color.a / 255) * 1000) / 10;
      const opVal = h('span', { class: 'op-val' }, `${initPct}%`);
      const opRng = h('input', {
        type: 'range',
        min: '0',
        max: '100',
        step: '0.1',
        value: String(initPct),
      }) as HTMLInputElement;
      let opPushed = false;
      opRng.oninput = () => {
        if (!opPushed) {
          opPushed = true;
          this.app.pushHistory('调整阴影不透明度');
        }
        const nextA = clamp(Math.round((+opRng.value / 100) * 255), 0, 255);
        opVal.textContent = `${opRng.value}%`;
        this.app.setGroundShadow({ color: { ...d.groundShadow.color, a: nextA } }, { live: true });
      };
      const finishOp = () => {
        if (!opPushed) return;
        opPushed = false;
        this.app.emit('doc');
        this.app.emit('layers');
      };
      opRng.onchange = finishOp;
      opRng.addEventListener('pointercancel', finishOp);
      const resetBtn = h(
        'button',
        {
          type: 'button',
          class: 'btn small',
          title: `重置阴影颜色为 ${DEFAULT_GROUND_SHADOW_HEX}`,
          onclick: () => {
            const cur = d.groundShadow.color;
            const def = DEFAULT_GROUND_SHADOW_COLOR;
            if (cur.r === def.r && cur.g === def.g && cur.b === def.b && cur.a === def.a) return;
            this.app.setGroundShadow(
              { color: { ...def } },
              { pushHistory: `重置阴影颜色为 ${DEFAULT_GROUND_SHADOW_HEX}` },
            );
          },
        },
        '↺ 默认色',
      );
      const colRow = buildRgbaColorPickerRow('阴影色 (共用)', gs.color, this.app, {
        onRestoreSilent: (orig) => { d.groundShadow.color = { ...orig }; },
        onBegin: () => this.app.pushHistory('修改阴影颜色'),
        onPreview: (next) => this.app.setGroundShadow({ color: next }, { live: true }),
        onCancel: (orig) => this.app.setGroundShadow({ color: orig }, { live: true }),
        onCommit: (next) => this.app.setGroundShadow({ color: next }),
      });
      this.props.append(
        h('div', { style: 'display:flex;flex-direction:column;gap:6px;width:100%' }, colRow, h('div', { class: 'range-row' }, opRng, opVal, resetBtn)),
      );
    } else if (activeLayer) {
      const blendSel = select(BLEND_MODES, activeLayer.blend, (v: BlendMode) => {
        this.app.pushHistory('修改混合模式');
        activeLayer.blend = v;
        this.app.emit('doc');
      });
      const opVal = h('span', { class: 'op-val' }, `${Math.round(activeLayer.opacity * 100)}%`);
      const opRng = h('input', {
        type: 'range',
        min: '0',
        max: '100',
        value: String(Math.round(activeLayer.opacity * 100)),
      }) as HTMLInputElement;
      let opPushed = false;
      opRng.oninput = () => {
        if (!opPushed) {
          opPushed = true;
          this.app.pushHistory('调整图层不透明度');
        }
        activeLayer.opacity = +opRng.value / 100;
        opVal.textContent = `${opRng.value}%`;
        this.app.emit('doc_live');
      };
      const finishOp = () => {
        if (!opPushed) return;
        opPushed = false;
        this.app.emit('doc');
      };
      opRng.onchange = finishOp;
      opRng.addEventListener('pointercancel', finishOp);
      this.props.append(blendSel, opRng, opVal);
    }

    const liveIds = new Set(d.layers.map((l) => l.id));
    for (const tid of this.thumbs.keys()) {
      if (!liveIds.has(tid)) this.thumbs.delete(tid);
    }

    this.list.innerHTML = '';
    const shadowIdx = d.getGroundShadowInsertIndex();
    const showInterRow = Boolean(d.groundShadow.interBlockEnabled) || this.selectedShadowKind === 'inter_block';
    const interIdx = d.getInterBlockShadowInsertIndex();
    if (showInterRow && interIdx >= d.layers.length) {
      this.list.append(this.buildInterBlockShadowRow());
    }
    if (shadowIdx >= d.layers.length) {
      this.list.append(this.buildGroundShadowRow());
    }
    for (let i = d.layers.length - 1; i >= 0; i--) {
      const l = d.layers[i];
      const isActive = this.selectedShadowKind === 'none' && i === d.active;

      let thumb = this.thumbs.get(l.id);
      if (!thumb) {
        thumb = h('canvas', { width: '36', height: '36', class: 'layer-thumb' }) as HTMLCanvasElement;
        this.thumbs.set(l.id, thumb);
      }
      this.drawThumb(l, thumb);

      const badge = h(
        'span',
        { class: `layer-kind-badge ${l.kind}` },
        l.kind === 'shape' ? '3D' : '图',
      );
      const subtitle = l.kind === 'shape' && l.shape
        ? `${l.shape.sizeU}×${l.shape.sizeV}格 (${cellsToMeters(l.shape.sizeU).toFixed(1)}m) · H ${l.shape.heightPx}px (${zPxToMeters(l.shape.heightPx).toFixed(1)}m)`
        : `${l.width}×${l.height} 参考图`;

      const grip = h('span', { class: 'layer-grip', title: '拖动排序' }, icon(GripVertical, 15));

      const row = h(
        'div',
        {
          class: `layer-row${isActive ? ' active' : ''}${l.visible ? '' : ' hidden-layer'}`,
          onclick: () => {
            if (this.dragActive) return;
            this.selectedShadowKind = 'none';
            d.active = i;
            this.app.emit('layers');
          },
          ondblclick: async (e: MouseEvent) => {
            e.stopPropagation();
            const n = await prompt2('重命名图层', tr(l.name));
            if (n !== null && n.trim()) {
              this.app.pushHistory('重命名图层');
              l.name = n.trim();
              this.app.emit('layers');
            }
          },
        },
        grip,
        thumb,
        h(
          'div',
          { class: 'layer-meta' },
          h('div', { class: 'layer-title-line' }, badge, h('span', { class: 'layer-name' }, l.name)),
          h('div', { class: 'layer-sub' }, subtitle),
        ),
        h(
          'div',
          { class: 'layer-btns', onclick: (e: MouseEvent) => e.stopPropagation() },
          h(
            'button',
            {
              class: 'icon-btn sm',
              title: l.visible ? '隐藏图层' : '显示图层',
              onclick: () => {
                this.app.pushHistory('切换显隐');
                l.visible = !l.visible;
                this.app.emit('doc');
                this.app.emit('layers');
              },
            },
            icon(l.visible ? Eye : EyeOff, 15),
          ),
          h(
            'button',
            {
              class: `icon-btn sm${l.locked ? ' on' : ''}`,
              title: l.locked ? '解锁' : '锁定',
              onclick: () => {
                this.app.pushHistory('切换锁定');
                l.locked = !l.locked;
                this.app.emit('layers');
              },
            },
            icon(l.locked ? Lock : LockOpen, 15),
          ),
        ),
      );

      // Drag handle reorder
      grip.addEventListener('pointerdown', (ev) => {
        ev.stopPropagation();
        const startY = ev.clientY;
        const rows = [...this.list.querySelectorAll('.layer-row')] as HTMLElement[];
        const visualIdx = rows.indexOf(row);
        if (visualIdx < 0) return;
        this.dragActive = true;
        row.classList.add('dragging');
        const onMove = (me: PointerEvent) => {
          const dy = me.clientY - startY;
          row.style.transform = `translateY(${dy}px)`;
          row.style.zIndex = '5';
        };
        const cleanup = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onCancel);
          row.style.transform = '';
          row.style.zIndex = '';
          row.classList.remove('dragging');
        };
        const onUp = (ue: PointerEvent) => {
          cleanup();
          const stepH = Math.max(36, row.getBoundingClientRect().height + 4);
          const shift = Math.round((ue.clientY - startY) / stepH);
          setTimeout(() => { this.dragActive = false; }, 40);
          if (shift !== 0) {
            const targetVisual = Math.max(0, Math.min(d.layers.length - 1, visualIdx + shift));
            const targetDocIdx = d.layers.length - 1 - targetVisual;
            this.app.reorderLayer(i, targetDocIdx);
          }
        };
        const onCancel = () => {
          cleanup();
          this.dragActive = false;
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onCancel);
      });

      this.list.append(row);
      if (showInterRow && i === interIdx) {
        this.list.append(this.buildInterBlockShadowRow());
      }
      if (i === shadowIdx) {
        this.list.append(this.buildGroundShadowRow());
      }
    }
  }
}
