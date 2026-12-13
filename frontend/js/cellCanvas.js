/** Interactive Bioluminescent Single-Cell Bio-HUD Canvas visualization. */

import {
  exportCanvasPng,
  getVisualPrefs,
  isReducedMotion,
  readThemePalette,
  withAlpha,
} from "./charts.js";
import { iconSvg } from "./icons.js";

function hashAngle(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function drawChamferedTag(ctx, x, y, w, h, cut) {
  ctx.beginPath();
  ctx.moveTo(x + cut, y);
  ctx.lineTo(x + w, y);
  ctx.lineTo(x + w, y + h - cut);
  ctx.lineTo(x + w - cut, y + h);
  ctx.lineTo(x, y + h);
  ctx.lineTo(x, y + cut);
  ctx.closePath();
}

const MIN_ZOOM = 0.6;
const MAX_ZOOM = 2.8;

export class CellCanvas {
  constructor(canvas, tooltipEl, pinnedCardEl = null) {
    this.canvas = canvas;
    this.tooltipEl = tooltipEl;
    this.pinnedCardEl = pinnedCardEl || (typeof document !== "undefined" ? document.getElementById("cell-pinned-card") : null);

    this.baselineGenes = [];
    this.state = null;
    this.featuredUp = new Set();
    this.featuredDown = new Set();
    this.hoveredStar = null;
    this.pinnedGene = null; // uppercase gene symbol
    this.pinnedEntry = null; // active focused/pinned gene entry (including deep genes #49+)
    this.focusPulse = { gene: null, until: 0 };
    this.renderedStars = [];
    this.t = 0;

    // Viewport state (animated toward targets)
    this.zoom = 1.0;
    this.panX = 0;
    this.panY = 0;
    this.targetZoom = 1.0;
    this.targetPanX = 0;
    this.targetPanY = 0;

    // Pointer interaction state
    this.dragging = false;
    this.dragMoved = false;
    this.dragStartX = 0;
    this.dragStartY = 0;
    this.lastX = 0;
    this.lastY = 0;

    // Last viewport geometry
    this._vp = { w: 680, h: 360, baseCx: 340, baseCy: 194, baseRMem: 144, baseRNuc: 60.5 };

    // Filter & visual preferences
    const initialDiag = getVisualPrefs().diagPrefs;
    this.filters = {
      compartment: "all", // "all" | "nucleus" | "cytoplasm" | "surface"
      direction: "both", // "both" | "all" | "up" | "down"
      labelMode: initialDiag.labelMode || "featured", // "featured" | "dense" | "all" | "off"
      showReticle: initialDiag.showReticles !== false,
      paused: false,
      speed: Number(initialDiag.animSpeed || 1.0),
    };

    this.visible = true;
    this.rafId = null;
    this._layoutW = 680;
    this._layoutH = 360;

    if (this.canvas) {
      this._measureCanvas();
      this._bindInteractions();
      this._bindLifecycle();
      this._requestFrame();
    }
  }

  _measureCanvas() {
    if (!this.canvas) return;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      this._layoutW = Math.max(300, Math.round(rect.width));
      this._layoutH = Math.max(240, Math.round(rect.height));
    }
  }

  _bindLifecycle() {
    if (typeof ResizeObserver !== "undefined" && this.canvas) {
      this._ro = new ResizeObserver(() => {
        this._measureCanvas();
        this.requestRedraw();
      });
      this._ro.observe(this.canvas);
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) {
          this._stopLoop();
        } else if (this.visible) {
          this._measureCanvas();
          this.requestRedraw();
        }
      });
    }
    if (typeof window !== "undefined") {
      window.addEventListener("themechange", () => this.requestRedraw());
    }
  }

  _isCameraAnimating() {
    return (
      Math.abs(this.targetZoom - this.zoom) >= 0.001 ||
      Math.abs(this.targetPanX - this.panX) >= 0.15 ||
      Math.abs(this.targetPanY - this.panY) >= 0.15
    );
  }

  _hasActivePulse() {
    return Boolean(this.focusPulse.gene && performance.now() < this.focusPulse.until);
  }

  _shouldAnimate() {
    if (!this.visible || (typeof document !== "undefined" && document.hidden)) return false;
    return !this.filters.paused || this.dragging || this._isCameraAnimating() || this._hasActivePulse();
  }

  _stopLoop() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  _requestFrame() {
    if (this.rafId !== null) return;
    if (!this.visible || (typeof document !== "undefined" && document.hidden)) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      this._loop();
    });
  }

  requestRedraw() {
    if (!this.visible || (typeof document !== "undefined" && document.hidden)) return;
    this._requestFrame();
  }

  setVisible(vis) {
    this.visible = Boolean(vis);
    if (this.visible) {
      this._measureCanvas();
      this._requestFrame();
    } else {
      this._stopLoop();
    }
  }

  _clampPan(px, py, z) {
    const maxX = Math.max(120, this._vp.w * 0.55 * z);
    const maxY = Math.max(90, this._vp.h * 0.55 * z);
    return {
      x: Math.max(-maxX, Math.min(maxX, px)),
      y: Math.max(-maxY, Math.min(maxY, py)),
    };
  }

  _hitTest(mx, my) {
    let found = null;
    let bestDist = 18;
    for (let i = this.renderedStars.length - 1; i >= 0; i--) {
      const s = this.renderedStars[i];
      const d = Math.hypot(mx - s.x, my - s.y);
      const thresh = Math.max(14, s.r + 9);
      if (d < thresh && d < bestDist) {
        bestDist = d;
        found = s;
      }
    }
    return found;
  }

  _bindInteractions() {
    const canvas = this.canvas;

    canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const rect = canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const factor = e.deltaY < 0 ? 1.14 : 1 / 1.14;
        const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, this.targetZoom * factor));
        const ratio = nextZoom / this.targetZoom;
        const dx = mx - (this._vp.baseCx + this.targetPanX);
        const dy = my - (this._vp.baseCy + this.targetPanY);
        const nextPan = this._clampPan(
          this.targetPanX + dx * (1 - ratio),
          this.targetPanY + dy * (1 - ratio),
          nextZoom
        );
        this.targetZoom = nextZoom;
        this.targetPanX = nextPan.x;
        this.targetPanY = nextPan.y;
        if (isReducedMotion()) {
          this.zoom = this.targetZoom;
          this.panX = this.targetPanX;
          this.panY = this.targetPanY;
        }
        this.requestRedraw();
      },
      { passive: false }
    );

    canvas.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      this.dragging = true;
      this.dragMoved = false;
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      canvas.style.cursor = "grabbing";
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    });

    canvas.addEventListener("pointermove", (e) => {
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;

      if (this.dragging) {
        const dx = e.clientX - this.lastX;
        const dy = e.clientY - this.lastY;
        this.lastX = e.clientX;
        this.lastY = e.clientY;
        if (Math.hypot(e.clientX - this.dragStartX, e.clientY - this.dragStartY) > 5) {
          this.dragMoved = true;
        }
        if (this.dragMoved) {
          const clamped = this._clampPan(this.targetPanX + dx, this.targetPanY + dy, this.targetZoom);
          this.targetPanX = clamped.x;
          this.targetPanY = clamped.y;
          this.panX = clamped.x;
          this.panY = clamped.y;
          if (this.tooltipEl) this.tooltipEl.classList.add("hidden");
          this.requestRedraw();
          return;
        }
      }

      const prevGene = this.hoveredStar?.entry?.gene || null;
      const found = this._hitTest(mx, my);
      this.hoveredStar = found;
      canvas.style.cursor = this.dragging ? "grabbing" : found ? "pointer" : "grab";
      this._updateTooltip(found, mx, my, rect);
      if ((found?.entry?.gene || null) !== prevGene) {
        this.requestRedraw();
      }
    });

    const endPointer = (e) => {
      if (!this.dragging) return;
      this.dragging = false;
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;

      if (!this.dragMoved) {
        const clicked = this._hitTest(mx, my);
        if (clicked && clicked.entry) {
          this._pinEntry(clicked.entry);
        } else {
          this.clearPin();
        }
        this.requestRedraw();
      }

      canvas.style.cursor = this.hoveredStar ? "pointer" : "grab";
      try {
        if (e && e.pointerId != null) canvas.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    };

    canvas.addEventListener("pointerup", endPointer);
    canvas.addEventListener("pointercancel", endPointer);

    canvas.addEventListener("pointerleave", () => {
      if (this.hoveredStar) {
        this.hoveredStar = null;
        this.requestRedraw();
      }
      if (this.tooltipEl) this.tooltipEl.classList.add("hidden");
    });

    canvas.addEventListener("dblclick", (e) => {
      const rect = canvas.getBoundingClientRect();
      const hit = this._hitTest(e.clientX - rect.left, e.clientY - rect.top);
      if (hit && hit.entry) {
        this.focusGene(hit.entry.gene);
      } else {
        this.resetView();
      }
    });
  }

  _updateTooltip(found, mx, my, rect) {
    if (!this.tooltipEl) return;
    if (!found || !found.entry) {
      this.tooltipEl.classList.add("hidden");
      return;
    }
    const e = found.entry;
    const isUp = String(e.sym || "").startsWith("+") || Number(e.lfc ?? 0) >= 0;
    const dirClass = isUp ? "up-text" : "down-text";
    const lfc = Number(e.lfc ?? 0);
    const res = Number(e.residual ?? 0);
    const lfcStr = `${lfc >= 0 ? "+" : ""}${lfc.toFixed(3)}`;
    const resStr = `${res >= 0 ? "+" : ""}${res.toFixed(3)}`;
    const ctrl = Number(e.ctrl_expr ?? 0).toFixed(2);
    const base = Number(e.base_expr ?? e.ctrl_expr ?? 0).toFixed(2);
    const pred = Number(e.pred_expr ?? 0).toFixed(2);
    this.tooltipEl.innerHTML = `
      <div style="display:flex;justify-content:space-between;gap:8px;">
        <strong class="${dirClass}" style="font-family:monospace;">${escapeHtml(e.sym || e.gene)}</strong>
        <span style="opacity:0.7;font-size:11px;">${escapeHtml(e.loc || "cell")}</span>
      </div>
      <div style="font-weight:600;margin-top:2px;">${escapeHtml(e.nick || e.gene)}</div>
      <div style="font-family:monospace;font-size:11px;margin-top:4px;opacity:0.9;">
        Ctrl ${ctrl} · Base ${base} ${iconSvg("arrow-right", "ui-icon-xs")} Pred ${pred}
      </div>
      <div style="font-family:monospace;font-size:11px;opacity:0.9;">
        LFC <span class="${dirClass}">${lfcStr}</span> · Res ${resStr}
      </div>
      <div style="font-size:11px;opacity:0.75;margin-top:3px;">${escapeHtml(e.desc || "")}</div>
      <div style="font-size:10px;opacity:0.58;margin-top:4px;font-family:monospace;">Click star to pin</div>
    `;
    this.tooltipEl.classList.remove("hidden");
    const tw = this.tooltipEl.offsetWidth || 240;
    const th = this.tooltipEl.offsetHeight || 120;
    const tx = Math.min(Math.max(8, rect.width - tw - 8), Math.max(8, mx + 14));
    const ty = Math.min(Math.max(8, rect.height - th - 8), Math.max(8, my - 12));
    this.tooltipEl.style.left = `${tx}px`;
    this.tooltipEl.style.top = `${ty}px`;
  }

  _getPinnedCardEl() {
    if (this.pinnedCardEl && this.pinnedCardEl.isConnected) return this.pinnedCardEl;
    if (typeof document !== "undefined") {
      this.pinnedCardEl = document.getElementById("cell-pinned-card");
    }
    return this.pinnedCardEl;
  }

  _pinEntry(entry) {
    if (!entry) return;
    this.pinnedGene = String(entry.gene || entry.sym || "").replace(/^[+-]/, "").toUpperCase();
    this.pinnedEntry = entry;
    this._renderPinnedCard(entry);
    this.requestRedraw();
  }

  _renderPinnedCard(entry) {
    const card = this._getPinnedCardEl();
    if (!card) return;
    if (!entry) {
      card.classList.add("hidden");
      card.innerHTML = "";
      return;
    }
    const isUp = String(entry.sym || "").startsWith("+") || Number(entry.lfc ?? 0) >= 0;
    const dirClass = isUp ? "up-text" : "down-text";
    const lfc = Number(entry.lfc ?? 0);
    const res = Number(entry.residual ?? 0);
    const ctrl = Number(entry.ctrl_expr ?? 0);
    const base = Number(entry.base_expr ?? entry.ctrl_expr ?? 0);
    const pred = Number(entry.pred_expr ?? 0);

    card.innerHTML = `
      <div class="pinned-head" style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
        <div style="display:flex;align-items:center;gap:6px;">
          <strong class="${dirClass}" style="font-family:var(--font-mono,monospace);">${escapeHtml(entry.sym || entry.gene)}</strong>
          <span class="mono-muted" style="font-size:10.5px;text-transform:uppercase;">${escapeHtml(entry.loc || "cell")}</span>
        </div>
        <button type="button" class="btn-ghost btn-sm pinned-unpin-btn" aria-label="Unpin gene" title="Unpin">${iconSvg("close", "ui-icon-xs")}</button>
      </div>
      <div class="pinned-nick" style="font-weight:600;font-size:12px;margin-top:3px;">${escapeHtml(entry.nick || entry.gene)}</div>
      <div class="pinned-stats" style="font-family:var(--font-mono,monospace);font-size:11px;margin-top:5px;display:flex;flex-wrap:wrap;gap:6px 8px;opacity:0.92;">
        <span>Ctrl: <strong>${ctrl.toFixed(2)}</strong></span>
        <span>Base: <strong>${base.toFixed(2)}</strong></span>
        <span>Pred: <strong>${pred.toFixed(2)}</strong></span>
        <span class="${dirClass}">LFC: <strong>${lfc >= 0 ? "+" : ""}${lfc.toFixed(3)}</strong></span>
        <span>Res: <strong>${res >= 0 ? "+" : ""}${res.toFixed(3)}</strong></span>
      </div>
      ${entry.desc ? `<div class="pinned-desc" style="font-size:11px;opacity:0.78;margin-top:4px;line-height:1.35;">${escapeHtml(entry.desc)}</div>` : ""}
    `;
    card.classList.remove("hidden");
    const unpinBtn = card.querySelector(".pinned-unpin-btn");
    if (unpinBtn) {
      unpinBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.clearPin();
      });
    }
  }

  clearPin() {
    this.pinnedGene = null;
    this.pinnedEntry = null;
    const card = this._getPinnedCardEl();
    if (card) {
      card.classList.add("hidden");
      card.innerHTML = "";
    }
    this.requestRedraw();
  }

  setBaseline(baselineInfo) {
    this.baselineGenes = (baselineInfo && baselineInfo.top_baseline_genes) || [];
    this.requestRedraw();
  }

  setState(state) {
    this.state = state;
    const v = (state && state.verdict) || {};
    this.featuredUp = new Set(v.featured_up || []);
    this.featuredDown = new Set(v.featured_down || []);

    if (this.pinnedGene) {
      const found = this._findGeneEntry(this.pinnedGene);
      if (found.entry) {
        this.pinnedEntry = found.entry;
        this._renderPinnedCard(found.entry);
      } else {
        this.clearPin();
      }
    }
    this.requestRedraw();
  }

  _findGeneEntry(cleanUpper) {
    if (!this.state || !cleanUpper) return { entry: null, idx: -1, inStars: false };
    const stars = this.state.gene_stars || [];
    const starIdx = stars.findIndex((e) => String(e.gene || "").toUpperCase() === cleanUpper);
    if (starIdx >= 0) return { entry: stars[starIdx], idx: starIdx, inStars: true };

    const all = this.state.all_genes || [...(this.state.top_up || []), ...(this.state.top_down || [])];
    const allMatch = all.find((e) => String(e.gene || "").toUpperCase() === cleanUpper);
    if (allMatch) return { entry: allMatch, idx: stars.length, inStars: false };

    return { entry: null, idx: -1, inStars: false };
  }

  _allAvailableStars() {
    if (!this.state) return [];
    const stars = this.state.gene_stars || [];
    const all = this.state.all_genes || [...(this.state.top_up || []), ...(this.state.top_down || [])];
    if (!stars.length) return all;
    if (!all.length) return stars;
    const seen = new Set(stars.map((e) => String(e.gene || "").toUpperCase()));
    const merged = [...stars];
    for (const e of all) {
      const k = String(e.gene || "").toUpperCase();
      if (k && !seen.has(k)) {
        seen.add(k);
        merged.push(e);
      }
    }
    return merged;
  }

  setFilter(patch = {}) {
    if (patch.compartment != null) this.filters.compartment = String(patch.compartment);
    if (patch.direction != null) this.filters.direction = String(patch.direction);
    if (patch.labelMode != null) this.filters.labelMode = String(patch.labelMode);
    if (typeof patch.showReticle === "boolean") this.filters.showReticle = patch.showReticle;
    if (typeof patch.paused === "boolean") this.filters.paused = patch.paused;
    if (patch.speed != null && Number.isFinite(Number(patch.speed))) {
      this.filters.speed = Math.max(0.25, Math.min(2.5, Number(patch.speed)));
    }
    this.requestRedraw();
  }

  getFilter() {
    return { ...this.filters };
  }

  setView({ zoom, panX, panY, immediate = false } = {}) {
    if (zoom != null && Number.isFinite(Number(zoom))) {
      this.targetZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number(zoom)));
    }
    const nextPx = panX != null && Number.isFinite(Number(panX)) ? Number(panX) : this.targetPanX;
    const nextPy = panY != null && Number.isFinite(Number(panY)) ? Number(panY) : this.targetPanY;
    const clamped = this._clampPan(nextPx, nextPy, this.targetZoom);
    this.targetPanX = clamped.x;
    this.targetPanY = clamped.y;
    if (immediate || isReducedMotion()) {
      this.zoom = this.targetZoom;
      this.panX = this.targetPanX;
      this.panY = this.targetPanY;
    }
    this.requestRedraw();
  }

  zoomBy(factor) {
    const f = Number(factor);
    if (!Number.isFinite(f) || f <= 0) return;
    const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, this.targetZoom * f));
    const ratio = nextZoom / this.targetZoom;
    const clamped = this._clampPan(this.targetPanX * ratio, this.targetPanY * ratio, nextZoom);
    this.targetZoom = nextZoom;
    this.targetPanX = clamped.x;
    this.targetPanY = clamped.y;
    if (isReducedMotion()) {
      this.zoom = this.targetZoom;
      this.panX = this.targetPanX;
      this.panY = this.targetPanY;
    }
    this.requestRedraw();
  }

  resetView() {
    this.setView({ zoom: 1.0, panX: 0, panY: 0 });
  }

  _starWorldOffset(entry, idx, baseRMem, baseRNuc) {
    const h1 = hashAngle((entry.gene || "") + "_a");
    const h2 = hashAngle((entry.gene || "") + "_r");
    const angle = h1 * Math.PI * 2 + Math.sin(this.t * 0.4 + idx) * 0.015;

    let rMin = baseRNuc * 1.15;
    let rMax = baseRMem * 0.89;
    if (entry.loc === "nucleus") {
      rMin = baseRNuc * 0.18;
      rMax = baseRNuc * 0.84;
    } else if (entry.loc === "surface") {
      rMin = baseRMem * 0.94;
      rMax = baseRMem * 1.04;
    }
    const r = rMin + h2 * (rMax - rMin);
    return {
      ox: Math.cos(angle) * r * 1.14,
      oy: Math.sin(angle) * r,
    };
  }

  focusGene(symbol) {
    const clean = String(symbol || "").replace(/^[+-]/, "").trim().toUpperCase();
    if (!clean) return false;
    const { entry, idx } = this._findGeneEntry(clean);
    if (!entry) return false;

    // Ensure filters don't hide the focused gene
    if (this.filters.compartment !== "all" && entry.loc !== this.filters.compartment) {
      this.filters.compartment = "all";
    }
    const isUp = String(entry.sym || "").startsWith("+") || Number(entry.lfc ?? 0) >= 0;
    if (this.filters.direction === "up" && !isUp) this.filters.direction = "both";
    if (this.filters.direction === "down" && isUp) this.filters.direction = "both";

    this._pinEntry(entry);
    this.focusPulse = { gene: clean, until: performance.now() + 2400 };

    const { ox, oy } = this._starWorldOffset(entry, Math.max(0, idx), this._vp.baseRMem, this._vp.baseRNuc);
    const nextZoom = Math.max(1.55, Math.min(2.1, this.targetZoom));
    this.setView({
      zoom: nextZoom,
      panX: -ox * nextZoom,
      panY: -oy * nextZoom,
    });
    return true;
  }

  exportPng(filename = "cellgemma_cell_hud.png") {
    return exportCanvasPng(this.canvas, filename);
  }

  _loop() {
    if (!this.visible || (typeof document !== "undefined" && document.hidden)) return;
    const reduced = isReducedMotion();
    if (!this.filters.paused) {
      this.t += 0.02 * this.filters.speed * (reduced ? 0.2 : 1.0);
    }

    // Smooth camera interpolation
    const lerp = reduced ? 1.0 : 0.16;
    this.zoom += (this.targetZoom - this.zoom) * lerp;
    this.panX += (this.targetPanX - this.panX) * lerp;
    this.panY += (this.targetPanY - this.panY) * lerp;
    if (Math.abs(this.targetZoom - this.zoom) < 0.001) this.zoom = this.targetZoom;
    if (Math.abs(this.targetPanX - this.panX) < 0.15) this.panX = this.targetPanX;
    if (Math.abs(this.targetPanY - this.panY) < 0.15) this.panY = this.targetPanY;

    this._draw();
    if (this._shouldAnimate()) {
      this._requestFrame();
    }
  }

  _drawHudGridAndReticles(ctx, w, h, cx, cy, rMembrane, pal) {
    const light = pal.isLight;

    ctx.save();
    const gridStroke = withAlpha(pal.canvasGrid, light ? 0.14 : 0.14);
    const cyanFine = withAlpha(pal.cyberCyan, light ? 0.16 : 0.15);

    // Subtle orthogonal crosshair axes
    ctx.strokeStyle = gridStroke;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(14, Math.round(cy) + 0.5);
    ctx.lineTo(w - 14, Math.round(cy) + 0.5);
    ctx.moveTo(Math.round(cx) + 0.5, 42);
    ctx.lineTo(Math.round(cx) + 0.5, h - 14);
    ctx.stroke();

    // Axis micro-ticks along crosshair
    ctx.strokeStyle = cyanFine;
    const tickSpacing = 28;
    for (let dx = tickSpacing; dx < w * 0.6; dx += tickSpacing) {
      if (cx + dx < w - 14) {
        ctx.beginPath();
        ctx.moveTo(cx + dx, cy - 3);
        ctx.lineTo(cx + dx, cy + 3);
        ctx.stroke();
      }
      if (cx - dx > 14) {
        ctx.beginPath();
        ctx.moveTo(cx - dx, cy - 3);
        ctx.lineTo(cx - dx, cy + 3);
        ctx.stroke();
      }
    }
    for (let dy = tickSpacing; dy < h * 0.6; dy += tickSpacing) {
      if (cy + dy < h - 14) {
        ctx.beginPath();
        ctx.moveTo(cx - 3, cy + dy);
        ctx.lineTo(cx + 3, cy + dy);
        ctx.stroke();
      }
      if (cy - dy > 44) {
        ctx.beginPath();
        ctx.moveTo(cx - 3, cy - dy);
        ctx.lineTo(cx + 3, cy - dy);
        ctx.stroke();
      }
    }

    // Concentric dashed radial telemetry rings
    ctx.strokeStyle = withAlpha(pal.canvasGrid, light ? 0.13 : 0.16);
    ctx.setLineDash([2, 6]);
    for (const mult of [0.72, 1.18, 1.42]) {
      ctx.beginPath();
      ctx.ellipse(cx, cy, rMembrane * mult * 1.16, rMembrane * mult, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Corner HUD reticle brackets (viewport locked)
    const padX = 12;
    const padTop = 10;
    const padBot = 12;
    const arm = 16;
    ctx.strokeStyle = withAlpha(pal.cyberCyan, light ? 0.45 : 0.55);
    ctx.lineWidth = 1.5;

    ctx.beginPath();
    ctx.moveTo(padX, padTop + arm);
    ctx.lineTo(padX, padTop);
    ctx.lineTo(padX + arm, padTop);
    ctx.moveTo(w - padX - arm, padTop);
    ctx.lineTo(w - padX, padTop);
    ctx.lineTo(w - padX, padTop + arm);
    ctx.moveTo(padX, h - padBot - arm);
    ctx.lineTo(padX, h - padBot);
    ctx.lineTo(padX + arm, h - padBot);
    ctx.moveTo(w - padX - arm, h - padBot);
    ctx.lineTo(w - padX, h - padBot);
    ctx.lineTo(w - padX, h - padBot - arm);
    ctx.stroke();

    // Accent micro-ticks on bottom reticles
    ctx.fillStyle = withAlpha(pal.accent, light ? 0.65 : 0.8);
    ctx.fillRect(padX + arm + 4, h - padBot - 1.5, 5, 2);
    ctx.fillRect(w - padX - arm - 9, h - padBot - 1.5, 5, 2);
    ctx.restore();
  }

  _drawStarAndCallout(ctx, item, w, h, cx, pal, placedTags) {
    const { x: sx, y: sy, r: radius, entry, isUp, isFeatured, isHovered, isPinned, showLabel, idx } = item;
    const light = pal.isLight;
    const baseCol = isUp ? pal.up : pal.down;

    const pulse = 1.0 + 0.14 * Math.sin(this.t * 2.2 + idx * 0.7);
    const glowR = radius * (isHovered || isPinned ? 3.3 : isFeatured ? 2.45 : 2.05) * pulse;

    // Focus beacon pulse ring when jumping to gene
    const now = performance.now();
    if (this.focusPulse.gene && this.focusPulse.gene === String(entry.gene || "").toUpperCase() && now < this.focusPulse.until) {
      const frac = 1 - (this.focusPulse.until - now) / 2400;
      const ringR = radius + 6 + ((frac * 3) % 1) * 28;
      const ringA = Math.max(0, 1 - ((frac * 3) % 1));
      ctx.beginPath();
      ctx.arc(sx, sy, ringR, 0, Math.PI * 2);
      ctx.strokeStyle = withAlpha(pal.action || baseCol, ringA * 0.85);
      ctx.lineWidth = 2.0;
      ctx.stroke();
    }

    // Bioluminescent radial glow
    const grad = ctx.createRadialGradient(sx, sy, 0.4, sx, sy, glowR);
    grad.addColorStop(0, withAlpha(baseCol, light ? 0.72 : 0.9));
    grad.addColorStop(0.45, withAlpha(baseCol, light ? 0.24 : 0.34));
    grad.addColorStop(1, withAlpha(baseCol, 0.0));
    ctx.beginPath();
    ctx.arc(sx, sy, glowR, 0, Math.PI * 2);
    ctx.fillStyle = grad;
    ctx.fill();

    // Core transcript node
    ctx.beginPath();
    ctx.arc(sx, sy, radius, 0, Math.PI * 2);
    ctx.fillStyle = baseCol;
    ctx.fill();

    // Bright specular core pin
    ctx.beginPath();
    ctx.arc(sx - radius * 0.22, sy - radius * 0.22, Math.max(1.1, radius * 0.32), 0, Math.PI * 2);
    ctx.fillStyle = light ? "rgba(255, 255, 255, 0.82)" : "rgba(255, 255, 255, 0.72)";
    ctx.fill();

    // Crisp outer ring on hovered / pinned / featured stars
    if (isHovered || isPinned || isFeatured) {
      ctx.beginPath();
      ctx.arc(sx, sy, radius + (isPinned ? 3.2 : isHovered ? 2.6 : 1.3), 0, Math.PI * 2);
      ctx.strokeStyle = isPinned
        ? pal.action || "#fcee0a"
        : isHovered
        ? light
          ? pal.heading
          : "#ffffff"
        : withAlpha(light ? pal.heading : "#ffffff", 0.78);
      ctx.lineWidth = isPinned ? 2.0 : isHovered ? 1.8 : 1.05;
      ctx.stroke();
    }

    // Chamfered HUD tag callout
    if (showLabel) {
      ctx.save();
      ctx.font = '700 10px "JetBrains Mono", "Cascadia Code", ui-monospace, monospace';
      const label = entry.sym || entry.gene;
      const textW = ctx.measureText(label).width;
      const tagH = 17;
      const tagW = Math.ceil(textW + 14);
      const goRight = sx >= cx;
      const leaderGap = radius + 8;

      let tagX = goRight ? sx + leaderGap : sx - leaderGap - tagW;
      let tagY = sy - tagH * 0.5;

      tagX = Math.max(10, Math.min(w - tagW - 10, tagX));
      tagY = Math.max(42, Math.min(h - tagH - 10, tagY));

      // Light overlap avoidance for dense mode
      if (placedTags && !isHovered && !isPinned) {
        for (const prev of placedTags) {
          if (Math.abs(prev.x - tagX) < Math.max(prev.w, tagW) + 4 && Math.abs(prev.y - tagY) < tagH + 2) {
            tagY += tagY <= prev.y ? -(tagH + 3) : tagH + 3;
            tagY = Math.max(42, Math.min(h - tagH - 10, tagY));
          }
        }
        placedTags.push({ x: tagX, y: tagY, w: tagW });
      }

      const attachX = goRight ? tagX : tagX + tagW;
      const attachY = tagY + tagH * 0.5;
      ctx.strokeStyle = withAlpha(isPinned ? pal.action : baseCol, isHovered || isPinned ? 0.92 : 0.58);
      ctx.lineWidth = isPinned ? 1.3 : 1;
      ctx.beginPath();
      ctx.moveTo(sx + (goRight ? radius + 2 : -(radius + 2)), sy);
      ctx.lineTo(attachX, attachY);
      ctx.stroke();

      drawChamferedTag(ctx, tagX, tagY, tagW, tagH, 4);
      ctx.fillStyle = withAlpha(light ? pal.surface : pal.well, isHovered || isPinned ? 0.96 : 0.86);
      ctx.fill();
      ctx.strokeStyle = withAlpha(isPinned ? pal.action : baseCol, isHovered || isPinned ? 0.95 : 0.65);
      ctx.lineWidth = isHovered || isPinned ? 1.4 : 1.0;
      ctx.stroke();

      ctx.fillStyle = isPinned ? pal.action : baseCol;
      ctx.fillRect(tagX + 2.5, tagY + 4, 2.2, tagH - 8);

      ctx.fillStyle = light ? pal.heading : pal.text;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(label, tagX + 8, tagY + tagH * 0.5 + 0.5);
      ctx.restore();
    }
  }

  _draw() {
    if (!this.canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const w = this._layoutW || 680;
    const h = this._layoutH || 360;
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }
    const ctx = this.canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const pal = readThemePalette();
    const light = pal.isLight;
    const baseCx = w * 0.5;
    const baseCy = h * 0.54;
    const baseRMem = Math.min(w, h) * 0.4;
    const baseRNuc = baseRMem * 0.42;
    this._vp = { w, h, baseCx, baseCy, baseRMem, baseRNuc };

    const cx = baseCx + this.panX;
    const cy = baseCy + this.panY;
    const rMembrane = baseRMem * this.zoom;
    const rNucleus = baseRNuc * this.zoom;

    // Dual-hue atmospheric background radial glow
    const bgGrad = ctx.createRadialGradient(cx, cy, rNucleus * 0.25, cx, cy, rMembrane * 1.55);
    bgGrad.addColorStop(0, withAlpha(pal.canvasGlowA, light ? 0.09 : 0.16));
    bgGrad.addColorStop(0.55, withAlpha(pal.canvasGlowB, light ? 0.05 : 0.12));
    bgGrad.addColorStop(1, withAlpha(pal.well, 0.0));
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    // Optional HUD telemetry grid & corner reticles
    if (this.filters.showReticle) {
      this._drawHudGridAndReticles(ctx, w, h, cx, cy, rMembrane, pal);
    }

    const compFilter = this.filters.compartment;
    const memAlphaMul = compFilter === "all" || compFilter === "surface" || compFilter === "cytoplasm" ? 1 : 0.38;
    const nucAlphaMul = compFilter === "all" || compFilter === "nucleus" ? 1 : 0.38;

    // Layered glowing plasma membrane
    ctx.save();
    ctx.beginPath();
    for (let i = 0; i <= 84; i++) {
      const a = (i / 84) * Math.PI * 2;
      const wobble = (Math.sin(a * 5 + this.t * 0.8) * 2.1 + Math.cos(a * 3 - this.t * 0.5) * 1.5) * this.zoom;
      const rr = rMembrane + wobble;
      const x = cx + Math.cos(a) * rr * 1.18;
      const y = cy + Math.sin(a) * rr;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();

    const memFill = ctx.createRadialGradient(cx, cy, rNucleus * 0.5, cx, cy, rMembrane * 1.2);
    memFill.addColorStop(0, withAlpha(pal.canvasGlowB, (light ? 0.04 : 0.09) * memAlphaMul));
    memFill.addColorStop(0.75, withAlpha(pal.canvasMembrane, (light ? 0.06 : 0.08) * memAlphaMul));
    memFill.addColorStop(1, withAlpha(pal.canvasGlowA, (light ? 0.11 : 0.15) * memAlphaMul));
    ctx.fillStyle = memFill;
    ctx.fill();

    ctx.lineWidth = light ? 5.5 : 7.5;
    ctx.strokeStyle = withAlpha(pal.canvasGlowA, (light ? 0.12 : 0.18) * memAlphaMul);
    ctx.stroke();

    ctx.lineWidth = compFilter === "surface" ? 2.6 : 2.0;
    ctx.strokeStyle = withAlpha(pal.canvasMembrane, (light ? 0.65 : 0.78) * memAlphaMul);
    ctx.stroke();

    // Secondary inner lipid bilayer dashed ring
    ctx.beginPath();
    for (let i = 0; i <= 72; i++) {
      const a = (i / 72) * Math.PI * 2;
      const wobble = (Math.sin(a * 5 + this.t * 0.8) * 1.7 + Math.cos(a * 3 - this.t * 0.5) * 1.2) * this.zoom;
      const rr = rMembrane - 6 * this.zoom + wobble;
      const x = cx + Math.cos(a) * rr * 1.18;
      const y = cy + Math.sin(a) * rr;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.setLineDash([3, 5]);
    ctx.lineWidth = 1.0;
    ctx.strokeStyle = withAlpha(pal.canvasGlowB, (light ? 0.3 : 0.42) * memAlphaMul);
    ctx.stroke();
    ctx.restore();

    // Dashed holographic nucleus envelope
    ctx.save();
    ctx.beginPath();
    for (let i = 0; i <= 60; i++) {
      const a = (i / 60) * Math.PI * 2;
      const wobble = Math.sin(a * 4 - this.t * 0.7) * 1.3 * this.zoom;
      const rr = rNucleus + wobble;
      const x = cx + Math.cos(a) * rr * 1.12;
      const y = cy + Math.sin(a) * rr;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();

    const nucFill = ctx.createRadialGradient(cx, cy, 4, cx, cy, rNucleus * 1.15);
    nucFill.addColorStop(0, withAlpha(pal.lavender, (light ? 0.14 : 0.2) * nucAlphaMul));
    nucFill.addColorStop(1, withAlpha(pal.canvasNucleus, (light ? 0.06 : 0.1) * nucAlphaMul));
    ctx.fillStyle = nucFill;
    ctx.fill();

    ctx.lineWidth = 4.5;
    ctx.strokeStyle = withAlpha(pal.canvasNucleus, (light ? 0.12 : 0.18) * nucAlphaMul);
    ctx.stroke();

    ctx.lineWidth = compFilter === "nucleus" ? 2.2 : 1.6;
    ctx.setLineDash([6, 4]);
    ctx.lineDashOffset = -this.t * 8;
    ctx.strokeStyle = withAlpha(pal.canvasNucleus, (light ? 0.65 : 0.78) * nucAlphaMul);
    ctx.stroke();

    ctx.setLineDash([2, 4]);
    ctx.lineDashOffset = this.t * 5;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rNucleus * 0.86 * 1.12, rNucleus * 0.86, 0, 0, Math.PI * 2);
    ctx.lineWidth = 1.0;
    ctx.strokeStyle = withAlpha(pal.lavender, (light ? 0.34 : 0.4) * nucAlphaMul);
    ctx.stroke();
    ctx.restore();

    // Monospace compartment readouts
    ctx.save();
    ctx.font = '600 10px "JetBrains Mono", "Cascadia Code", ui-monospace, monospace';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = withAlpha(compFilter === "nucleus" ? pal.action : pal.textMuted, (light ? 0.78 : 0.72) * nucAlphaMul);
    ctx.fillText("NUCLEUS", cx, cy + rNucleus - 11);
    ctx.fillStyle = withAlpha(compFilter === "cytoplasm" ? pal.action : pal.textMuted, light ? 0.78 : 0.72);
    ctx.fillText("CYTOPLASM", cx, cy + rNucleus + (rMembrane - rNucleus) * 0.5);
    ctx.fillStyle = withAlpha(compFilter === "surface" ? pal.action : pal.cyberCyan, (light ? 0.82 : 0.78) * memAlphaMul);
    ctx.fillText("SURFACE MEMBRANE", cx, Math.min(h - 16, cy + rMembrane + 15));
    ctx.restore();

    // Ambient baseline sparkles
    const sparkleCount = Math.min(20, this.baselineGenes.length * 2 + 12);
    for (let i = 0; i < sparkleCount; i++) {
      const a = i * 2.3999 + this.t * 0.055;
      const r = rNucleus * 0.32 + (((i * 29) % 100) / 100) * (rMembrane * 0.84);
      const x = cx + Math.cos(a) * r * 1.12;
      const y = cy + Math.sin(a) * r;
      const twinkle = 0.25 + 0.2 * Math.sin(this.t * 1.8 + i * 1.3);
      ctx.beginPath();
      ctx.arc(x, y, 1.8, 0, Math.PI * 2);
      ctx.fillStyle = withAlpha(i % 2 === 0 ? pal.lavender : pal.cyberCyan, light ? twinkle * 0.85 : twinkle);
      ctx.fill();
    }

    // Active predicted gene stars (filtered + active deep pinned/focused gene if beyond top-48)
    this.renderedStars = [];
    const baseStars = (this.state && this.state.gene_stars) || [];
    const rawStars = [...baseStars];
    if (this.pinnedEntry) {
      const pinnedKey = String(this.pinnedEntry.gene || "").toUpperCase();
      if (pinnedKey && !rawStars.some((e) => String(e.gene || "").toUpperCase() === pinnedKey)) {
        rawStars.push(this.pinnedEntry);
      }
    }
    const maxAbs = Math.max(0.25, ...rawStars.map((e) => Math.abs(e.residual || e.lfc || 0)));

    const drawQueue = [];
    let visibleRank = 0;
    for (let idx = 0; idx < rawStars.length; idx++) {
      const entry = rawStars[idx];
      const isUp = String(entry.sym || "").startsWith("+");

      if (this.filters.compartment !== "all" && entry.loc !== this.filters.compartment) continue;
      if (this.filters.direction === "up" && !isUp) continue;
      if (this.filters.direction === "down" && isUp) continue;

      const { ox, oy } = this._starWorldOffset(entry, idx, baseRMem, baseRNuc);
      const sx = cx + ox * this.zoom;
      const sy = cy + oy * this.zoom;

      const mag = Math.min(1.0, Math.abs(entry.residual || entry.lfc || 0) / maxAbs);
      const radius = (3.4 + mag * 5.0) * Math.min(1.35, Math.max(0.82, Math.sqrt(this.zoom)));
      const isFeatured = this.featuredUp.has(entry.sym) || this.featuredDown.has(entry.sym) || idx < 4;
      const isHovered = Boolean(this.hoveredStar && this.hoveredStar.entry.gene === entry.gene);
      const isPinned = Boolean(this.pinnedGene && String(entry.gene || "").toUpperCase() === this.pinnedGene);

      let showLabel = false;
      if (isHovered || isPinned) {
        showLabel = true;
      } else if (this.filters.labelMode === "featured") {
        showLabel = isFeatured;
      } else if (this.filters.labelMode === "dense" || this.filters.labelMode === "all") {
        showLabel = isFeatured || visibleRank < 20;
      }

      visibleRank++;
      const item = { x: sx, y: sy, r: radius, entry, isUp, isFeatured, isHovered, isPinned, showLabel, idx };
      this.renderedStars.push({ x: sx, y: sy, r: radius, entry });
      drawQueue.push(item);
    }

    const placedTags = [];
    for (const item of drawQueue) {
      if (!item.showLabel) {
        this._drawStarAndCallout(ctx, item, w, h, cx, pal, placedTags);
      }
    }
    for (const item of drawQueue) {
      if (item.showLabel && !item.isHovered && !item.isPinned) {
        this._drawStarAndCallout(ctx, item, w, h, cx, pal, placedTags);
      }
    }
    for (const item of drawQueue) {
      if (item.isPinned && !item.isHovered) {
        this._drawStarAndCallout(ctx, item, w, h, cx, pal, null);
      }
    }
    for (const item of drawQueue) {
      if (item.isHovered) {
        this._drawStarAndCallout(ctx, item, w, h, cx, pal, null);
      }
    }

    // Compact zoom indicator badge when zoomed/panned
    if (Math.abs(this.zoom - 1.0) > 0.03 || Math.hypot(this.panX, this.panY) > 6) {
      const zText = `${this.zoom.toFixed(2)}×`;
      ctx.save();
      ctx.font = '600 10px "JetBrains Mono", ui-monospace, monospace';
      const tw = ctx.measureText(zText).width + 12;
      ctx.fillStyle = withAlpha(light ? pal.surface : pal.well, 0.82);
      ctx.fillRect(w - tw - 26, h - 34, tw, 17);
      ctx.strokeStyle = withAlpha(pal.cyberCyan, 0.55);
      ctx.lineWidth = 1;
      ctx.strokeRect(w - tw - 25.5, h - 33.5, tw - 1, 16);
      ctx.fillStyle = pal.text;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(zText, w - tw * 0.5 - 26, h - 25.5);
      ctx.restore();
    }
  }
}
