"""Local JSON run persistence, CSV export, and two-run statistical comparison."""

from __future__ import annotations

import csv
import io
import json
import math
import re
import secrets
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_RUNS_DIR = PROJECT_ROOT / "data" / "runs"
SAFE_ID_RE = re.compile(r"^[A-Za-z0-9_\-]+$")


def _rankdata(arr: np.ndarray) -> np.ndarray:
    """Computes average-tie ranks for Spearman correlation without SciPy."""
    n = len(arr)
    order = np.argsort(arr, kind="mergesort")
    ranks = np.empty(n, dtype=np.float64)
    sorted_vals = arr[order]
    i = 0
    while i < n:
        j = i
        while j + 1 < n and sorted_vals[j + 1] == sorted_vals[i]:
            j += 1
        avg_rank = 0.5 * (i + j) + 1.0
        ranks[order[i : j + 1]] = avg_rank
        i = j + 1
    return ranks


def _pearson(a: np.ndarray, b: np.ndarray) -> float | None:
    if len(a) < 2:
        return None
    da = a - a.mean()
    db = b - b.mean()
    denom = float(np.sqrt(np.sum(da * da) * np.sum(db * db)))
    if denom <= 1e-12:
        return None
    val = float(np.sum(da * db) / denom)
    return None if math.isnan(val) else round(val, 4)


class RunStorage:
    """Manages saved prediction runs in data/runs/."""

    def __init__(self, runs_dir: Path | None = None) -> None:
        self.runs_dir = Path(runs_dir) if runs_dir else DEFAULT_RUNS_DIR
        self.runs_dir.mkdir(parents=True, exist_ok=True)

    def _run_path(self, run_id: str) -> Path:
        if not SAFE_ID_RE.match(run_id):
            raise ValueError("Invalid run ID.")
        return self.runs_dir / f"{run_id}.json"

    def save_run(self, payload: dict[str, Any]) -> dict[str, Any]:
        now = datetime.now(timezone.utc)
        run_id = payload.get("id") or f"run_{now.strftime('%Y%m%d_%H%M%S')}_{secrets.token_hex(2)}"
        record = dict(payload)
        record["id"] = run_id
        record["created_at"] = payload.get("created_at") or now.isoformat()

        dest = self._run_path(run_id)
        tmp = dest.with_suffix(".tmp")
        tmp.write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(dest)
        return self._summarize(record)

    @staticmethod
    def _summarize(record: dict[str, Any]) -> dict[str, Any]:
        state = record.get("state") or {}
        verdict = state.get("verdict") or {}
        return {
            "id": record["id"],
            "created_at": record.get("created_at", ""),
            "title": record.get("title", "Untitled Run"),
            "subtitle": record.get("subtitle", ""),
            "dataset": state.get("dataset", record.get("dataset", "")),
            "kind": record.get("kind", "drug"),
            "cell_idx": state.get("cell_idx", 0),
            "cell_id": state.get("cell_id", ""),
            "cell_line": state.get("cell_line", ""),
            "count_up": state.get("count_up", 0),
            "count_down": state.get("count_down", 0),
            "elapsed_s": record.get("elapsed_s", 0.0),
            "tok_per_s": record.get("tok_per_s", 0.0),
            "hygiene": state.get("hygiene") or {},
            "verdict_headline": verdict.get("headline", ""),
            "is_custom_cell": bool(record.get("is_custom_cell", False)),
        }

    def list_runs(self, limit: int = 100) -> list[dict[str, Any]]:
        files = sorted(self.runs_dir.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True)
        summaries: list[dict[str, Any]] = []
        for path in files:
            if len(summaries) >= limit:
                break
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
                if not isinstance(data, dict) or "id" not in data:
                    continue
                summaries.append(self._summarize(data))
            except Exception:
                continue
        return summaries

    def get_run(self, run_id: str) -> dict[str, Any]:
        path = self._run_path(run_id)
        if not path.exists():
            raise FileNotFoundError(f"Run {run_id} not found.")
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError as exc:
            raise ValueError(f"Run {run_id} file is corrupted.") from exc
        if not isinstance(data, dict):
            raise ValueError(f"Run {run_id} file is corrupted.")
        return data

    def delete_run(self, run_id: str) -> bool:
        path = self._run_path(run_id)
        if not path.exists():
            return False
        path.unlink()
        return True

    def export_run_csv(self, run_id: str) -> str:
        run = self.get_run(run_id)
        state = run.get("state") or {}
        rows = state.get("all_genes") or (state.get("top_up", []) + state.get("top_down", []))
        rows_sorted = sorted(rows, key=lambda e: int(e.get("rank", 99999)))

        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow([
            "rank", "dir_rank", "token", "gene", "compartment",
            "ctrl_expr", "base_expr", "pred_expr", "mean_shift", "residual", "lfc",
            "nickname", "description",
        ])
        for e in rows_sorted:
            writer.writerow([
                e.get("rank", ""),
                e.get("dir_rank", ""),
                e.get("sym", ""),
                e.get("gene", ""),
                e.get("loc", ""),
                e.get("ctrl_expr", ""),
                e.get("base_expr", ""),
                e.get("pred_expr", ""),
                e.get("mean_shift", ""),
                e.get("residual", ""),
                e.get("lfc", ""),
                e.get("nick", ""),
                e.get("desc", ""),
            ])
        return buf.getvalue()

    def compare_runs(self, run_a_id: str, run_b_id: str) -> dict[str, Any]:
        run_a = self.get_run(run_a_id)
        run_b = self.get_run(run_b_id)

        def _gene_map(run: dict[str, Any]) -> dict[str, dict[str, Any]]:
            st = run.get("state") or {}
            entries = st.get("all_genes") or (st.get("top_up", []) + st.get("top_down", []))
            return {str(e["gene"]).upper(): e for e in entries}

        map_a = _gene_map(run_a)
        map_b = _gene_map(run_b)
        union_genes = sorted(set(map_a.keys()) | set(map_b.keys()))
        shared_genes = sorted(set(map_a.keys()) & set(map_b.keys()))

        lfc_a_union = np.array([float(map_a[g]["lfc"]) if g in map_a else 0.0 for g in union_genes], dtype=np.float64)
        lfc_b_union = np.array([float(map_b[g]["lfc"]) if g in map_b else 0.0 for g in union_genes], dtype=np.float64)

        pearson_union = _pearson(lfc_a_union, lfc_b_union)
        spearman_union = _pearson(_rankdata(lfc_a_union), _rankdata(lfc_b_union)) if len(union_genes) >= 3 else None

        pearson_shared = None
        if len(shared_genes) >= 3:
            sa = np.array([float(map_a[g]["lfc"]) for g in shared_genes], dtype=np.float64)
            sb = np.array([float(map_b[g]["lfc"]) for g in shared_genes], dtype=np.float64)
            pearson_shared = _pearson(sa, sb)

        shared_up: list[dict[str, Any]] = []
        shared_down: list[dict[str, Any]] = []
        opposite: list[dict[str, Any]] = []
        scatter: list[dict[str, Any]] = []

        for g in union_genes:
            ea = map_a.get(g)
            eb = map_b.get(g)
            va = float(ea["lfc"]) if ea else 0.0
            vb = float(eb["lfc"]) if eb else 0.0
            loc = (ea or eb or {}).get("loc", "cytoplasm")
            nick = (ea or eb or {}).get("nick", g)

            if ea and eb:
                sa_up = str(ea["sym"]).startswith("+")
                sb_up = str(eb["sym"]).startswith("+")
                if sa_up and sb_up:
                    cat = "shared_up"
                    shared_up.append({"gene": g, "lfc_a": va, "lfc_b": vb, "loc": loc, "nick": nick})
                elif (not sa_up) and (not sb_up):
                    cat = "shared_down"
                    shared_down.append({"gene": g, "lfc_a": va, "lfc_b": vb, "loc": loc, "nick": nick})
                else:
                    cat = "opposite"
                    opposite.append({
                        "gene": g,
                        "sym_a": ea["sym"],
                        "sym_b": eb["sym"],
                        "lfc_a": va,
                        "lfc_b": vb,
                        "loc": loc,
                        "nick": nick,
                    })
            elif ea:
                cat = "a_only"
            else:
                cat = "b_only"

            scatter.append({
                "gene": g,
                "lfc_a": round(va, 4),
                "lfc_b": round(vb, 4),
                "category": cat,
                "loc": loc,
                "nick": nick,
            })

        shared_up.sort(key=lambda x: -(x["lfc_a"] + x["lfc_b"]))
        shared_down.sort(key=lambda x: (x["lfc_a"] + x["lfc_b"]))
        opposite.sort(key=lambda x: -abs(x["lfc_a"] - x["lfc_b"]))
        scatter.sort(key=lambda x: -max(abs(x["lfc_a"]), abs(x["lfc_b"])))

        return {
            "run_a": self._summarize(run_a),
            "run_b": self._summarize(run_b),
            "union_gene_count": len(union_genes),
            "shared_gene_count": len(shared_genes),
            "pearson_r": pearson_union,
            "spearman_rho": spearman_union,
            "shared_pearson_r": pearson_shared,
            "shared_up": shared_up[:40],
            "shared_down": shared_down[:40],
            "opposite": opposite[:40],
            "scatter": scatter[:700],
        }
