/** Theme palette utilities, visual preference engine, PNG export, and interactive 2D analytical plots. */

const NETRUNNER_FALLBACK = {
  bg: "#1e1e2e",
  bgDeep: "#11111b",
  rail: "#161624",
  well: "#11111b",
  surface: "#222236",
  surfaceRaised: "#2a2a42",
  border: "#41435c",
  borderSubtle: "rgba(56, 242, 255, 0.14)",
  text: "#cdd6f4",
  heading: "#f8e5f2",
  textMuted: "#a9b1ce",
  accent: "#a82f74",
  accentSoft: "#472543",
  action: "#fcee0a",
  cyberCyan: "#38f2ff",
  cyberPink: "#ff2e97",
  cyberYellow: "#fcee0a",
  lavender: "#b4befe",
  up: "#3ef5a7",
  down: "#ff2e97",
  warn: "#fcee0a",
  danger: "#ff3b6b",
  canvasMembrane: "rgba(56, 242, 255, 0.58)",
  canvasNucleus: "rgba(180, 190, 254, 0.48)",
  canvasGrid: "rgba(56, 242, 255, 0.085)",
  canvasGlowA: "rgba(56, 242, 255, 0.26)",
  canvasGlowB: "rgba(255, 46, 151, 0.28)",
};

const LIGHT_FALLBACK = {
  bg: "#eff1f5",
  bgDeep: "#dce0e8",
  rail: "#e6e9ef",
  well: "#dce0e8",
  surface: "#ffffff",
  surfaceRaised: "#f8f9fc",
  border: "#bcc0cc",
  borderSubtle: "rgba(168, 47, 116, 0.18)",
  text: "#4c4f69",
  heading: "#232634",
  textMuted: "#55586e",
  accent: "#a82f74",
  accentSoft: "rgba(168, 47, 116, 0.12)",
  action: "#832358",
  cyberCyan: "#02679c",
  cyberPink: "#a82f74",
  cyberYellow: "#8b5002",
  lavender: "#6372e8",
  up: "#1b6948",
  down: "#c20f35",
  warn: "#8b5002",
  danger: "#c20f35",
  canvasMembrane: "rgba(168, 47, 116, 0.58)",
  canvasNucleus: "rgba(99, 114, 232, 0.5)",
  canvasGrid: "rgba(114, 135, 253, 0.12)",
  canvasGlowA: "rgba(2, 103, 156, 0.16)",
  canvasGlowB: "rgba(168, 47, 116, 0.16)",
};

export const LIGHT_THEMES = new Set(["latte", "paper", "light"]);
export const VALID_THEMES = new Set([
  "mocha",
  "latte",
  "obsidian",
  "paper",
  "netrunner",
  "crimson",
  "synth",
  "ice",
  "toxic",
  "light",
]);
export const VALID_CORNERS = new Set(["chamfer", "sharp", "soft"]);
export const VALID_LABEL_MODES = new Set(["featured", "dense", "off"]);

export const CUSTOM_COLOR_VARS = ["--accent", "--action", "--cyber-cyan", "--up", "--down"];

const CUSTOM_COLOR_ALIASES = {
  "--accent": "--accent",
  accent: "--accent",
  "--action": "--action",
  action: "--action",
  "--cyber-cyan": "--cyber-cyan",
  cyberCyan: "--cyber-cyan",
  cyan: "--cyber-cyan",
  "--up": "--up",
  up: "--up",
  "--down": "--down",
  down: "--down",
};

export const DEFAULT_DIAG_PREFS = Object.freeze({
  labelMode: "featured",
  showReticles: true,
  autoRotate: true,
  animSpeed: 1.0,
});

export const DEFAULT_VISUAL_PREFS = Object.freeze({
  theme: "netrunner",
  corners: "chamfer",
  scanlines: "on",
  grid: "on",
  reducedMotion: "off",
  glowScale: 1.0,
  customColors: {},
  diagPrefs: { ...DEFAULT_DIAG_PREFS },
});

let _cachedPalette = null;
let _cachedKey = "";
let _cachedAt = 0;

function safeStorageGet(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeStorageSet(key, val) {
  try {
    localStorage.setItem(key, val);
  } catch {
    // ignore storage errors in restricted environments
  }
}

function safeStorageRemove(key) {
  try {
    localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function isLightTheme() {
  const root = document.documentElement;
  const body = document.body;
  return (
    LIGHT_THEMES.has(root.dataset.theme) ||
    root.classList.contains("theme-light") ||
    Boolean(body && body.classList.contains("theme-light"))
  );
}

export function isReducedMotion() {
  const root = document.documentElement;
  if (root && root.dataset.reducedMotion === "on") return true;
  return false;
}

export function invalidateThemePalette() {
  _cachedPalette = null;
  _cachedKey = "";
  _cachedAt = 0;
}

if (typeof window !== "undefined") {
  window.addEventListener("themechange", invalidateThemePalette);
  window.addEventListener("load", invalidateThemePalette);
}

/**
 * Parse a hex (#rgb, #rgba, #rrggbb, #rrggbbaa) or rgb()/rgba() string into [r, g, b].
 */
export function parseColorToRgb(colorStr, fallback = [56, 242, 255]) {
  if (!colorStr || typeof colorStr !== "string") return fallback;
  const s = colorStr.trim();

  if (s.startsWith("#")) {
    const hex = s.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
        return [r, g, b];
      }
    } else if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
        return [r, g, b];
      }
    }
    return fallback;
  }

  const m = s.match(/^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)/i);
  if (m) {
    const r = Math.max(0, Math.min(255, Math.round(Number(m[1]))));
    const g = Math.max(0, Math.min(255, Math.round(Number(m[2]))));
    const b = Math.max(0, Math.min(255, Math.round(Number(m[3]))));
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      return [r, g, b];
    }
  }

  return fallback;
}

/**
 * Convert any hex or rgb()/rgba() string into lowercase 6-digit #rrggbb for <input type="color">.
 */
export function rgbToHex(colorStr, fallback = "#38f2ff") {
  const fbRgb = parseColorToRgb(fallback, [56, 242, 255]);
  const [r, g, b] = parseColorToRgb(colorStr, fbRgb);
  const toHex = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toLowerCase();
}

/**
 * Convert any hex or rgb/rgba color string to an rgba(r, g, b, alpha) CSS string.
 */
export function withAlpha(colorStr, alpha, fallback = [56, 242, 255]) {
  const [r, g, b] = parseColorToRgb(colorStr, fallback);
  const a = Math.max(0, Math.min(1, Number(alpha)));
  return `rgba(${r}, ${g}, ${b}, ${Number.isFinite(a) ? a.toFixed(3) : "1"})`;
}

/**
 * Pick high-contrast ink color (#0b0e18 or #f8fafc) for text placed on a given background color.
 */
export function contrastInk(colorStr) {
  const [r, g, b] = parseColorToRgb(colorStr, [30, 30, 46]);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.58 ? "#0b0e18" : "#f8fafc";
}

function normalizeCustomColors(raw) {
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [k, v] of Object.entries(raw)) {
    const canonical = CUSTOM_COLOR_ALIASES[k];
    if (!canonical || typeof v !== "string" || !v.trim()) continue;
    out[canonical] = rgbToHex(v.trim());
  }
  return out;
}

function normalizeDiagPrefs(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const labelMode = VALID_LABEL_MODES.has(src.labelMode) ? src.labelMode : DEFAULT_DIAG_PREFS.labelMode;
  const showReticles = typeof src.showReticles === "boolean" ? src.showReticles : DEFAULT_DIAG_PREFS.showReticles;
  const autoRotate = typeof src.autoRotate === "boolean" ? src.autoRotate : DEFAULT_DIAG_PREFS.autoRotate;
  const parsedSpeed = Number(src.animSpeed);
  const animSpeed = Number.isFinite(parsedSpeed)
    ? Math.max(0.25, Math.min(2.5, Math.round(parsedSpeed * 100) / 100))
    : DEFAULT_DIAG_PREFS.animSpeed;
  return { labelMode, showReticles, autoRotate, animSpeed };
}

/**
 * Read persisted visual & diagram preferences from localStorage with safe defaults.
 */
export function getVisualPrefs() {
  const rawTheme = String(safeStorageGet("cg_theme") || document.documentElement?.dataset?.theme || "netrunner")
    .trim()
    .toLowerCase();
  const theme = VALID_THEMES.has(rawTheme) ? rawTheme : DEFAULT_VISUAL_PREFS.theme;

  const rawCorners = String(safeStorageGet("cg_corners") || DEFAULT_VISUAL_PREFS.corners)
    .trim()
    .toLowerCase();
  const corners = VALID_CORNERS.has(rawCorners) ? rawCorners : DEFAULT_VISUAL_PREFS.corners;

  const rawScanlines = String(safeStorageGet("cg_scanlines") || DEFAULT_VISUAL_PREFS.scanlines)
    .trim()
    .toLowerCase();
  const scanlines = rawScanlines === "off" ? "off" : "on";

  const rawGrid = String(safeStorageGet("cg_grid") || DEFAULT_VISUAL_PREFS.grid)
    .trim()
    .toLowerCase();
  const grid = rawGrid === "off" ? "off" : "on";

  const rawMotion = String(safeStorageGet("cg_reduced_motion") || DEFAULT_VISUAL_PREFS.reducedMotion)
    .trim()
    .toLowerCase();
  const reducedMotion = rawMotion === "on" ? "on" : "off";

  const rawGlow = safeStorageGet("cg_glow_scale");
  const parsedGlow = rawGlow != null && rawGlow !== "" ? Number(rawGlow) : DEFAULT_VISUAL_PREFS.glowScale;
  const glowScale = Number.isFinite(parsedGlow)
    ? Math.max(0, Math.min(1.5, Math.round(parsedGlow * 100) / 100))
    : DEFAULT_VISUAL_PREFS.glowScale;

  let customColors = {};
  const rawColors = safeStorageGet("cg_custom_colors");
  if (rawColors) {
    try {
      customColors = normalizeCustomColors(JSON.parse(rawColors));
    } catch {
      customColors = {};
    }
  }

  let diagPrefs = { ...DEFAULT_DIAG_PREFS };
  const rawDiag = safeStorageGet("cg_diag_prefs");
  if (rawDiag) {
    try {
      diagPrefs = normalizeDiagPrefs(JSON.parse(rawDiag));
    } catch {
      diagPrefs = { ...DEFAULT_DIAG_PREFS };
    }
  }

  return {
    theme,
    corners,
    scanlines,
    grid,
    reducedMotion,
    glowScale,
    customColors,
    diagPrefs,
  };
}

/**
 * Apply visual & diagram preferences to :root, persist to localStorage, invalidate palette cache, and notify listeners.
 */
export function applyVisualPrefs(prefs = {}, { persist = true, emit = true } = {}) {
  const cur = getVisualPrefs();
  const nextThemeRaw = prefs.theme != null ? String(prefs.theme).trim().toLowerCase() : cur.theme;
  const theme = VALID_THEMES.has(nextThemeRaw) ? nextThemeRaw : cur.theme;

  const nextCornersRaw = prefs.corners != null ? String(prefs.corners).trim().toLowerCase() : cur.corners;
  const corners = VALID_CORNERS.has(nextCornersRaw) ? nextCornersRaw : cur.corners;

  const scanlines =
    prefs.scanlines != null
      ? prefs.scanlines === "off" || prefs.scanlines === false
        ? "off"
        : "on"
      : cur.scanlines;

  const grid =
    prefs.grid != null ? (prefs.grid === "off" || prefs.grid === false ? "off" : "on") : cur.grid;

  const reducedMotion =
    prefs.reducedMotion != null
      ? prefs.reducedMotion === "on" || prefs.reducedMotion === true
        ? "on"
        : "off"
      : cur.reducedMotion;

  const parsedGlow = prefs.glowScale != null ? Number(prefs.glowScale) : cur.glowScale;
  const glowScale = Number.isFinite(parsedGlow)
    ? Math.max(0, Math.min(1.5, Math.round(parsedGlow * 100) / 100))
    : cur.glowScale;

  let customColors;
  if (prefs.customColors === null) {
    customColors = {};
  } else if (prefs.customColors && typeof prefs.customColors === "object") {
    customColors = normalizeCustomColors(prefs.customColors);
  } else {
    customColors = { ...cur.customColors };
  }

  const diagPrefs =
    prefs.diagPrefs && typeof prefs.diagPrefs === "object"
      ? normalizeDiagPrefs({ ...cur.diagPrefs, ...prefs.diagPrefs })
      : { ...cur.diagPrefs };

  const root = document.documentElement;
  if (root) {
    const isLight = LIGHT_THEMES.has(theme);
    root.dataset.theme = theme;
    root.dataset.corners = corners;
    root.dataset.scanlines = scanlines;
    root.dataset.grid = grid;
    root.dataset.reducedMotion = reducedMotion;
    root.classList.toggle("theme-light", isLight);
    root.classList.toggle("theme-dark", !isLight);
    root.style.setProperty("--glow-scale", String(glowScale));

    for (const cssVar of CUSTOM_COLOR_VARS) {
      if (customColors[cssVar]) {
        root.style.setProperty(cssVar, customColors[cssVar]);
      } else {
        root.style.removeProperty(cssVar);
      }
    }

    if (document.body) {
      document.body.classList.toggle("theme-light", isLight);
      document.body.classList.toggle("theme-dark", !isLight);
    }
  }

  if (persist) {
    safeStorageSet("cg_theme", theme);
    safeStorageSet("cg_corners", corners);
    safeStorageSet("cg_scanlines", scanlines);
    safeStorageSet("cg_grid", grid);
    safeStorageSet("cg_reduced_motion", reducedMotion);
    safeStorageSet("cg_glow_scale", String(glowScale));
    if (Object.keys(customColors).length > 0) {
      safeStorageSet("cg_custom_colors", JSON.stringify(customColors));
    } else {
      safeStorageRemove("cg_custom_colors");
    }
    safeStorageSet("cg_diag_prefs", JSON.stringify(diagPrefs));
  }

  const merged = {
    theme,
    corners,
    scanlines,
    grid,
    reducedMotion,
    glowScale,
    customColors,
    diagPrefs,
  };

  invalidateThemePalette();

  if (emit && typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("themechange", { detail: merged }));
    window.dispatchEvent(new CustomEvent("visualprefschange", { detail: merged }));
  }

  return merged;
}

/**
 * Read live theme CSS custom properties from :root with Netrunner / Light fallbacks.
 */
export function readThemePalette(force = false) {
  const root = document.documentElement;
  const body = document.body;
  const light = isLightTheme();
  const theme = root.dataset.theme || (light ? "light" : "netrunner");
  const inlineKey = root ? root.style.cssText : "";
  const key = `${theme}|${root.className}|${body ? body.className : ""}|${inlineKey}`;
  const now = performance.now();

  if (!force && _cachedPalette && _cachedKey === key) {
    return _cachedPalette;
  }

  const cs = getComputedStyle(root);
  const fb = light ? LIGHT_FALLBACK : NETRUNNER_FALLBACK;
  const read = (cssVar, fallback) => {
    const v = cs.getPropertyValue(cssVar).trim();
    return v || fallback;
  };

  const wellVal = read("--well", fb.well);
  const bgVal = read("--bg", fb.bg);

  const palette = {
    theme,
    isLight: light,
    bg: bgVal,
    bgDeep: read("--bg-deep", wellVal || bgVal || fb.bgDeep),
    rail: read("--rail", fb.rail),
    well: wellVal,
    surface: read("--surface", fb.surface),
    surfaceRaised: read("--surface-raised", fb.surfaceRaised),
    border: read("--border", fb.border),
    borderSubtle: read("--border-subtle", fb.borderSubtle),
    text: read("--text", fb.text),
    heading: read("--heading", fb.heading),
    textMuted: read("--text-muted", fb.textMuted),
    accent: read("--accent", fb.accent),
    accentSoft: read("--accent-soft", fb.accentSoft),
    action: read("--action", fb.action),
    cyberCyan: read("--cyber-cyan", fb.cyberCyan),
    cyberPink: read("--cyber-pink", fb.cyberPink),
    cyberYellow: read("--cyber-yellow", fb.cyberYellow),
    lavender: read("--lavender", fb.lavender),
    up: read("--up", fb.up),
    down: read("--down", fb.down),
    warn: read("--warn", fb.warn),
    danger: read("--danger", fb.danger),
    canvasMembrane: read("--canvas-membrane", fb.canvasMembrane),
    canvasNucleus: read("--canvas-nucleus", fb.canvasNucleus),
    canvasGrid: read("--canvas-grid", fb.canvasGrid),
    canvasGlowA: read("--canvas-glow-a", fb.canvasGlowA),
    canvasGlowB: read("--canvas-glow-b", fb.canvasGlowB),
  };

  _cachedPalette = palette;
  _cachedKey = key;
  _cachedAt = now;
  return palette;
}

/**
 * Export any HTMLCanvasElement as a crisp PNG with a solid theme-matched background.
 */
export function exportCanvasPng(canvas, filename = "cellgemma_diagram.png", bgFallback = null) {
  if (!canvas || !canvas.width || !canvas.height) return false;
  const pal = readThemePalette(true);
  const bg = bgFallback || pal.bgDeep || pal.well || pal.bg || "#11111b";
  const safeName = String(filename || "cellgemma_diagram.png").endsWith(".png")
    ? String(filename)
    : `${filename}.png`;

  const off = document.createElement("canvas");
  off.width = canvas.width;
  off.height = canvas.height;
  const octx = off.getContext("2d");
  if (!octx) return false;

  octx.fillStyle = bg;
  octx.fillRect(0, 0, off.width, off.height);
  octx.drawImage(canvas, 0, 0);

  const triggerDownload = (href, revoke = false) => {
    const a = document.createElement("a");
    a.href = href;
    a.download = safeName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    if (revoke) {
      setTimeout(() => URL.revokeObjectURL(href), 1500);
    }
  };

  if (typeof off.toBlob === "function") {
    off.toBlob((blob) => {
      if (blob) {
        triggerDownload(URL.createObjectURL(blob), true);
      } else {
        triggerDownload(off.toDataURL("image/png"), false);
      }
    }, "image/png");
  } else {
    triggerDownload(off.toDataURL("image/png"), false);
  }
  return true;
}

function drawCrispLabel(ctx, text, x, y, textColor, haloColor, align = "left") {
  ctx.save();
  ctx.textAlign = align;
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.lineWidth = 3.2;
  ctx.strokeStyle = haloColor;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = textColor;
  ctx.fillText(text, x, y);
  ctx.restore();
}

function positionTooltip(tooltipEl, containerEl, mx, my, estW = 240, estH = 110) {
  if (!tooltipEl || !containerEl) return;
  const crect = containerEl.getBoundingClientRect();
  const tw = tooltipEl.offsetWidth || estW;
  const th = tooltipEl.offsetHeight || estH;
  const tx = Math.min(Math.max(8, crect.width - tw - 8), Math.max(8, mx + 14));
  const ty = Math.min(Math.max(8, crect.height - th - 8), Math.max(8, my - 12));
  tooltipEl.style.left = `${tx}px`;
  tooltipEl.style.top = `${ty}px`;
}

/**
 * Interactive Volcano / Baseline vs. Shift Plot controller.
 */
export function createVolcanoPlot(canvas, tooltipEl = null, initialOptions = {}) {
  const opts = {
    yMode: initialOptions.yMode || "lfc", // "lfc" | "residual" | "z"
    colorMode: initialOptions.colorMode || "direction", // "direction" | "compartment"
    labelCount: initialOptions.labelCount != null ? Number(initialOptions.labelCount) : 8,
    searchQuery: initialOptions.searchQuery || "",
    onPointClick: typeof initialOptions.onPointClick === "function" ? initialOptions.onPointClick : null,
  };

  let entries = [];
  let renderedPoints = [];
  let hoveredPoint = null;
  let selectedGene = null;

  // Viewport transform in normalized plot coordinates (0..1)
  let zoom = 1.0;
  let panX = 0; // pixel offset
  let panY = 0; // pixel offset
  let dragging = false;
  let dragMoved = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let lastX = 0;
  let lastY = 0;

  let plotGeom = { pad: { l: 56, r: 24, t: 22, b: 38 }, pw: 600, ph: 230, w: 760, h: 290 };

  function yValueOf(e) {
    if (opts.yMode === "residual" || opts.yMode === "z") {
      return Number(e.residual ?? e.lfc ?? 0);
    }
    return Number(e.lfc ?? 0);
  }

  function pointColor(e, pal) {
    if (opts.colorMode === "compartment") {
      const loc = String(e.loc || "").toLowerCase();
      if (loc === "nucleus") return pal.lavender;
      if (loc === "surface") return pal.cyberCyan;
      if (loc === "cytoplasm") return pal.up;
      return pal.action;
    }
    const isUp = String(e.sym || "").startsWith("+") || yValueOf(e) >= 0;
    return isUp ? pal.up : pal.down;
  }

  function clampPan() {
    if (zoom <= 1.001) {
      panX = 0;
      panY = 0;
      return;
    }
    const maxPx = plotGeom.pw * (zoom - 1) * 0.75 + 60;
    const maxPy = plotGeom.ph * (zoom - 1) * 0.75 + 60;
    panX = Math.max(-maxPx, Math.min(maxPx, panX));
    panY = Math.max(-maxPy, Math.min(maxPy, panY));
  }

  function draw() {
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(320, Math.round(rect.width || 760));
    const h = Math.max(240, Math.round(rect.height || 290));
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const pal = readThemePalette();
    const gridCol = withAlpha(pal.canvasGrid, pal.isLight ? 0.14 : 0.16);
    const axisCol = withAlpha(pal.border, pal.isLight ? 0.42 : 0.48);
    const zeroCol = withAlpha(pal.cyberCyan, pal.isLight ? 0.42 : 0.46);
    const textCol = pal.textMuted;
    const labelCol = pal.isLight ? pal.heading : pal.text;
    const haloCol = withAlpha(pal.isLight ? pal.surface : pal.well, 0.92);

    const pad = { l: 56, r: 24, t: 22, b: 38 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    plotGeom = { pad, pw, ph, w, h };

    renderedPoints = [];

    if (!entries || entries.length === 0) {
      ctx.fillStyle = textCol;
      ctx.font = '12.5px "JetBrains Mono", ui-monospace, monospace';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("Run a prediction to visualize Baseline Expression vs. Predicted Shift", w / 2, h / 2);
      return;
    }

    const maxBase = Math.max(1.0, ...entries.map((e) => Number(e.base_expr || 0)));
    const maxAbsY = Math.max(0.5, ...entries.map((e) => Math.abs(yValueOf(e))));

    const cx = pad.l + pw * 0.5;
    const cy = pad.t + ph * 0.5;

    const baseX = (b) => pad.l + (b / maxBase) * pw;
    const baseY = (yv) => pad.t + ph * 0.5 - (yv / (maxAbsY * 1.12)) * (ph * 0.5);

    const xOf = (b) => cx + (baseX(b) - cx) * zoom + panX;
    const yOf = (yv) => cy + (baseY(yv) - cy) * zoom + panY;

    // Clipped plot interior
    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    // Subtle telemetry gridlines
    ctx.strokeStyle = gridCol;
    ctx.lineWidth = 1;
    for (const frac of [-1, -0.5, 0.5, 1]) {
      const gy = Math.round(yOf(frac * maxAbsY)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(w - pad.r, gy);
      ctx.stroke();
    }
    for (let i = 1; i <= 4; i++) {
      const gx = Math.round(xOf((maxBase * i) / 4)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, h - pad.b);
      ctx.stroke();
    }

    // Zero dashed reference line
    ctx.save();
    ctx.strokeStyle = zeroCol;
    ctx.lineWidth = 1.1;
    ctx.setLineDash([5, 4]);
    const yZero = Math.round(yOf(0)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(pad.l, yZero);
    ctx.lineTo(w - pad.r, yZero);
    ctx.stroke();
    ctx.restore();

    // Hover crosshairs inside plot
    if (hoveredPoint) {
      ctx.save();
      ctx.strokeStyle = withAlpha(pal.action, 0.35);
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hoveredPoint.px, pad.t);
      ctx.lineTo(hoveredPoint.px, h - pad.b);
      ctx.moveTo(pad.l, hoveredPoint.py);
      ctx.lineTo(w - pad.r, hoveredPoint.py);
      ctx.stroke();
      ctx.restore();
    }

    const q = String(opts.searchQuery || "").trim().toUpperCase();
    const matchedEntries = [];

    // Draw scatter points
    for (const e of entries) {
      const yv = yValueOf(e);
      const px = xOf(Number(e.base_expr || 0));
      const py = yOf(yv);
      const col = pointColor(e, pal);
      const mag = Math.min(1, Math.abs(yv) / maxAbsY);
      const r = 3.0 + mag * 1.9;
      const geneUpper = String(e.gene || "").toUpperCase();
      const symUpper = String(e.sym || "").toUpperCase();
      const isMatch = Boolean(q && (geneUpper.includes(q) || symUpper.includes(q)));
      const isSelected = Boolean(selectedGene && geneUpper === selectedGene);
      const isHovered = Boolean(hoveredPoint && hoveredPoint.entry && hoveredPoint.entry.gene === e.gene);

      if (px >= pad.l - 12 && px <= w - pad.r + 12 && py >= pad.t - 12 && py <= h - pad.b + 12) {
        renderedPoints.push({ px, py, r, entry: e, yv, col });
      }
      if (isMatch) matchedEntries.push({ e, px, py, r, col });

      const dimmed = Boolean(q && !isMatch && !isHovered && !isSelected);
      const fillAlpha = dimmed ? 0.2 : pal.isLight ? 0.85 : 0.88;

      if (!dimmed && (mag > 0.35 || isMatch || isHovered || isSelected)) {
        ctx.beginPath();
        ctx.arc(px, py, r * (isMatch || isHovered ? 2.7 : 2.1), 0, Math.PI * 2);
        ctx.fillStyle = withAlpha(col, isMatch || isHovered ? 0.34 : pal.isLight ? 0.16 : 0.25);
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(px, py, isMatch || isHovered || isSelected ? r + 1.1 : r, 0, Math.PI * 2);
      ctx.fillStyle = withAlpha(col, fillAlpha);
      ctx.fill();

      if (isMatch || isSelected || isHovered) {
        ctx.beginPath();
        ctx.arc(px, py, r + 3.6, 0, Math.PI * 2);
        ctx.strokeStyle = isMatch ? pal.cyberYellow || pal.action : pal.isLight ? pal.heading : "#ffffff";
        ctx.lineWidth = isMatch || isHovered ? 1.8 : 1.3;
        ctx.stroke();
      }
    }

    // Labels: top N by |yValue| + search matches + selected + hovered
    const labelLimit = Math.max(0, Math.min(20, Math.round(Number(opts.labelCount ?? 8))));
    const topLabeled =
      labelLimit > 0
        ? [...entries].sort((a, b) => Math.abs(yValueOf(b)) - Math.abs(yValueOf(a))).slice(0, labelLimit)
        : [];

    const toLabel = [];
    const seen = new Set();
    const pushLabel = (e, priority = false) => {
      if (!e || seen.has(e.gene)) return;
      seen.add(e.gene);
      toLabel.push({ e, priority });
    };

    if (hoveredPoint?.entry) pushLabel(hoveredPoint.entry, true);
    if (selectedGene) {
      const sel = entries.find((x) => String(x.gene || "").toUpperCase() === selectedGene);
      if (sel) pushLabel(sel, true);
    }
    for (const m of matchedEntries.slice(0, 8)) pushLabel(m.e, true);
    for (const e of topLabeled) pushLabel(e, false);

    ctx.font = '700 10px "JetBrains Mono", ui-monospace, monospace';
    const placed = [];
    for (const { e, priority } of toLabel) {
      const px = xOf(Number(e.base_expr || 0));
      let py = yOf(yValueOf(e));
      if (px < pad.l - 4 || px > w - pad.r + 4 || py < pad.t - 4 || py > h - pad.b + 4) continue;

      const col = pointColor(e, pal);
      if (!priority) {
        ctx.beginPath();
        ctx.arc(px, py, 5.2, 0, Math.PI * 2);
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }

      const nearRight = px > w - pad.r - 78;
      const lx = nearRight ? px - 8 : px + 8;
      const align = nearRight ? "right" : "left";

      for (const prev of placed) {
        if (Math.abs(prev.x - lx) < 58 && Math.abs(prev.y - py) < 12) {
          py += py <= prev.y ? -12 : 12;
        }
      }
      py = Math.max(pad.t + 8, Math.min(h - pad.b - 8, py));
      placed.push({ x: lx, y: py });

      drawCrispLabel(ctx, e.sym || e.gene, lx, py, priority ? pal.action : labelCol, haloCol, align);
    }

    ctx.restore(); // end clip

    // Axes frame
    ctx.strokeStyle = axisCol;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(pad.l, pad.t);
    ctx.lineTo(pad.l, h - pad.b);
    ctx.lineTo(w - pad.r, h - pad.b);
    ctx.stroke();

    // Axis ticks & captions
    ctx.fillStyle = textCol;
    ctx.font = '10px "JetBrains Mono", ui-monospace, monospace';
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (const frac of [-1, -0.5, 0, 0.5, 1]) {
      const val = frac * maxAbsY;
      const gy = yOf(val);
      if (gy >= pad.t - 4 && gy <= h - pad.b + 4) {
        ctx.fillText(val.toFixed(2), pad.l - 7, gy);
      }
    }

    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (let i = 0; i <= 4; i++) {
      const bVal = (maxBase * i) / 4;
      const gx = xOf(bVal);
      if (gx >= pad.l - 4 && gx <= w - pad.r + 4) {
        ctx.fillText(bVal.toFixed(1), gx, h - pad.b + 5);
      }
    }

    const yCaption = opts.yMode === "residual" || opts.yMode === "z" ? "Stage 2 Residual" : "Predicted LFC";
    ctx.fillText(`Baseline Expression vs. ${yCaption}${zoom > 1.02 ? ` · ${zoom.toFixed(1)}×` : ""}`, pad.l + pw * 0.5, h - 15);

    // Subtle legend when coloring by compartment
    if (opts.colorMode === "compartment") {
      const items = [
        { label: "Nucleus", col: pal.lavender },
        { label: "Surface", col: pal.cyberCyan },
        { label: "Cytoplasm", col: pal.up },
      ];
      ctx.font = '600 9.5px "JetBrains Mono", ui-monospace, monospace';
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      let lx = w - pad.r - 205;
      const ly = pad.t + 8;
      for (const it of items) {
        ctx.beginPath();
        ctx.arc(lx, ly, 3.2, 0, Math.PI * 2);
        ctx.fillStyle = it.col;
        ctx.fill();
        ctx.fillStyle = textCol;
        ctx.fillText(it.label, lx + 6, ly);
        lx += 68;
      }
    }
  }

  function updateHover(mx, my) {
    let best = null;
    let bestD = 14;
    for (const pt of renderedPoints) {
      const d = Math.hypot(mx - pt.px, my - pt.py);
      if (d < bestD) {
        bestD = d;
        best = pt;
      }
    }
    const prevGene = hoveredPoint?.entry?.gene || null;
    hoveredPoint = best;

    if (canvas) {
      canvas.style.cursor = dragging ? "grabbing" : best ? "pointer" : zoom > 1.01 ? "grab" : "crosshair";
    }

    if (best && tooltipEl) {
      const e = best.entry;
      const isUp = String(e.sym || "").startsWith("+");
      const dirClass = isUp ? "up-text" : "down-text";
      const lfc = Number(e.lfc ?? 0);
      const res = Number(e.residual ?? 0);
      tooltipEl.innerHTML = `
        <div style="display:flex;justify-content:space-between;gap:10px;">
          <strong class="${dirClass}" style="font-family:monospace;">${escapeHtml(e.sym || e.gene)}</strong>
          <span style="opacity:0.75;font-size:11px;">${escapeHtml(e.loc || "cell")}</span>
        </div>
        <div style="font-weight:600;margin-top:2px;">${escapeHtml(e.nick || e.gene)}</div>
        <div style="font-family:monospace;font-size:11px;margin-top:4px;opacity:0.92;">
          Ctrl ${Number(e.ctrl_expr ?? 0).toFixed(2)} · Base ${Number(e.base_expr ?? 0).toFixed(2)} · Pred ${Number(e.pred_expr ?? 0).toFixed(2)}
        </div>
        <div style="font-family:monospace;font-size:11px;opacity:0.9;">
          LFC ${lfc >= 0 ? "+" : ""}${lfc.toFixed(3)} · Res ${res >= 0 ? "+" : ""}${res.toFixed(3)}
        </div>
      `;
      tooltipEl.classList.remove("hidden");
      positionTooltip(tooltipEl, tooltipEl.offsetParent || canvas.parentElement, mx, my);
    } else if (tooltipEl) {
      tooltipEl.classList.add("hidden");
    }

    if (prevGene !== (best?.entry?.gene || null)) {
      draw();
    }
  }

  if (canvas) {
    canvas.addEventListener(
      "wheel",
      (e) => {
        if (!entries.length) return;
        e.preventDefault();
        const rect = canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
        const nextZoom = Math.max(0.6, Math.min(8.0, zoom * factor));
        const cx = plotGeom.pad.l + plotGeom.pw * 0.5;
        const cy = plotGeom.pad.t + plotGeom.ph * 0.5;
        const ratio = nextZoom / zoom;
        panX = mx - cx - (mx - cx - panX) * ratio;
        panY = my - cy - (my - cy - panY) * ratio;
        zoom = nextZoom;
        clampPan();
        draw();
      },
      { passive: false }
    );

    canvas.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      dragging = true;
      dragMoved = false;
      dragStartX = e.clientX;
      dragStartY = e.clientY;
      lastX = e.clientX;
      lastY = e.clientY;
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
      if (dragging) {
        const dx = e.clientX - lastX;
        const dy = e.clientY - lastY;
        lastX = e.clientX;
        lastY = e.clientY;
        if (Math.hypot(e.clientX - dragStartX, e.clientY - dragStartY) > 4) {
          dragMoved = true;
        }
        if (dragMoved) {
          panX += dx;
          panY += dy;
          clampPan();
          draw();
          return;
        }
      }
      updateHover(mx, my);
    });

    const endDrag = (e) => {
      if (!dragging) return;
      dragging = false;
      if (!dragMoved && hoveredPoint?.entry) {
        selectedGene = String(hoveredPoint.entry.gene || "").toUpperCase();
        if (typeof opts.onPointClick === "function") {
          opts.onPointClick(hoveredPoint.entry);
        }
        draw();
      }
      if (canvas) {
        canvas.style.cursor = hoveredPoint ? "pointer" : zoom > 1.01 ? "grab" : "crosshair";
      }
      try {
        if (e && e.pointerId != null) canvas.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    };

    canvas.addEventListener("pointerup", endDrag);
    canvas.addEventListener("pointercancel", endDrag);
    canvas.addEventListener("pointerleave", () => {
      hoveredPoint = null;
      if (tooltipEl) tooltipEl.classList.add("hidden");
      draw();
    });
    canvas.addEventListener("dblclick", () => {
      zoom = 1.0;
      panX = 0;
      panY = 0;
      draw();
    });
  }

  return {
    setData(newEntries) {
      entries = Array.isArray(newEntries) ? newEntries : [];
      hoveredPoint = null;
      if (tooltipEl) tooltipEl.classList.add("hidden");
      draw();
    },
    setOptions(patch = {}) {
      if (patch.yMode != null) opts.yMode = patch.yMode;
      if (patch.colorMode != null) opts.colorMode = patch.colorMode;
      if (patch.labelCount != null) opts.labelCount = Math.max(0, Math.min(20, Number(patch.labelCount)));
      if (patch.searchQuery != null) opts.searchQuery = String(patch.searchQuery);
      if (typeof patch.onPointClick === "function") opts.onPointClick = patch.onPointClick;
      draw();
    },
    getOptions() {
      return { ...opts };
    },
    highlightGene(symbol) {
      selectedGene = symbol ? String(symbol).replace(/^[+-]/, "").trim().toUpperCase() : null;
      draw();
    },
    resetView() {
      zoom = 1.0;
      panX = 0;
      panY = 0;
      draw();
    },
    resetAll() {
      zoom = 1.0;
      panX = 0;
      panY = 0;
      opts.yMode = "lfc";
      opts.colorMode = "direction";
      opts.labelCount = 8;
      opts.searchQuery = "";
      selectedGene = null;
      hoveredPoint = null;
      if (tooltipEl) tooltipEl.classList.add("hidden");
      draw();
    },
    redraw: draw,
    resize: draw,
    exportPng(filename = "cellgemma_volcano_plot.png") {
      return exportCanvasPng(canvas, filename);
    },
  };
}

/**
 * Backward-compatible one-shot Volcano / Shift Plot wrapper.
 */
export function drawVolcanoPlot(canvas, entries) {
  if (!canvas) return;
  if (!canvas.__cgVolcanoCtrl) {
    canvas.__cgVolcanoCtrl = createVolcanoPlot(canvas, document.getElementById("volcano-tooltip"));
  }
  canvas.__cgVolcanoCtrl.setData(entries);
}

const COMPARE_CATEGORIES = ["shared_up", "shared_down", "opposite", "a_only", "b_only"];
const COMPARE_CATEGORY_LABELS = {
  shared_up: "Shared +UP",
  shared_down: "Shared −DOWN",
  opposite: "Opposite Sign",
  a_only: "Run A Only",
  b_only: "Run B Only",
};

/**
 * Interactive Run A vs Run B Compare Scatter controller.
 */
export function createCompareScatter(canvas, tooltipEl = null, initialOptions = {}) {
  const opts = {
    labelCount: initialOptions.labelCount != null ? Number(initialOptions.labelCount) : 7,
    onPointClick: typeof initialOptions.onPointClick === "function" ? initialOptions.onPointClick : null,
  };

  let scatter = [];
  let labelA = "Run A";
  let labelB = "Run B";
  let activeCats = new Set(COMPARE_CATEGORIES);
  let renderedPoints = [];
  let hoveredPoint = null;

  let zoom = 1.0;
  let panX = 0;
  let panY = 0;
  let dragging = false;
  let dragMoved = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let lastX = 0;
  let lastY = 0;

  let plotGeom = { pad: { l: 50, r: 20, t: 16, b: 36 }, pw: 470, ph: 208, w: 540, h: 260 };

  function clampPan() {
    if (zoom <= 1.001) {
      panX = 0;
      panY = 0;
      return;
    }
    const maxPx = plotGeom.pw * (zoom - 1) * 0.75 + 60;
    const maxPy = plotGeom.ph * (zoom - 1) * 0.75 + 60;
    panX = Math.max(-maxPx, Math.min(maxPx, panX));
    panY = Math.max(-maxPy, Math.min(maxPy, panY));
  }

  function draw() {
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(280, Math.round(rect.width || 540));
    const h = Math.max(220, Math.round(rect.height || 260));
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const pal = readThemePalette();
    const textCol = pal.textMuted;
    const gridCol = withAlpha(pal.canvasGrid, pal.isLight ? 0.14 : 0.16);
    const axisCol = withAlpha(pal.border, pal.isLight ? 0.42 : 0.48);
    const diagCol = withAlpha(pal.cyberCyan, pal.isLight ? 0.36 : 0.4);
    const labelCol = pal.isLight ? pal.heading : pal.text;
    const haloCol = withAlpha(pal.isLight ? pal.surface : pal.well, 0.92);

    const pad = { l: 50, r: 20, t: 16, b: 36 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    plotGeom = { pad, pw, ph, w, h };
    renderedPoints = [];

    if (!scatter || scatter.length === 0) {
      ctx.fillStyle = textCol;
      ctx.font = '12px "JetBrains Mono", ui-monospace, monospace';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("Select Run A and Run B to compare gene LFC scatter", w / 2, h / 2);
      return;
    }

    const lim =
      Math.max(0.5, ...scatter.map((p) => Math.max(Math.abs(Number(p.lfc_a || 0)), Math.abs(Number(p.lfc_b || 0))))) *
      1.1;

    const cx = pad.l + pw * 0.5;
    const cy = pad.t + ph * 0.5;
    const baseX = (v) => pad.l + ((v + lim) / (2 * lim)) * pw;
    const baseY = (v) => pad.t + ((lim - v) / (2 * lim)) * ph;
    const xOf = (v) => cx + (baseX(v) - cx) * zoom + panX;
    const yOf = (v) => cy + (baseY(v) - cy) * zoom + panY;

    // Clipped interior
    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    // Quadrant gridlines
    ctx.strokeStyle = gridCol;
    ctx.lineWidth = 1;
    for (const frac of [-0.5, 0.5]) {
      const gx = Math.round(xOf(frac * lim)) + 0.5;
      const gy = Math.round(yOf(frac * lim)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, h - pad.b);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(w - pad.r, gy);
      ctx.stroke();
    }

    // Zero crosshairs
    ctx.strokeStyle = axisCol;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(xOf(0)) + 0.5, pad.t);
    ctx.lineTo(Math.round(xOf(0)) + 0.5, h - pad.b);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(pad.l, Math.round(yOf(0)) + 0.5);
    ctx.lineTo(w - pad.r, Math.round(yOf(0)) + 0.5);
    ctx.stroke();

    // Identity diagonal y = x
    ctx.save();
    ctx.strokeStyle = diagCol;
    ctx.lineWidth = 1.1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(xOf(-lim * 2), yOf(-lim * 2));
    ctx.lineTo(xOf(lim * 2), yOf(lim * 2));
    ctx.stroke();
    ctx.restore();

    if (hoveredPoint) {
      ctx.save();
      ctx.strokeStyle = withAlpha(pal.action, 0.35);
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hoveredPoint.px, pad.t);
      ctx.lineTo(hoveredPoint.px, h - pad.b);
      ctx.moveTo(pad.l, hoveredPoint.py);
      ctx.lineTo(w - pad.r, hoveredPoint.py);
      ctx.stroke();
      ctx.restore();
    }

    const colors = {
      shared: withAlpha(pal.up, 0.88),
      shared_up: withAlpha(pal.up, 0.88),
      shared_down: withAlpha(pal.down, 0.88),
      opposite: withAlpha(pal.warn, pal.isLight ? 0.96 : 0.94),
      a_only: withAlpha(pal.cyberCyan, pal.isLight ? 0.8 : 0.76),
      b_only: withAlpha(pal.lavender, pal.isLight ? 0.84 : 0.8),
    };

    const visibleScatter = scatter.filter((p) => activeCats.has(p.category));

    for (const p of visibleScatter) {
      const px = xOf(Number(p.lfc_a || 0));
      const py = yOf(Number(p.lfc_b || 0));
      const isOpp = p.category === "opposite";
      const isHovered = Boolean(hoveredPoint && hoveredPoint.point && hoveredPoint.point.gene === p.gene);
      const r = (isOpp ? 4.3 : 3.3) + (isHovered ? 1.3 : 0);

      if (px >= pad.l - 12 && px <= w - pad.r + 12 && py >= pad.t - 12 && py <= h - pad.b + 12) {
        renderedPoints.push({ px, py, r, point: p });
      }

      if (isOpp || isHovered) {
        ctx.beginPath();
        ctx.arc(px, py, r * 2.1, 0, Math.PI * 2);
        ctx.fillStyle = withAlpha(isOpp ? pal.warn : pal.action, pal.isLight ? 0.22 : 0.28);
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fillStyle = colors[p.category] || colors.a_only;
      ctx.fill();
      if (isOpp || isHovered) {
        ctx.strokeStyle = isHovered
          ? pal.isLight
            ? pal.heading
            : "#ffffff"
          : pal.isLight
          ? withAlpha(pal.heading, 0.45)
          : withAlpha(pal.well, 0.75);
        ctx.lineWidth = isHovered ? 1.6 : 0.9;
        ctx.stroke();
      }
    }

    // Labels for top N visible points + hovered point
    const labelLimit = Math.max(0, Math.min(20, Math.round(Number(opts.labelCount ?? 7))));
    const ranked = [...visibleScatter]
      .sort((a, b) => Math.hypot(b.lfc_a, b.lfc_b) - Math.hypot(a.lfc_a, a.lfc_b))
      .slice(0, labelLimit);
    if (hoveredPoint?.point && !ranked.some((r) => r.gene === hoveredPoint.point.gene)) {
      ranked.unshift(hoveredPoint.point);
    }

    ctx.font = '700 9.5px "JetBrains Mono", ui-monospace, monospace';
    const placed = [];
    for (const p of ranked) {
      const px = xOf(Number(p.lfc_a || 0));
      let py = yOf(Number(p.lfc_b || 0)) - 4;
      if (px < pad.l - 4 || px > w - pad.r + 4 || py < pad.t - 4 || py > h - pad.b + 4) continue;
      const isHovered = Boolean(hoveredPoint?.point?.gene === p.gene);
      const nearRight = px > w - pad.r - 62;
      const lx = nearRight ? px - 6 : px + 6;
      const align = nearRight ? "right" : "left";

      for (const prev of placed) {
        if (Math.abs(prev.x - lx) < 52 && Math.abs(prev.y - py) < 11) {
          py += py <= prev.y ? -11 : 11;
        }
      }
      py = Math.max(pad.t + 8, Math.min(h - pad.b - 8, py));
      placed.push({ x: lx, y: py });

      drawCrispLabel(ctx, p.gene, lx, py, isHovered ? pal.action : labelCol, haloCol, align);
    }

    ctx.restore(); // end clip

    // Outer frame
    ctx.strokeStyle = axisCol;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l + 0.5, pad.t + 0.5, pw, ph);

    // Axis captions
    ctx.fillStyle = textCol;
    ctx.font = '10px "JetBrains Mono", ui-monospace, monospace';
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    const yTop = yOf(lim);
    const yMid = yOf(0);
    const yBot = yOf(-lim);
    if (yTop >= pad.t - 8 && yTop <= h - pad.b + 8) ctx.fillText(lim.toFixed(1), pad.l - 6, Math.max(pad.t + 4, yTop));
    if (yMid >= pad.t - 4 && yMid <= h - pad.b + 4) ctx.fillText("0.0", pad.l - 6, yMid);
    if (yBot >= pad.t - 8 && yBot <= h - pad.b + 8) ctx.fillText((-lim).toFixed(1), pad.l - 6, Math.min(h - pad.b - 4, yBot));

    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    const aLabel = String(labelA || "Run A").slice(0, 26);
    const bLabel = String(labelB || "Run B").slice(0, 20);
    ctx.fillText(
      `Run A (${aLabel}) vs. Run B (${bLabel})${zoom > 1.02 ? ` · ${zoom.toFixed(1)}×` : ""}`,
      pad.l + pw * 0.5,
      h - 10
    );
  }

  function updateHover(mx, my) {
    let best = null;
    let bestD = 14;
    for (const pt of renderedPoints) {
      const d = Math.hypot(mx - pt.px, my - pt.py);
      if (d < bestD) {
        bestD = d;
        best = pt;
      }
    }
    const prevGene = hoveredPoint?.point?.gene || null;
    hoveredPoint = best;

    if (canvas) {
      canvas.style.cursor = dragging ? "grabbing" : best ? "pointer" : zoom > 1.01 ? "grab" : "crosshair";
    }

    if (best && tooltipEl) {
      const p = best.point;
      const a = Number(p.lfc_a ?? 0);
      const b = Number(p.lfc_b ?? 0);
      const delta = b - a;
      const catCls =
        p.category === "shared_up" || p.category === "shared"
          ? "up-text"
          : p.category === "shared_down"
          ? "down-text"
          : p.category === "opposite"
          ? "warn-text"
          : "";
      tooltipEl.innerHTML = `
        <div style="display:flex;justify-content:space-between;gap:10px;">
          <strong class="${catCls}" style="font-family:monospace;">${escapeHtml(p.gene)}</strong>
          <span style="opacity:0.78;font-size:11px;">${escapeHtml(COMPARE_CATEGORY_LABELS[p.category] || p.category)}</span>
        </div>
        <div style="font-family:monospace;font-size:11px;margin-top:4px;opacity:0.92;">
          Run A: ${a >= 0 ? "+" : ""}${a.toFixed(3)} · Run B: ${b >= 0 ? "+" : ""}${b.toFixed(3)}
        </div>
        <div style="font-family:monospace;font-size:11px;opacity:0.85;">
          Δ (B − A): ${delta >= 0 ? "+" : ""}${delta.toFixed(3)}
        </div>
      `;
      tooltipEl.classList.remove("hidden");
      positionTooltip(tooltipEl, tooltipEl.offsetParent || canvas.parentElement, mx, my, 230, 88);
    } else if (tooltipEl) {
      tooltipEl.classList.add("hidden");
    }

    if (prevGene !== (best?.point?.gene || null)) {
      draw();
    }
  }

  if (canvas) {
    canvas.addEventListener(
      "wheel",
      (e) => {
        if (!scatter.length) return;
        e.preventDefault();
        const rect = canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
        const nextZoom = Math.max(0.6, Math.min(8.0, zoom * factor));
        const cx = plotGeom.pad.l + plotGeom.pw * 0.5;
        const cy = plotGeom.pad.t + plotGeom.ph * 0.5;
        const ratio = nextZoom / zoom;
        panX = mx - cx - (mx - cx - panX) * ratio;
        panY = my - cy - (my - cy - panY) * ratio;
        zoom = nextZoom;
        clampPan();
        draw();
      },
      { passive: false }
    );

    canvas.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      dragging = true;
      dragMoved = false;
      dragStartX = e.clientX;
      dragStartY = e.clientY;
      lastX = e.clientX;
      lastY = e.clientY;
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
      if (dragging) {
        const dx = e.clientX - lastX;
        const dy = e.clientY - lastY;
        lastX = e.clientX;
        lastY = e.clientY;
        if (Math.hypot(e.clientX - dragStartX, e.clientY - dragStartY) > 4) {
          dragMoved = true;
        }
        if (dragMoved) {
          panX += dx;
          panY += dy;
          clampPan();
          draw();
          return;
        }
      }
      updateHover(mx, my);
    });

    const endDrag = (e) => {
      if (!dragging) return;
      dragging = false;
      if (!dragMoved && hoveredPoint?.point && typeof opts.onPointClick === "function") {
        opts.onPointClick(hoveredPoint.point);
      }
      if (canvas) {
        canvas.style.cursor = hoveredPoint ? "pointer" : zoom > 1.01 ? "grab" : "crosshair";
      }
      try {
        if (e && e.pointerId != null) canvas.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    };

    canvas.addEventListener("pointerup", endDrag);
    canvas.addEventListener("pointercancel", endDrag);
    canvas.addEventListener("pointerleave", () => {
      hoveredPoint = null;
      if (tooltipEl) tooltipEl.classList.add("hidden");
      draw();
    });
    canvas.addEventListener("dblclick", () => {
      zoom = 1.0;
      panX = 0;
      panY = 0;
      draw();
    });
  }

  return {
    setData(newScatter, newLabelA, newLabelB) {
      scatter = Array.isArray(newScatter) ? newScatter : [];
      if (newLabelA != null) labelA = newLabelA;
      if (newLabelB != null) labelB = newLabelB;
      hoveredPoint = null;
      if (tooltipEl) tooltipEl.classList.add("hidden");
      draw();
    },
    setOptions(patch = {}) {
      if (patch.labelCount != null) opts.labelCount = Math.max(0, Math.min(20, Number(patch.labelCount)));
      if (patch.categories) activeCats = new Set(patch.categories);
      if (typeof patch.onPointClick === "function") opts.onPointClick = patch.onPointClick;
      draw();
    },
    toggleCategory(cat) {
      if (!COMPARE_CATEGORIES.includes(cat)) return activeCats.has(cat);
      if (activeCats.has(cat)) {
        activeCats.delete(cat);
      } else {
        activeCats.add(cat);
      }
      draw();
      return activeCats.has(cat);
    },
    getActiveCategories() {
      return new Set(activeCats);
    },
    resetView() {
      zoom = 1.0;
      panX = 0;
      panY = 0;
      draw();
    },
    resetAll() {
      zoom = 1.0;
      panX = 0;
      panY = 0;
      opts.labelCount = 7;
      activeCats = new Set(COMPARE_CATEGORIES);
      hoveredPoint = null;
      if (tooltipEl) tooltipEl.classList.add("hidden");
      draw();
    },
    redraw: draw,
    resize: draw,
    exportPng(filename = "cellgemma_compare_scatter.png") {
      return exportCanvasPng(canvas, filename);
    },
  };
}

/**
 * Backward-compatible one-shot Run A vs B Compare Scatter wrapper.
 */
export function drawCompareScatter(canvas, scatter, labelA, labelB) {
  if (!canvas) return;
  if (!canvas.__cgCompareCtrl) {
    canvas.__cgCompareCtrl = createCompareScatter(canvas, document.getElementById("compare-tooltip"));
  }
  canvas.__cgCompareCtrl.setData(scatter, labelA, labelB);
}
