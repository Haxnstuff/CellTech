/** Main CellGemma Studio (Local) application controller. */

import { fetchJson, streamSsePost } from "./api.js";
import { CellCanvas } from "./cellCanvas.js";
import { iconSvg } from "./icons.js";
import {
  applyVisualPrefs,
  createCompareScatter,
  createVolcanoPlot,
  DEFAULT_DIAG_PREFS,
  DEFAULT_VISUAL_PREFS,
  getVisualPrefs,
  readThemePalette,
  rgbToHex,
  VALID_THEMES,
  withAlpha,
} from "./charts.js";
import { MolVisualizer } from "./molCanvas.js";
import { initSequenceLab } from "./seqLab.js";

const SAMPLE_CUSTOM_CELL = `gene,expression
TMSB4X,6.15
EEF1A1,5.74
ACTB,5.61
FTL,5.42
RPL13,5.28
RPS18,5.19
RPLP1,5.08
TPT1,4.96
GAPDH,4.85
MYC,3.92
CALR,3.64
MDM2,2.85
TP53,2.40
H1-0,2.10
H3-3B,3.45
GPNMB,1.45
TXNRD1,2.75
HSP90B1,3.30
HSPA5,3.15
VIM,3.80`;

const COLOR_PICKER_MAP = [
  { id: "clr-accent", cssVar: "--accent", palKey: "accent" },
  { id: "clr-action", cssVar: "--action", palKey: "action" },
  { id: "clr-cyan", cssVar: "--cyber-cyan", palKey: "cyberCyan" },
  { id: "clr-up", cssVar: "--up", palKey: "up" },
  { id: "clr-down", cssVar: "--down", palKey: "down" },
];

const CUSTOM_PRESETS_STORAGE_KEY = "cg_custom_presets";

function safeStorageRead(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function sanitizeProvider(raw) {
  return raw === "llamacpp" ? "llamacpp" : "ollama";
}

function sanitizeBaseUrl(raw, provider) {
  const s = String(raw || "").trim();
  if (s) return s;
  return provider === "llamacpp" ? "http://127.0.0.1:8080" : "http://127.0.0.1:11434";
}

function sanitizeClampedNumber(raw, fallback, min, max, integer = false) {
  if (raw === null || raw === undefined || String(raw).trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  const clamped = Math.max(min, Math.min(max, n));
  return integer ? Math.round(clamped) : clamped;
}

const initProvider = sanitizeProvider(safeStorageRead("cg_provider"));

const state = {
  presets: [],
  rawTemplates: [],
  userPresets: [],
  datasets: [],
  featuredGenes: [],
  kind: "drug",
  activePresetId: "panobinostat",
  customCellText: "",
  lastValidSmiles: "Cc1[nH]c2ccccc2c1CCNCc1ccc(/C=C/C(=O)NO)cc1",
  lastCheckedSmiles: "",
  smilesValid: true,
  smilesError: "",
  lastRunId: null,
  lastPrompt: "",
  lastRawText: "",
  lastPredictionState: null,
  lastCompareResult: null,
  lastBatchResult: null,
  abortController: null,
  batchAbortController: null,
  geneTableDirty: false,
  volcanoDirty: false,
  settings: {
    provider: initProvider,
    baseUrl: sanitizeBaseUrl(safeStorageRead("cg_baseUrl"), initProvider),
    model: (safeStorageRead("cg_model") || "").trim() || "cellgemma-e4b:latest",
    numCtx: sanitizeClampedNumber(safeStorageRead("cg_numCtx"), 8192, 512, 65536, true),
    topK: sanitizeClampedNumber(safeStorageRead("cg_topK"), 64, 1, 500, true),
    topP: sanitizeClampedNumber(safeStorageRead("cg_topP"), 0.95, 0.05, 1.0, false),
  },
};

const $ = (id) => document.getElementById(id);

let molViz = null;
let cellCanvas = null;
let volcanoChart = null;
let compareChart = null;
let seqLab = null;
let assetPollTimer = null;
let acTimer = null;
let smilesTimer = null;
let smilesReqSeq = 0;
let glitchTimer = null;
let copyFlashTimer = null;
let resizeTimer = null;

function resolveValidTheme(candidate) {
  const clean = String(candidate || "").trim().toLowerCase();
  return VALID_THEMES.has(clean) ? clean : null;
}

function readToggleEl(el, fallback = false) {
  if (!el) return fallback;
  if (el.type === "checkbox") return Boolean(el.checked);
  const v = String(el.value || "").trim().toLowerCase();
  if (v === "on" || v === "true" || v === "1") return true;
  if (v === "off" || v === "false" || v === "0") return false;
  return fallback;
}

function writeToggleEl(el, boolVal) {
  if (!el) return;
  if (el.type === "checkbox") {
    el.checked = Boolean(boolVal);
    return;
  }
  const hasOnOff = el.querySelector && el.querySelector('option[value="on"]');
  el.value = hasOnOff ? (boolVal ? "on" : "off") : String(Boolean(boolVal));
}

function readSpeedSlider(el) {
  if (!el) return 1.0;
  const raw = Number(el.value || 1.0);
  const max = Number(el.max || 2.5);
  return max > 10 ? raw / 100 : raw;
}

function writeSpeedSlider(el, speed) {
  if (!el) return;
  const max = Number(el.max || 2.5);
  el.value = max > 10 ? String(Math.round(speed * 100)) : String(speed);
}

function redrawThemedCharts() {
  if (volcanoChart) {
    volcanoChart.redraw();
  }
  if (compareChart) {
    compareChart.redraw();
  }
  if (state.lastBatchResult) {
    renderBatchResults(state.lastBatchResult);
  }
}

function syncColorPickersFromComputed(customColors = {}) {
  const pal = readThemePalette(true);
  for (const item of COLOR_PICKER_MAP) {
    const el = $(item.id);
    if (!el) continue;
    const raw = customColors[item.cssVar] || pal[item.palKey] || "#38f2ff";
    el.value = rgbToHex(raw, "#38f2ff");
  }
}

function syncThemeControls(theme) {
  const selectEl = $("theme-select");
  if (selectEl && selectEl.value !== theme) {
    selectEl.value = theme;
  }
  document.querySelectorAll("#theme-swatch-grid .theme-swatch-card[data-theme-pick], .theme-swatch-card[data-theme-pick]").forEach((btn) => {
    const isMatch = btn.dataset.themePick === theme;
    btn.classList.toggle("active", isMatch);
    btn.setAttribute("aria-pressed", String(isMatch));
  });
}

function syncCellToolbarFromCanvas() {
  if (!cellCanvas) return;
  const f = cellCanvas.getFilter();
  document.querySelectorAll("#tab-studio [data-loc]").forEach((btn) => {
    const isMatch = btn.dataset.loc === f.compartment;
    btn.classList.toggle("active", isMatch);
    btn.setAttribute("aria-pressed", String(isMatch));
  });
  const dirSel = $("cell-dir-filter");
  if (dirSel) {
    const hasBoth = Boolean(dirSel.querySelector('option[value="both"]'));
    dirSel.value = f.direction === "all" || f.direction === "both" ? (hasBoth ? "both" : "all") : f.direction;
  }
  const lblSel = $("cell-labels-mode");
  if (lblSel) {
    const hasAll = Boolean(lblSel.querySelector('option[value="all"]'));
    lblSel.value = f.labelMode === "dense" && hasAll ? "all" : f.labelMode;
  }
  const retBtn = $("cell-reticle-btn");
  if (retBtn) {
    retBtn.classList.toggle("active", f.showReticle);
    retBtn.setAttribute("aria-pressed", String(f.showReticle));
  }
  const pauseBtn = $("cell-pause-btn");
  if (pauseBtn) {
    pauseBtn.classList.toggle("active", f.paused);
    pauseBtn.setAttribute("aria-pressed", String(f.paused));
    if (pauseBtn.dataset.iconOnly !== "true") {
      pauseBtn.innerHTML = f.paused ? `${iconSvg("play", "ui-icon-xs")} Resume` : `${iconSvg("pause", "ui-icon-xs")} Pause`;
    }
  }
}

function syncMolToolbarFromViz() {
  if (!molViz) return;
  const p = molViz.getPrefs();
  const spinBtn = $("mol-spin-btn");
  if (spinBtn) {
    spinBtn.classList.toggle("active", p.autoRotate);
    spinBtn.setAttribute("aria-pressed", String(p.autoRotate));
  }
  const labelsBtn = $("mol-labels-btn");
  if (labelsBtn) {
    labelsBtn.classList.toggle("active", p.showLabels);
    labelsBtn.setAttribute("aria-pressed", String(p.showLabels));
  }
}

function syncCompareCategoryButtons() {
  if (!compareChart) return;
  const active = compareChart.getActiveCategories();
  document.querySelectorAll(".cmp-cat-btn[data-cat]").forEach((btn) => {
    const isOn = active.has(btn.dataset.cat);
    btn.classList.toggle("active", isOn);
    btn.classList.toggle("is-off", !isOn);
    btn.setAttribute("aria-pressed", String(isOn));
  });
}

function propagateDiagPrefs(diagPrefs) {
  if (!diagPrefs) return;
  if (cellCanvas) {
    cellCanvas.setFilter({
      labelMode: diagPrefs.labelMode,
      showReticle: diagPrefs.showReticles,
      speed: diagPrefs.animSpeed,
    });
    syncCellToolbarFromCanvas();
  }
  if (molViz) {
    molViz.setPrefs({
      autoRotate: diagPrefs.autoRotate,
      speed: diagPrefs.animSpeed,
    });
    syncMolToolbarFromViz();
  }
  if (seqLab && typeof seqLab.setVisualPrefs === "function") {
    seqLab.setVisualPrefs(diagPrefs);
  }
}

function syncSettingsStudioUI(prefs = getVisualPrefs()) {
  syncThemeControls(prefs.theme);
  syncColorPickersFromComputed(prefs.customColors || {});

  if ($("cfg-corners")) $("cfg-corners").value = prefs.corners;
  const glowPct = Math.round((prefs.glowScale ?? 1.0) * 100);
  if ($("cfg-glow-slider")) $("cfg-glow-slider").value = String(glowPct);
  if ($("cfg-glow-readout")) $("cfg-glow-readout").textContent = `${glowPct}%`;

  writeToggleEl($("cfg-scanlines"), prefs.scanlines !== "off");
  writeToggleEl($("cfg-grid-bg"), prefs.grid !== "off");
  writeToggleEl($("cfg-reduced-motion"), prefs.reducedMotion === "on");

  const dp = prefs.diagPrefs || DEFAULT_DIAG_PREFS;
  if ($("cfg-diag-labels")) $("cfg-diag-labels").value = dp.labelMode;
  writeToggleEl($("cfg-diag-reticles"), dp.showReticles !== false);
  writeToggleEl($("cfg-diag-autorotate"), dp.autoRotate !== false);
  writeSpeedSlider($("cfg-diag-speed"), dp.animSpeed ?? 1.0);
  if ($("cfg-diag-speed-readout")) {
    $("cfg-diag-speed-readout").textContent = `${Number(dp.animSpeed ?? 1.0).toFixed(2)}×`;
  }
}

function applyTheme(themeName, { persist = true, emit = true } = {}) {
  const theme = resolveValidTheme(themeName) || "netrunner";
  const merged = applyVisualPrefs({ theme }, { persist, emit });
  syncThemeControls(merged.theme);
  syncColorPickersFromComputed(merged.customColors);
  redrawThemedCharts();
}

function initThemeAndPrefs() {
  const savedPrefs = getVisualPrefs();
  const initialTheme =
    resolveValidTheme(savedPrefs.theme) ||
    resolveValidTheme(document.documentElement?.dataset?.theme) ||
    "netrunner";
  const applied = applyVisualPrefs(
    { ...savedPrefs, theme: initialTheme },
    { persist: false, emit: false }
  );
  syncSettingsStudioUI(applied);
}

function setVerdictHeadline(text) {
  const el = $("verdict-headline");
  if (!el) return;
  const val = String(text || "");
  el.textContent = val;
  el.dataset.text = val;
}

function pulseVerdictGlitch() {
  const el = $("verdict-headline");
  if (!el) return;
  el.dataset.text = el.textContent || "";
  clearTimeout(glitchTimer);
  el.classList.remove("glitch");
  void el.offsetWidth;
  el.classList.add("glitch");
  glitchTimer = setTimeout(() => {
    el.classList.remove("glitch");
    glitchTimer = null;
  }, 450);
}

async function copyTextWithFallback(text) {
  const payload = String(text || "");
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(payload);
      return true;
    } catch {
      // Fall through to off-screen textarea fallback (e.g. non-HTTPS LAN origins)
    }
  }
  const ta = document.createElement("textarea");
  ta.value = payload;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.top = "-9999px";
  ta.style.left = "-9999px";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  ta.setSelectionRange(0, payload.length);
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  } finally {
    document.body.removeChild(ta);
  }
  return ok;
}

function saveSettings() {
  try {
    localStorage.setItem("cg_provider", state.settings.provider);
    localStorage.setItem("cg_baseUrl", state.settings.baseUrl);
    localStorage.setItem("cg_model", state.settings.model);
    localStorage.setItem("cg_numCtx", String(state.settings.numCtx));
    localStorage.setItem("cg_topK", String(state.settings.topK));
    localStorage.setItem("cg_topP", String(state.settings.topP));
  } catch {
    // ignore storage errors
  }
}

function setModality(kind, { refresh = true } = {}) {
  state.kind = kind;
  document.querySelectorAll("#modality-segmented .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.kind === kind);
  });
  $("drug-fields")?.classList.toggle("hidden", kind !== "drug");
  $("crispr-fields")?.classList.toggle("hidden", kind !== "crispr");
  $("raw-fields")?.classList.toggle("hidden", kind !== "raw");
  if ($("inset-viz-title")) {
    $("inset-viz-title").textContent =
      kind === "drug" ? "3D Compound Structure" : kind === "crispr" ? "STRING Gene Network" : "Custom Prompt";
  }
  if (refresh) refreshInputPreview();
}

function formatDoseNumber(val) {
  if (!Number.isFinite(val)) return "0.50";
  if (val < 0.1) return val.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
  if (val >= 10) return val.toFixed(2).replace(/\.?0+$/, "");
  return val.toFixed(2);
}

function formatDoseLabel(val) {
  if (!Number.isFinite(val)) return "0.50 µM";
  return `${formatDoseNumber(val)} µM`;
}

function setDoseValue(rawVal) {
  const num = Number(rawVal);
  const clamped = Number.isFinite(num) ? Math.max(0.001, Math.min(1000, num)) : 0.5;
  const sliderEl = $("dose-slider");
  if (sliderEl) {
    sliderEl.value = String(Math.max(0.05, Math.min(10, clamped)));
  }
  const inputEl = $("dose-input");
  if (inputEl && document.activeElement !== inputEl) {
    inputEl.value = formatDoseNumber(clamped);
  }
  if ($("dose-readout")) {
    $("dose-readout").textContent = formatDoseLabel(clamped);
  }
  document.querySelectorAll(".dose-chip[data-dose]").forEach((btn) => {
    const chipDose = Number(btn.dataset.dose);
    btn.classList.toggle("active", Math.abs(chipDose - clamped) < 0.0005);
  });
  return clamped;
}

function getDoseValue() {
  const inputVal = Number($("dose-input")?.value);
  if (Number.isFinite(inputVal) && inputVal > 0) {
    return Math.max(0.0001, Math.min(1000, inputVal));
  }
  const sliderVal = Number($("dose-slider")?.value || 0.5);
  return Math.max(0.0001, Math.min(1000, sliderVal));
}

function syncRunOptionsSummary() {
  const el = $("run-options-summary");
  if (!el) return;
  const cellPart = state.customCellText ? "Custom Cell" : `Cell #${$("cell-idx-slider")?.value || 0}`;
  const tokPart = `${$("max-tokens-select")?.value || 512} tok`;
  const tempVal = Number($("temp-select")?.value || 0).toFixed(1);
  el.textContent = `${cellPart} · ${tokPart} · Temp ${tempVal}`;
}

function updateSmilesStatus(ok, message) {
  const bar = $("smiles-status-bar");
  const txt = $("smiles-status-text");
  if (bar && txt) {
    bar.classList.toggle("is-ok", Boolean(ok));
    bar.classList.toggle("is-err", !ok);
    const safeMsg = escapeAlertHtml(message || (ok ? "Valid SMILES" : "Invalid SMILES"));
    txt.innerHTML = ok
      ? `${iconSvg("check", "ui-icon-xs")} <span>${safeMsg}</span>`
      : `${iconSvg("warn", "ui-icon-xs")} <span>${safeMsg}</span>`;
  }
  const badge = $("smiles-summary-badge");
  if (badge) {
    badge.classList.toggle("is-ok", Boolean(ok));
    badge.classList.toggle("is-err", !ok);
    badge.textContent = ok ? "Valid SMILES" : "Needs Fix";
  }
  if (!ok) {
    const det = $("smiles-advanced-details");
    if (det) det.open = true;
  }
}

function populateDrugLibrary({ autoApply = false } = {}) {
  const catFilter = $("drug-category-filter")?.value || "all";
  const libSel = $("drug-library-select");
  if (!libSel) return;
  const drugs = state.presets.filter(
    (p) => p.kind === "drug" && (catFilter === "all" || p.category === catFilter)
  );
  libSel.innerHTML = "";
  for (const d of drugs) {
    const opt = document.createElement("option");
    opt.value = d.id;
    opt.textContent = d.category && catFilter === "all" ? `[${d.category}] ${d.name}` : d.name;
    libSel.appendChild(opt);
  }
  if (drugs.some((d) => d.id === state.activePresetId)) {
    libSel.value = state.activePresetId;
  } else if (drugs.length > 0) {
    const match = drugs[0];
    libSel.value = match.id;
    if (autoApply) {
      applyPreset(match);
    }
  }
}

function loadUserPresets() {
  try {
    const raw = localStorage.getItem(CUSTOM_PRESETS_STORAGE_KEY);
    if (!raw) {
      state.userPresets = [];
      return;
    }
    const parsed = JSON.parse(raw);
    state.userPresets = Array.isArray(parsed) ? parsed.filter((x) => x && x.id && x.name) : [];
  } catch {
    state.userPresets = [];
  }
}

function saveUserPresets() {
  try {
    localStorage.setItem(CUSTOM_PRESETS_STORAGE_KEY, JSON.stringify(state.userPresets));
  } catch {
    // ignore storage errors
  }
}

function renderCustomPresetsBar() {
  const divEl = $("custom-presets-divider");
  const grpEl = $("custom-presets-group");
  const pillsEl = $("custom-preset-pills");
  if (!pillsEl) return;
  pillsEl.innerHTML = "";

  const hasAny = state.userPresets.length > 0;
  divEl?.classList.toggle("hidden", !hasAny);
  grpEl?.classList.toggle("hidden", !hasAny);
  if (!hasAny) return;

  for (const p of state.userPresets) {
    const shell = document.createElement("div");
    shell.className = "custom-pill-shell";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "preset-pill";
    btn.dataset.presetId = p.id;
    btn.textContent = p.name;
    btn.title = p.role || "Saved custom setup";
    if (p.id === state.activePresetId) btn.classList.add("active");
    btn.addEventListener("click", () => applyPreset(p));

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "custom-pill-del";
    delBtn.title = "Remove saved preset";
    delBtn.setAttribute("aria-label", `Delete ${p.name}`);
    delBtn.innerHTML = iconSvg("close", "ui-icon-xs");
    delBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      state.userPresets = state.userPresets.filter((item) => item.id !== p.id);
      saveUserPresets();
      renderCustomPresetsBar();
    });

    shell.appendChild(btn);
    shell.appendChild(delBtn);
    pillsEl.appendChild(shell);
  }
}

function formatCompactLabel(rawText, maxLen = 20) {
  const clean = String(rawText || "").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 3)).trimEnd()}...`;
}

function saveCurrentAsPreset() {
  const ds = $("dataset-select")?.value || "tahoe";
  const cellIdx = Number($("cell-idx-slider")?.value || 0);
  const id = `custom_${Date.now().toString(36)}`;
  let preset;

  if (state.kind === "drug") {
    const name = ($("drug-name-input")?.value || "").trim() || "Custom Compound";
    const smiles = ($("smiles-input")?.value || "").replace(/\s+/g, "");
    if (!smiles || !state.smilesValid) {
      showRunAlert(state.smilesError || "Enter valid SMILES before saving a Drug preset.");
      return;
    }
    const dose = getDoseValue();
    const matchedCurated = state.presets.find(
      (p) =>
        p.kind === "drug" &&
        ((p.drugName && p.drugName.toLowerCase() === name.toLowerCase()) ||
          (p.name && p.name.toLowerCase() === name.toLowerCase()))
    );
    const shortName = matchedCurated ? matchedCurated.name : formatCompactLabel(name, 20);
    preset = {
      id,
      dataset: ds,
      kind: "drug",
      name: `${shortName} (${formatDoseLabel(dose)})`,
      drugName: name,
      role: `Custom Drug · ${smiles.slice(0, 40)}`,
      smiles,
      concentration_um: dose,
      cell_idx: cellIdx,
    };
  } else if (state.kind === "crispr") {
    const gene = ($("gene-input")?.value || "").trim().toUpperCase();
    if (!gene) {
      showRunAlert("Enter a target gene symbol before saving a CRISPR preset.");
      return;
    }
    preset = {
      id,
      dataset: ds,
      kind: "crispr",
      name: `Mute ${gene}`,
      role: `Custom CRISPR KD (${gene})`,
      gene,
      cell_idx: cellIdx,
    };
  } else {
    const rawText = ($("raw-pert-input")?.value || "").trim();
    if (!rawText) {
      showRunAlert("Enter a raw perturbation block before saving.");
      return;
    }
    const firstLine = rawText.split(/\r?\n/)[0].replace(/^[^:]+:\s*/, "").trim() || "Custom Prompt";
    preset = {
      id,
      dataset: ds,
      kind: "raw",
      name: formatCompactLabel(firstLine, 20),
      role: "Custom Raw Perturbation",
      raw_perturbation: rawText,
      cell_idx: cellIdx,
    };
  }

  state.userPresets = [preset, ...state.userPresets].slice(0, 12);
  state.activePresetId = preset.id;
  document.querySelectorAll(".preset-pill.active").forEach((p) => p.classList.remove("active"));
  saveUserPresets();
  renderCustomPresetsBar();
}

function applyPreset(preset) {
  clearTimeout(smilesTimer);
  state.activePresetId = preset.id;
  document.querySelectorAll(".preset-pill").forEach((p) => {
    p.classList.toggle("active", p.dataset.presetId === preset.id);
  });
  const dsSel = $("dataset-select");
  if (dsSel && dsSel.querySelector(`option[value="${preset.dataset}"]`)) {
    dsSel.value = preset.dataset;
  }
  if ($("cell-idx-slider")) $("cell-idx-slider").value = String(preset.cell_idx ?? 0);
  if ($("cell-idx-readout")) $("cell-idx-readout").textContent = `Cell #${preset.cell_idx ?? 0}`;
  syncRunOptionsSummary();

  if (preset.kind === "drug") {
    state.smilesValid = true;
    state.smilesError = "";
    const cname = preset.drugName || preset.name || "Custom Compound";
    if ($("drug-name-input")) $("drug-name-input").value = cname;
    if ($("smiles-input")) $("smiles-input").value = preset.smiles || "";
    if (preset.smiles) state.lastValidSmiles = preset.smiles;
    setDoseValue(preset.concentration_um ?? 0.5);

    const catSel = $("drug-category-filter");
    const libSel = $("drug-library-select");
    const isLibraryDrug = state.presets.some((p) => p.kind === "drug" && p.id === preset.id);
    if (isLibraryDrug && catSel && catSel.value !== "all") {
      const hiddenByCat =
        (preset.category && preset.category !== catSel.value) ||
        Boolean(libSel && !libSel.querySelector(`option[value="${preset.id}"]`));
      if (hiddenByCat) {
        catSel.value = "all";
        populateDrugLibrary();
      }
    }
    if (libSel && libSel.querySelector(`option[value="${preset.id}"]`)) {
      libSel.value = preset.id;
    }
    if ($("drug-role-hint") && preset.role) {
      $("drug-role-hint").textContent = preset.role;
    }
  } else if (preset.kind === "crispr") {
    if ($("gene-input")) $("gene-input").value = preset.gene || "MYC";
    highlightGeneChip(preset.gene || "MYC");
  } else if (preset.kind === "raw") {
    if ($("raw-pert-input")) $("raw-pert-input").value = preset.raw_perturbation || "";
  }
  setModality(preset.kind);
}

function highlightGeneChip(gene) {
  const sym = (gene || "").trim().toUpperCase();
  document.querySelectorAll("#featured-gene-chips .gene-chip").forEach((c) => {
    c.classList.toggle("active", c.dataset.gene === sym);
  });
}

async function refreshHealth() {
  const q = new URLSearchParams({
    provider: state.settings.provider,
    base_url: state.settings.baseUrl,
  });
  try {
    const data = await fetchJson(`/api/health?${q.toString()}`);
    const dot = $("backend-status-dot");
    const lbl = $("backend-status-label");

    if (data.llm.connected) {
      if (dot) dot.className = "status-dot online";
      const models = data.llm.models || [];
      const modelSelect = $("cfg-model");
      if (modelSelect) {
        modelSelect.innerHTML = "";
        if (models.length === 0) {
          const opt = document.createElement("option");
          opt.value = state.settings.model;
          opt.textContent = state.settings.model;
          modelSelect.appendChild(opt);
        } else {
          for (const m of models) {
            const opt = document.createElement("option");
            opt.value = m;
            opt.textContent = m;
            modelSelect.appendChild(opt);
          }
          if (models.includes(state.settings.model)) {
            modelSelect.value = state.settings.model;
          } else if (data.llm.cellgemma_models && data.llm.cellgemma_models.length > 0) {
            state.settings.model = data.llm.cellgemma_models[0];
            modelSelect.value = state.settings.model;
            saveSettings();
          }
        }
      }
      if (lbl) lbl.textContent = `${state.settings.provider}: ${state.settings.model}`;
    } else {
      if (dot) dot.className = "status-dot offline";
      if (lbl) lbl.textContent = `${state.settings.provider} offline`;
    }

    updateAssetBanner(data.assets, data.datasets);
  } catch {
    if ($("backend-status-dot")) $("backend-status-dot").className = "status-dot offline";
    if ($("backend-status-label")) $("backend-status-label").textContent = "Server error";
  }
}

function updateAssetBanner(assets, datasets) {
  const banner = $("asset-banner");
  const settingsStatus = $("settings-assets-status");
  if (!assets) return;

  if (assets.ready) {
    banner?.classList.add("hidden");
    if (settingsStatus) {
      settingsStatus.textContent = `Cached and ready (${(datasets || []).length} dataset decoders available).`;
    }
    if (assetPollTimer) {
      clearInterval(assetPollTimer);
      assetPollTimer = null;
    }
    return;
  }

  banner?.classList.remove("hidden");
  if (assets.status === "downloading") {
    if ($("asset-banner-title")) {
      $("asset-banner-title").textContent = `Downloading ${assets.current_file || "official datasets"}...`;
    }
    const pct = assets.files_total
      ? Math.round((assets.files_done / assets.files_total) * 100)
      : 10;
    $("asset-progress-wrap")?.classList.remove("hidden");
    if ($("asset-progress-fill")) $("asset-progress-fill").style.width = `${pct}%`;
    if ($("asset-download-btn")) $("asset-download-btn").disabled = true;
    if (settingsStatus) {
      settingsStatus.textContent = `Downloading (${assets.files_done}/${assets.files_total} files)...`;
    }
  } else if (assets.status === "error") {
    if ($("asset-banner-title")) $("asset-banner-title").textContent = "Asset Download Error";
    if ($("asset-banner-desc")) $("asset-banner-desc").textContent = assets.error || "Could not reach Hugging Face.";
    if ($("asset-download-btn")) $("asset-download-btn").disabled = false;
    if (settingsStatus) settingsStatus.textContent = `Error: ${assets.error}`;
  } else {
    if ($("asset-download-btn")) $("asset-download-btn").disabled = false;
    if (settingsStatus) settingsStatus.textContent = "Official datasets not cached yet.";
  }
}

async function loadConfigAndDatasets() {
  const cfg = await fetchJson("/api/config");
  state.presets = cfg.presets || [];
  state.rawTemplates = cfg.raw_templates || [];
  state.datasets = cfg.datasets || [];
  state.featuredGenes = cfg.featured_crispr_genes || [];

  for (const selId of ["dataset-select", "custom-dataset-select"]) {
    const sel = $(selId);
    if (!sel) continue;
    const prev = sel.value;
    sel.innerHTML = "";
    for (const ds of state.datasets) {
      const opt = document.createElement("option");
      opt.value = ds.id;
      opt.textContent = `${ds.label} (${ds.cell_count} cells)`;
      sel.appendChild(opt);
    }
    if (prev && sel.querySelector(`option[value="${prev}"]`)) sel.value = prev;
  }

  const drugWrap = $("drug-preset-pills");
  const crisprWrap = $("crispr-preset-pills");
  if (drugWrap) drugWrap.innerHTML = "";
  if (crisprWrap) crisprWrap.innerHTML = "";
  for (const p of state.presets) {
    if (p.featured === false) continue;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "preset-pill";
    btn.dataset.presetId = p.id;
    btn.textContent = p.name;
    btn.title = p.role;
    btn.addEventListener("click", () => applyPreset(p));
    (p.kind === "drug" ? drugWrap : crisprWrap)?.appendChild(btn);
  }

  populateDrugLibrary();

  const chips = $("featured-gene-chips");
  if (chips) {
    chips.innerHTML = "";
    for (const g of state.featuredGenes) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "gene-chip";
      chip.dataset.gene = g;
      chip.textContent = g;
      chip.addEventListener("click", () => {
        if ($("gene-input")) $("gene-input").value = g;
        highlightGeneChip(g);
        refreshInputPreview();
      });
      chips.appendChild(chip);
    }
  }

  const rawWrap = $("raw-template-chips");
  if (rawWrap) {
    rawWrap.innerHTML = "";
    for (const tpl of state.rawTemplates) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "gene-chip";
      chip.textContent = tpl.label;
      chip.addEventListener("click", () => {
        const dsSel = $("dataset-select");
        if (tpl.dataset && dsSel && dsSel.querySelector(`option[value="${tpl.dataset}"]`)) {
          dsSel.value = tpl.dataset;
        }
        if ($("raw-pert-input")) $("raw-pert-input").value = tpl.text || "";
        refreshInputPreview();
      });
      rawWrap.appendChild(chip);
    }
  }

  loadUserPresets();
  renderCustomPresetsBar();
  updateAssetBanner(cfg.assets, cfg.datasets);
  if (state.presets.length > 0 && state.datasets.length > 0) {
    const initial = state.presets.find((p) => p.id === state.activePresetId) || state.presets[0];
    applyPreset(initial);
  }
}

async function refreshInputPreview() {
  if (!state.datasets.length) return;
  const reqSeq = ++smilesReqSeq;
  const dataset = $("dataset-select")?.value || "tahoe";
  const dsMeta = state.datasets.find((d) => d.id === dataset);
  if (dsMeta && $("cell-idx-slider")) {
    $("cell-idx-slider").max = String(Math.max(0, dsMeta.cell_count - 1));
  }
  const rawSmiles = $("smiles-input")?.value || "";
  const cleanSmiles = rawSmiles.replace(/\s+/g, "");
  state.lastCheckedSmiles = cleanSmiles;

  try {
    const res = await fetchJson("/api/preview/input", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        dataset,
        cell_idx: Number($("cell-idx-slider")?.value || 0),
        kind: state.kind,
        smiles: cleanSmiles,
        gene: $("gene-input")?.value || "",
        custom_cell_text: state.customCellText,
      }),
    });
    if (reqSeq !== smilesReqSeq) return;
    molViz?.setViz(res.viz);
    cellCanvas?.setBaseline(res.baseline);
    if (res.viz.mode === "drug") {
      state.smilesValid = true;
      state.smilesError = "";
      state.lastValidSmiles = res.viz.canonical_smiles || cleanSmiles;
      const logpTag = res.viz.logp != null ? ` · LogP ${res.viz.logp}` : "";
      updateSmilesStatus(true, `${res.viz.formula} · MW ${res.viz.mw}${logpTag}`);
    }
    if ($("inset-viz-meta")) {
      if (res.viz.mode === "drug") {
        const logpStr = res.viz.logp != null ? ` · LogP ${res.viz.logp}` : "";
        $("inset-viz-meta").textContent = `${res.viz.formula} · MW ${res.viz.mw}${logpStr}`;
      } else if (res.viz.mode === "crispr") {
        const notInDs = res.viz.in_dataset === false ? " · Not in dataset vocab" : "";
        $("inset-viz-meta").textContent = `${res.viz.total_edges} STRING edges${notInDs}`;
      } else {
        $("inset-viz-meta").textContent = "Text perturbation";
      }
    }
  } catch (err) {
    if (reqSeq !== smilesReqSeq) return;
    if (state.kind === "drug") {
      state.smilesValid = false;
      state.smilesError = err.message || "Invalid SMILES syntax.";
      updateSmilesStatus(false, state.smilesError);
    }
    if ($("inset-viz-meta")) $("inset-viz-meta").textContent = err.message;
  }
}

function focusGeneInStudio(symbol) {
  if (!symbol) return false;
  const ok = cellCanvas ? cellCanvas.focusGene(symbol) : false;
  if (ok) {
    syncCellToolbarFromCanvas();
    volcanoChart?.highlightGene(symbol);
    if (window.innerWidth <= 980) {
      document.querySelector(".hero-stage-card")?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
    }
  }
  return ok;
}

function renderBars(predState) {
  const upList = $("bars-up-list");
  const downList = $("bars-down-list");
  if (!upList || !downList) return;
  upList.innerHTML = "";
  downList.innerHTML = "";

  const up = predState.top_up || [];
  const down = predState.top_down || [];
  const maxMag = Math.max(0.25, ...up.map((e) => Math.abs(e.residual)), ...down.map((e) => Math.abs(e.residual)));

  const buildRow = (e, dir) => {
    const row = document.createElement("div");
    row.className = "bar-row";
    row.style.cursor = "pointer";
    row.title = `${e.nick} (${e.loc})\nCtrl ${e.ctrl_expr} to Pred ${e.pred_expr} (LFC ${e.lfc})\nClick to focus in Cell HUD\n${e.desc}`;
    const pct = Math.min(100, Math.round((Math.abs(e.residual) / maxMag) * 100));
    row.innerHTML = `
      <span class="bar-sym ${dir === "up" ? "up-text" : "down-text"}">${escapeAlertHtml(e.sym)}</span>
      <div class="bar-track"><div class="bar-fill ${dir}" style="width:${pct}%"></div></div>
      <span class="bar-val">${e.lfc >= 0 ? "+" : ""}${e.lfc.toFixed(2)}</span>
    `;
    row.addEventListener("click", () => {
      focusGeneInStudio(e.gene);
    });
    return row;
  };

  for (const e of up) upList.appendChild(buildRow(e, "up"));
  for (const e of down) downList.appendChild(buildRow(e, "down"));
}

function renderGeneTable() {
  const tbody = $("gene-table-body");
  if (!tbody) return;
  tbody.innerHTML = "";
  const st = state.lastPredictionState;
  if (!st) return;
  const entries = st.all_genes || [...(st.top_up || []), ...(st.top_down || [])];
  const q = ($("table-search-input")?.value || "").trim().toUpperCase();
  const locF = $("table-loc-filter")?.value || "all";
  const dirF = $("table-dir-filter")?.value || "all";

  const filtered = entries
    .filter((e) => {
      if (locF !== "all" && e.loc !== locF) return false;
      if (dirF === "up" && !e.sym.startsWith("+")) return false;
      if (dirF === "down" && !e.sym.startsWith("-")) return false;
      if (q && !e.gene.includes(q) && !e.nick.toUpperCase().includes(q)) return false;
      return true;
    })
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 400);

  for (const e of filtered) {
    const tr = document.createElement("tr");
    const isUp = e.sym.startsWith("+");
    tr.style.cursor = "pointer";
    tr.title = "Click to focus in Cell HUD";
    tr.innerHTML = `
      <td class="mono">${escapeAlertHtml(e.rank)}</td>
      <td class="mono ${isUp ? "up-text" : "down-text"}" style="font-weight:700;">${escapeAlertHtml(e.sym)}</td>
      <td>${escapeAlertHtml(e.loc)}</td>
      <td class="mono">${e.ctrl_expr.toFixed(2)}</td>
      <td class="mono">${e.base_expr.toFixed(2)}</td>
      <td class="mono">${e.pred_expr.toFixed(2)}</td>
      <td class="mono ${e.lfc >= 0 ? "up-text" : "down-text"}">${e.lfc >= 0 ? "+" : ""}${e.lfc.toFixed(3)}</td>
      <td class="mono">${e.residual >= 0 ? "+" : ""}${e.residual.toFixed(3)}</td>
      <td title="${escapeAlertHtml(e.desc)}">${escapeAlertHtml(e.nick)}</td>
    `;
    tr.addEventListener("click", () => {
      focusGeneInStudio(e.gene);
    });
    tbody.appendChild(tr);
  }
}

function updatePredictionUI(predState, meta = {}, { streaming = false } = {}) {
  state.lastPredictionState = predState;
  cellCanvas?.setState(predState);

  const v = predState.verdict || {};
  if ($("verdict-badge")) $("verdict-badge").textContent = v.badge || "Prediction";
  setVerdictHeadline(v.headline || "Predicted Shift");
  if ($("verdict-summary")) $("verdict-summary").textContent = v.summary || "";

  if ($("metric-up")) $("metric-up").textContent = String(predState.count_up ?? 0);
  if ($("metric-down")) $("metric-down").textContent = String(predState.count_down ?? 0);
  if (meta.tok_per_s != null && $("metric-speed")) {
    $("metric-speed").textContent = `${meta.tok_per_s} tok/s`;
  }
  const hyg = predState.hygiene || {};
  if (hyg.valid_pct != null && $("metric-hygiene")) {
    const dupNote = hyg.duplicates_filtered ? ` (${hyg.duplicates_filtered} dup)` : "";
    $("metric-hygiene").textContent = `${hyg.valid_pct}%${dupNote}`;
  }

  renderBars(predState);
  const entries = predState.all_genes || [...(predState.top_up || []), ...(predState.top_down || [])];
  const tableActive = Boolean($("an-table")?.classList.contains("active"));
  const volcanoActive = Boolean($("an-volcano")?.classList.contains("active"));

  if (!streaming || tableActive) {
    renderGeneTable();
    state.geneTableDirty = false;
  } else {
    state.geneTableDirty = true;
  }

  if (!streaming || volcanoActive) {
    volcanoChart?.setData(entries);
    state.volcanoDirty = false;
  } else {
    state.volcanoDirty = true;
  }
}

function escapeAlertHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function showRunAlert(message) {
  const box = $("run-alert");
  if (!box) return;
  box.innerHTML = `
    <div class="run-alert-body">
      <span class="run-alert-tag">RUN ERROR</span>
      <span class="run-alert-msg">${escapeAlertHtml(message)}</span>
    </div>
    <button type="button" class="run-alert-close" aria-label="Dismiss error">${iconSvg("close", "ui-icon-xs")}</button>
  `;
  box.classList.remove("hidden");
  const closeBtn = box.querySelector(".run-alert-close");
  if (closeBtn) {
    closeBtn.addEventListener("click", () => box.classList.add("hidden"));
  }
}

function hideRunAlert() {
  const box = $("run-alert");
  if (box) box.classList.add("hidden");
}

function showBatchAlert(message) {
  const box = $("batch-alert");
  if (!box) {
    showRunAlert(message);
    return;
  }
  box.innerHTML = `
    <div class="run-alert-body">
      <span class="run-alert-tag">BATCH &amp; COMPARE ERROR</span>
      <span class="run-alert-msg">${escapeAlertHtml(message)}</span>
    </div>
    <button type="button" class="run-alert-close" aria-label="Dismiss error">${iconSvg("close", "ui-icon-xs")}</button>
  `;
  box.classList.remove("hidden");
  const closeBtn = box.querySelector(".run-alert-close");
  if (closeBtn) {
    closeBtn.addEventListener("click", () => box.classList.add("hidden"));
  }
}

function hideBatchAlert() {
  const box = $("batch-alert");
  if (box) box.classList.add("hidden");
}

async function runPrediction() {
  if (state.abortController) return;
  hideRunAlert();

  const rawSmiles = ($("smiles-input")?.value || "").replace(/\s+/g, "");
  const cleanGene = ($("gene-input")?.value || "").trim().toUpperCase();
  const cleanRaw = ($("raw-pert-input")?.value || "").trim();

  if (state.kind === "drug") {
    if (!rawSmiles) {
      updateSmilesStatus(false, "SMILES is required — pick a compound from the Drug Library or paste SMILES.");
      showRunAlert("SMILES is required — pick a compound from the Drug Library or click Restore.");
      return;
    }
    if (state.smilesValid === false && rawSmiles === state.lastCheckedSmiles && state.smilesError) {
      showRunAlert(state.smilesError);
      return;
    }
    if ($("smiles-input") && $("smiles-input").value !== rawSmiles) {
      $("smiles-input").value = rawSmiles;
    }
  } else if (state.kind === "crispr" && !cleanGene) {
    showRunAlert("Enter a target human gene symbol (e.g., MYC or TP53).");
    return;
  } else if (state.kind === "raw" && !cleanRaw) {
    showRunAlert("Enter a raw perturbation description or select one of the Prompt Templates.");
    return;
  }

  const ctrl = new AbortController();
  state.abortController = ctrl;

  const runBtn = $("run-btn");
  const stopBtn = $("stop-btn");
  const phasePill = $("stage-phase-pill");

  if (runBtn) {
    runBtn.classList.add("is-running");
    runBtn.disabled = true;
    runBtn.textContent = "Running...";
  }
  stopBtn?.classList.remove("hidden");
  if (phasePill) {
    phasePill.classList.add("is-running");
    phasePill.textContent = "Sending Stage 1 prompt to local model...";
  }
  if ($("verdict-badge")) $("verdict-badge").textContent = "Streaming";
  setVerdictHeadline("Running CellGemma locally...");
  $("inspect-prompt-btn")?.classList.add("hidden");
  $("download-csv-btn")?.classList.add("hidden");
  $("download-json-btn")?.classList.add("hidden");

  if (window.innerWidth <= 980) {
    const heroCard = document.querySelector(".hero-stage-card");
    if (heroCard && typeof heroCard.scrollIntoView === "function") {
      heroCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }

  const payload = {
    dataset: $("dataset-select")?.value || "tahoe",
    cell_idx: Number($("cell-idx-slider")?.value || 0),
    kind: state.kind,
    drug_name: $("drug-name-input")?.value || "",
    smiles: rawSmiles,
    concentration_um: getDoseValue(),
    gene: cleanGene,
    raw_perturbation: cleanRaw,
    custom_cell_text: state.customCellText,
    max_new_tokens: Math.max(24, Math.min(8192, Number($("max-tokens-select")?.value || 512))),
    temperature: Math.max(0, Math.min(1.5, Number($("temp-select")?.value || 0.0))),
    top_k: Math.max(1, Math.min(200, Number(state.settings.topK || 64))),
    top_p: Math.max(0.1, Math.min(1.0, Number(state.settings.topP || 0.95))),
    num_ctx: Math.max(2048, Math.min(32768, Number(state.settings.numCtx || 8192))),
    provider: state.settings.provider,
    base_url: state.settings.baseUrl,
    model: state.settings.model,
    save_history: true,
  };

  try {
    await streamSsePost(
      "/api/predict/stream",
      payload,
      (evt) => {
        if (evt.type === "started") {
          if (phasePill) phasePill.textContent = evt.message;
          molViz?.setViz(evt.input_viz);
        } else if (evt.type === "partial") {
          if (phasePill) {
            phasePill.textContent = `Streaming ${evt.gene_count} genes · ${evt.tok_per_s} tok/s · Latest: ${evt.latest_gene.sym}`;
          }
          updatePredictionUI(evt.state, { tok_per_s: evt.tok_per_s }, { streaming: true });
        } else if (evt.type === "complete") {
          runBtn?.classList.remove("is-running");
          if (phasePill) {
            phasePill.classList.remove("is-running");
            phasePill.textContent = `Complete · ${evt.elapsed_s}s (${evt.tok_per_s} tok/s)`;
          }
          state.lastRunId = evt.run_id;
          state.lastPrompt = evt.prompt;
          state.lastRawText = evt.raw_text;
          updatePredictionUI(evt.state, { tok_per_s: evt.tok_per_s });
          pulseVerdictGlitch();
          $("inspect-prompt-btn")?.classList.remove("hidden");
          if (evt.run_id) $("download-csv-btn")?.classList.remove("hidden");
          $("download-json-btn")?.classList.remove("hidden");
          refreshRunsList();
        } else if (evt.type === "error") {
          runBtn?.classList.remove("is-running");
          if (phasePill) {
            phasePill.classList.remove("is-running");
            phasePill.textContent = `Error: ${evt.message}`;
          }
          if ($("verdict-badge")) $("verdict-badge").textContent = "Error";
          setVerdictHeadline("Prediction failed — check local backend");
          showRunAlert(evt.message || "Local backend returned an error.");
        }
      },
      ctrl.signal
    );
  } catch (err) {
    runBtn?.classList.remove("is-running");
    phasePill?.classList.remove("is-running");
    if (err.name === "AbortError") {
      if (phasePill) phasePill.textContent = "Stopped by user";
      if ($("verdict-badge") && $("verdict-badge").textContent === "Streaming") {
        $("verdict-badge").textContent = "Stopped";
      }
    } else {
      const msg = err && err.message ? err.message : "Could not connect to CellGemma backend.";
      if (phasePill) phasePill.textContent = `Failed: ${msg}`;
      if ($("verdict-badge")) $("verdict-badge").textContent = "Error";
      setVerdictHeadline("Prediction failed — check local backend");
      showRunAlert(msg);
    }
  } finally {
    state.abortController = null;
    if (runBtn) {
      runBtn.classList.remove("is-running");
      runBtn.disabled = false;
      runBtn.innerHTML = `${iconSvg("play")} Run CellGemma`;
    }
    phasePill?.classList.remove("is-running");
    stopBtn?.classList.add("hidden");
  }
}

async function refreshRunsList() {
  try {
    const data = await fetchJson("/api/runs");
    const runs = data.runs || [];
    const listEl = $("runs-history-list");
    const selA = $("compare-a-select");
    const selB = $("compare-b-select");
    if (!listEl || !selA || !selB) return;
    const prevA = selA.value;
    const prevB = selB.value;

    listEl.innerHTML = "";
    selA.innerHTML = "";
    selB.innerHTML = "";

    for (const r of runs) {
      const optA = document.createElement("option");
      optA.value = r.id;
      optA.textContent = `${r.title} (${r.dataset}, +${r.count_up}/-${r.count_down})`;
      selA.appendChild(optA);
      selB.appendChild(optA.cloneNode(true));

      const item = document.createElement("div");
      item.className = "run-item";
      item.innerHTML = `
        <div class="run-item-main">
          <div class="run-item-title">${escapeAlertHtml(r.title)}</div>
          <div class="run-item-meta">${escapeAlertHtml(r.subtitle)} · +${Number(r.count_up ?? 0)} / -${Number(r.count_down ?? 0)} · ${escapeAlertHtml(r.elapsed_s)}s (${escapeAlertHtml(r.tok_per_s)} tok/s)</div>
        </div>
        <div class="row-gap">
          <button type="button" class="btn-ghost btn-sm load-run-btn">Load</button>
          <button type="button" class="btn-ghost btn-sm del-run-btn" aria-label="Delete saved run">${iconSvg("close", "ui-icon-xs")}</button>
        </div>
      `;
      item.querySelector(".load-run-btn")?.addEventListener("click", () => loadSavedRun(r.id));
      item.querySelector(".run-item-main")?.addEventListener("click", () => loadSavedRun(r.id));
      item.querySelector(".del-run-btn")?.addEventListener("click", async () => {
        hideBatchAlert();
        try {
          await fetchJson(`/api/runs/${encodeURIComponent(r.id)}`, { method: "DELETE" });
          if (state.lastRunId === r.id) {
            state.lastRunId = null;
            $("download-csv-btn")?.classList.add("hidden");
          }
          if (
            state.lastCompareResult &&
            (state.lastCompareResult.run_a?.id === r.id || state.lastCompareResult.run_b?.id === r.id)
          ) {
            state.lastCompareResult = null;
            $("compare-output")?.classList.add("hidden");
          }
          refreshRunsList();
        } catch (err) {
          showBatchAlert(`Could not delete run: ${err?.message || "Delete failed."}`);
        }
      });
      listEl.appendChild(item);
    }

    if (runs.length >= 2) {
      selA.value = prevA && selA.querySelector(`option[value="${prevA}"]`) ? prevA : runs[0].id;
      selB.value = prevB && selB.querySelector(`option[value="${prevB}"]`) ? prevB : runs[1].id;
    } else if (runs.length === 1) {
      selA.value = runs[0].id;
      selB.value = runs[0].id;
    }
  } catch {
    // ignore
  }
}

async function loadSavedRun(runId) {
  hideBatchAlert();
  hideRunAlert();
  try {
    const rec = await fetchJson(`/api/runs/${encodeURIComponent(runId)}`);
    clearTimeout(smilesTimer);
    smilesReqSeq++;

    state.lastRunId = rec.id;
    state.lastPrompt = rec.prompt || "";
    state.lastRawText = rec.raw_text || "";
    state.activePresetId = `run_${rec.id}`;
    document.querySelectorAll(".preset-pill.active").forEach((p) => p.classList.remove("active"));

    // Restore sidebar inputs from rec.request
    const req = rec.request || {};
    const ds = req.dataset || rec.dataset || rec.state?.dataset;
    const dsSel = $("dataset-select");
    if (ds && dsSel && dsSel.querySelector(`option[value="${ds}"]`)) {
      dsSel.value = ds;
    }

    const cellIdx = req.cell_idx ?? rec.state?.cell_idx ?? 0;
    state.customCellText = "";
    $("custom-cell-active-badge")?.classList.add("hidden");
    $("clear-custom-btn")?.classList.add("hidden");
    $("cell-idx-group")?.classList.remove("hidden");
    if (!rec.is_custom_cell && cellIdx >= 0) {
      if ($("cell-idx-slider")) $("cell-idx-slider").value = String(cellIdx);
      if ($("cell-idx-readout")) $("cell-idx-readout").textContent = `Cell #${cellIdx}`;
    }

    const kind = req.kind || rec.kind || "drug";
    if (kind === "drug") {
      if ($("drug-name-input") && req.drug_name != null) $("drug-name-input").value = req.drug_name;
      if ($("smiles-input") && req.smiles != null) $("smiles-input").value = req.smiles;
      if (req.smiles) {
        state.lastValidSmiles = req.smiles;
        state.lastCheckedSmiles = req.smiles;
        state.smilesValid = true;
        state.smilesError = "";
      }
      if (req.concentration_um != null) setDoseValue(req.concentration_um);
      if (rec.input_viz && rec.input_viz.mode === "drug" && rec.input_viz.formula) {
        const logpTag = rec.input_viz.logp != null ? ` · LogP ${rec.input_viz.logp}` : "";
        updateSmilesStatus(true, `${rec.input_viz.formula} · MW ${rec.input_viz.mw}${logpTag}`);
      } else if (req.smiles) {
        updateSmilesStatus(true, "Valid SMILES (saved run)");
      }
    } else if (kind === "crispr") {
      if ($("gene-input") && req.gene != null) $("gene-input").value = req.gene;
      highlightGeneChip(req.gene || "");
    } else if (kind === "raw") {
      if ($("raw-pert-input") && req.raw_perturbation != null) {
        $("raw-pert-input").value = req.raw_perturbation;
      }
    }

    if (req.max_new_tokens != null && $("max-tokens-select")?.querySelector(`option[value="${req.max_new_tokens}"]`)) {
      $("max-tokens-select").value = String(req.max_new_tokens);
    }
    if (req.temperature != null && $("temp-select")?.querySelector(`option[value="${Number(req.temperature).toFixed(1)}"]`)) {
      $("temp-select").value = Number(req.temperature).toFixed(1);
    }
    syncRunOptionsSummary();

    setModality(kind, { refresh: false });

    // Restore 3D inset & meta
    molViz?.setViz(rec.input_viz || null);
    if ($("inset-viz-meta")) {
      if (rec.input_viz && rec.input_viz.mode === "drug") {
        const logpStr = rec.input_viz.logp != null ? ` · LogP ${rec.input_viz.logp}` : "";
        $("inset-viz-meta").textContent = `${rec.input_viz.formula} · MW ${rec.input_viz.mw}${logpStr}`;
      } else if (rec.input_viz && rec.input_viz.mode === "crispr") {
        const edgeCnt = rec.input_viz.total_edges ?? (rec.input_viz.edges || []).length;
        $("inset-viz-meta").textContent = `${edgeCnt} STRING edges`;
      } else if (kind === "raw") {
        $("inset-viz-meta").textContent = "Text perturbation";
      } else {
        $("inset-viz-meta").textContent = "Saved run";
      }
    }

    // Restore baseline sparkle context on CellCanvas
    if (rec.baseline) {
      cellCanvas?.setBaseline(rec.baseline);
    } else if (rec.state) {
      const pool = rec.state.all_genes || [...(rec.state.top_up || []), ...(rec.state.top_down || [])];
      const topBase = [...pool]
        .sort((a, b) => Number(b.ctrl_expr ?? b.base_expr ?? 0) - Number(a.ctrl_expr ?? a.base_expr ?? 0))
        .slice(0, 10)
        .map((g) => ({ gene: g.gene, expr: Number(g.ctrl_expr ?? g.base_expr ?? 0) }));
      cellCanvas?.setBaseline({ top_baseline_genes: topBase });
    }

    updatePredictionUI(rec.state, { tok_per_s: rec.tok_per_s });
    if ($("stage-phase-pill")) {
      const customNote = rec.is_custom_cell ? " (Custom Cell)" : "";
      $("stage-phase-pill").textContent = `Loaded saved run${customNote}: ${rec.title}`;
    }
    $("inspect-prompt-btn")?.classList.remove("hidden");
    $("download-csv-btn")?.classList.remove("hidden");
    $("download-json-btn")?.classList.remove("hidden");

    document.querySelector('.nav-tab[data-tab="studio"]')?.click();
    requestAnimationFrame(() => {
      volcanoChart?.redraw();
    });
  } catch (err) {
    const msg = `Could not load saved run: ${err?.message || "Unknown error."}`;
    showBatchAlert(msg);
    showRunAlert(msg);
  }
}

async function runComparison() {
  hideBatchAlert();
  const a = $("compare-a-select")?.value;
  const b = $("compare-b-select")?.value;
  if (!a || !b) {
    showBatchAlert("Run at least one prediction in Single-Cell Studio first so saved runs are available to compare.");
    return;
  }
  try {
    const cmp = await fetchJson(`/api/compare?a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}`);
    state.lastCompareResult = cmp;
    $("compare-output")?.classList.remove("hidden");
    if ($("cmp-pearson")) $("cmp-pearson").textContent = cmp.pearson_r != null ? cmp.pearson_r.toFixed(3) : "—";
    if ($("cmp-spearman")) $("cmp-spearman").textContent = cmp.spearman_rho != null ? cmp.spearman_rho.toFixed(3) : "—";
    if ($("cmp-shared")) $("cmp-shared").textContent = String(cmp.shared_gene_count ?? 0);
    if ($("cmp-opposite")) $("cmp-opposite").textContent = String((cmp.opposite || []).length);

    compareChart?.setData(cmp.scatter, cmp.run_a.title, cmp.run_b.title);

    const fillMini = (elId, list, cls) => {
      const ul = $(elId);
      if (!ul) return;
      ul.innerHTML = "";
      for (const row of list.slice(0, 20)) {
        const li = document.createElement("li");
        li.innerHTML = `<span class="${cls}">${escapeAlertHtml(row.gene)}</span><span>${row.lfc_a.toFixed(2)} vs ${row.lfc_b.toFixed(2)}</span>`;
        ul.appendChild(li);
      }
    };
    fillMini("cmp-up-list", cmp.shared_up || [], "up-text");
    fillMini("cmp-down-list", cmp.shared_down || [], "down-text");
    fillMini("cmp-opp-list", cmp.opposite || [], "warn-text");
  } catch (err) {
    showBatchAlert(`Run comparison failed: ${err?.message || "Unknown error."}`);
  }
}

function setBatchTemplate(kind) {
  let items = [];
  if (kind === "dose") {
    const pano = "Cc1[nH]c2ccccc2c1CCNCc1ccc(/C=C/C(=O)NO)cc1";
    items = [0.05, 0.5, 5.0].map((d) => ({
      label: `Panobinostat ${d} uM`,
      dataset: "tahoe",
      cell_idx: 0,
      kind: "drug",
      drug_name: "Panobinostat",
      smiles: pano,
      concentration_um: d,
    }));
  } else if (kind === "multicell") {
    const pano = "Cc1[nH]c2ccccc2c1CCNCc1ccc(/C=C/C(=O)NO)cc1";
    items = [0, 1, 2, 3, 4].map((c) => ({
      label: `A549 Cell #${c}`,
      dataset: "tahoe",
      cell_idx: c,
      kind: "drug",
      drug_name: "Panobinostat",
      smiles: pano,
      concentration_um: 0.5,
    }));
  } else {
    const oncologyIds = ["panobinostat", "dasatinib", "trametinib", "bortezomib"];
    const byId = new Map(state.presets.filter((p) => p.kind === "drug").map((p) => [p.id, p]));
    items = oncologyIds
      .map((id) => byId.get(id))
      .filter(Boolean)
      .map((p) => ({
        label: p.name,
        dataset: p.dataset,
        cell_idx: 0,
        kind: "drug",
        drug_name: p.drugName || p.name,
        smiles: p.smiles,
        concentration_um: p.concentration_um ?? 0.5,
      }));
  }
  if ($("batch-queue-json")) $("batch-queue-json").value = JSON.stringify(items, null, 2);
  renderBatchQueueVisual();
}

function renderBatchQueueVisual() {
  const wrap = $("batch-queue-visual");
  const cntEl = $("batch-queue-count");
  if (!wrap) return;
  let items = [];
  try {
    const parsed = JSON.parse($("batch-queue-json")?.value || "[]");
    if (Array.isArray(parsed)) items = parsed;
  } catch {
    if (cntEl) cntEl.textContent = "Invalid JSON";
    wrap.innerHTML = `<div class="batch-q-empty">Raw queue JSON has a syntax error — open Edit Raw Queue JSON below to fix it.</div>`;
    return;
  }
  if (cntEl) cntEl.textContent = `${items.length} item${items.length === 1 ? "" : "s"}`;
  wrap.innerHTML = "";
  if (items.length === 0) {
    wrap.innerHTML = `<div class="batch-q-empty">Queue is empty — pick a template above or click Add Current Studio Setup.</div>`;
    return;
  }
  items.forEach((it, idx) => {
    const row = document.createElement("div");
    row.className = "batch-q-item";
    const lbl = it.label || it.drug_name || it.gene || `Item #${idx + 1}`;
    const ds = String(it.dataset || "tahoe").toUpperCase();
    const kind = String(it.kind || "drug");
    const detail =
      kind === "drug"
        ? `Drug · ${it.concentration_um ?? 0.5} µM · ${ds} Cell #${it.cell_idx ?? 0}`
        : kind === "crispr"
        ? `CRISPR ${it.gene || ""} · ${ds} Cell #${it.cell_idx ?? 0}`
        : `Custom Prompt · ${ds} Cell #${it.cell_idx ?? 0}`;
    row.innerHTML = `
      <div class="batch-q-main">
        <span class="batch-q-title">${idx + 1}. ${escapeAlertHtml(lbl)}</span>
        <span class="batch-q-meta">${escapeAlertHtml(detail)}</span>
      </div>
      <button type="button" class="btn-ghost btn-sm batch-q-del" aria-label="Remove item" title="Remove from queue">${iconSvg("close", "ui-icon-xs")}</button>
    `;
    row.querySelector(".batch-q-del")?.addEventListener("click", () => {
      const next = items.filter((_, j) => j !== idx);
      if ($("batch-queue-json")) $("batch-queue-json").value = JSON.stringify(next, null, 2);
      renderBatchQueueVisual();
    });
    wrap.appendChild(row);
  });
}

function addCurrentStudioSetupToBatch() {
  hideBatchAlert();
  let items = [];
  try {
    const parsed = JSON.parse($("batch-queue-json")?.value || "[]");
    if (Array.isArray(parsed)) items = parsed;
  } catch {
    items = [];
  }
  if (items.length >= 32) {
    showBatchAlert("Batch queue is at the 32-item maximum. Remove an item first.");
    return;
  }
  const ds = $("dataset-select")?.value || "tahoe";
  const cellIdx = Number($("cell-idx-slider")?.value || 0);
  let spec;
  if (state.kind === "drug") {
    const smi = ($("smiles-input")?.value || "").replace(/\s+/g, "");
    if (!smi || !state.smilesValid) {
      showBatchAlert("Current Studio drug SMILES is empty or invalid. Select a valid compound first.");
      return;
    }
    const name = ($("drug-name-input")?.value || "Compound").trim();
    const dose = getDoseValue();
    spec = {
      label: `${name} ${formatDoseLabel(dose)}`,
      dataset: ds,
      cell_idx: cellIdx,
      kind: "drug",
      drug_name: name,
      smiles: smi,
      concentration_um: dose,
    };
  } else if (state.kind === "crispr") {
    const gene = ($("gene-input")?.value || "").trim().toUpperCase();
    if (!gene) {
      showBatchAlert("Enter a CRISPR target gene in Single-Cell Studio first.");
      return;
    }
    spec = {
      label: `CRISPR ${gene} (Cell #${cellIdx})`,
      dataset: ds,
      cell_idx: cellIdx,
      kind: "crispr",
      gene,
    };
  } else {
    const raw = ($("raw-pert-input")?.value || "").trim();
    if (!raw) {
      showBatchAlert("Enter a custom prompt in Single-Cell Studio first.");
      return;
    }
    spec = {
      label: formatCompactLabel(raw.split(/\r?\n/)[0], 28),
      dataset: ds,
      cell_idx: cellIdx,
      kind: "raw",
      raw_perturbation: raw,
    };
  }
  if (state.customCellText) {
    spec.custom_cell_text = state.customCellText;
  }
  items.push(spec);
  if ($("batch-queue-json")) $("batch-queue-json").value = JSON.stringify(items, null, 2);
  renderBatchQueueVisual();
}

function renderBatchResults(evt) {
  state.lastBatchResult = evt;
  $("batch-results-area")?.classList.remove("hidden");
  const tbl = $("batch-heatmap-table");
  if (!tbl) return;
  const genes = evt.matrix_genes || [];
  const rows = evt.matrix_rows || [];

  let html = "<thead><tr><th>Perturbation</th>";
  for (const g of genes) html += `<th>${escapeAlertHtml(g)}</th>`;
  html += "</tr></thead><tbody>";

  const pal = readThemePalette();
  const cellInk = pal.isLight ? pal.heading : pal.text;
  for (const r of rows) {
    html += `<tr><td style="font-weight:600;">${escapeAlertHtml(r.label)}</td>`;
    for (const v of r.values) {
      const mag = Math.min(1.0, Math.abs(v) / 1.5);
      const alpha = Number((0.20 + mag * 0.18).toFixed(2));
      const bg =
        v > 0.001
          ? withAlpha(pal.up, alpha)
          : v < -0.001
          ? withAlpha(pal.down, alpha)
          : "transparent";
      html += `<td class="mono" style="background:${bg};color:${cellInk};font-weight:600;text-align:right;">${v === 0 ? "0" : v.toFixed(2)}</td>`;
    }
    html += "</tr>";
  }
  html += "</tbody>";
  tbl.innerHTML = html;

  const meanWrap = $("batch-mean-summary");
  if (meanWrap) {
    meanWrap.innerHTML = "";
    for (const m of (evt.mean_lfc_top || []).slice(0, 14)) {
      const chip = document.createElement("span");
      chip.className = `mean-chip ${m.mean_lfc >= 0 ? "up-text" : "down-text"}`;
      chip.textContent = `${m.gene}: ${m.mean_lfc >= 0 ? "+" : ""}${m.mean_lfc.toFixed(2)} (${m.consistency})`;
      meanWrap.appendChild(chip);
    }
  }
}

async function runBatchScreen() {
  if (state.batchAbortController) return;
  hideBatchAlert();
  let items;
  try {
    items = JSON.parse($("batch-queue-json")?.value || "[]");
  } catch (err) {
    showBatchAlert(`Invalid batch JSON: ${err.message}`);
    return;
  }
  if (!Array.isArray(items) || items.length === 0) {
    showBatchAlert("Add at least 1 experiment to the batch queue (pick a template or click Add Current Studio Setup).");
    return;
  }
  if (items.length > 32) {
    showBatchAlert(`Batch queue has ${items.length} items (maximum 32 per screen).`);
    return;
  }
  const tracked = ($("batch-tracked-genes")?.value || "")
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);

  const batchCtrl = new AbortController();
  state.batchAbortController = batchCtrl;
  const itemErrors = [];

  const batchBtn = $("run-batch-btn");
  const stopBatchBtn = $("stop-batch-btn");
  if (batchBtn) {
    batchBtn.classList.add("is-running");
    batchBtn.disabled = true;
    batchBtn.textContent = "Running Batch...";
  }
  stopBatchBtn?.classList.remove("hidden");
  $("batch-progress-box")?.classList.remove("hidden");
  if ($("batch-progress-fill")) $("batch-progress-fill").style.width = "0%";

  try {
    await streamSsePost(
      "/api/batch/stream",
      {
        items,
        tracked_genes: tracked,
        max_new_tokens: Number($("batch-tokens-select")?.value || 256),
        temperature: Number($("temp-select")?.value || 0.0),
        top_k: state.settings.topK,
        top_p: state.settings.topP,
        num_ctx: state.settings.numCtx,
        provider: state.settings.provider,
        base_url: state.settings.baseUrl,
        model: state.settings.model,
      },
      (evt) => {
        if (evt.type === "item_started") {
          const pct = Math.round((evt.index / evt.total) * 100);
          if ($("batch-progress-label")) {
            $("batch-progress-label").textContent = `Running (${evt.index + 1}/${evt.total}): ${evt.label}`;
          }
          if ($("batch-progress-pct")) $("batch-progress-pct").textContent = `${pct}%`;
          if ($("batch-progress-fill")) $("batch-progress-fill").style.width = `${pct}%`;
        } else if (evt.type === "item_complete") {
          const pct = Math.round(((evt.index + 1) / evt.total) * 100);
          if ($("batch-progress-pct")) $("batch-progress-pct").textContent = `${pct}%`;
          if ($("batch-progress-fill")) $("batch-progress-fill").style.width = `${pct}%`;
        } else if (evt.type === "item_error") {
          const pct = Math.round(((evt.index + 1) / evt.total) * 100);
          if ($("batch-progress-pct")) $("batch-progress-pct").textContent = `${pct}%`;
          if ($("batch-progress-fill")) $("batch-progress-fill").style.width = `${pct}%`;
          itemErrors.push(`${evt.label || `Item #${evt.index + 1}`}: ${evt.message || evt.error || "failed"}`);
          showBatchAlert(`Skipped failed item(s): ${itemErrors.join(" | ")}`);
        } else if (evt.type === "batch_complete") {
          const failed = Number(evt.failed_count || itemErrors.length || 0);
          const succeeded = Math.max(0, Number(evt.total || 0) - failed);
          if ($("batch-progress-label")) {
            $("batch-progress-label").textContent =
              failed > 0
                ? `Completed ${succeeded}/${evt.total} runs (${failed} failed)`
                : `Completed ${evt.total} runs`;
          }
          if ($("batch-progress-pct")) $("batch-progress-pct").textContent = "100%";
          if ($("batch-progress-fill")) $("batch-progress-fill").style.width = "100%";
          if ((evt.matrix_rows || []).length > 0) {
            renderBatchResults(evt);
          }
          refreshRunsList();
        } else if (evt.type === "error") {
          if ($("batch-progress-label")) $("batch-progress-label").textContent = `Error: ${evt.message}`;
          showBatchAlert(evt.message || "Batch screen error.");
        }
      },
      batchCtrl.signal
    );
  } catch (err) {
    if (err && err.name === "AbortError") {
      if ($("batch-progress-label")) $("batch-progress-label").textContent = "Batch stopped by user";
    } else {
      const msg = err && err.message ? err.message : "Batch screen failed.";
      if ($("batch-progress-label")) {
        $("batch-progress-label").textContent = `Error: ${msg}`;
      }
      showBatchAlert(msg);
    }
  } finally {
    state.batchAbortController = null;
    stopBatchBtn?.classList.add("hidden");
    if (batchBtn) {
      batchBtn.classList.remove("is-running");
      batchBtn.disabled = false;
      batchBtn.innerHTML = `${iconSvg("play")} Run Batch Screen`;
    }
  }
}

async function validateCustomCell() {
  const ds = $("custom-dataset-select")?.value || "tahoe";
  const raw = $("custom-cell-textarea")?.value || "";
  const rep = $("custom-parse-report");
  try {
    const res = await fetchJson("/api/custom-cell/parse", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dataset: ds, raw_text: raw }),
    });
    if (rep) {
      rep.classList.remove("hidden");
      const topStr = (res.top_baseline_genes || []).map((g) => `${g.gene} (${g.expr})`).join(", ");
      rep.innerHTML = `
        <strong class="up-text">${iconSvg("check", "ui-icon-xs")} Matched ${Number(res.matched_genes)} / ${Number(res.input_gene_count)} genes (${escapeAlertHtml(res.vocab_coverage_pct)}% coverage on ${escapeAlertHtml(res.dataset)})</strong>
        <div class="muted-text" style="margin-top:4px;">Mode detected: <code>${escapeAlertHtml(res.mode_detected)}</code></div>
        <div class="muted-text" style="margin-top:4px;">Top genes: ${escapeAlertHtml(topStr)}</div>
      `;
    }
    return true;
  } catch (err) {
    if (rep) {
      rep.classList.remove("hidden");
      rep.innerHTML = `<strong class="down-text">${iconSvg("fail", "ui-icon-xs")} ${escapeAlertHtml(err.message)}</strong>`;
    }
    return false;
  }
}

function wireSettingsThemeStudio(on) {
  // Settings modal tab switching (appearance | diagrams | backend)
  const settingsTabs = document.querySelectorAll(".settings-tab[data-stab]");
  const switchSettingsTab = (tabName) => {
    settingsTabs.forEach((b) => {
      const isMatch = b.dataset.stab === tabName;
      b.classList.toggle("active", isMatch);
      b.setAttribute("aria-selected", String(isMatch));
    });
    for (const key of ["appearance", "diagrams", "backend"]) {
      const panel = $(`stab-${key}`);
      if (!panel) continue;
      const isMatch = key === tabName;
      panel.classList.toggle("active", isMatch);
      panel.classList.toggle("hidden", !isMatch);
    }
  };
  settingsTabs.forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.dataset.stab) switchSettingsTab(btn.dataset.stab);
    });
  });

  // Theme swatch cards in Settings Studio
  document.querySelectorAll("#theme-swatch-grid .theme-swatch-card[data-theme-pick], .theme-swatch-card[data-theme-pick]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const pick = btn.dataset.themePick;
      if (pick) applyTheme(pick, { persist: true, emit: true });
    });
  });

  // Live custom color pickers
  for (const item of COLOR_PICKER_MAP) {
    on(item.id, "input", (e) => {
      const val = rgbToHex(e.target.value, "#38f2ff");
      const cur = getVisualPrefs();
      const nextColors = { ...(cur.customColors || {}), [item.cssVar]: val };
      applyVisualPrefs({ customColors: nextColors }, { persist: true, emit: true });
      redrawThemedCharts();
    });
  }

  // Reset custom color overrides
  on("reset-custom-colors-btn", "click", () => {
    const applied = applyVisualPrefs({ customColors: null }, { persist: true, emit: true });
    syncColorPickersFromComputed(applied.customColors);
    redrawThemedCharts();
  });

  // Geometry, glow, scanlines, grid, reduced motion
  on("cfg-corners", "change", (e) => {
    applyVisualPrefs({ corners: e.target.value }, { persist: true, emit: true });
  });

  on("cfg-glow-slider", "input", (e) => {
    const pct = Math.max(0, Math.min(150, Number(e.target.value || 100)));
    if ($("cfg-glow-readout")) $("cfg-glow-readout").textContent = `${pct}%`;
    applyVisualPrefs({ glowScale: pct / 100 }, { persist: true, emit: true });
  });

  on("cfg-scanlines", "change", (e) => {
    const onFlag = readToggleEl(e.target, true);
    applyVisualPrefs({ scanlines: onFlag ? "on" : "off" }, { persist: true, emit: true });
  });

  on("cfg-grid-bg", "change", (e) => {
    const onFlag = readToggleEl(e.target, true);
    applyVisualPrefs({ grid: onFlag ? "on" : "off" }, { persist: true, emit: true });
  });

  on("cfg-reduced-motion", "change", (e) => {
    const onFlag = readToggleEl(e.target, false);
    applyVisualPrefs({ reducedMotion: onFlag ? "on" : "off" }, { persist: true, emit: true });
  });

  // Diagrams global defaults
  const updateDiagPref = (patch) => {
    const applied = applyVisualPrefs({ diagPrefs: patch }, { persist: true, emit: true });
    propagateDiagPrefs(applied.diagPrefs);
    redrawThemedCharts();
  };

  on("cfg-diag-labels", "change", (e) => {
    updateDiagPref({ labelMode: e.target.value });
  });

  on("cfg-diag-reticles", "change", (e) => {
    updateDiagPref({ showReticles: readToggleEl(e.target, true) });
  });

  on("cfg-diag-autorotate", "change", (e) => {
    updateDiagPref({ autoRotate: readToggleEl(e.target, true) });
  });

  on("cfg-diag-speed", "input", (e) => {
    const speed = readSpeedSlider(e.target);
    if ($("cfg-diag-speed-readout")) $("cfg-diag-speed-readout").textContent = `${speed.toFixed(2)}×`;
    updateDiagPref({ animSpeed: speed });
  });

  // Reset all visual & diagram preferences
  on("reset-visual-prefs-btn", "click", () => {
    const applied = applyVisualPrefs(
      {
        theme: DEFAULT_VISUAL_PREFS.theme,
        corners: DEFAULT_VISUAL_PREFS.corners,
        scanlines: DEFAULT_VISUAL_PREFS.scanlines,
        grid: DEFAULT_VISUAL_PREFS.grid,
        reducedMotion: DEFAULT_VISUAL_PREFS.reducedMotion,
        glowScale: DEFAULT_VISUAL_PREFS.glowScale,
        customColors: null,
        diagPrefs: { ...DEFAULT_DIAG_PREFS },
      },
      { persist: true, emit: true }
    );
    syncSettingsStudioUI(applied);
    propagateDiagPrefs(applied.diagPrefs);
    redrawThemedCharts();
  });

  return switchSettingsTab;
}

function wireDiagramToolbars(on) {
  // 1. Single-Cell Bio-HUD toolbar
  document.querySelectorAll("#tab-studio [data-loc]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const loc = btn.dataset.loc || "all";
      cellCanvas?.setFilter({ compartment: loc });
      syncCellToolbarFromCanvas();
    });
  });

  on("cell-dir-filter", "change", (e) => {
    cellCanvas?.setFilter({ direction: e.target.value || "both" });
    syncCellToolbarFromCanvas();
  });

  on("cell-labels-mode", "change", (e) => {
    cellCanvas?.setFilter({ labelMode: e.target.value || "featured" });
    syncCellToolbarFromCanvas();
  });

  on("cell-reticle-btn", "click", () => {
    if (!cellCanvas) return;
    const cur = cellCanvas.getFilter();
    cellCanvas.setFilter({ showReticle: !cur.showReticle });
    syncCellToolbarFromCanvas();
  });

  on("cell-pause-btn", "click", () => {
    if (!cellCanvas) return;
    const cur = cellCanvas.getFilter();
    cellCanvas.setFilter({ paused: !cur.paused });
    syncCellToolbarFromCanvas();
  });

  on("cell-zoom-in-btn", "click", () => cellCanvas?.zoomBy(1.22));
  on("cell-zoom-out-btn", "click", () => cellCanvas?.zoomBy(1 / 1.22));
  on("cell-zoom-reset-btn", "click", () => cellCanvas?.resetView());
  on("cell-png-btn", "click", () => cellCanvas?.exportPng(`cellgemma_cell_${state.activePresetId || "hud"}.png`));

  // 2. 3D Compound / STRING Network toolbar
  on("mol-spin-btn", "click", () => {
    molViz?.toggleSpin();
    syncMolToolbarFromViz();
  });
  on("mol-labels-btn", "click", () => {
    molViz?.toggleLabels();
    syncMolToolbarFromViz();
  });
  on("mol-reset-btn", "click", () => molViz?.resetView());
  on("mol-png-btn", "click", () => molViz?.exportPng(`cellgemma_3d_${state.activePresetId || "mol"}.png`));

  // 3. Volcano / Shift Plot toolbar
  on("volcano-y-mode", "change", (e) => {
    volcanoChart?.setOptions({ yMode: e.target.value });
  });
  on("volcano-color-mode", "change", (e) => {
    volcanoChart?.setOptions({ colorMode: e.target.value });
  });
  on("volcano-labels-slider", "input", (e) => {
    const cnt = Number(e.target.value || 8);
    if ($("volcano-labels-val")) $("volcano-labels-val").textContent = String(cnt);
    volcanoChart?.setOptions({ labelCount: cnt });
  });
  on("volcano-search-input", "input", (e) => {
    volcanoChart?.setOptions({ searchQuery: e.target.value });
  });
  on("volcano-reset-btn", "click", () => {
    if ($("volcano-y-mode")) $("volcano-y-mode").value = "lfc";
    if ($("volcano-color-mode")) $("volcano-color-mode").value = "direction";
    if ($("volcano-labels-slider")) $("volcano-labels-slider").value = "8";
    if ($("volcano-labels-val")) $("volcano-labels-val").textContent = "8";
    if ($("volcano-search-input")) $("volcano-search-input").value = "";
    volcanoChart?.resetAll();
  });
  on("volcano-png-btn", "click", () => {
    volcanoChart?.exportPng(`cellgemma_volcano_${state.activePresetId || "shift"}.png`);
  });

  // 4. Run A vs B Compare Scatter toolbar
  document.querySelectorAll(".cmp-cat-btn[data-cat]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const cat = btn.dataset.cat;
      if (!cat || !compareChart) return;
      compareChart.toggleCategory(cat);
      syncCompareCategoryButtons();
    });
  });

  on("cmp-labels-slider", "input", (e) => {
    const cnt = Number(e.target.value || 7);
    if ($("cmp-labels-val")) $("cmp-labels-val").textContent = String(cnt);
    compareChart?.setOptions({ labelCount: cnt });
  });

  on("cmp-reset-btn", "click", () => {
    if ($("cmp-labels-slider")) $("cmp-labels-slider").value = "7";
    if ($("cmp-labels-val")) $("cmp-labels-val").textContent = "7";
    compareChart?.resetAll();
    syncCompareCategoryButtons();
  });

  on("cmp-png-btn", "click", () => {
    compareChart?.exportPng("cellgemma_compare_scatter.png");
  });
}

function wireEvents() {
  const on = (id, ev, fn) => {
    const el = $(id);
    if (el) el.addEventListener(ev, fn);
  };

  // Primary nav tabs
  document.querySelectorAll(".nav-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = btn.dataset.tab;
      document.querySelectorAll(".nav-tab").forEach((b) => b.classList.toggle("active", b === btn));
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === `tab-${tab}`));
      const isStudio = tab === "studio";
      cellCanvas?.setVisible(isStudio);
      molViz?.setVisible(isStudio);
      if (isStudio) {
        requestAnimationFrame(() => volcanoChart?.redraw());
      }
      if (tab === "batch") {
        refreshRunsList();
        renderBatchQueueVisual();
        requestAnimationFrame(() => compareChart?.redraw());
      }
      if (tab === "sequence" && seqLab && typeof seqLab.onShow === "function") {
        seqLab.onShow();
      }
    });
  });

  // Analytics subtabs (Studio only — exclude Sequence Lab subtabs)
  document.querySelectorAll("#tab-studio .an-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      const an = btn.dataset.an;
      document.querySelectorAll("#tab-studio .an-tab").forEach((b) => b.classList.toggle("active", b === btn));
      document.querySelectorAll("#tab-studio .an-panel").forEach((p) => p.classList.toggle("active", p.id === `an-${an}`));
      if (an === "volcano") {
        if (state.volcanoDirty && state.lastPredictionState) {
          const entries = state.lastPredictionState.all_genes || [
            ...(state.lastPredictionState.top_up || []),
            ...(state.lastPredictionState.top_down || []),
          ];
          volcanoChart?.setData(entries);
          state.volcanoDirty = false;
        } else {
          requestAnimationFrame(() => volcanoChart?.redraw());
        }
      } else if (an === "table" && state.geneTableDirty) {
        renderGeneTable();
        state.geneTableDirty = false;
      }
    });
  });

  // Header theme selector
  on("theme-select", "change", (e) => {
    applyTheme(e.target.value, { persist: true, emit: true });
  });

  // Settings Theme Studio & Diagram Toolbars
  const switchSettingsTab = wireSettingsThemeStudio(on);
  wireDiagramToolbars(on);

  // Modality buttons
  document.querySelectorAll("#modality-segmented .seg-btn").forEach((b) => {
    b.addEventListener("click", () => setModality(b.dataset.kind));
  });

  on("drug-category-filter", "change", () => populateDrugLibrary({ autoApply: true }));
  on("drug-library-select", "change", (e) => {
    const found = state.presets.find((p) => p.id === e.target.value);
    if (found) applyPreset(found);
  });

  on("dose-slider", "input", (e) => {
    setDoseValue(e.target.value);
  });
  on("dose-input", "input", (e) => {
    const v = Number(e.target.value);
    if (Number.isFinite(v) && v > 0) setDoseValue(v);
  });
  on("dose-input", "change", (e) => {
    setDoseValue(e.target.value);
  });
  document.querySelectorAll(".dose-chip[data-dose]").forEach((btn) => {
    btn.addEventListener("click", () => {
      setDoseValue(btn.dataset.dose);
    });
  });

  on("cell-idx-slider", "input", (e) => {
    if ($("cell-idx-readout")) $("cell-idx-readout").textContent = `Cell #${e.target.value}`;
    syncRunOptionsSummary();
  });
  on("cell-idx-slider", "change", refreshInputPreview);
  on("max-tokens-select", "change", syncRunOptionsSummary);
  on("temp-select", "change", syncRunOptionsSummary);
  on("cell-random-btn", "click", () => {
    const slider = $("cell-idx-slider");
    if (!slider) return;
    const maxIdx = Math.max(1, Number(slider.max || 99));
    const randIdx = Math.floor(Math.random() * (maxIdx + 1));
    slider.value = String(randIdx);
    if ($("cell-idx-readout")) $("cell-idx-readout").textContent = `Cell #${randIdx}`;
    syncRunOptionsSummary();
    refreshInputPreview();
  });

  on("dataset-select", "change", refreshInputPreview);
  on("smiles-input", "input", () => {
    clearTimeout(smilesTimer);
    smilesTimer = setTimeout(refreshInputPreview, 300);
  });
  on("smiles-input", "change", refreshInputPreview);
  on("smiles-restore-btn", "click", () => {
    if ($("smiles-input") && state.lastValidSmiles) {
      $("smiles-input").value = state.lastValidSmiles;
      refreshInputPreview();
    }
  });
  on("smiles-clear-btn", "click", () => {
    clearTimeout(smilesTimer);
    smilesReqSeq++;
    if ($("smiles-input")) {
      $("smiles-input").value = "";
      state.smilesValid = false;
      state.smilesError = "SMILES field cleared.";
      state.lastCheckedSmiles = "";
      updateSmilesStatus(false, "Enter SMILES or pick a compound from the Drug Library.");
    }
    molViz?.setViz(null);
    if ($("inset-viz-meta")) $("inset-viz-meta").textContent = "No SMILES entered";
  });
  on("save-custom-preset-btn", "click", saveCurrentAsPreset);

  // Gene autocomplete
  on("gene-input", "input", (e) => {
    const q = e.target.value.trim();
    highlightGeneChip(q);
    clearTimeout(acTimer);
    if (!q) {
      $("gene-autocomplete")?.classList.add("hidden");
      return;
    }
    acTimer = setTimeout(async () => {
      try {
        const data = await fetchJson(`/api/genes/search?q=${encodeURIComponent(q)}`);
        const list = $("gene-autocomplete");
        if (!list) return;
        list.innerHTML = "";
        for (const r of data.results || []) {
          const div = document.createElement("div");
          div.className = "ac-item";
          div.innerHTML = `<span class="ac-sym">${escapeAlertHtml(r.gene)}</span><span class="ac-nick">${escapeAlertHtml(r.nick)}</span>`;
          div.addEventListener("click", () => {
            if ($("gene-input")) $("gene-input").value = r.gene;
            list.classList.add("hidden");
            highlightGeneChip(r.gene);
            refreshInputPreview();
          });
          list.appendChild(div);
        }
        list.classList.toggle("hidden", (data.results || []).length === 0);
      } catch {
        // ignore
      }
    }, 150);
  });
  on("gene-input", "change", () => {
    $("gene-autocomplete")?.classList.add("hidden");
    refreshInputPreview();
  });
  on("gene-input", "keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      $("gene-autocomplete")?.classList.add("hidden");
      refreshInputPreview();
    }
  });
  document.addEventListener("click", (e) => {
    if (!e.target.closest(".autocomplete-wrap")) {
      $("gene-autocomplete")?.classList.add("hidden");
    }
  });

  // Run & Stop
  on("run-btn", "click", runPrediction);
  on("stop-btn", "click", () => {
    if (state.abortController) state.abortController.abort();
  });

  // Table filtering
  on("table-search-input", "input", renderGeneTable);
  on("table-loc-filter", "change", renderGeneTable);
  on("table-dir-filter", "change", renderGeneTable);

  // Prompt modal & exports
  on("inspect-prompt-btn", "click", () => {
    if ($("prompt-modal-input")) $("prompt-modal-input").textContent = state.lastPrompt;
    if ($("prompt-modal-output")) $("prompt-modal-output").textContent = state.lastRawText;
    $("prompt-modal")?.classList.remove("hidden");
  });
  on("close-prompt-modal", "click", () => {
    $("prompt-modal")?.classList.add("hidden");
  });
  on("prompt-modal", "click", (e) => {
    if (e.target === $("prompt-modal")) $("prompt-modal").classList.add("hidden");
  });
  on("copy-prompt-btn", "click", async () => {
    const btn = $("copy-prompt-btn");
    if (!btn) return;
    const copied = await copyTextWithFallback(state.lastPrompt);
    clearTimeout(copyFlashTimer);
    if (!btn.dataset.defaultLabel) {
      btn.dataset.defaultLabel = btn.textContent || "Copy Prompt";
    }
    btn.textContent = copied ? "Copied!" : "Copy Failed";
    copyFlashTimer = setTimeout(() => {
      btn.textContent = btn.dataset.defaultLabel || "Copy Prompt";
      copyFlashTimer = null;
    }, 1600);
  });
  on("download-csv-btn", "click", () => {
    if (state.lastRunId) window.open(`/api/runs/${encodeURIComponent(state.lastRunId)}/csv`, "_blank");
  });
  on("download-json-btn", "click", () => {
    if (!state.lastPredictionState) return;
    const blob = new Blob([JSON.stringify(state.lastPredictionState, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${state.lastRunId || "cellgemma_prediction"}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  // Settings modal & diagnostics (all backend wiring preserved)
  const openSettings = (initialTab = "appearance") => {
    if ($("cfg-provider")) $("cfg-provider").value = state.settings.provider;
    if ($("cfg-base-url")) $("cfg-base-url").value = state.settings.baseUrl;
    if ($("cfg-num-ctx")) $("cfg-num-ctx").value = String(state.settings.numCtx);
    if ($("cfg-top-k")) $("cfg-top-k").value = String(state.settings.topK);
    if ($("cfg-top-p")) $("cfg-top-p").value = String(state.settings.topP);
    syncSettingsStudioUI(getVisualPrefs());
    if (initialTab && switchSettingsTab) switchSettingsTab(initialTab);
    $("settings-modal")?.classList.remove("hidden");
    refreshHealth();
  };
  on("settings-open-btn", "click", () => openSettings("appearance"));
  on("backend-status-btn", "click", () => openSettings("backend"));
  on("close-settings-modal", "click", () => {
    $("settings-modal")?.classList.add("hidden");
  });
  on("settings-modal", "click", (e) => {
    if (e.target === $("settings-modal")) $("settings-modal").classList.add("hidden");
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    const promptModal = $("prompt-modal");
    const settingsModal = $("settings-modal");
    if (promptModal && !promptModal.classList.contains("hidden")) {
      promptModal.classList.add("hidden");
    }
    if (settingsModal && !settingsModal.classList.contains("hidden")) {
      settingsModal.classList.add("hidden");
    }
  });

  on("cfg-provider", "change", (e) => {
    state.settings.provider = sanitizeProvider(e.target.value);
    state.settings.baseUrl = state.settings.provider === "llamacpp" ? "http://127.0.0.1:8080" : "http://127.0.0.1:11434";
    if ($("cfg-base-url")) $("cfg-base-url").value = state.settings.baseUrl;
    saveSettings();
    refreshHealth();
  });
  on("cfg-base-url", "change", (e) => {
    state.settings.baseUrl = sanitizeBaseUrl(e.target.value, state.settings.provider);
    e.target.value = state.settings.baseUrl;
    saveSettings();
    refreshHealth();
  });
  on("cfg-model", "change", (e) => {
    state.settings.model = (e.target.value || "").trim() || "cellgemma-e4b:latest";
    saveSettings();
    refreshHealth();
  });
  on("cfg-num-ctx", "change", (e) => {
    state.settings.numCtx = sanitizeClampedNumber(e.target.value, 8192, 512, 65536, true);
    e.target.value = String(state.settings.numCtx);
    saveSettings();
  });
  on("cfg-top-k", "change", (e) => {
    state.settings.topK = sanitizeClampedNumber(e.target.value, 64, 1, 500, true);
    e.target.value = String(state.settings.topK);
    saveSettings();
  });
  on("cfg-top-p", "change", (e) => {
    state.settings.topP = sanitizeClampedNumber(e.target.value, 0.95, 0.05, 1.0, false);
    e.target.value = String(state.settings.topP);
    saveSettings();
  });

  on("run-sanity-btn", "click", async () => {
    const box = $("sanity-result-box");
    if (!box) return;
    box.classList.remove("hidden");
    box.textContent = "Running 24-token deterministic verification against local backend...";
    if ($("run-sanity-btn")) $("run-sanity-btn").disabled = true;
    try {
      const res = await fetchJson("/api/sanity-check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: state.settings.provider,
          base_url: state.settings.baseUrl,
          model: state.settings.model,
          num_ctx: state.settings.numCtx,
        }),
      });
      box.innerHTML = `
        <strong class="${res.passed ? "up-text" : "down-text"}">${res.passed ? `${iconSvg("check", "ui-icon-xs")} PASSED` : `${iconSvg("warn", "ui-icon-xs")} FAILED`} — ${escapeAlertHtml(res.message)}</strong>
        <div style="margin-top:4px;opacity:0.85;">Tokens: ${escapeAlertHtml(res.raw_output)}</div>
      `;
    } catch (err) {
      box.innerHTML = `<strong class="down-text">${iconSvg("fail", "ui-icon-xs")} Error: ${escapeAlertHtml(err.message)}</strong>`;
    } finally {
      if ($("run-sanity-btn")) $("run-sanity-btn").disabled = false;
    }
  });

  // Assets download buttons
  const startAssetDownload = async (force = false) => {
    try {
      await fetchJson("/api/assets/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force }),
      });
      if (!assetPollTimer) {
        assetPollTimer = setInterval(async () => {
          try {
            const st = await fetchJson("/api/assets/status");
            updateAssetBanner(st.assets, st.datasets);
            if (st.assets.ready) {
              await loadConfigAndDatasets();
            }
          } catch (pollErr) {
            clearInterval(assetPollTimer);
            assetPollTimer = null;
            const pMsg = pollErr?.message || "Lost connection while polling asset download.";
            if ($("settings-assets-status")) $("settings-assets-status").textContent = `Error: ${pMsg}`;
            showRunAlert(`Asset download status check failed: ${pMsg}`);
          }
        }, 1000);
      }
    } catch (err) {
      const msg = err?.message || "Failed to start asset download.";
      if ($("asset-banner-title")) $("asset-banner-title").textContent = "Asset Download Error";
      if ($("asset-banner-desc")) $("asset-banner-desc").textContent = msg;
      if ($("settings-assets-status")) $("settings-assets-status").textContent = `Error: ${msg}`;
      showRunAlert(`Could not start asset download: ${msg}`);
    }
  };
  on("asset-download-btn", "click", () => startAssetDownload(false));
  on("force-redownload-btn", "click", () => startAssetDownload(true));

  // Batch & Compare
  on("tpl-dose-sweep", "click", () => setBatchTemplate("dose"));
  on("tpl-multicell", "click", () => setBatchTemplate("multicell"));
  on("tpl-drug-panel", "click", () => setBatchTemplate("panel"));
  on("batch-add-current-btn", "click", addCurrentStudioSetupToBatch);
  on("batch-queue-json", "input", renderBatchQueueVisual);
  on("run-batch-btn", "click", runBatchScreen);
  on("stop-batch-btn", "click", () => {
    if (state.batchAbortController) state.batchAbortController.abort();
  });
  on("refresh-runs-btn", "click", refreshRunsList);
  on("compare-btn", "click", runComparison);
  on("batch-csv-btn", "click", () => {
    const r = state.lastBatchResult;
    if (!r) return;
    const lines = [["Perturbation", ...(r.matrix_genes || [])].join(",")];
    for (const row of r.matrix_rows || []) {
      lines.push([`"${String(row.label ?? "").replace(/"/g, '""')}"`, ...row.values].join(","));
    }
    const blob = new Blob([lines.join("\n")], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "cellgemma_batch_matrix.csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  // Custom cell tab
  on("load-sample-custom-btn", "click", () => {
    if ($("custom-cell-textarea")) $("custom-cell-textarea").value = SAMPLE_CUSTOM_CELL;
    validateCustomCell();
  });
  on("custom-file-input", "change", (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if ($("custom-cell-textarea")) $("custom-cell-textarea").value = String(reader.result || "");
      validateCustomCell();
    };
    reader.readAsText(file);
  });
  on("validate-custom-btn", "click", validateCustomCell);
  on("apply-custom-btn", "click", async () => {
    const ok = await validateCustomCell();
    if (!ok) return;
    state.customCellText = $("custom-cell-textarea")?.value || "";
    if ($("dataset-select") && $("custom-dataset-select")) {
      $("dataset-select").value = $("custom-dataset-select").value;
    }
    $("custom-cell-active-badge")?.classList.remove("hidden");
    $("clear-custom-btn")?.classList.remove("hidden");
    $("cell-idx-group")?.classList.add("hidden");
    syncRunOptionsSummary();
    document.querySelector('.nav-tab[data-tab="studio"]')?.click();
    refreshInputPreview();
  });
  const clearCustomCell = () => {
    state.customCellText = "";
    $("custom-cell-active-badge")?.classList.add("hidden");
    $("clear-custom-btn")?.classList.add("hidden");
    $("cell-idx-group")?.classList.remove("hidden");
    syncRunOptionsSummary();
    refreshInputPreview();
  };
  on("clear-custom-btn", "click", clearCustomCell);
  on("custom-cell-active-badge", "click", clearCustomCell);

  // Clean DPR redraws on window resize
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      redrawThemedCharts();
    }, 80);
  });
}

async function init() {
  initThemeAndPrefs();

  const initialHeadline = $("verdict-headline");
  if (initialHeadline) {
    initialHeadline.dataset.text = initialHeadline.textContent || "";
  }

  cellCanvas = new CellCanvas($("cell-canvas"), $("gene-tooltip"), $("cell-pinned-card"));

  molViz = new MolVisualizer($("mol-canvas"), {
    hoverReadoutEl: $("mol-hover-readout"),
    onPartnerClick: (symbol) => {
      if (!symbol) return;
      const focused = focusGeneInStudio(symbol);
      if (focused) return;
      if (state.lastPredictionState && $("table-search-input")) {
        $("table-search-input").value = symbol;
        renderGeneTable();
      } else if (state.kind === "crispr" && $("gene-input")) {
        $("gene-input").value = symbol;
        highlightGeneChip(symbol);
        refreshInputPreview();
      }
    },
  });

  volcanoChart = createVolcanoPlot($("volcano-canvas"), $("volcano-tooltip"), {
    onPointClick: (entry) => {
      if (entry && entry.gene) focusGeneInStudio(entry.gene);
    },
  });

  compareChart = createCompareScatter($("compare-canvas"), $("compare-tooltip"));

  wireEvents();

  seqLab = initSequenceLab({
    onBridgeToCellGemma: (gene) => {
      const cleanGene = String(gene || "").trim().toUpperCase();
      if (!cleanGene) return;
      document.querySelectorAll(".preset-pill.active").forEach((p) => p.classList.remove("active"));
      state.activePresetId = "bridge_" + cleanGene.toLowerCase();
      document.querySelector('.nav-tab[data-tab="studio"]')?.click();
      const dsSel = $("dataset-select");
      if (dsSel && dsSel.querySelector('option[value="k562"]')) {
        dsSel.value = "k562";
      }
      if ($("gene-input")) $("gene-input").value = cleanGene;
      highlightGeneChip(cleanGene);
      setModality("crispr");
      runPrediction();
    },
  });

  // Propagate saved diagram prefs & sync all toolbar states
  const prefs = getVisualPrefs();
  propagateDiagPrefs(prefs.diagPrefs);
  syncCellToolbarFromCanvas();
  syncMolToolbarFromViz();
  syncCompareCategoryButtons();

  await loadConfigAndDatasets();
  setBatchTemplate("dose");
  await refreshHealth();
  await refreshRunsList();
}

init();
