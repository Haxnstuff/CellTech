/** Interactive theme-reactive 3D rotatable molecule & STRING PPI gene-network Canvas renderer. */

import {
  contrastInk,
  exportCanvasPng,
  getVisualPrefs,
  isReducedMotion,
  readThemePalette,
  withAlpha,
} from "./charts.js";

const ATOM_COLORS_DARK = {
  C: "#9aa5ce",
  N: "#38f2ff",
  O: "#ff5c7c",
  S: "#fcee0a",
  P: "#fb923c",
  F: "#3ef5a7",
  Cl: "#22c55e",
  Br: "#f43f5e",
  I: "#c084fc",
  B: "#f472b6",
};

const ATOM_COLORS_LIGHT = {
  C: "#475569",
  N: "#0284c7",
  O: "#dc2626",
  S: "#ca8a04",
  P: "#ea580c",
  F: "#059669",
  Cl: "#16a34a",
  Br: "#be123c",
  I: "#7c3aed",
  B: "#db2777",
};

const ATOM_NAMES = {
  C: "Carbon",
  N: "Nitrogen",
  O: "Oxygen",
  S: "Sulfur",
  P: "Phosphorus",
  F: "Fluorine",
  Cl: "Chlorine",
  Br: "Bromine",
  I: "Iodine",
  B: "Boron",
  H: "Hydrogen",
};

const MIN_ZOOM = 0.55;
const MAX_ZOOM = 2.6;
const DEFAULT_YAW = 0.45;
const DEFAULT_PITCH = 0.25;

export class MolVisualizer {
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.viz = null;
    this.yaw = DEFAULT_YAW;
    this.pitch = DEFAULT_PITCH;
    this.zoom = 1.0;

    this.dragging = false;
    this.dragMoved = false;
    this.dragStartX = 0;
    this.dragStartY = 0;
    this.lastX = 0;
    this.lastY = 0;

    this.projectedNodes = []; // { nd, idx, sx, sy, depth, persp, r }
    this.hoveredNode = null;
    this.degreeMap = new Map();
    this.edgeScoreMap = new Map();

    this.onPartnerClick = typeof options.onPartnerClick === "function" ? options.onPartnerClick : null;
    this.hoverReadoutEl =
      options.hoverReadoutEl || (typeof document !== "undefined" ? document.getElementById("mol-hover-readout") : null);

    const initialDiag = getVisualPrefs().diagPrefs;
    this.prefs = {
      autoRotate: initialDiag.autoRotate !== false,
      showLabels: true,
      speed: Number(initialDiag.animSpeed || 1.0),
    };

    this.visible = true;
    this.rafId = null;
    this._layoutW = 290;
    this._layoutH = 170;

    if (this.canvas) {
      this._measureCanvas();
      this._bindEvents();
      this._bindLifecycle();
      this._requestFrame();
    }
  }

  _measureCanvas() {
    if (!this.canvas) return;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      this._layoutW = Math.max(200, Math.round(rect.width));
      this._layoutH = Math.max(140, Math.round(rect.height));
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

  _shouldAnimate() {
    if (!this.visible || (typeof document !== "undefined" && document.hidden)) return false;
    if (!this.viz || !this.viz.nodes || this.viz.nodes.length === 0) return false;
    return this.dragging || (this.prefs.autoRotate && !isReducedMotion());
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

  _getReadoutEl() {
    if (this.hoverReadoutEl && this.hoverReadoutEl.isConnected) return this.hoverReadoutEl;
    if (typeof document !== "undefined") {
      this.hoverReadoutEl = document.getElementById("mol-hover-readout");
    }
    return this.hoverReadoutEl;
  }

  _updateReadout(hit) {
    const el = this._getReadoutEl();
    if (!el) return;
    if (!hit || !hit.nd) {
      if (this.viz && this.viz.mode === "crispr") {
        el.textContent = "Hover gene · Click partner to focus";
      } else if (this.viz && this.viz.mode === "drug") {
        el.textContent = "Drag rotate · Scroll zoom · Hover atoms";
      } else {
        el.textContent = "";
      }
      return;
    }

    const nd = hit.nd;
    if (this.viz && this.viz.mode === "crispr") {
      if (nd.isHub) {
        const edges = this.viz.total_edges ?? (this.viz.edges || []).length;
        el.textContent = `HUB · ${nd.elem} (${edges} STRING edges)`;
      } else {
        const score = nd.score ?? nd.confidence ?? this.edgeScoreMap.get(nd.id ?? hit.idx);
        const scoreStr = score != null ? ` · conf ${Number(score).toFixed(2)}` : " · STRING partner";
        el.textContent = `${nd.elem}${scoreStr} · click to focus`;
      }
    } else {
      const elem = nd.elem || "C";
      const fullName = ATOM_NAMES[elem] || elem;
      const deg = this.degreeMap.get(hit.idx) ?? 0;
      const atomIdx = (nd.id != null ? Number(nd.id) : hit.idx) + 1;
      el.textContent = `Atom #${atomIdx} · ${elem} (${fullName}) · ${deg} bond${deg === 1 ? "" : "s"}`;
    }
  }

  _hitTest(mx, my) {
    // Iterate front-to-back (highest depth first since projectedNodes is back-to-front sorted)
    for (let i = this.projectedNodes.length - 1; i >= 0; i--) {
      const p = this.projectedNodes[i];
      const thresh = Math.max(10, p.r + 4.5);
      if (Math.hypot(mx - p.sx, my - p.sy) <= thresh) {
        return p;
      }
    }
    return null;
  }

  _bindEvents() {
    const canvas = this.canvas;

    canvas.addEventListener(
      "wheel",
      (e) => {
        if (!this.viz || !this.viz.nodes || this.viz.nodes.length === 0) return;
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
        this.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, this.zoom * factor));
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
        if (Math.hypot(e.clientX - this.dragStartX, e.clientY - this.dragStartY) > 4) {
          this.dragMoved = true;
        }
        this.yaw += dx * 0.012;
        this.pitch = Math.max(-1.4, Math.min(1.4, this.pitch + dy * 0.012));
        this.requestRedraw();
        return;
      }

      const hit = this._hitTest(mx, my);
      const prevId = this.hoveredNode ? this.hoveredNode.idx : null;
      this.hoveredNode = hit;
      canvas.style.cursor = hit ? "pointer" : "grab";
      if ((hit ? hit.idx : null) !== prevId) {
        this._updateReadout(hit);
        this.requestRedraw();
      }
    });

    const endDrag = (e) => {
      if (!this.dragging) return;
      this.dragging = false;
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;

      if (!this.dragMoved && this.viz && this.viz.mode === "crispr") {
        const hit = this._hitTest(mx, my);
        if (hit && hit.nd && hit.nd.elem && typeof this.onPartnerClick === "function") {
          this.onPartnerClick(hit.nd.elem, hit.nd);
        }
      }

      canvas.style.cursor = this.hoveredNode ? "pointer" : "grab";
      try {
        if (e && e.pointerId != null) canvas.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    };

    canvas.addEventListener("pointerup", endDrag);
    canvas.addEventListener("pointercancel", endDrag);
    canvas.addEventListener("pointerleave", () => {
      if (this.hoveredNode) {
        this.hoveredNode = null;
        this._updateReadout(null);
        this.requestRedraw();
      }
    });
    canvas.addEventListener("dblclick", () => {
      this.resetView();
    });
  }

  setViz(viz) {
    this.viz = viz;
    this.hoveredNode = null;
    this.degreeMap = new Map();
    this.edgeScoreMap = new Map();

    if (viz && Array.isArray(viz.edges)) {
      for (const edge of viz.edges) {
        this.degreeMap.set(edge.a, (this.degreeMap.get(edge.a) || 0) + 1);
        this.degreeMap.set(edge.b, (this.degreeMap.get(edge.b) || 0) + 1);
        if (edge.score != null || edge.confidence != null) {
          const sc = edge.score ?? edge.confidence;
          this.edgeScoreMap.set(edge.b, sc);
        }
      }
    }
    this._updateReadout(null);
    this.requestRedraw();
  }

  setPrefs(patch = {}) {
    if (typeof patch.autoRotate === "boolean") this.prefs.autoRotate = patch.autoRotate;
    if (typeof patch.showLabels === "boolean") this.prefs.showLabels = patch.showLabels;
    if (patch.speed != null && Number.isFinite(Number(patch.speed))) {
      this.prefs.speed = Math.max(0.25, Math.min(2.5, Number(patch.speed)));
    }
    this.requestRedraw();
  }

  getPrefs() {
    return { ...this.prefs };
  }

  toggleSpin() {
    this.prefs.autoRotate = !this.prefs.autoRotate;
    this.requestRedraw();
    return this.prefs.autoRotate;
  }

  toggleLabels() {
    this.prefs.showLabels = !this.prefs.showLabels;
    this.requestRedraw();
    return this.prefs.showLabels;
  }

  resetView() {
    this.yaw = DEFAULT_YAW;
    this.pitch = DEFAULT_PITCH;
    this.zoom = 1.0;
    this.requestRedraw();
  }

  setOnPartnerClick(fn) {
    this.onPartnerClick = typeof fn === "function" ? fn : null;
  }

  exportPng(filename = "cellgemma_3d_structure.png") {
    return exportCanvasPng(this.canvas, filename);
  }

  _project(node, cx, cy, scale) {
    const cyaw = Math.cos(this.yaw);
    const syaw = Math.sin(this.yaw);
    const cp = Math.cos(this.pitch);
    const sp = Math.sin(this.pitch);

    const x1 = node.x * cyaw - node.z * syaw;
    const z1 = node.x * syaw + node.z * cyaw;
    const y2 = node.y * cp - z1 * sp;
    const z2 = node.y * sp + z1 * cp;

    const persp = 4.6 / (4.6 - z2);
    return {
      sx: cx + x1 * scale * persp,
      sy: cy + y2 * scale * persp,
      depth: z2,
      persp,
    };
  }

  _loop() {
    if (!this.visible || (typeof document !== "undefined" && document.hidden)) return;
    if (!this.dragging && this.prefs.autoRotate && !isReducedMotion()) {
      this.yaw += 0.0055 * this.prefs.speed;
    }
    this._draw();
    if (this._shouldAnimate()) {
      this._requestFrame();
    }
  }

  _draw() {
    if (!this.canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const w = this._layoutW || 290;
    const h = this._layoutH || 170;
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
    const cx = w / 2;
    const cy = h / 2;

    // Subtle ambient center glow
    const bgGrad = ctx.createRadialGradient(cx, cy, 4, cx, cy, Math.max(w, h) * 0.62);
    bgGrad.addColorStop(0, withAlpha(pal.canvasGlowA, light ? 0.07 : 0.13));
    bgGrad.addColorStop(0.65, withAlpha(pal.canvasGlowB, light ? 0.03 : 0.06));
    bgGrad.addColorStop(1, withAlpha(pal.well, 0.0));
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    if (!this.viz || !this.viz.nodes || this.viz.nodes.length === 0) {
      this.projectedNodes = [];
      ctx.fillStyle = pal.textMuted;
      ctx.font = '11.5px "JetBrains Mono", ui-monospace, monospace';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const emptyLabel =
        this.viz && this.viz.mode === "raw"
          ? "Custom perturbation prompt (no 3D graph)"
          : "No 3D structure loaded";
      ctx.fillText(emptyLabel, cx, cy);
      return;
    }

    const isCrispr = this.viz.mode === "crispr";
    const scale = Math.min(w, h) * 0.23 * this.zoom;
    const radiusScale = Math.min(1.45, Math.max(0.75, Math.sqrt(this.zoom)));

    const rawProjected = this.viz.nodes.map((nd, idx) => {
      const pr = this._project(nd, cx, cy, scale);
      const r = isCrispr
        ? (nd.isHub ? 17 : 11.5) * pr.persp * radiusScale
        : ((nd.elem || "C") === "C" ? 4.2 : 5.7) * pr.persp * radiusScale;
      return { nd, idx, ...pr, r };
    });

    const hoveredIdx = this.hoveredNode ? this.hoveredNode.idx : null;

    // Draw luminous bonds / STRING dashed spokes
    for (const edge of this.viz.edges || []) {
      const a = rawProjected[edge.a];
      const b = rawProjected[edge.b];
      if (!a || !b) continue;

      const avgDepth = (a.depth + b.depth) * 0.5;
      const isEdgeHighlighted = hoveredIdx != null && (edge.a === hoveredIdx || edge.b === hoveredIdx);
      const depthAlpha = Math.max(0.38, Math.min(0.95, 0.68 + avgDepth * 0.12));

      ctx.save();
      const strokeBond = (x1, y1, x2, y2) => {
        if (!light || isEdgeHighlighted) {
          ctx.save();
          ctx.strokeStyle = withAlpha(
            isEdgeHighlighted ? pal.action : pal.cyberCyan,
            isEdgeHighlighted ? 0.45 : depthAlpha * (edge.dashed ? 0.28 : 0.22)
          );
          ctx.lineWidth = isEdgeHighlighted ? 5.2 : edge.dashed ? 4.0 : 4.4;
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
          ctx.restore();
        }
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      };

      ctx.strokeStyle = isEdgeHighlighted
        ? pal.action
        : edge.dashed
        ? withAlpha(pal.cyberCyan, light ? depthAlpha * 0.72 : depthAlpha * 0.78)
        : withAlpha(light ? pal.textMuted : pal.lavender, light ? depthAlpha * 0.78 : depthAlpha * 0.76);
      ctx.lineWidth = isEdgeHighlighted ? 2.2 : edge.dashed ? 1.5 : 1.9;
      ctx.lineCap = "round";
      if (edge.dashed) ctx.setLineDash([4, 3]);

      if (edge.order === 2 || edge.order === 3) {
        const dx = b.sx - a.sx;
        const dy = b.sy - a.sy;
        const len = Math.hypot(dx, dy) || 1;
        const nx = (-dy / len) * 2.3;
        const ny = (dx / len) * 2.3;
        strokeBond(a.sx + nx, a.sy + ny, b.sx + nx, b.sy + ny);
        strokeBond(a.sx - nx, a.sy - ny, b.sx - nx, b.sy - ny);
        if (edge.order === 3) {
          strokeBond(a.sx, a.sy, b.sx, b.sy);
        }
      } else {
        strokeBond(a.sx, a.sy, b.sx, b.sy);
      }
      ctx.restore();
    }

    // Depth-sort nodes back-to-front
    const projected = [...rawProjected].sort((u, v) => u.depth - v.depth);
    this.projectedNodes = projected;

    const atomPalette = light ? ATOM_COLORS_LIGHT : ATOM_COLORS_DARK;
    const labelHalo = withAlpha(light ? pal.surface : pal.well, 0.9);

    for (const p of projected) {
      const isHovered = hoveredIdx === p.idx;

      if (isCrispr) {
        const isHub = Boolean(p.nd.isHub);
        const r = p.r;
        const hubColor = pal.cyberPink || pal.accent;

        if (isHub) {
          const haloR = r * (isHovered ? 2.45 : 2.15);
          const halo = ctx.createRadialGradient(p.sx, p.sy, r * 0.35, p.sx, p.sy, haloR);
          halo.addColorStop(0, withAlpha(hubColor, light ? 0.38 : 0.6));
          halo.addColorStop(0.55, withAlpha(pal.accent, light ? 0.16 : 0.24));
          halo.addColorStop(1, withAlpha(hubColor, 0.0));
          ctx.beginPath();
          ctx.arc(p.sx, p.sy, haloR, 0, Math.PI * 2);
          ctx.fillStyle = halo;
          ctx.fill();

          ctx.beginPath();
          ctx.arc(p.sx, p.sy, r, 0, Math.PI * 2);
          ctx.fillStyle = hubColor;
          ctx.fill();
          ctx.strokeStyle = isHovered ? pal.action : withAlpha(light ? pal.surface : "#ffffff", 0.72);
          ctx.lineWidth = isHovered ? 2.2 : 1.5;
          ctx.stroke();

          ctx.fillStyle = contrastInk(hubColor);
        } else {
          const haloR = r * (isHovered ? 2.2 : 1.7);
          const halo = ctx.createRadialGradient(p.sx, p.sy, r * 0.4, p.sx, p.sy, haloR);
          halo.addColorStop(0, withAlpha(isHovered ? pal.action : pal.cyberCyan, light ? 0.28 : 0.42));
          halo.addColorStop(1, withAlpha(pal.cyberCyan, 0.0));
          ctx.beginPath();
          ctx.arc(p.sx, p.sy, haloR, 0, Math.PI * 2);
          ctx.fillStyle = halo;
          ctx.fill();

          ctx.beginPath();
          ctx.arc(p.sx, p.sy, r, 0, Math.PI * 2);
          ctx.fillStyle = withAlpha(light ? pal.surface : pal.well, 0.95);
          ctx.fill();
          ctx.strokeStyle = isHovered ? pal.action : withAlpha(pal.cyberCyan, light ? 0.85 : 0.92);
          ctx.lineWidth = isHovered ? 2.3 : 1.6;
          ctx.stroke();

          ctx.fillStyle = light ? pal.heading : pal.text;
        }

        if (this.prefs.showLabels || isHovered || isHub) {
          ctx.font = `700 ${isHub ? 9.5 : 8}px "JetBrains Mono", ui-monospace, monospace`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(p.nd.elem, p.sx, p.sy + 0.5);
        }
      } else {
        const elem = p.nd.elem || "C";
        const col = atomPalette[elem] || (light ? "#334155" : pal.text);
        const r = p.r;

        if (elem !== "C" || isHovered) {
          const haloR = r * (isHovered ? 2.6 : 2.1);
          const halo = ctx.createRadialGradient(p.sx, p.sy, 0.5, p.sx, p.sy, haloR);
          halo.addColorStop(0, withAlpha(isHovered ? pal.action : col, light ? 0.3 : 0.5));
          halo.addColorStop(1, withAlpha(col, 0.0));
          ctx.beginPath();
          ctx.arc(p.sx, p.sy, haloR, 0, Math.PI * 2);
          ctx.fillStyle = halo;
          ctx.fill();
        }

        ctx.beginPath();
        ctx.arc(p.sx, p.sy, r, 0, Math.PI * 2);
        ctx.fillStyle = col;
        ctx.fill();

        ctx.strokeStyle = isHovered ? pal.action : withAlpha(light ? pal.surface : pal.well, 0.65);
        ctx.lineWidth = isHovered ? 2.0 : 0.8;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(p.sx - r * 0.26, p.sy - r * 0.26, Math.max(1.0, r * 0.3), 0, Math.PI * 2);
        ctx.fillStyle = "rgba(255, 255, 255, 0.52)";
        ctx.fill();

        if ((this.prefs.showLabels && elem !== "C") || isHovered) {
          ctx.save();
          ctx.font = '700 8.5px "JetBrains Mono", ui-monospace, monospace';
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.lineJoin = "round";
          ctx.lineWidth = 2.8;
          ctx.strokeStyle = labelHalo;
          ctx.strokeText(elem, p.sx, p.sy - r - 6);
          ctx.fillStyle = isHovered ? pal.action : light ? pal.heading : pal.text;
          ctx.fillText(elem, p.sx, p.sy - r - 6);
          ctx.restore();
        }
      }
    }

    // Compact zoom indicator when zoomed
    if (Math.abs(this.zoom - 1.0) > 0.04) {
      ctx.save();
      ctx.font = '600 9.5px "JetBrains Mono", ui-monospace, monospace';
      ctx.fillStyle = withAlpha(pal.textMuted, 0.8);
      ctx.textAlign = "right";
      ctx.textBaseline = "bottom";
      ctx.fillText(`${this.zoom.toFixed(2)}×`, w - 8, h - 6);
      ctx.restore();
    }
  }
}
