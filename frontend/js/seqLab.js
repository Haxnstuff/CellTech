/** Sequence Lab controller: custom DNA/RNA hybridization thermodynamics, interactive 2D molecular sim, melting curves, motifs & ORFs. */

import { fetchJson } from "./api.js";
import {
  contrastInk,
  exportCanvasPng,
  getVisualPrefs,
  isReducedMotion,
  readThemePalette,
  withAlpha,
} from "./charts.js";
import { iconSvg } from "./icons.js";

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function cleanSeqClient(raw) {
  const lines = String(raw || "")
    .split(/\r?\n/)
    .map((ln) => ln.trim())
    .filter((ln) => ln && !ln.startsWith(">"));
  let joined = lines.join(" ").toUpperCase();
  joined = joined.replace(/[53]\s*['\u2032]?\s*[-:]?/g, "");
  joined = joined.replace(/[-:]?\s*[53]\s*['\u2032]?/g, "");
  return joined.replace(/[\s0-9\-.\|]+/g, "");
}

function revcompClient(seq) {
  const clean = cleanSeqClient(seq);
  const isRna = clean.includes("U") && !clean.includes("T");
  const map = isRna
    ? { A: "U", U: "A", T: "A", C: "G", G: "C" }
    : { A: "T", T: "A", U: "A", C: "G", G: "C" };
  let out = "";
  for (let i = clean.length - 1; i >= 0; i--) {
    out += map[clean[i]] || clean[i];
  }
  return out;
}

function parseExtraStrands(rawText) {
  const text = String(rawText || "").trim();
  if (!text) return [];
  const blocks = [];
  if (text.includes(">")) {
    let curName = "Extra Strand";
    let curLines = [];
    for (const rawLine of text.split(/\r?\n/)) {
      const s = rawLine.trim();
      if (!s) continue;
      if (s.startsWith(">")) {
        if (curLines.length) {
          blocks.push({ name: curName, seq: curLines.join("\n") });
          curLines = [];
        }
        curName = s.slice(1).trim() || `Extra Strand ${blocks.length + 1}`;
      } else {
        curLines.push(s);
      }
    }
    if (curLines.length) {
      blocks.push({ name: curName, seq: curLines.join("\n") });
    }
  } else {
    text.split(/\r?\n/).forEach((rawLine, idx) => {
      const s = rawLine.trim();
      if (s) blocks.push({ name: `Extra Strand ${idx + 1}`, seq: s });
    });
  }
  return blocks;
}

function formatAlignmentHtml(top, mid, bot) {
  let midHtml = "";
  for (const ch of String(mid || "")) {
    if (ch === "|") {
      midHtml += `<span class="seq-al-wc">|</span>`;
    } else if (ch === ":") {
      midHtml += `<span class="seq-al-flank">:</span>`;
    } else if (ch === "·") {
      midHtml += `<span class="seq-al-gg">·</span>`;
    } else if (ch === "x") {
      midHtml += `<span class="seq-al-mm">x</span>`;
    } else {
      midHtml += escapeHtml(ch);
    }
  }
  return `${escapeHtml(top || "")}\n${midHtml}\n${escapeHtml(bot || "")}`;
}

function formatOrfAaHtml(aa) {
  let out = "";
  for (const ch of String(aa || "")) {
    if (ch === "M") {
      out += `<span class="seq-aa-start">M</span>`;
    } else if (ch === "*") {
      out += `<span class="seq-aa-stop">*</span>`;
    } else {
      out += escapeHtml(ch);
    }
  }
  return out || `<span class="muted-text">(too short)</span>`;
}

async function copyTextSafe(text) {
  const payload = String(text || "");
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(payload);
      return true;
    } catch {
      // fall through
    }
  }
  const ta = document.createElement("textarea");
  ta.value = payload;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.top = "-9999px";
  document.body.appendChild(ta);
  ta.select();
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

function shortenSeq(seq, maxLen = 18) {
  const clean = cleanSeqClient(seq);
  if (!clean) return "—";
  if (clean.length <= maxLen) return `5'-${clean}-3'`;
  return `5'-${clean.slice(0, maxLen - 3)}…-3'`;
}

/** Interactive 2D Brownian-motion strand collision & duplex binding canvas simulator. */
class StrandContactSim {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas ? canvas.getContext("2d") : null;
    this.w = 420;
    this.h = 268;
    this.paused = false;
    this.visible = false;
    this.rafId = null;
    this.lastTs = 0;

    const initialDiag = getVisualPrefs().diagPrefs;
    this.speedMultiplier = Number(initialDiag.animSpeed || 1.0);
    this.strandCount = 16;

    this.strands = [];
    this.bonds = []; // { id, a, b, kind: 'het'|'hom1'|'hom2', ttl, maxTtl, age, cx, cy, vx, vy, angle, vAngle }
    this.sparks = []; // { x, y, vx, vy, life, maxLife, color }

    // Interactive hover & pointer grab state
    this.hovered = null; // { strand, bond }
    this.grab = null; // { strand, bond, pointerId, x, y, prevX, prevY, pullDist }

    this.params = {
      hasS2: true,
      tempC: 37,
      naMm: 150,
      heteroPct: 0,
      homo1Pct: 0,
      homo2Pct: 0,
      hairpin1Pct: 0,
      hairpin2Pct: 0,
      hetTau: 0.001,
      hom1Tau: 0.001,
      hom2Tau: 0.001,
      s1Name: "Strand 1",
      s2Name: "Strand 2",
      s1Seq: "",
      s2Seq: "",
      hetDg: null,
      hom1Dg: null,
      hom2Dg: null,
      hp1Dg: null,
      hp2Dg: null,
    };

    this._seedParticles();
    if (this.canvas) {
      this._bindInteractions();
    }
  }

  _bindInteractions() {
    const canvas = this.canvas;

    const getLocalPos = (e) => {
      const rect = canvas.getBoundingClientRect();
      return {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
      };
    };

    canvas.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      const pos = getLocalPos(e);
      const hit = this._hitTest(pos.x, pos.y);
      if (!hit) return;

      this.grab = {
        strand: hit.strand,
        bond: hit.bond,
        pointerId: e.pointerId,
        x: pos.x,
        y: pos.y,
        prevX: pos.x,
        prevY: pos.y,
        pullDist: 0,
      };
      this.hovered = hit;
      canvas.style.cursor = "grabbing";
      this._updateHoverReadout(hit, true, pos.x, pos.y);
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    });

    canvas.addEventListener("pointermove", (e) => {
      const pos = getLocalPos(e);
      if (this.grab) {
        this.grab.prevX = this.grab.x;
        this.grab.prevY = this.grab.y;
        this.grab.x = pos.x;
        this.grab.y = pos.y;
        this._updateHoverReadout({ strand: this.grab.strand, bond: this.grab.bond }, true, pos.x, pos.y);
        return;
      }

      const hit = this._hitTest(pos.x, pos.y);
      this.hovered = hit;
      canvas.style.cursor = hit ? "grab" : "default";
      this._updateHoverReadout(hit, false, pos.x, pos.y);
    });

    const releaseGrab = (e) => {
      if (!this.grab) return;
      const g = this.grab;
      const flingVx = Math.max(-180, Math.min(180, (g.x - g.prevX) * 26));
      const flingVy = Math.max(-180, Math.min(180, (g.y - g.prevY) * 26));
      if (g.strand && g.strand.bondId === null) {
        g.strand.vx = g.strand.vx * 0.4 + flingVx * 0.7;
        g.strand.vy = g.strand.vy * 0.4 + flingVy * 0.7;
      } else if (g.bond) {
        g.bond.vx = g.bond.vx * 0.5 + flingVx * 0.45;
        g.bond.vy = g.bond.vy * 0.5 + flingVy * 0.45;
      }
      const rx = g.x;
      const ry = g.y;
      this.grab = null;
      canvas.style.cursor = this.hovered ? "grab" : "default";
      this._updateHoverReadout(this.hovered, false, rx, ry);
      try {
        if (e && e.pointerId != null) canvas.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    };

    canvas.addEventListener("pointerup", releaseGrab);
    canvas.addEventListener("pointercancel", releaseGrab);
    canvas.addEventListener("pointerleave", () => {
      if (!this.grab) {
        this.hovered = null;
        this._updateHoverReadout(null, false);
      }
    });
  }

  _hitTest(mx, my) {
    // Check bound duplexes first so grabbing a duplex is snappy
    let bestBond = null;
    let bestBondD = 26;
    for (const b of this.bonds) {
      const d = Math.hypot(mx - b.cx, my - b.cy);
      if (d < bestBondD) {
        bestBondD = d;
        bestBond = b;
      }
    }
    if (bestBond) {
      const da = Math.hypot(mx - bestBond.a.x, my - bestBond.a.y);
      const db = Math.hypot(mx - bestBond.b.x, my - bestBond.b.y);
      return { strand: da <= db ? bestBond.a : bestBond.b, bond: bestBond };
    }

    let bestStrand = null;
    let bestD = 24;
    for (const s of this.strands) {
      const d = Math.hypot(mx - s.x, my - s.y);
      if (d < bestD) {
        bestD = d;
        bestStrand = s;
      }
    }
    if (bestStrand) {
      const bond = bestStrand.bondId ? this.bonds.find((b) => b.id === bestStrand.bondId) || null : null;
      return { strand: bestStrand, bond };
    }
    return null;
  }

  _updateHoverReadout(hit, isGrabbed) {
    const el = $("seq-sim-hover");
    if (!el) return;
    if (!hit || !hit.strand) {
      if (!el.classList.contains("is-idle")) {
        el.classList.remove("is-active");
        el.classList.add("is-idle");
        el.style.removeProperty("--sim-accent");
        el.innerHTML = `<div class="seq-sim-inspector-idle">Hover or drag any strand in the simulation to inspect it here.</div>`;
      }
      return;
    }

    const s = hit.strand;
    const b = hit.bond;
    if (b) {
      const kindLabel =
        b.kind === "het" ? "S1·S2 Heteroduplex" : b.kind === "hom1" ? "S1·S1 Homodimer" : "S2·S2 Homodimer";
      const dg = b.kind === "het" ? this.params.hetDg : b.kind === "hom1" ? this.params.hom1Dg : this.params.hom2Dg;
      const dgStr = dg != null ? `ΔG ${Number(dg).toFixed(2)} kcal/mol` : "transient complex";
      const spd = Math.hypot(b.vx, b.vy).toFixed(0);
      const actionHint = isGrabbed ? "Pulling (stretch to cleave)" : `τ ${b.ttl.toFixed(1)}s · Drag to pull apart`;
      const seqHint = b.kind === "hom2" ? shortenSeq(this.params.s2Seq, 22) : shortenSeq(this.params.s1Seq, 22);
      el.innerHTML = `
        <div class="seq-sim-inspector-head">
          <span class="seq-sim-inspector-title">${escapeHtml(kindLabel)}</span>
          <span class="seq-sim-inspector-hint">${escapeHtml(actionHint)}</span>
        </div>
        <div class="seq-sim-inspector-meta">
          <span>${escapeHtml(dgStr)} · ${spd} px/s @ ${this.params.tempC.toFixed(0)}°C</span>
          <span>${escapeHtml(seqHint)}</span>
        </div>
      `;
    } else {
      const species = s.type === 1 ? this.params.s1Name || "Strand 1" : this.params.s2Name || "Strand 2";
      const stateLabel = isGrabbed ? "Grabbed" : s.hairpin ? "Hairpin Stem-Loop" : "Free Monomer";
      const seq = s.type === 1 ? this.params.s1Seq : this.params.s2Seq;
      const hpDg = s.type === 1 ? this.params.hp1Dg : this.params.hp2Dg;
      const dgStr = s.hairpin && hpDg != null ? ` · ΔG ${Number(hpDg).toFixed(2)} kcal/mol` : "";
      const spd = Math.hypot(s.vx, s.vy).toFixed(0);
      const actionHint = isGrabbed ? "Dragging strand" : "Drag to move or collide";
      el.innerHTML = `
        <div class="seq-sim-inspector-head">
          <span class="seq-sim-inspector-title">${escapeHtml(species)} · ${escapeHtml(stateLabel)}</span>
          <span class="seq-sim-inspector-hint">${escapeHtml(actionHint)}</span>
        </div>
        <div class="seq-sim-inspector-meta">
          <span>${spd} px/s @ ${this.params.tempC.toFixed(0)}°C${escapeHtml(dgStr)}</span>
          <span>${escapeHtml(shortenSeq(seq, 24))}</span>
        </div>
      `;
    }

    el.classList.remove("is-idle");
    el.classList.add("is-active");
  }

  _spawnSparks(x, y, count, color, speed = 85) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = speed * (0.45 + Math.random() * 0.85);
      const maxLife = 0.28 + Math.random() * 0.34;
      this.sparks.push({
        x,
        y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        life: maxLife,
        maxLife,
        color,
      });
    }
  }

  shake() {
    const pal = readThemePalette();
    const tempScale = 0.75 + (this.params.tempC / 95) * 1.25;

    for (const s of this.strands) {
      if (s.bondId !== null) continue;
      const a = Math.random() * Math.PI * 2;
      const kick = (105 + Math.random() * 65) * tempScale;
      s.vx += Math.cos(a) * kick;
      s.vy += Math.sin(a) * kick;
      s.vAngle += (Math.random() - 0.5) * 4.5;
    }

    const surviving = [];
    for (const b of this.bonds) {
      const a = Math.random() * Math.PI * 2;
      const kick = (65 + Math.random() * 55) * tempScale;
      b.vx += Math.cos(a) * kick;
      b.vy += Math.sin(a) * kick;
      b.vAngle += (Math.random() - 0.5) * 3.0;
      // Kinetic shock can dissociate weak or aging complexes
      const pct = b.kind === "het" ? this.params.heteroPct : b.kind === "hom1" ? this.params.homo1Pct : this.params.homo2Pct;
      if (pct < 55 && Math.random() < 0.45) {
        this._breakBond(b, pal.cyberYellow || pal.action);
      } else {
        surviving.push(b);
      }
    }
    this.bonds = surviving;

    // Emit thermal burst sparks across the chamber
    for (let i = 0; i < 6; i++) {
      const sx = 36 + Math.random() * Math.max(40, this.w - 72);
      const sy = 36 + Math.random() * Math.max(40, this.h - 72);
      const col = i % 2 === 0 ? pal.action : pal.cyberCyan;
      this._spawnSparks(sx, sy, 5, col, 110);
    }
  }

  _breakBond(b, sparkColor = null) {
    const pal = readThemePalette();
    const col = sparkColor || (b.kind === "het" ? pal.up : pal.cyberYellow);
    const nx = -Math.sin(b.angle);
    const ny = Math.cos(b.angle);
    b.a.bondId = null;
    b.b.bondId = null;
    b.a.cooldown = 0.75;
    b.b.cooldown = 0.75;
    b.a.vx = -nx * 65 + (Math.random() - 0.5) * 35;
    b.a.vy = -ny * 65 + (Math.random() - 0.5) * 35;
    b.b.vx = nx * 65 + (Math.random() - 0.5) * 35;
    b.b.vy = ny * 65 + (Math.random() - 0.5) * 35;
    this._spawnSparks(b.cx, b.cy, 10, col, 95);
    if (this.grab && this.grab.bond && this.grab.bond.id === b.id) {
      this.grab.bond = null;
    }
  }

  setStrandCount(count) {
    const n = Math.max(6, Math.min(40, Math.round(Number(count) || 16)));
    if (n === this.strandCount && this.strands.length === n) return;
    this.strandCount = n;
    this.grab = null;
    this.hovered = null;
    this._seedParticles();
    this._preSeedStrongComplexes();
    this.draw();
  }

  setSpeed(speed) {
    const sp = Number(speed);
    if (!Number.isFinite(sp)) return;
    this.speedMultiplier = Math.max(0.25, Math.min(2.5, sp));
  }

  _seedParticles() {
    this.strands = [];
    this.bonds = [];
    const total = this.params.hasS2 ? this.strandCount : Math.max(8, Math.round(this.strandCount * 0.75));
    const w = this.w;
    const h = this.h;
    for (let i = 0; i < total; i++) {
      const type = this.params.hasS2 ? (i % 2 === 0 ? 1 : 2) : 1;
      const angle = Math.random() * Math.PI * 2;
      const speed = 22 + Math.random() * 24;
      this.strands.push({
        id: i,
        type,
        x: 44 + Math.random() * Math.max(40, w - 88),
        y: 44 + Math.random() * Math.max(40, h - 88),
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        angle: Math.random() * Math.PI * 2,
        vAngle: (Math.random() - 0.5) * 0.9,
        phase: Math.random() * Math.PI * 2,
        len: 44 + (i % 3) * 5,
        bondId: null,
        cooldown: 0,
        hairpin: false,
      });
    }
    this._syncHairpinFlags();
  }

  _syncHairpinFlags() {
    const s1List = this.strands.filter((s) => s.type === 1);
    const s2List = this.strands.filter((s) => s.type === 2);
    const hp1Count = Math.round((this.params.hairpin1Pct / 100) * s1List.length);
    const hp2Count = Math.round((this.params.hairpin2Pct / 100) * s2List.length);
    s1List.forEach((s, i) => {
      s.hairpin = i < hp1Count;
    });
    s2List.forEach((s, i) => {
      s.hairpin = i < hp2Count;
    });
  }

  setAnalysis(data) {
    if (!data) return;
    const eq = data.equilibrium || {};
    const cond = data.conditions || {};
    const hadS2 = this.params.hasS2;
    const strandsMeta = data.strands || [];
    const hasS2 = strandsMeta.length >= 2;
    this.params = {
      hasS2,
      tempC: Number(cond.temp_c ?? 37),
      naMm: Number(cond.na_mm ?? 150),
      heteroPct: Number(eq.hetero_pct ?? 0),
      homo1Pct: Number(eq.homo1_pct ?? 0),
      homo2Pct: Number(eq.homo2_pct ?? 0),
      hairpin1Pct: Number(eq.hairpin1_pct ?? 0),
      hairpin2Pct: Number(eq.hairpin2_pct ?? 0),
      hetTau: Number(data.heterodimers?.[0]?.tau_s ?? 0.0002),
      hom1Tau: Number(data.homodimers_1?.[0]?.tau_s ?? 0.0002),
      hom2Tau: Number(data.homodimers_2?.[0]?.tau_s ?? 0.0002),
      s1Name: strandsMeta[0]?.name || "Strand 1",
      s2Name: strandsMeta[1]?.name || "Strand 2",
      s1Seq: strandsMeta[0]?.seq || strandsMeta[0]?.sequence || "",
      s2Seq: strandsMeta[1]?.seq || strandsMeta[1]?.sequence || "",
      hetDg: data.heterodimers?.[0]?.dG ?? null,
      hom1Dg: data.homodimers_1?.[0]?.dG ?? null,
      hom2Dg: data.homodimers_2?.[0]?.dG ?? null,
      hp1Dg: strandsMeta[0]?.hairpins?.[0]?.dG ?? null,
      hp2Dg: strandsMeta[1]?.hairpins?.[0]?.dG ?? null,
    };
    if (hadS2 !== hasS2 || this.strands.length === 0) {
      this._seedParticles();
    } else {
      this._syncHairpinFlags();
      for (const b of this.bonds) {
        const pct =
          b.kind === "het"
            ? this.params.heteroPct
            : b.kind === "hom1"
            ? this.params.homo1Pct
            : this.params.homo2Pct;
        if (pct < 2 && b.ttl > 0.65) {
          b.ttl = 0.45;
        }
      }
    }
    this._preSeedStrongComplexes();
  }

  _preSeedStrongComplexes() {
    const trySeed = (kind, pct, tau) => {
      const target = this._targetPairsFor(kind, pct);
      const current = this.bonds.filter((b) => b.kind === kind).length;
      let needed = Math.max(0, Math.min(target - current, 2));
      while (needed > 0) {
        const free = this.strands.filter((s) => s.bondId === null);
        let a = null;
        let b = null;
        if (kind === "het") {
          a = free.find((s) => s.type === 1);
          b = free.find((s) => s.type === 2);
        } else if (kind === "hom1") {
          const list = free.filter((s) => s.type === 1);
          a = list[0];
          b = list[1];
        } else {
          const list = free.filter((s) => s.type === 2);
          a = list[0];
          b = list[1];
        }
        if (!a || !b) break;
        const midX = (a.x + b.x) * 0.5;
        const midY = (a.y + b.y) * 0.5;
        a.x = midX;
        a.y = midY;
        b.x = midX;
        b.y = midY;
        this._createBond(a, b, kind, pct, tau);
        needed--;
      }
    };
    if (this.params.heteroPct >= 25) trySeed("het", this.params.heteroPct, this.params.hetTau);
    if (this.params.homo1Pct >= 25) trySeed("hom1", this.params.homo1Pct, this.params.hom1Tau);
    if (this.params.homo2Pct >= 25) trySeed("hom2", this.params.homo2Pct, this.params.hom2Tau);
  }

  _targetPairsFor(kind, pct) {
    const n1 = this.strands.filter((s) => s.type === 1).length;
    const n2 = this.strands.filter((s) => s.type === 2).length;
    if (kind === "het") {
      return Math.round((pct / 100) * Math.min(n1, n2));
    }
    if (kind === "hom1") {
      return Math.round((pct / 100) * (n1 / 2));
    }
    return Math.round((pct / 100) * (n2 / 2));
  }

  _holdDuration(pct, tau) {
    const logTau = Math.log10(Math.max(1e-7, Number(tau || 1e-5)));
    const tauFactor = Math.max(0, Math.min(1, (logTau + 5) / 8));
    if (pct >= 50) return 5.0 + tauFactor * 7.5 + Math.random() * 3.0;
    if (pct >= 12) return 2.2 + tauFactor * 3.5 + Math.random() * 1.5;
    if (pct >= 1) return 1.0 + tauFactor * 1.5 + Math.random() * 0.6;
    return 0.38 + Math.random() * 0.42;
  }

  _createBond(a, b, kind, pct, tau) {
    const ttl = this._holdDuration(pct, tau);
    const bond = {
      id: `${Date.now()}_${Math.random()}`,
      a,
      b,
      kind,
      ttl,
      maxTtl: ttl,
      age: 0,
      cx: (a.x + b.x) * 0.5,
      cy: (a.y + b.y) * 0.5,
      vx: (a.vx + b.vx) * 0.35,
      vy: (a.vy + b.vy) * 0.35,
      angle: a.angle,
      vAngle: (Math.random() - 0.5) * 0.45,
    };
    a.bondId = bond.id;
    b.bondId = bond.id;
    this.bonds.push(bond);
  }

  resize() {
    if (!this.canvas) return;
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(240, Math.round(rect.width || 420));
    const h = Math.max(200, Math.round(rect.height || 268));
    const dpr = window.devicePixelRatio || 1;
    this.w = w;
    this.h = h;
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }
    for (const s of this.strands) {
      s.x = Math.max(26, Math.min(w - 26, s.x));
      s.y = Math.max(26, Math.min(h - 26, s.y));
    }
  }

  setVisible(vis) {
    this.visible = Boolean(vis);
    if (this.visible) {
      this.resize();
      this.start();
    } else {
      this.stop();
    }
  }

  togglePause() {
    this.paused = !this.paused;
    return this.paused;
  }

  start() {
    if (this.rafId !== null) return;
    this.lastTs = performance.now();
    const tick = (ts) => {
      this.rafId = requestAnimationFrame(tick);
      const rawDt = Math.min(0.05, Math.max(0.004, (ts - this.lastTs) / 1000));
      this.lastTs = ts;
      const motionScale = isReducedMotion() ? 0.35 : 1.0;
      const dt = rawDt * this.speedMultiplier * motionScale;
      if (!this.paused) {
        this.step(dt);
      } else if (this.grab) {
        // Still allow gentle interactive drag even while paused
        this._stepGrab(rawDt);
      }
      this.draw();
    };
    this.rafId = requestAnimationFrame(tick);
  }

  stop() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  _stepGrab(dt) {
    if (!this.grab) return;
    const g = this.grab;
    const pad = 22;
    const tx = Math.max(pad, Math.min(this.w - pad, g.x));
    const ty = Math.max(pad, Math.min(this.h - pad, g.y));

    if (g.bond && this.bonds.includes(g.bond)) {
      const b = g.bond;
      const partner = g.strand === b.a ? b.b : b.a;
      // Elastic spring pulling grabbed strand toward cursor while partner lags behind
      const dx = tx - g.strand.x;
      const dy = ty - g.strand.y;
      g.strand.x += dx * Math.min(1, dt * 18);
      g.strand.y += dy * Math.min(1, dt * 18);

      // Partner pulls slightly toward grabbed strand via H-bond tension
      const sepX = g.strand.x - partner.x;
      const sepY = g.strand.y - partner.y;
      const sep = Math.hypot(sepX, sepY);
      g.pullDist = sep;

      partner.x += sepX * Math.min(0.35, dt * 3.8);
      partner.y += sepY * Math.min(0.35, dt * 3.8);
      b.cx = (b.a.x + b.b.x) * 0.5;
      b.cy = (b.a.y + b.b.y) * 0.5;
      b.vx = 0;
      b.vy = 0;

      // Break duplex if pulled past elastic H-bond cleavage threshold
      const pct = b.kind === "het" ? this.params.heteroPct : b.kind === "hom1" ? this.params.homo1Pct : this.params.homo2Pct;
      const breakThresh = 38 + (pct / 100) * 18;
      if (sep >= breakThresh) {
        this._breakBond(b);
        this.bonds = this.bonds.filter((item) => item.id !== b.id);
      }
    } else if (g.strand) {
      g.bond = null;
      g.pullDist = 0;
      const dx = tx - g.strand.x;
      const dy = ty - g.strand.y;
      g.strand.vx = dx * 12;
      g.strand.vy = dy * 12;
      g.strand.x += dx * Math.min(1, dt * 20);
      g.strand.y += dy * Math.min(1, dt * 20);
    }
  }

  step(dt) {
    const tempScale = 0.55 + (this.params.tempC / 95) * 1.35;
    const pad = 28;
    const w = this.w;
    const h = this.h;

    // Update sparks
    if (this.sparks.length > 0) {
      const nextSparks = [];
      for (const sp of this.sparks) {
        sp.life -= dt;
        if (sp.life <= 0) continue;
        sp.x += sp.vx * dt;
        sp.y += sp.vy * dt;
        sp.vx *= 0.94;
        sp.vy *= 0.94;
        nextSparks.push(sp);
      }
      this.sparks = nextSparks;
    }

    // 1) Move free strands with Brownian jitter
    for (const s of this.strands) {
      if (s.cooldown > 0) s.cooldown = Math.max(0, s.cooldown - dt);
      s.phase += dt * (2.8 * tempScale);
      if (s.bondId !== null) continue;
      if (this.grab && this.grab.strand === s) continue;

      s.vx += (Math.random() - 0.5) * 90 * tempScale * dt;
      s.vy += (Math.random() - 0.5) * 90 * tempScale * dt;
      const spd = Math.hypot(s.vx, s.vy);
      const maxSpd = 76 * tempScale;
      const minSpd = 16 * tempScale;
      if (spd > maxSpd) {
        // Decay shake impulses smoothly back toward thermal equilibrium speed
        const damp = Math.max(maxSpd, spd * Math.pow(0.86, dt * 10));
        s.vx = (s.vx / spd) * damp;
        s.vy = (s.vy / spd) * damp;
      } else if (spd < minSpd && spd > 0.01) {
        s.vx = (s.vx / spd) * minSpd;
        s.vy = (s.vy / spd) * minSpd;
      }
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.angle += s.vAngle * dt;
      s.vAngle *= Math.pow(0.92, dt * 8);

      if (s.x < pad) {
        s.x = pad;
        s.vx = Math.abs(s.vx);
      } else if (s.x > w - pad) {
        s.x = w - pad;
        s.vx = -Math.abs(s.vx);
      }
      if (s.y < pad) {
        s.y = pad;
        s.vy = Math.abs(s.vy);
      } else if (s.y > h - pad) {
        s.y = h - pad;
        s.vy = -Math.abs(s.vy);
      }
    }

    // 2) Move & age bound duplex complexes
    const surviving = [];
    for (const b of this.bonds) {
      b.age += dt;
      b.ttl -= dt;

      const isGrabbedBond = Boolean(this.grab && this.grab.bond && this.grab.bond.id === b.id);
      if (!isGrabbedBond) {
        b.vx += (Math.random() - 0.5) * 40 * tempScale * dt;
        b.vy += (Math.random() - 0.5) * 40 * tempScale * dt;
        const spd = Math.hypot(b.vx, b.vy);
        const maxSpd = 38 * tempScale;
        if (spd > maxSpd) {
          const damp = Math.max(maxSpd, spd * Math.pow(0.86, dt * 10));
          b.vx = (b.vx / spd) * damp;
          b.vy = (b.vy / spd) * damp;
        }
        b.cx += b.vx * dt;
        b.cy += b.vy * dt;
        b.angle += b.vAngle * dt;
        if (b.cx < pad + 8) {
          b.cx = pad + 8;
          b.vx = Math.abs(b.vx);
        } else if (b.cx > w - pad - 8) {
          b.cx = w - pad - 8;
          b.vx = -Math.abs(b.vx);
        }
        if (b.cy < pad + 8) {
          b.cy = pad + 8;
          b.vy = Math.abs(b.vy);
        } else if (b.cy > h - pad - 8) {
          b.cy = h - pad - 8;
          b.vy = -Math.abs(b.vy);
        }

        const nx = -Math.sin(b.angle) * 5.2;
        const ny = Math.cos(b.angle) * 5.2;
        b.a.x = b.cx - nx;
        b.a.y = b.cy - ny;
        b.a.angle = b.angle;
        b.b.x = b.cx + nx;
        b.b.y = b.cy + ny;
        b.b.angle = b.angle + Math.PI;
      }

      if (b.ttl <= 0) {
        this._breakBond(b);
      } else {
        surviving.push(b);
      }
    }
    this.bonds = surviving;

    // Apply elastic pointer grab after normal physics step
    if (this.grab) {
      this._stepGrab(dt);
    }

    // 3) Check collisions among free strands to form new heterodimers / homodimers
    const countHet = this.bonds.filter((b) => b.kind === "het").length;
    const countHom1 = this.bonds.filter((b) => b.kind === "hom1").length;
    const countHom2 = this.bonds.filter((b) => b.kind === "hom2").length;
    const tgtHet = this._targetPairsFor("het", this.params.heteroPct);
    const tgtHom1 = this._targetPairsFor("hom1", this.params.homo1Pct);
    const tgtHom2 = this._targetPairsFor("hom2", this.params.homo2Pct);

    const n = this.strands.length;
    for (let i = 0; i < n; i++) {
      const a = this.strands[i];
      if (a.bondId !== null || a.cooldown > 0) continue;
      for (let j = i + 1; j < n; j++) {
        const b = this.strands[j];
        if (b.bondId !== null || b.cooldown > 0) continue;
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        if (dist > 34) continue;

        let kind = null;
        let pct = 0;
        let tau = 0.001;
        let cur = 0;
        let tgt = 0;
        if (a.type !== b.type) {
          kind = "het";
          pct = this.params.heteroPct;
          tau = this.params.hetTau;
          cur = countHet;
          tgt = tgtHet;
        } else if (a.type === 1) {
          kind = "hom1";
          pct = this.params.homo1Pct;
          tau = this.params.hom1Tau;
          cur = countHom1;
          tgt = tgtHom1;
        } else {
          kind = "hom2";
          pct = this.params.homo2Pct;
          tau = this.params.hom2Tau;
          cur = countHom2;
          tgt = tgtHom2;
        }

        let prob = 0;
        if (cur < tgt) {
          prob = 0.72;
        } else if (pct > 0.05 && cur < tgt + 1) {
          prob = Math.min(0.18, 0.03 + pct * 0.01);
        } else if (kind === "het" && this.params.hasS2 && cur === 0) {
          prob = 0.04;
        }

        if (Math.random() < prob) {
          this._createBond(a, b, kind, pct, tau);
          if (this.grab && (this.grab.strand === a || this.grab.strand === b)) {
            this.grab.bond = this.bonds[this.bonds.length - 1];
          }
          break;
        }
      }
    }
  }

  _drawRibbon(ctx, x, y, angle, len, phase, color, hairpin, isBound, isHighlighted) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);

    if (isHighlighted) {
      ctx.strokeStyle = withAlpha(color, 0.35);
      ctx.lineWidth = 7.5;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(-len * 0.5, 0);
      ctx.lineTo(len * 0.5, 0);
      ctx.stroke();
    }

    if (hairpin && !isBound) {
      const stem = len * 0.34;
      const gap = 5.5;
      ctx.strokeStyle = color;
      ctx.lineWidth = isHighlighted ? 2.9 : 2.3;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(-stem, -gap);
      ctx.lineTo(stem * 0.45, -gap);
      ctx.arc(stem * 0.45, 0, gap, -Math.PI / 2, Math.PI / 2, false);
      ctx.lineTo(-stem, gap);
      ctx.stroke();

      ctx.strokeStyle = withAlpha(color, 0.75);
      ctx.lineWidth = 1.4;
      for (let rx = -stem + 5; rx <= stem * 0.3; rx += 6) {
        ctx.beginPath();
        ctx.moveTo(rx, -gap + 1);
        ctx.lineTo(rx, gap - 1);
        ctx.stroke();
      }
      ctx.restore();
      return;
    }

    const half = len * 0.5;
    const amp = isBound ? 1.5 : 4.2;
    const segs = 9;
    ctx.strokeStyle = color;
    ctx.lineWidth = isHighlighted ? 3.0 : 2.4;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    for (let k = 0; k <= segs; k++) {
      const t = k / segs;
      const px = -half + t * len;
      const py = Math.sin(t * Math.PI * 2.4 + phase) * amp;
      if (k === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();

    if (!isBound) {
      ctx.strokeStyle = withAlpha(color, 0.55);
      ctx.lineWidth = 1.2;
      for (let k = 1; k < segs; k += 2) {
        const t = k / segs;
        const px = -half + t * len;
        const py = Math.sin(t * Math.PI * 2.4 + phase) * amp;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px, py + 4.5);
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  draw() {
    if (!this.ctx || !this.canvas) return;
    const ctx = this.ctx;
    const dpr = window.devicePixelRatio || 1;
    const w = this.w;
    const h = this.h;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const pal = readThemePalette();
    const s1Col = pal.cyberCyan;
    const s2Col = pal.cyberPink;
    const hetCol = pal.up;
    const homCol = pal.cyberYellow;

    // Subtle telemetry grid
    ctx.strokeStyle = withAlpha(pal.canvasGrid, pal.isLight ? 0.14 : 0.16);
    ctx.lineWidth = 1;
    for (let gx = 32; gx < w; gx += 32) {
      ctx.beginPath();
      ctx.moveTo(gx + 0.5, 0);
      ctx.lineTo(gx + 0.5, h);
      ctx.stroke();
    }
    for (let gy = 32; gy < h; gy += 32) {
      ctx.beginPath();
      ctx.moveTo(0, gy + 0.5);
      ctx.lineTo(w, gy + 0.5);
      ctx.stroke();
    }

    // Draw bound duplex base-pair rungs & halos first
    for (const b of this.bonds) {
      const rungCol = b.kind === "het" ? hetCol : homCol;
      const fade = Math.min(1, b.age * 4, Math.max(0.25, b.ttl * 2.5));
      const isGrabbed = Boolean(this.grab && this.grab.bond && this.grab.bond.id === b.id);
      const isHovered = Boolean(this.hovered && this.hovered.bond && this.hovered.bond.id === b.id);

      if (isGrabbed && this.grab.pullDist > 13) {
        // Stretched elastic H-bond rungs between pulled strands
        ctx.save();
        ctx.strokeStyle = withAlpha(pal.action || rungCol, 0.88);
        ctx.lineWidth = 1.6;
        ctx.setLineDash([3, 3]);
        const cosA = Math.cos(b.angle);
        const sinA = Math.sin(b.angle);
        for (let rx = -16; rx <= 16; rx += 8) {
          ctx.beginPath();
          ctx.moveTo(b.a.x + cosA * rx, b.a.y + sinA * rx);
          ctx.lineTo(b.b.x + cosA * rx, b.b.y + sinA * rx);
          ctx.stroke();
        }
        ctx.restore();
      } else {
        ctx.save();
        ctx.translate(b.cx, b.cy);
        ctx.rotate(b.angle);

        ctx.fillStyle = withAlpha(rungCol, (pal.isLight ? 0.14 : 0.16) * fade * (isHovered ? 1.6 : 1));
        ctx.beginPath();
        ctx.roundRect(-24, -10, 48, 20, 6);
        ctx.fill();
        if (isHovered || isGrabbed) {
          ctx.strokeStyle = withAlpha(pal.action, 0.85);
          ctx.lineWidth = 1.2;
          ctx.stroke();
        }

        ctx.strokeStyle = withAlpha(rungCol, 0.92 * fade);
        ctx.lineWidth = 1.6;
        for (let rx = -18; rx <= 18; rx += 6) {
          ctx.beginPath();
          ctx.moveTo(rx, -4.8);
          ctx.lineTo(rx, 4.8);
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // Draw all strand ribbons
    for (const s of this.strands) {
      const col = s.type === 1 ? s1Col : s2Col;
      const isHi = Boolean(
        (this.hovered && this.hovered.strand === s) ||
          (this.grab && this.grab.strand === s)
      );
      this._drawRibbon(ctx, s.x, s.y, s.angle, s.len, s.phase, col, s.hairpin, s.bondId !== null, isHi);
    }

    // Draw kinetic / cleavage sparks
    for (const sp of this.sparks) {
      const alpha = Math.max(0, Math.min(1, sp.life / sp.maxLife));
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, 2.2 * alpha + 0.7, 0, Math.PI * 2);
      ctx.fillStyle = withAlpha(sp.color, alpha);
      ctx.fill();
    }

    // Draw live target reticle + pointer leader line down to the docked strand inspector panel
    const activeTarget = this.grab || this.hovered;
    if (activeTarget && activeTarget.strand) {
      const b = activeTarget.bond;
      const s = activeTarget.strand;
      const tx = b ? b.cx : s.x;
      const ty = b ? b.cy : s.y;
      const ringR = b ? 23 : 16;
      const accent = this.grab
        ? pal.action
        : b
        ? b.kind === "het"
          ? pal.up
          : pal.warn
        : s.type === 1
        ? s1Col
        : s2Col;
      const anchorX = Math.max(18, Math.min(w - 18, tx));
      const startY = Math.min(h - 4, ty + ringR);

      ctx.save();
      // Subtle target ring around strand/duplex (never covers it)
      ctx.strokeStyle = withAlpha(accent, 0.78);
      ctx.lineWidth = 1.3;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.arc(tx, ty, ringR, 0, Math.PI * 2);
      ctx.stroke();

      // Pointer line down to the docked inspector panel below canvas
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = withAlpha(accent, 0.85);
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(tx, startY);
      if (Math.abs(anchorX - tx) > 2 && startY < h - 14) {
        const elbowY = Math.min(h - 8, startY + 12);
        ctx.lineTo(tx, elbowY);
        ctx.lineTo(anchorX, elbowY);
      }
      ctx.lineTo(anchorX, h);
      ctx.stroke();

      // Anchor dot at ring edge + bottom pointer pip
      ctx.setLineDash([]);
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(tx, startY, 2.6, 0, Math.PI * 2);
      ctx.fill();

      ctx.beginPath();
      ctx.moveTo(anchorX - 4, h - 5);
      ctx.lineTo(anchorX + 4, h - 5);
      ctx.lineTo(anchorX, h);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      const inspectorEl = $("seq-sim-hover");
      if (inspectorEl) {
        inspectorEl.style.setProperty("--pointer-x", `${anchorX.toFixed(0)}px`);
        inspectorEl.style.setProperty("--sim-accent", accent);
      }
    }

    // Compact telemetry overlay in bottom-left
    const hetCnt = this.bonds.filter((b) => b.kind === "het").length;
    const homCnt = this.bonds.length - hetCnt;
    const spdTag = Math.abs(this.speedMultiplier - 1.0) > 0.05 ? ` · ${this.speedMultiplier.toFixed(2)}×` : "";
    const hudText = this.params.hasS2
      ? `${this.params.tempC.toFixed(0)}°C · ${this.params.naMm.toFixed(0)}mM Na⁺ · ${hetCnt} S1·S2 · ${homCnt} Homo${spdTag}`
      : `${this.params.tempC.toFixed(0)}°C · ${this.params.naMm.toFixed(0)}mM Na⁺ · ${homCnt} Homo${spdTag}`;

    ctx.font = '600 10.5px "JetBrains Mono", ui-monospace, monospace';
    const tw = ctx.measureText(hudText).width + 14;
    ctx.fillStyle = withAlpha(pal.isLight ? pal.surface : pal.well, 0.84);
    ctx.fillRect(8, h - 26, tw, 19);
    ctx.strokeStyle = withAlpha(pal.border, 0.7);
    ctx.lineWidth = 1;
    ctx.strokeRect(8.5, h - 25.5, tw - 1, 18);
    ctx.fillStyle = pal.text;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(hudText, 15, h - 16);

    const statusEl = $("seq-sim-status");
    if (statusEl) {
      statusEl.textContent = this.paused
        ? "Paused"
        : `${this.bonds.length} bound · ${this.strands.length - this.bonds.length * 2} free`;
    }
  }
}

function interpolateCurveAtTemp(curve, tempC) {
  if (!curve || curve.length === 0) return null;
  if (tempC <= curve[0].temp_c) return { ...curve[0], temp_c: tempC };
  const last = curve[curve.length - 1];
  if (tempC >= last.temp_c) return { ...last, temp_c: tempC };

  for (let i = 0; i < curve.length - 1; i++) {
    const a = curve[i];
    const b = curve[i + 1];
    if (tempC >= a.temp_c && tempC <= b.temp_c) {
      const span = Math.max(1e-6, b.temp_c - a.temp_c);
      const t = (tempC - a.temp_c) / span;
      const lerp = (k) => Number(a[k] || 0) + (Number(b[k] || 0) - Number(a[k] || 0)) * t;
      return {
        temp_c: tempC,
        free1_pct: lerp("free1_pct"),
        free2_pct: lerp("free2_pct"),
        hetero_pct: lerp("hetero_pct"),
        homo1_pct: lerp("homo1_pct"),
        homo2_pct: lerp("homo2_pct"),
        hairpin1_pct: lerp("hairpin1_pct"),
        hairpin2_pct: lerp("hairpin2_pct"),
      };
    }
  }
  return { ...last, temp_c: tempC };
}

/** Draw Coupled Equilibrium Melting Curve across 4..94 C with series visibility toggles & hover crosshair. */
function drawMeltingCurve(canvas, curve, tempC, hasS2, { visibleSeries = null, hoverTemp = null } = {}) {
  if (!canvas) return null;
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(240, Math.round(rect.width || 420));
  const h = Math.max(200, Math.round(rect.height || 268));
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const pal = readThemePalette();
  const pad = { l: 42, r: 16, t: 22, b: 32 };
  const pw = w - pad.l - pad.r;
  const ph = h - pad.t - pad.b;

  if (!curve || curve.length === 0) {
    ctx.fillStyle = pal.textMuted;
    ctx.font = '12px "JetBrains Mono", ui-monospace, monospace';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("Simulate strands to compute melting profile", w / 2, h / 2);
    return { pad, pw, ph, w, h, tMin: 4, tMax: 94, activeSeries: [] };
  }

  const vis = visibleSeries || { free1: true, free2: true, het: true, hom1: true, hom2: true };
  const tMin = curve[0].temp_c;
  const tMax = curve[curve.length - 1].temp_c;
  const xOf = (t) => pad.l + ((t - tMin) / Math.max(1, tMax - tMin)) * pw;
  const yOf = (pct) => pad.t + ph - (Math.max(0, Math.min(100, pct)) / 100) * ph;

  // Gridlines
  ctx.strokeStyle = withAlpha(pal.canvasGrid, pal.isLight ? 0.16 : 0.18);
  ctx.lineWidth = 1;
  for (const pct of [0, 25, 50, 75, 100]) {
    const gy = Math.round(yOf(pct)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(pad.l, gy);
    ctx.lineTo(w - pad.r, gy);
    ctx.stroke();
  }
  for (const tv of [20, 37, 55, 75]) {
    const gx = Math.round(xOf(tv)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(gx, pad.t);
    ctx.lineTo(gx, h - pad.b);
    ctx.stroke();
  }

  // Axes
  ctx.strokeStyle = withAlpha(pal.border, 0.7);
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.moveTo(pad.l + 0.5, pad.t);
  ctx.lineTo(pad.l + 0.5, h - pad.b + 0.5);
  ctx.lineTo(w - pad.r, h - pad.b + 0.5);
  ctx.stroke();

  // Axis labels
  ctx.fillStyle = pal.textMuted;
  ctx.font = '10px "JetBrains Mono", ui-monospace, monospace';
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (const pct of [0, 50, 100]) {
    ctx.fillText(`${pct}%`, pad.l - 6, yOf(pct));
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  for (const tv of [4, 20, 37, 55, 75, 94]) {
    ctx.fillText(`${tv}°`, xOf(tv), h - pad.b + 5);
  }
  ctx.fillText("Temperature (°C)", pad.l + pw * 0.5, h - 13);

  const allSeries = [
    { id: "free1", label: "Free S1", key: "free1_pct", color: pal.cyberCyan, width: 1.7, dash: [5, 3], fill: false },
    ...(hasS2
      ? [
          { id: "free2", label: "Free S2", key: "free2_pct", color: pal.lavender, width: 1.5, dash: [3, 3], fill: false },
          { id: "het", label: "S1·S2", key: "hetero_pct", color: pal.up, width: 2.5, dash: [], fill: true },
        ]
      : []),
    { id: "hom1", label: "S1·S1", key: "homo1_pct", color: pal.cyberPink, width: 1.9, dash: [], fill: false },
    ...(hasS2 ? [{ id: "hom2", label: "S2·S2", key: "homo2_pct", color: pal.cyberYellow, width: 1.9, dash: [], fill: false }] : []),
  ];

  const series = allSeries.filter((s) => vis[s.id] !== false);

  // Plot S1 Hairpin and S2 Hairpin separately when each exceeds 2.5%
  const maxHp1 = Math.max(0, ...curve.map((pt) => Number(pt.hairpin1_pct || 0)));
  if (maxHp1 > 2.5 && vis.free1 !== false) {
    series.push({ id: "hp1", label: "S1 Hairpin", key: "hairpin1_pct", color: pal.action, width: 1.5, dash: [2, 2], fill: false });
  }
  if (hasS2) {
    const maxHp2 = Math.max(0, ...curve.map((pt) => Number(pt.hairpin2_pct || 0)));
    if (maxHp2 > 2.5 && vis.free2 !== false) {
      series.push({ id: "hp2", label: "S2 Hairpin", key: "hairpin2_pct", color: pal.accent, width: 1.5, dash: [5, 2, 1.5, 2], fill: false });
    }
  }

  for (const s of series) {
    if (s.fill) {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(xOf(curve[0].temp_c), yOf(0));
      for (const pt of curve) {
        ctx.lineTo(xOf(pt.temp_c), yOf(pt[s.key] || 0));
      }
      ctx.lineTo(xOf(curve[curve.length - 1].temp_c), yOf(0));
      ctx.closePath();
      ctx.fillStyle = withAlpha(s.color, pal.isLight ? 0.14 : 0.16);
      ctx.fill();
      ctx.restore();
    }

    ctx.save();
    ctx.strokeStyle = s.color;
    ctx.lineWidth = s.width;
    ctx.setLineDash(s.dash);
    ctx.lineJoin = "round";
    ctx.beginPath();
    curve.forEach((pt, idx) => {
      const px = xOf(pt.temp_c);
      const py = yOf(pt[s.key] || 0);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();
    ctx.restore();
  }

  // Active temperature vertical cursor
  const clampedT = Math.max(tMin, Math.min(tMax, Number(tempC ?? 37)));
  const cx = Math.round(xOf(clampedT)) + 0.5;
  ctx.save();
  ctx.strokeStyle = pal.action;
  ctx.lineWidth = 1.6;
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  ctx.moveTo(cx, pad.t);
  ctx.lineTo(cx, h - pad.b);
  ctx.stroke();
  ctx.restore();

  const activeInterp = interpolateCurveAtTemp(curve, clampedT);
  if (activeInterp) {
    for (const s of series) {
      const py = yOf(activeInterp[s.key] || 0);
      ctx.beginPath();
      ctx.arc(cx, py, 3.2, 0, Math.PI * 2);
      ctx.fillStyle = s.color;
      ctx.fill();
      ctx.strokeStyle = pal.well;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }

  // Secondary interactive hover crosshair
  if (hoverTemp != null && Number.isFinite(hoverTemp)) {
    const ht = Math.max(tMin, Math.min(tMax, hoverTemp));
    const hx = Math.round(xOf(ht)) + 0.5;
    ctx.save();
    ctx.strokeStyle = withAlpha(pal.cyberCyan, 0.75);
    ctx.lineWidth = 1.2;
    ctx.setLineDash([2, 2]);
    ctx.beginPath();
    ctx.moveTo(hx, pad.t);
    ctx.lineTo(hx, h - pad.b);
    ctx.stroke();
    ctx.restore();

    const hoverInterp = interpolateCurveAtTemp(curve, ht);
    if (hoverInterp) {
      for (const s of series) {
        const py = yOf(hoverInterp[s.key] || 0);
        ctx.beginPath();
        ctx.arc(hx, py, 3.8, 0, Math.PI * 2);
        ctx.fillStyle = pal.isLight ? pal.surface : pal.well;
        ctx.fill();
        ctx.strokeStyle = s.color;
        ctx.lineWidth = 1.8;
        ctx.stroke();
      }
    }
  }

  // Top cursor pill
  const tag = `${clampedT.toFixed(0)}°C`;
  ctx.font = '700 10px "JetBrains Mono", ui-monospace, monospace';
  const tw = ctx.measureText(tag).width + 10;
  const tx = Math.max(pad.l, Math.min(w - pad.r - tw, cx - tw * 0.5));
  ctx.fillStyle = pal.action;
  ctx.fillRect(tx, 3, tw, 15);
  ctx.fillStyle = contrastInk(pal.action);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(tag, tx + tw * 0.5, 10.5);

  return { pad, pw, ph, w, h, tMin, tMax, activeSeries: series };
}

function renderDimerList(items, emptyMsg) {
  if (!items || items.length === 0) {
    return `<div class="seq-empty">${escapeHtml(emptyMsg)}</div>`;
  }
  return `<div class="seq-card-list">${items
    .map((m) => {
      const warnTag = m.touches_3prime
        ? `<span class="seq-danger-tag">${iconSvg("warn", "ui-icon-xs")} 3'-End Overlap</span>`
        : "";
      const aRng = Array.isArray(m.a_range_1b) ? `${m.a_range_1b[0]}–${m.a_range_1b[1]}` : "—";
      const bRng = Array.isArray(m.b_range_1b) ? `${m.b_range_1b[0]}–${m.b_range_1b[1]}` : "—";
      const dgClass = m.dG <= -5 ? "up-text" : m.dG <= -2 ? "warn-text" : "";
      return `
        <div class="seq-motif-card">
          <div class="seq-motif-head">
            <div class="seq-motif-title">
              <span>${escapeHtml(m.pair_label)}</span>
              <span class="seq-motif-stem">${escapeHtml(m.stem_seq)}</span>
              ${warnTag}
            </div>
            <span class="mono-muted">Pos A:${aRng} · B:${bRng}</span>
          </div>
          <div class="seq-stat-pills">
            <span class="seq-stat-pill" title="Gibbs free energy at active temperature: more negative = more stable duplex">ΔG <strong class="${dgClass}">${m.dG} kcal/mol</strong></span>
            <span class="seq-stat-pill" title="Dissociation constant: lower Kd = tighter binding affinity">Kd <strong>${escapeHtml(m.kd_display)}</strong></span>
            <span class="seq-stat-pill" title="Isolated duplex melting temperature where 50% of strands are paired">Tm <strong>${m.tm_c} °C</strong></span>
            <span class="seq-stat-pill" title="Estimated average bound lifetime before strands dissociate">τ <strong>${escapeHtml(m.tau_display)}</strong></span>
            <span class="seq-stat-pill">Match <strong>${m.matches}/${m.length} bp</strong> (${m.gc_pct}% GC)</span>
          </div>
          <pre class="seq-align-pre">${formatAlignmentHtml(m.align_top, m.align_mid, m.align_bot)}</pre>
        </div>
      `;
    })
    .join("")}</div>`;
}

function renderHairpinsTab(strands) {
  const blocks = [];
  for (const s of strands || []) {
    blocks.push(`<div class="seq-section-heading">${escapeHtml(s.name)} (${s.length} nt · ${s.type})</div>`);
    if (!s.hairpins || s.hairpins.length === 0) {
      blocks.push(`<div class="seq-empty">No ≥4 bp intramolecular stem-loop hairpins detected.</div>`);
      continue;
    }
    blocks.push(
      `<div class="seq-card-list">${s.hairpins
        .map((hp) => {
          const revArm = String(hp.stem_3to5_arm || "").split("").reverse().join("");
          const bars = "|".repeat(hp.stem_len || 0);
          const diagram = `5'- ${hp.stem_5to3} ┐\n    ${bars} (${hp.loop})\n3'- ${revArm} ┘`;
          return `
            <div class="seq-motif-card">
              <div class="seq-motif-head">
                <div class="seq-motif-title">
                  <span>Stem ${hp.stem_len} bp · Loop ${hp.loop_len} nt</span>
                  <span class="seq-motif-stem">${escapeHtml(hp.stem_5to3)}</span>
                </div>
                <span class="mono-muted">nt ${hp.start_1b}–${hp.end_1b}</span>
              </div>
              <div class="seq-stat-pills">
                <span class="seq-stat-pill">ΔG <strong class="${hp.dG <= -1.5 ? "warn-text" : ""}">${hp.dG} kcal/mol</strong></span>
                <span class="seq-stat-pill">Tm <strong>${hp.tm_c} °C</strong></span>
                <span class="seq-stat-pill">Loop <strong>${escapeHtml(hp.loop)}</strong></span>
              </div>
              <pre class="seq-align-pre">${escapeHtml(diagram)}</pre>
            </div>
          `;
        })
        .join("")}</div>`
    );
  }
  return `<div class="seq-card-list">${blocks.join("")}</div>`;
}

function renderMotifsTab(strands) {
  const cards = (strands || []).map((s, idx) => {
    const mot = s.motifs || {};
    const sites = mot.restriction_sites || [];
    const enzymesHtml =
      sites.length > 0
        ? `<div class="seq-enzyme-list">${sites
            .map(
              (r) =>
                `<span class="seq-enzyme-chip" title="${escapeHtml(r.note)}"><strong>${escapeHtml(r.name)}</strong> ${escapeHtml(
                  r.site
                )} @ ${escapeHtml((r.positions_1b || []).join(", "))}</span>`
            )
            .join("")}</div>`
        : `<span class="mono-muted">No common 4–8 bp restriction sites detected.</span>`;
    const c = s.counts || {};
    const compStr =
      s.type === "RNA"
        ? `A:${c.A || 0} · U:${c.U || 0} · G:${c.G || 0} · C:${c.C || 0}`
        : `A:${c.A || 0} · T:${c.T || 0} · G:${c.G || 0} · C:${c.C || 0}${c.U ? ` · U:${c.U}` : ""}`;

    return `
      <div class="seq-motif-card">
        <div class="seq-motif-head">
          <div class="seq-motif-title">
            <span>${escapeHtml(s.name)}</span>
            <span class="seq-motif-stem">${escapeHtml(s.type)} · ${s.length} nt</span>
          </div>
          <span class="mono-muted">${compStr}</span>
        </div>
        <div class="seq-prop-grid">
          <div class="seq-prop-box"><span class="seq-prop-k">GC Content</span><span class="seq-prop-v">${s.gc_pct}%</span></div>
          <div class="seq-prop-box"><span class="seq-prop-k">Perfect Duplex Tm</span><span class="seq-prop-v">${s.perfect_duplex_tm_c} °C</span></div>
          <div class="seq-prop-box"><span class="seq-prop-k">Molecular Wt</span><span class="seq-prop-v">${Number(s.mw_da || 0).toLocaleString()} Da</span></div>
          <div class="seq-prop-box"><span class="seq-prop-k">ε260</span><span class="seq-prop-v">${Number(s.eps260 || 0).toLocaleString()} M⁻¹·cm⁻¹</span></div>
          <div class="seq-prop-box"><span class="seq-prop-k">Cas9 NGG PAMs</span><span class="seq-prop-v">${mot.cas9_ngg_pams ?? 0}</span></div>
          <div class="seq-prop-box"><span class="seq-prop-k">CpG / GC≥5</span><span class="seq-prop-v">${mot.cpg_dinucleotides ?? 0} / ${mot.gc_clamps_5plus ?? 0}</span></div>
        </div>
        <div class="seq-rc-row">
          <span class="seq-rc-seq" title="5'-to-3' Reverse Complement">RevComp 5'-${escapeHtml(s.revcomp_5to3)}-3'</span>
          <button type="button" class="btn-ghost btn-sm seq-copy-rc-btn" data-rc-idx="${idx}">Copy RC</button>
        </div>
        <div>
          <div class="seq-section-heading" style="margin-bottom:6px;">Restriction Enzyme Sites</div>
          ${enzymesHtml}
        </div>
      </div>
    `;
  });
  return `<div class="seq-card-list">${cards.join("") || '<div class="seq-empty">No strands analyzed yet.</div>'}</div>`;
}

function renderOrfsTab(strands) {
  const cards = (strands || []).map((s) => {
    const orfs = s.orfs || {};
    const longest = orfs.longest_start_orf;
    const bestHtml = longest
      ? `<span class="seq-stat-pill">Longest ATG ORF: <strong class="up-text">Frame ${escapeHtml(longest.frame)} (${longest.length_aa} aa)</strong></span>`
      : `<span class="seq-stat-pill">No ATG-initiated ORF in strand</span>`;
    const framesHtml = (orfs.all_frames || [])
      .map(
        (f) => `
          <div class="seq-orf-row">
            <span class="seq-orf-frame">${escapeHtml(f.frame)}</span>
            <span class="seq-orf-seq">${formatOrfAaHtml(f.aa)}</span>
          </div>
        `
      )
      .join("");
    return `
      <div class="seq-motif-card">
        <div class="seq-motif-head">
          <div class="seq-motif-title">
            <span>${escapeHtml(s.name)}</span>
            <span class="seq-motif-stem">6-Frame Translation</span>
          </div>
          ${bestHtml}
        </div>
        <div class="seq-card-list" style="gap:5px;">${framesHtml}</div>
      </div>
    `;
  });
  return `<div class="seq-card-list">${cards.join("") || '<div class="seq-empty">No strands analyzed yet.</div>'}</div>`;
}

export function initSequenceLab({ onBridgeToCellGemma } = {}) {
  const seqState = {
    presets: [],
    activePresetId: null,
    lastData: null,
    chartMeta: null,
    debounceTimer: null,
    reqSeq: 0,
    initialized: false,
    hoverTemp: null,
    scrubbingMelt: false,
    visibleSeries: {
      free1: true,
      free2: true,
      het: true,
      hom1: true,
      hom2: true,
    },
  };

  const sim = new StrandContactSim($("seq-sim-canvas"));

  const on = (id, ev, fn) => {
    const el = $(id);
    if (el) el.addEventListener(ev, fn);
  };

  function showSeqAlert(msg) {
    const box = $("seq-alert");
    if (!box) return;
    box.innerHTML = `
      <div class="run-alert-body">
        <span class="run-alert-tag">SEQUENCE ERROR</span>
        <span class="run-alert-msg">${escapeHtml(msg)}</span>
      </div>
      <button type="button" class="run-alert-close" aria-label="Dismiss alert">${iconSvg("close", "ui-icon-xs")}</button>
    `;
    box.classList.remove("hidden");
    const closeBtn = box.querySelector(".run-alert-close");
    if (closeBtn) closeBtn.addEventListener("click", () => box.classList.add("hidden"));
  }

  function hideSeqAlert() {
    const box = $("seq-alert");
    if (box) box.classList.add("hidden");
  }

  function updateStrandMetaBadges() {
    const updateOne = (inputId, metaId, emptyLabel) => {
      const inp = $(inputId);
      const meta = $(metaId);
      if (!inp || !meta) return;
      const clean = cleanSeqClient(inp.value);
      if (!clean) {
        meta.textContent = emptyLabel;
        return;
      }
      const gc = [...clean].filter((ch) => ch === "G" || ch === "C").length;
      const gcPct = ((gc / clean.length) * 100).toFixed(1);
      const hasU = clean.includes("U");
      const hasT = clean.includes("T");
      const kind = hasU && !hasT ? "RNA" : hasU && hasT ? "Mixed" : "DNA";
      meta.textContent = `${clean.length} nt · ${gcPct}% GC · ${kind}`;
    };
    updateOne("seq-s1-input", "seq-s1-meta", "Empty");
    updateOne("seq-s2-input", "seq-s2-meta", "Single-strand mode");
  }

  function syncConditionReadouts() {
    const temp = Number($("seq-temp-slider")?.value || 37);
    const na = Number($("seq-na-slider")?.value || 150);
    const conc = Number($("seq-conc-slider")?.value || 1.0);
    if ($("seq-temp-readout")) $("seq-temp-readout").textContent = `${temp.toFixed(0)} °C`;
    if ($("seq-na-readout")) $("seq-na-readout").textContent = `${na.toFixed(0)} mM`;
    if ($("seq-conc-readout")) $("seq-conc-readout").textContent = `${conc.toFixed(2)} µM`;
    document.querySelectorAll(".seq-temp-btn").forEach((btn) => {
      btn.classList.toggle("active", Number(btn.dataset.temp) === Math.round(temp));
    });
  }

  function syncMeltLegendButtons() {
    document.querySelectorAll(".seq-legend-btn[data-series]").forEach((btn) => {
      const key = btn.dataset.series;
      const isOn = seqState.visibleSeries[key] !== false;
      btn.classList.toggle("active", isOn);
      btn.classList.toggle("is-off", !isOn);
      btn.setAttribute("aria-pressed", String(isOn));
    });
  }

  function redrawMelting() {
    const data = seqState.lastData;
    const tempC = Number($("seq-temp-slider")?.value || data?.conditions?.temp_c || 37);
    const hasS2 = data ? (data.strands || []).length >= 2 : Boolean(cleanSeqClient($("seq-s2-input")?.value));
    seqState.chartMeta = drawMeltingCurve($("seq-melt-canvas"), data?.melting_curve || [], tempC, hasS2, {
      visibleSeries: seqState.visibleSeries,
      hoverTemp: seqState.hoverTemp,
    });
  }

  function redrawCharts() {
    redrawMelting();
    sim.resize();
    sim.draw();
  }

  function updateMeltTooltip(tempC, localX, localY) {
    const tip = $("seq-melt-tooltip");
    const canvas = $("seq-melt-canvas");
    if (!tip || !canvas) return;
    const curve = seqState.lastData?.melting_curve;
    if (!curve || curve.length === 0 || tempC == null) {
      tip.classList.add("hidden");
      return;
    }

    const interp = interpolateCurveAtTemp(curve, tempC);
    const activeSeries = seqState.chartMeta?.activeSeries || [];
    if (!interp || activeSeries.length === 0) {
      tip.classList.add("hidden");
      return;
    }

    const rows = activeSeries
      .map((s) => {
        const val = Number(interp[s.key] || 0).toFixed(1);
        return `<div style="display:flex;justify-content:space-between;gap:10px;align-items:center;">
          <span style="display:inline-flex;align-items:center;gap:5px;"><i style="display:inline-block;width:7px;height:7px;border-radius:50%;background:${s.color};"></i>${escapeHtml(s.label)}</span>
          <strong>${val}%</strong>
        </div>`;
      })
      .join("");

    tip.innerHTML = `
      <div style="font-weight:700;margin-bottom:3px;font-family:var(--font-mono,monospace);">${tempC.toFixed(1)} °C</div>
      <div style="font-family:var(--font-mono,monospace);font-size:11px;display:flex;flex-direction:column;gap:2px;">${rows}</div>
    `;
    tip.classList.remove("hidden");

    const parent = tip.offsetParent || canvas.parentElement;
    if (parent) {
      const prect = parent.getBoundingClientRect();
      const tw = tip.offsetWidth || 150;
      const th = tip.offsetHeight || 96;
      const tx = Math.min(Math.max(8, prect.width - tw - 8), Math.max(8, localX + 12));
      const ty = Math.min(Math.max(8, prect.height - th - 8), Math.max(8, localY - 12));
      tip.style.left = `${tx}px`;
      tip.style.top = `${ty}px`;
    }
  }

  function renderAnalysis(data) {
    seqState.lastData = data;
    const v = data.verdict || {};
    const eq = data.equilibrium || {};
    const hasS2 = (data.strands || []).length >= 2;

    if ($("seq-verdict-badge")) $("seq-verdict-badge").textContent = v.badge || "Analyzed";
    if ($("seq-verdict-headline")) $("seq-verdict-headline").textContent = v.headline || "Analysis complete";
    if ($("seq-verdict-summary")) $("seq-verdict-summary").textContent = v.summary || "";

    const rnaNote = $("seq-rna-note");
    const hasRna = (data.strands || []).some(
      (s) => s.type === "RNA" || s.type === "Mixed DNA/RNA" || s.type === "Mixed" || Number(s.counts?.U || 0) > 0
    );
    if (rnaNote) {
      if (hasRna) {
        rnaNote.textContent =
          "RNA thermodynamic note: uracil (U) is mapped to T and evaluated using SantaLucia 1998 DNA-equivalent nearest-neighbor parameters.";
        rnaNote.classList.remove("hidden");
      } else {
        rnaNote.textContent = "";
        rnaNote.classList.add("hidden");
      }
    }

    const warnBox = $("seq-warnings-box");
    if (warnBox) {
      // Avoid duplicating the RNA U->T approximation note already shown in #seq-rna-note
      const warns = (v.warnings || []).filter(
        (w) => !(hasRna && rnaNote && String(w).startsWith("Thermodynamics approximation:"))
      );
      if (warns.length > 0) {
        warnBox.innerHTML = warns.map((w) => `<div class="seq-warning-item">${iconSvg("warn", "ui-icon-xs")} ${escapeHtml(w)}</div>`).join("");
        warnBox.classList.remove("hidden");
      } else {
        warnBox.innerHTML = "";
        warnBox.classList.add("hidden");
      }
    }

    // Hide Strand-2-only melting curve toggles when running in single-strand mode
    document.querySelectorAll('.seq-legend-btn[data-series="free2"], .seq-legend-btn[data-series="het"], .seq-legend-btn[data-series="hom2"]').forEach((btn) => {
      btn.classList.toggle("hidden", !hasS2);
    });

    if ($("seq-m-free")) {
      $("seq-m-free").textContent = hasS2
        ? `${Number(eq.free1_pct ?? 0).toFixed(1)}% / ${Number(eq.free2_pct ?? 0).toFixed(1)}%`
        : `${Number(eq.free1_pct ?? 0).toFixed(1)}%`;
    }
    if ($("seq-m-het")) $("seq-m-het").textContent = hasS2 ? `${Number(eq.hetero_pct ?? 0).toFixed(1)}%` : "—";
    if ($("seq-m-hom1")) $("seq-m-hom1").textContent = `${Number(eq.homo1_pct ?? 0).toFixed(1)}%`;
    if ($("seq-m-hom2")) $("seq-m-hom2").textContent = hasS2 ? `${Number(eq.homo2_pct ?? 0).toFixed(1)}%` : "—";

    // Inspector panels
    const hetPanel = $("seq-panel-hetero");
    if (hetPanel) {
      const hetHtml = renderDimerList(
        data.heterodimers,
        hasS2 ? "No ≥4 bp cross-strand heterodimer stems found." : "Add Strand 2 to analyze cross-strand heterodimers."
      );
      const extra = data.extra_pairs || [];
      const extraHtml = extra.length
        ? `<div class="seq-section-heading" style="margin-top:12px;">Extra Pairwise Interactions (3+ Strands)</div>${renderDimerList(
            extra,
            ""
          )}`
        : "";
      hetPanel.innerHTML = hetHtml + extraHtml;
    }

    const homPanel = $("seq-panel-homo");
    if (homPanel) {
      const s1Name = data.strands?.[0]?.name || "Strand 1";
      const s2Name = data.strands?.[1]?.name || "Strand 2";
      let html = `<div class="seq-section-heading">${escapeHtml(s1Name)} · Self-Pairing Homodimers</div>`;
      html += renderDimerList(data.homodimers_1, "No ≥4 bp homodimer stems found for Strand 1.");
      if (hasS2) {
        html += `<div class="seq-section-heading" style="margin-top:12px;">${escapeHtml(s2Name)} · Self-Pairing Homodimers</div>`;
        html += renderDimerList(data.homodimers_2, "No ≥4 bp homodimer stems found for Strand 2.");
      }
      homPanel.innerHTML = html;
    }

    const hpPanel = $("seq-panel-hairpins");
    if (hpPanel) hpPanel.innerHTML = renderHairpinsTab(data.strands);

    const motPanel = $("seq-panel-motifs");
    if (motPanel) {
      motPanel.innerHTML = renderMotifsTab(data.strands);
      motPanel.querySelectorAll(".seq-copy-rc-btn").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const idx = Number(btn.dataset.rcIdx);
          const rc = data.strands?.[idx]?.revcomp_5to3 || "";
          const ok = await copyTextSafe(rc);
          btn.textContent = ok ? "Copied!" : "Failed";
          setTimeout(() => {
            btn.textContent = "Copy RC";
          }, 1400);
        });
      });
    }

    const orfPanel = $("seq-panel-orfs");
    if (orfPanel) orfPanel.innerHTML = renderOrfsTab(data.strands);

    sim.setAnalysis(data);
    redrawCharts();
  }

  async function analyze() {
    clearTimeout(seqState.debounceTimer);
    seqState.debounceTimer = null;
    hideSeqAlert();
    updateStrandMetaBadges();
    const strands = [];
    const s1Seq = $("seq-s1-input")?.value.trim() || "";
    const s2Seq = $("seq-s2-input")?.value.trim() || "";
    if (s1Seq) {
      strands.push({ name: $("seq-s1-name")?.value.trim() || "Strand 1", seq: s1Seq });
    }
    if (s2Seq) {
      strands.push({ name: $("seq-s2-name")?.value.trim() || "Strand 2", seq: s2Seq });
    }
    const extraBlocks = parseExtraStrands($("seq-extra-input")?.value || "");
    for (const ex of extraBlocks) {
      strands.push(ex);
    }

    if (strands.length === 0) {
      showSeqAlert("Paste at least one DNA or RNA sequence into Strand 1.");
      return;
    }

    const reqId = ++seqState.reqSeq;
    const runBtn = $("seq-run-btn");
    if (runBtn) {
      runBtn.classList.add("is-running");
      runBtn.disabled = true;
      runBtn.textContent = "Simulating...";
    }

    try {
      const payload = {
        strands,
        temp_c: Number($("seq-temp-slider")?.value || 37),
        na_mm: Number($("seq-na-slider")?.value || 150),
        conc_um: Number($("seq-conc-slider")?.value || 1.0),
      };
      const res = await fetchJson("/api/sequence/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (reqId !== seqState.reqSeq) return;
      renderAnalysis(res);
    } catch (err) {
      if (reqId !== seqState.reqSeq) return;
      showSeqAlert(err.message || "Sequence analysis failed.");
    } finally {
      if (reqId === seqState.reqSeq && runBtn) {
        runBtn.classList.remove("is-running");
        runBtn.disabled = false;
        runBtn.innerHTML = `${iconSvg("play")} Simulate Strands`;
      }
    }
  }

  function scheduleAnalyze() {
    clearTimeout(seqState.debounceTimer);
    seqState.debounceTimer = setTimeout(() => {
      analyze();
    }, 150);
  }

  function applyPreset(preset) {
    if (!preset) return;
    seqState.activePresetId = preset.id;
    document.querySelectorAll("#seq-preset-pills .preset-pill").forEach((p) => {
      p.classList.toggle("active", p.dataset.seqPresetId === preset.id);
    });
    const list = preset.strands || [];
    if ($("seq-s1-name")) $("seq-s1-name").value = list[0]?.name || "Strand 1";
    if ($("seq-s1-input")) $("seq-s1-input").value = list[0]?.seq || "";
    if ($("seq-s2-name")) $("seq-s2-name").value = list[1]?.name || "Strand 2";
    if ($("seq-s2-input")) $("seq-s2-input").value = list[1]?.seq || "";
    if ($("seq-extra-input")) {
      const extra = list.slice(2);
      $("seq-extra-input").value = extra.map((s) => `>${s.name}\n${s.seq}`).join("\n");
    }
    if ($("seq-temp-slider") && preset.temp_c != null) $("seq-temp-slider").value = String(preset.temp_c);
    if ($("seq-na-slider") && preset.na_mm != null) $("seq-na-slider").value = String(preset.na_mm);
    if ($("seq-conc-slider") && preset.conc_um != null) $("seq-conc-slider").value = String(preset.conc_um);
    if ($("seq-bridge-gene") && preset.target_gene) {
      $("seq-bridge-gene").value = preset.target_gene;
    }
    syncConditionReadouts();
    updateStrandMetaBadges();
    analyze();
  }

  async function loadPresets() {
    try {
      const res = await fetchJson("/api/sequence/presets");
      seqState.presets = res.presets || [];
      const wrap = $("seq-preset-pills");
      if (wrap) {
        wrap.innerHTML = "";
        for (const p of seqState.presets) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "preset-pill";
          btn.dataset.seqPresetId = p.id;
          btn.textContent = p.name;
          btn.title = p.description || p.name;
          btn.addEventListener("click", () => applyPreset(p));
          wrap.appendChild(btn);
        }
      }
      if (seqState.presets.length > 0) {
        const first = seqState.presets.find((p) => p.id === "user_50mers") || seqState.presets[0];
        applyPreset(first);
      }
    } catch (err) {
      showSeqAlert(`Could not load sequence presets: ${err.message}`);
    }
  }

  function clearActiveSeqPreset() {
    seqState.activePresetId = null;
    document.querySelectorAll("#seq-preset-pills .preset-pill.active").forEach((p) => {
      p.classList.remove("active");
    });
  }

  // Wire strand inputs & quick buttons
  on("seq-run-btn", "click", analyze);
  on("seq-s1-input", "input", () => {
    clearActiveSeqPreset();
    updateStrandMetaBadges();
  });
  on("seq-s2-input", "input", () => {
    clearActiveSeqPreset();
    updateStrandMetaBadges();
  });

  on("seq-s1-revcomp-btn", "click", () => {
    const inp = $("seq-s1-input");
    if (!inp || !inp.value.trim()) return;
    clearActiveSeqPreset();
    inp.value = `5'- ${revcompClient(inp.value)} -3'`;
    updateStrandMetaBadges();
    analyze();
  });

  on("seq-s2-revcomp-btn", "click", () => {
    const inp = $("seq-s2-input");
    if (!inp || !inp.value.trim()) return;
    clearActiveSeqPreset();
    inp.value = `5'- ${revcompClient(inp.value)} -3'`;
    updateStrandMetaBadges();
    analyze();
  });

  on("seq-s2-makecomp-btn", "click", () => {
    const s1 = $("seq-s1-input");
    const s2 = $("seq-s2-input");
    if (!s1 || !s2 || !s1.value.trim()) return;
    clearActiveSeqPreset();
    s2.value = `5'- ${revcompClient(s1.value)} -3'`;
    if ($("seq-s2-name")) $("seq-s2-name").value = "Exact Complement of S1";
    updateStrandMetaBadges();
    analyze();
  });

  on("seq-s2-clear-btn", "click", () => {
    clearActiveSeqPreset();
    if ($("seq-s2-input")) $("seq-s2-input").value = "";
    updateStrandMetaBadges();
    analyze();
  });

  on("seq-temp-slider", "input", () => {
    syncConditionReadouts();
    redrawMelting();
    scheduleAnalyze();
  });

  on("seq-na-slider", "input", () => {
    syncConditionReadouts();
    scheduleAnalyze();
  });

  on("seq-conc-slider", "input", () => {
    syncConditionReadouts();
    scheduleAnalyze();
  });

  document.querySelectorAll(".seq-temp-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const t = btn.dataset.temp;
      if ($("seq-temp-slider") && t) {
        clearTimeout(seqState.debounceTimer);
        seqState.debounceTimer = null;
        $("seq-temp-slider").value = t;
        syncConditionReadouts();
        analyze();
      }
    });
  });

  // 2D Contact Sim interactive toolbar controls
  on("seq-sim-pause-btn", "click", () => {
    const paused = sim.togglePause();
    const btn = $("seq-sim-pause-btn");
    if (btn) btn.innerHTML = paused ? `${iconSvg("play", "ui-icon-xs")} Resume` : `${iconSvg("pause", "ui-icon-xs")} Pause`;
    if ($("seq-sim-status") && paused) $("seq-sim-status").textContent = "Paused";
  });

  on("seq-sim-count", "change", (e) => {
    sim.setStrandCount(Number(e.target.value || 16));
  });

  on("seq-sim-speed", "input", (e) => {
    const val = Number(e.target.value || 1.0);
    sim.setSpeed(val);
    if ($("seq-sim-speed-val")) $("seq-sim-speed-val").textContent = `${val.toFixed(2)}×`;
  });

  on("seq-sim-shake-btn", "click", () => {
    sim.shake();
  });

  on("seq-sim-png-btn", "click", () => {
    exportCanvasPng($("seq-sim-canvas"), `cellgemma_strand_sim_${seqState.activePresetId || "custom"}.png`);
  });

  // Melting Curve interactive legend toggles, PNG export & hover/drag temperature scrubbing
  document.querySelectorAll(".seq-legend-btn[data-series]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.series;
      if (!key) return;
      seqState.visibleSeries[key] = seqState.visibleSeries[key] === false;
      syncMeltLegendButtons();
      redrawMelting();
    });
  });

  on("seq-melt-png-btn", "click", () => {
    exportCanvasPng($("seq-melt-canvas"), `cellgemma_melting_curve_${seqState.activePresetId || "custom"}.png`);
  });

  const meltCanvas = $("seq-melt-canvas");
  if (meltCanvas) {
    const tempFromEvent = (e) => {
      const meta = seqState.chartMeta;
      if (!meta) return null;
      const rect = meltCanvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const frac = Math.max(0, Math.min(1, (x - meta.pad.l) / Math.max(1, meta.pw)));
      const tempC = meta.tMin + frac * (meta.tMax - meta.tMin);
      return { tempC, x, y };
    };

    const applyScrubTemp = (tempC, immediate = false) => {
      const rounded = Math.round(tempC);
      const slider = $("seq-temp-slider");
      if (slider) {
        slider.value = String(rounded);
        syncConditionReadouts();
      }
      redrawMelting();
      if (immediate) {
        clearTimeout(seqState.debounceTimer);
        seqState.debounceTimer = null;
        analyze();
      } else {
        scheduleAnalyze();
      }
    };

    meltCanvas.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      const info = tempFromEvent(e);
      if (!info) return;
      seqState.scrubbingMelt = true;
      seqState.hoverTemp = info.tempC;
      meltCanvas.style.cursor = "ew-resize";
      applyScrubTemp(info.tempC, false);
      updateMeltTooltip(info.tempC, info.x, info.y);
      try {
        meltCanvas.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    });

    meltCanvas.addEventListener("pointermove", (e) => {
      const info = tempFromEvent(e);
      if (!info) return;
      seqState.hoverTemp = info.tempC;
      if (seqState.scrubbingMelt) {
        applyScrubTemp(info.tempC, false);
      } else {
        meltCanvas.style.cursor = "crosshair";
        redrawMelting();
      }
      updateMeltTooltip(info.tempC, info.x, info.y);
    });

    const endScrub = (e) => {
      if (!seqState.scrubbingMelt) return;
      seqState.scrubbingMelt = false;
      clearTimeout(seqState.debounceTimer);
      seqState.debounceTimer = null;
      meltCanvas.style.cursor = "crosshair";
      analyze();
      try {
        if (e && e.pointerId != null) meltCanvas.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    };

    meltCanvas.addEventListener("pointerup", endScrub);
    meltCanvas.addEventListener("pointercancel", endScrub);

    meltCanvas.addEventListener("pointerleave", () => {
      if (!seqState.scrubbingMelt) {
        seqState.hoverTemp = null;
        if ($("seq-melt-tooltip")) $("seq-melt-tooltip").classList.add("hidden");
        redrawMelting();
      }
    });

    meltCanvas.addEventListener("dblclick", () => {
      clearTimeout(seqState.debounceTimer);
      seqState.debounceTimer = null;
      seqState.hoverTemp = null;
      if ($("seq-melt-tooltip")) $("seq-melt-tooltip").classList.add("hidden");
      const activePreset = seqState.presets.find((p) => p.id === seqState.activePresetId);
      const resetT = activePreset?.temp_c ?? 37;
      if ($("seq-temp-slider")) {
        $("seq-temp-slider").value = String(resetT);
        syncConditionReadouts();
      }
      analyze();
    });
  }

  on("seq-export-json-btn", "click", () => {
    if (!seqState.lastData) return;
    const blob = new Blob([JSON.stringify(seqState.lastData, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `sequence_lab_${seqState.activePresetId || "analysis"}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  on("seq-bridge-btn", "click", () => {
    const gene = ($("seq-bridge-gene")?.value || "").trim().toUpperCase();
    if (!gene) {
      showSeqAlert("Enter a target human gene symbol (e.g. MYC, TP53, CALR) to send to CellGemma.");
      return;
    }
    if (typeof onBridgeToCellGemma === "function") {
      onBridgeToCellGemma(gene);
    }
  });

  // Inspector subtabs
  document.querySelectorAll(".seq-subtab").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = btn.dataset.seqTab;
      document.querySelectorAll(".seq-subtab").forEach((b) => b.classList.toggle("active", b === btn));
      document.querySelectorAll(".seq-subpanel").forEach((p) => p.classList.toggle("active", p.id === `seq-panel-${tab}`));
    });
  });

  // Theme & resize reactivity
  window.addEventListener("themechange", () => {
    redrawCharts();
  });

  window.addEventListener("resize", () => {
    const panel = $("tab-sequence");
    if (panel && panel.classList.contains("active")) {
      redrawCharts();
    }
  });

  // Pause animation when leaving Sequence Lab tab or minimizing/hiding browser tab
  document.querySelectorAll(".nav-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.dataset.tab !== "sequence") {
        sim.setVisible(false);
      }
    });
  });

  document.addEventListener("visibilitychange", () => {
    const panel = $("tab-sequence");
    const isSeqActive = Boolean(panel && panel.classList.contains("active"));
    if (document.hidden) {
      sim.stop();
    } else if (isSeqActive) {
      sim.setVisible(true);
    }
  });

  // Initialize control values from saved prefs
  const initSpeed = getVisualPrefs().diagPrefs.animSpeed;
  if ($("seq-sim-speed")) $("seq-sim-speed").value = String(initSpeed);
  if ($("seq-sim-speed-val")) $("seq-sim-speed-val").textContent = `${Number(initSpeed).toFixed(2)}×`;
  if ($("seq-sim-count")) sim.setStrandCount(Number($("seq-sim-count").value || 16));
  syncMeltLegendButtons();
  syncConditionReadouts();

  loadPresets().then(() => {
    seqState.initialized = true;
  });

  return {
    onShow() {
      sim.setVisible(true);
      requestAnimationFrame(() => {
        redrawCharts();
      });
    },
    setVisualPrefs(diagPrefs = {}) {
      if (diagPrefs.animSpeed != null) {
        const sp = Number(diagPrefs.animSpeed);
        sim.setSpeed(sp);
        if ($("seq-sim-speed")) $("seq-sim-speed").value = String(sp);
        if ($("seq-sim-speed-val")) $("seq-sim-speed-val").textContent = `${sp.toFixed(2)}×`;
      }
      redrawCharts();
    },
    redrawCharts,
    analyze,
  };
}
