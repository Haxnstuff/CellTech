"""Pure-NumPy Stage 2 ExpressionDecoder, token hygiene parser, and biological summary."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

import numpy as np
from safetensors.numpy import load_file

from backend.assets_manager import AssetsManager

SIGNED_GENE_RE = re.compile(r"^([+-])([A-Z0-9][A-Z0-9_\-]{0,23})$")


class NumpyExpressionDecoder:
    """Exact pure-NumPy implementation of CellGemma's Stage 2 ExpressionDecoder MLP."""

    def __init__(self, config_path: Path, weights_path: Path, max_exp_arg: float = 88.0) -> None:
        with config_path.open("r", encoding="utf-8") as f:
            cfg = json.load(f)
        self.input_dim = int(cfg["input_dim"])
        self.hidden_dims = [int(h) for h in cfg["hidden_dims"]]
        self.max_exp_arg = float(max_exp_arg)
        self.tensors = load_file(str(weights_path))

        # BatchNorm1d parameters (stored on mlp.0, or fallback bn0)
        bn_prefix = "mlp.0" if "mlp.0.running_mean" in self.tensors else "bn0"
        self.bn_mean = self.tensors[f"{bn_prefix}.running_mean"].astype(np.float32)
        self.bn_var = self.tensors[f"{bn_prefix}.running_var"].astype(np.float32)
        self.bn_weight = self.tensors[f"{bn_prefix}.weight"].astype(np.float32)
        self.bn_bias = self.tensors[f"{bn_prefix}.bias"].astype(np.float32)

        # Sequential layers: mlp.1, mlp.3, mlp.5, ... (each Linear followed by ReLU), then final Linear
        self.hidden_weights: list[tuple[np.ndarray, np.ndarray]] = []
        for idx in range(len(self.hidden_dims)):
            layer_idx = 1 + 2 * idx
            w = self.tensors[f"mlp.{layer_idx}.weight"].astype(np.float32)
            b = self.tensors[f"mlp.{layer_idx}.bias"].astype(np.float32)
            self.hidden_weights.append((w, b))

        out_layer_idx = 1 + 2 * len(self.hidden_dims)
        self.out_weight = self.tensors[f"mlp.{out_layer_idx}.weight"].astype(np.float32)
        self.out_bias = self.tensors[f"mlp.{out_layer_idx}.bias"].astype(np.float32)

    def forward(self, features: np.ndarray, control_expression: np.ndarray) -> np.ndarray:
        """Reconstructs continuous residual deltas from Stage 1 ranking features and baseline."""
        feat = np.asarray(features, dtype=np.float32)
        ctrl = np.asarray(control_expression, dtype=np.float32).reshape(-1, 1)
        if feat.shape[0] == 0:
            return np.zeros((0,), dtype=np.float32)

        x = np.concatenate([feat, ctrl], axis=1)
        x = ((x - self.bn_mean) / np.sqrt(self.bn_var + 1e-5)) * self.bn_weight + self.bn_bias

        for w, b in self.hidden_weights:
            x = np.maximum(0.0, x @ w.T + b)
        x = x @ self.out_weight.T + self.out_bias

        eps = np.float32(1e-6)
        ctrl_safe = ctrl - np.where(x >= 0.0, eps, -eps)
        exp_term = np.minimum(x / ctrl_safe, np.float32(self.max_exp_arg))
        neg_delta = ctrl_safe * (np.exp(exp_term) - np.float32(1.0))
        out = np.where(x > 0.0, x, neg_delta) + eps
        return out.reshape(-1).astype(np.float32)


def parse_and_clean_tokens(raw_text: str, valid_genes: set[str] | dict[str, int]) -> dict[str, Any]:
    """Parses Stage 1 signed tokens, enforcing HGNC validity and zero duplicate loops."""
    raw_tokens = [t.strip() for t in raw_text.replace("\u2212", "-").split() if t.strip()]
    up: list[str] = []
    down: list[str] = []
    interleaved: list[tuple[str, str, int]] = []
    seen: set[str] = set()

    duplicates_filtered = 0
    invalid_tokens: list[str] = []

    for tok in raw_tokens:
        # Handle normal +GENE / -GENE tokens
        m = SIGNED_GENE_RE.match(tok.upper())
        if not m:
            if tok not in ("<turn|>", "<eos>"):
                invalid_tokens.append(tok)
            continue
        sign, sym = m.group(1), m.group(2)
        if sym not in valid_genes:
            invalid_tokens.append(tok)
            continue
        if sym in seen:
            duplicates_filtered += 1
            continue
        seen.add(sym)
        if sign == "+":
            up.append(sym)
            interleaved.append(("+" + sym, sym, len(up)))
        else:
            down.append(sym)
            interleaved.append(("-" + sym, sym, len(down)))

    raw_count = len(raw_tokens)
    valid_count = len(interleaved)
    valid_ratio = (valid_count / raw_count) if raw_count > 0 else 1.0

    return {
        "up": up,
        "down": down,
        "interleaved": interleaved,
        "hygiene": {
            "raw_token_count": raw_count,
            "valid_count": valid_count,
            "duplicates_filtered": duplicates_filtered,
            "invalid_count": len(invalid_tokens),
            "invalid_sample": invalid_tokens[:12],
            "valid_pct": round(valid_ratio * 100.0, 1),
        },
    }


def synthesize_verdict(
    dataset: str,
    cell_line: str = "",
    up_entries: list[dict[str, Any]] | None = None,
    down_entries: list[dict[str, Any]] | None = None,
    count_up: int = 0,
    count_down: int = 0,
    kind: str = "",
    perturbation_label: str = "",
) -> dict[str, Any]:
    """Builds a plain-English summary and pins signature genes for canvas callouts."""
    up_entries = up_entries or []
    down_entries = down_entries or []
    up_syms = {e["gene"] for e in up_entries[:15]}
    dn_syms = {e["gene"] for e in down_entries[:15]}

    lead_up = ", ".join(f"{e['sym']} ({e['nick']})" for e in up_entries[:2]) or "none"
    lead_dn = ", ".join(f"{e['sym']} ({e['nick']})" for e in down_entries[:2]) or "none"

    cell_label = (cell_line or "").strip()
    in_cell = f"In this {cell_label} cell" if cell_label else "In this cell"
    subject_cell = cell_label if cell_label else "Target cell"

    pert_label = (perturbation_label or "").strip()
    if pert_label:
        pert_ref = pert_label
    elif kind == "crispr":
        pert_ref = "This genetic perturbation"
    elif kind == "drug":
        pert_ref = "This compound"
    else:
        pert_ref = "This perturbation"

    def _first_match(entries: list[dict[str, Any]], candidates: set[str], limit: int = 1) -> list[str]:
        return [e["sym"] for e in entries[:15] if e["gene"] in candidates][:limit]

    if {"GYPB", "HBZ", "ALAS2"} & up_syms and ({"C1QBP", "SRM", "RRP1B", "WDR43"} & dn_syms):
        return {
            "badge": "MYC/Ribosome-Axis Suppression · Erythroid Genes On",
            "headline": f"{subject_cell} Suppresses Ribosome Factories and Switches On Erythroid Genes",
            "summary": (
                f"{in_cell}, {pert_ref} drives a MYC/Ribosome-axis suppression signature, "
                f"collapsing protein & polyamine growth factories ({lead_dn}) while turning up "
                f"globin and erythroid surface genes ({lead_up})."
            ),
            "featured_up": _first_match(up_entries, {"GYPB", "HBZ", "ALAS2", "HBG2"}),
            "featured_down": _first_match(down_entries, {"C1QBP", "SRM", "WDR43", "RRP1B"}),
        }
    if {"SLC7A8", "LGALS1", "MDK"} & up_syms and ({"NOLC1", "MRTO4"} & dn_syms):
        return {
            "badge": "Methylation/Nucleolar Shift · Surface Proteins Up",
            "headline": f"{subject_cell} Shows Methylation/Nucleolar Shift with Elevated Surface Transporters",
            "summary": (
                f"{in_cell}, {pert_ref} triggers a methylation/nucleolar shift, turning up "
                f"previously quiet membrane & secreted genes ({lead_up}) while dialing down "
                f"nucleolar ribosome builders ({lead_dn})."
            ),
            "featured_up": _first_match(up_entries, {"SLC7A8", "LGALS1", "MDK"}),
            "featured_down": _first_match(down_entries, {"NOLC1", "MRTO4"}),
        }
    if {"CALR", "H1-0", "H3-3B"} <= up_syms and "MDM2" in dn_syms:
        return {
            "badge": "Chromatin Remodeling · Surface Flag Raised",
            "headline": f"{subject_cell} Unpacks Chromatin, Raises 'Eat-Me' Flag (+CALR), and Lowers -MDM2",
            "summary": (
                f"{in_cell}, {pert_ref} elicits a chromatin-remodeling / HDAC-like signature, "
                f"turning up chromatin histones and surface chaperone +CALR while turning down "
                f"tumor survival regulators ({lead_dn})."
            ),
            "featured_up": ["+CALR"],
            "featured_down": ["-MDM2"],
        }
    if "LRP1" in dn_syms and ({"PLOD2", "VIM"} & up_syms):
        return {
            "badge": "Kinase/Cytoskeletal Remodeling · Invasion Down",
            "headline": f"{subject_cell} Shows Kinase/Cytoskeletal Remodeling and Lower Invasion Receptors (-LRP1)",
            "summary": (
                f"{in_cell}, {pert_ref} drives a kinase/cytoskeletal remodeling signature, "
                f"lowering migration & invasion receptors ({lead_dn}) while shifting structural "
                f"& matrix-remodeling genes ({lead_up})."
            ),
            "featured_up": _first_match(up_entries, {"VIM", "PLOD2"}),
            "featured_down": ["-LRP1"],
        }
    if "TXNRD1" in up_syms and "ARHGAP26" in dn_syms:
        return {
            "badge": "MAPK/ERK Pathway Suppression · Stress Defense Up",
            "headline": f"{subject_cell} Shows MAPK/ERK Pathway Suppression and Antioxidant Defense (+TXNRD1)",
            "summary": (
                f"{in_cell}, {pert_ref} induces a MAPK/ERK pathway suppression signature, "
                f"dialing down motility & MAPK feedback genes ({lead_dn}) while boosting "
                f"redox & membrane stabilizers ({lead_up})."
            ),
            "featured_up": ["+TXNRD1"],
            "featured_down": ["-ARHGAP26"],
        }

    default_summary = (
        f"{in_cell}, {pert_ref} yields top increases in {lead_up} and top decreases in {lead_dn}."
        if pert_label
        else f"{in_cell}, top increases are {lead_up} and top decreases are {lead_dn}."
    )
    return {
        "badge": f"{count_up + count_down} Unique Gene Shifts",
        "headline": f"CellGemma Predicted {count_up} Upregulated (+) and {count_down} Downregulated (-) Genes",
        "summary": default_summary,
        "featured_up": [e["sym"] for e in up_entries[:1]],
        "featured_down": [e["sym"] for e in down_entries[:1]],
    }


def reconstruct_expression(
    assets: AssetsManager,
    decoder: NumpyExpressionDecoder,
    dataset: str,
    cell_idx: int,
    cell_id: str,
    cell_line: str,
    raw_text: str,
    ctrl_expr: np.ndarray,
    baseline: np.ndarray,
    is_truncated: bool = False,
    include_all_genes: bool = False,
    top_n_genes: int = 48,
    kind: str = "",
    perturbation_label: str = "",
) -> dict[str, Any]:
    """Reconstructs continuous expression and LFC vectors from Stage 1 tokens via Stage 2 MLP."""
    ds = dataset.strip().lower()
    genes = assets.genes_by_ds[ds]
    g2i = assets.gene_to_idx_by_ds[ds]

    parsed = parse_and_clean_tokens(raw_text, g2i)
    up: list[str] = parsed["up"]
    down: list[str] = parsed["down"]
    interleaved: list[tuple[str, str, int]] = parsed["interleaved"]

    residual_vec = np.zeros_like(baseline, dtype=np.float32)
    if up or down:
        task_oh = [0.0] * 7 + [1.0]
        eff_up = float(max(len(up), 550) if is_truncated else len(up))
        eff_dn = float(max(len(down), 550) if is_truncated else len(down))
        feats: list[list[float]] = []
        ctrl_vals: list[float] = []
        idxs: list[int] = []
        for is_up, g_list in ((1.0, up), (0.0, down)):
            for rank, g in enumerate(g_list):
                idx = g2i[g]
                feats.append([is_up, float(rank), eff_up, eff_dn] + task_oh)
                ctrl_vals.append(float(baseline[idx]))
                idxs.append(idx)
        deltas = decoder.forward(
            np.asarray(feats, dtype=np.float32),
            np.asarray(ctrl_vals, dtype=np.float32),
        )
        residual_vec[idxs] = deltas

    predicted_expr = baseline + residual_vec
    predicted_lfc = predicted_expr - ctrl_expr

    all_entries: list[dict[str, Any]] = []
    compartment_counts = {
        "surface": {"up": 0, "down": 0},
        "nucleus": {"up": 0, "down": 0},
        "cytoplasm": {"up": 0, "down": 0},
    }

    for emit_idx, (signed_sym, g, dir_rank) in enumerate(interleaved):
        idx = g2i[g]
        partners: list[str] = []
        if g in assets.kg_sentences:
            for ln in assets.kg_sentences[g].splitlines()[1:6]:
                ps = ln.split()
                if len(ps) >= 3:
                    partners.append(ps[2].upper())
        loc, nick, desc = assets.get_gene_annotation(g, partners)
        if loc in compartment_counts:
            if signed_sym.startswith("+"):
                compartment_counts[loc]["up"] += 1
            else:
                compartment_counts[loc]["down"] += 1

        ctrl_val = float(ctrl_expr[idx])
        base_val = float(baseline[idx])
        pred_val = float(predicted_expr[idx])
        lfc_val = float(predicted_lfc[idx])
        res_val = float(residual_vec[idx])

        all_entries.append({
            "rank": emit_idx + 1,
            "dir_rank": dir_rank,
            "sym": signed_sym,
            "gene": g,
            "loc": loc,
            "ctrl_expr": round(ctrl_val, 3),
            "base_expr": round(base_val, 3),
            "pred_expr": round(pred_val, 3),
            "lfc": round(lfc_val, 4),
            "residual": round(res_val, 4),
            "mean_shift": round(base_val - ctrl_val, 4),
            "nick": nick,
            "desc": desc,
            "partners": partners[:4],
        })

    up_entries = sorted(
        [e for e in all_entries if e["sym"].startswith("+")],
        key=lambda e: (-abs(e["residual"]), e["dir_rank"]),
    )
    down_entries = sorted(
        [e for e in all_entries if e["sym"].startswith("-")],
        key=lambda e: (-abs(e["residual"]), e["dir_rank"]),
    )

    half = max(12, top_n_genes // 2)
    combined = sorted(
        up_entries[:half] + down_entries[:half],
        key=lambda e: -abs(e["residual"]),
    )[:top_n_genes]

    verdict = synthesize_verdict(
        dataset=ds,
        cell_line=cell_line,
        up_entries=up_entries,
        down_entries=down_entries,
        count_up=len(up),
        count_down=len(down),
        kind=kind,
        perturbation_label=perturbation_label,
    )

    out_payload: dict[str, Any] = {
        "dataset": ds,
        "cell_idx": cell_idx,
        "cell_id": cell_id,
        "cell_line": cell_line,
        "total_genes": len(genes),
        "count_up": len(up),
        "count_down": len(down),
        "hygiene": parsed["hygiene"],
        "compartments": compartment_counts,
        "verdict": verdict,
        "top_up": up_entries[:12],
        "top_down": down_entries[:12],
        "gene_stars": combined,
    }
    if include_all_genes or not is_truncated:
        out_payload["all_genes"] = up_entries + down_entries
    return out_payload
