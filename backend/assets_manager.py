"""Official Hugging Face asset caching, dataset registry, and gene metadata."""

from __future__ import annotations

import json
import threading
from pathlib import Path
from typing import Any, Callable

import httpx

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_CACHE_ROOT = PROJECT_ROOT / ".cache" / "cellgemma"

HF_MODEL_BASE = "https://huggingface.co/google/cellgemma-e4b/resolve/main"
HF_SPACE_BASE = "https://huggingface.co/spaces/google/cellgemma/raw/main"

KNOWN_DATASET_INFO: dict[str, dict[str, str]] = {
    "tahoe": {
        "label": "Tahoe-100M (A549 Lung Carcinoma)",
        "cell_line": "A549 Lung Carcinoma",
        "default_kind": "drug",
        "assay": "Single-cell chemical screen",
    },
    "k562": {
        "label": "Nadig/Replogle (K562 Leukemia)",
        "cell_line": "K562 Chronic Myeloid Leukemia",
        "default_kind": "crispr",
        "assay": "Single-cell CRISPRi Perturb-seq",
    },
    "sciplex": {
        "label": "SciPlex 3 (Cancer Lines)",
        "cell_line": "A549 / K562 / MCF7",
        "default_kind": "drug",
        "assay": "Single-cell chemical dose screen",
    },
    "l1000": {
        "label": "LINCS L1000",
        "cell_line": "Human Cancer Panel",
        "default_kind": "drug",
        "assay": "Bulk landmark transcriptomics",
    },
    "emeraldbay": {
        "label": "EmeraldBay",
        "cell_line": "Human Cell Screen",
        "default_kind": "drug",
        "assay": "Single-cell chemical screen",
    },
    "hepg2": {
        "label": "Nadig/Replogle (HepG2 Hepatocellular)",
        "cell_line": "HepG2 Hepatocellular Carcinoma",
        "default_kind": "crispr",
        "assay": "Single-cell CRISPRi Perturb-seq",
    },
    "jurkat": {
        "label": "Nadig/Replogle (Jurkat T-Cell)",
        "cell_line": "Jurkat T-Lymphoblast",
        "default_kind": "crispr",
        "assay": "Single-cell CRISPRi Perturb-seq",
    },
    "rpe1": {
        "label": "Nadig/Replogle (RPE1 Retinal)",
        "cell_line": "RPE1 Retinal Pigment Epithelial",
        "default_kind": "crispr",
        "assay": "Single-cell CRISPRi Perturb-seq",
    },
    "norman": {
        "label": "Norman Combinatorial CRISPRa (K562)",
        "cell_line": "K562 Chronic Myeloid Leukemia",
        "default_kind": "crispr",
        "assay": "Single-cell CRISPRa screen",
    },
    "parse": {
        "label": "Parse 10M PBMC",
        "cell_line": "Human Donor PBMC",
        "default_kind": "raw",
        "assay": "Cytokine stimulation single-cell screen",
    },
}

LOC_CODE_MAP: dict[str, str] = {
    "c": "cytoplasm",
    "n": "nucleus",
    "s": "surface",
}

GENE_ANNOTATIONS: dict[str, tuple[str, str, str]] = {
    # Surface / membrane & secreted signals
    "CALR": ("surface", "Calreticulin 'Eat-Me' Flag", "ER/surface chaperone exposed on tumor cells to signal immune clearance."),
    "GPNMB": ("surface", "GPNMB Tumor Surface Antigen", "Transmembrane glycoprotein targetable by antibody-drug conjugates and CAR-T therapy."),
    "LRP1": ("surface", "LRP1 Invasion Receptor", "Endocytic receptor supporting extracellular remodeling and cancer cell invasion."),
    "SLC7A8": ("surface", "LAT2 Amino Acid Transporter", "Membrane neutral amino-acid transporter derepressed when methylation drops."),
    "LGALS1": ("surface", "Galectin-1 Surface Lectin", "Secreted/membrane beta-galactoside lectin modulating immune and adhesion cues."),
    "MDK": ("surface", "Midkine Secreted Growth Factor", "Heparin-binding secreted factor reactivated upon epigenetic demethylation."),
    "GYPB": ("surface", "Glycophorin B Erythroid Marker", "Red-blood-cell lineage sialoglycoprotein induced as K562 cells differentiate."),
    "ICAM1": ("surface", "ICAM-1 Immune Docking Velcro", "Adhesion ligand stabilizing physical contact with immune T-cells."),
    "ANXA1": ("surface", "Annexin A1 Membrane Signal", "Phospholipid-binding surface modulator induced during differentiation."),
    "SEMA4B": ("surface", "Semaphorin-4B Surface Cue", "Transmembrane guidance receptor remodeled under kinase blockade."),
    "B2M": ("surface", "Beta-2 Microglobulin (MHC-I)", "Essential light chain presenting antigens on the cell surface."),
    "HLA-A": ("surface", "MHC Class I Antigen A", "Cell-surface immune presentation receptor."),
    "HLA-B": ("surface", "MHC Class I Antigen B", "Cell-surface immune presentation receptor."),
    "CD274": ("surface", "PD-L1 Immune Checkpoint", "Transmembrane immune checkpoint ligand."),

    # Nuclear chromatin, transcription & nucleolar ribosome assembly
    "H1-0": ("nucleus", "Linker Histone H1.0", "Terminal-differentiation histone induced when HDAC inhibitors unpack DNA."),
    "H3-3B": ("nucleus", "Active Histone H3.3B", "Replacement histone loaded into newly opened active chromatin regions."),
    "H1-2": ("nucleus", "Linker Histone H1.2", "Nuclear chromatin-compaction histone remodeled upon cell-cycle exit."),
    "H1-4": ("nucleus", "Replication Histone H1.4", "S-phase chromatin linker downregulated as rapid division slows."),
    "MDM2": ("nucleus", "p53 Suppressor Brake (MDM2)", "E3 ubiquitin ligase that degrades tumor-suppressor p53; lowering it unleashes checkpoints."),
    "TP53": ("nucleus", "p53 Master Tumor Suppressor", "Guardian transcription factor halting damaged cells or triggering apoptosis."),
    "CDKN1A": ("nucleus", "p21 Cell-Division Brake", "Cyclin-CDK inhibitor locking nuclear cell-cycle progression."),
    "GADD45A": ("nucleus", "DNA Stress Arrest Sensor", "Nuclear checkpoint protein induced when MYC proliferation stops."),
    "MYC": ("nucleus", "MYC Master Growth Switch", "Oncogenic transcription factor driving division and ribosome biogenesis."),
    "DNMT1": ("nucleus", "DNA Methylation Lock (DNMT1)", "Maintenance methyltransferase preserving silent chromatin marks."),
    "DUSP5": ("nucleus", "Nuclear ERK Phosphatase", "Direct nuclear feedback readout of active MAPK/ERK growth signaling."),
    "WDR43": ("nucleus", "Small-Subunit Processome", "Essential nucleolar ribosome-assembly factor dependent on MYC."),
    "RRP1B": ("nucleus", "Nucleolar rRNA Processor 1B", "MYC target required for 60S ribosomal subunit maturation."),
    "TSR1": ("nucleus", "40S Ribosome Maturation", "Nucleolar assembly factor suppressed when growth signaling drops."),
    "NOLC1": ("nucleus", "Nucleolar Scaffold NOLC1", "Core nucleolar organizer linking RNA Pol I transcription to ribosome assembly."),
    "MRTO4": ("nucleus", "60S Ribosome Stalk Loader", "Nuclear pre-60S ribosome assembly factor downregulated on demethylation."),
    "NPM1": ("nucleus", "Nucleophosmin Growth Hub", "Central nucleolar chaperone shuttling ribosomal subunits."),
    "NCL": ("nucleus", "Nucleolin Ribosome Hub", "Major nucleolar protein driving rRNA synthesis."),
    "MALAT1": ("nucleus", "MALAT1 Nuclear lncRNA", "Abundant nuclear speckle long non-coding RNA."),

    # Cytoplasmic cytoskeleton, stress response, metabolism & erythroid maturation
    "VIM": ("cytoplasm", "Vimentin Intermediate Filament", "Structural cytoskeletal filament shifted during kinase inhibition."),
    "PLOD2": ("cytoplasm", "Collagen Crosslink Enzyme", "Lysyl hydroxylase remodeling extracellular/ER matrix processing."),
    "TXNRD1": ("cytoplasm", "Thioredoxin Reductase 1", "NRF2 antioxidant enzyme upregulated under MAPK/stress perturbation."),
    "ARHGAP26": ("cytoplasm", "Rho GTPase Brake (GRAF1)", "Actin-remodeling GAP downregulated when MEK/ERK signaling drops."),
    "C1QBP": ("cytoplasm", "Mitochondrial p32 / C1QBP", "MYC-driven mitochondrial and ribosome biogenesis cofactor."),
    "SRM": ("cytoplasm", "Spermidine Synthase", "Polyamine synthesis enzyme supporting rapid MYC-driven proliferation."),
    "HBZ": ("cytoplasm", "Embryonic Zeta-Globin", "Oxygen-carrying globin gene activated during K562 erythroid differentiation."),
    "ALAS2": ("cytoplasm", "Erythroid Heme Synthase", "Rate-limiting heme biosynthesis enzyme induced during red-cell maturation."),
    "HBG2": ("cytoplasm", "Fetal Gamma-Globin 2", "Hemoglobin subunit activated during erythroid lineage differentiation."),
    "HSP90B1": ("cytoplasm", "GRP94 ER Chaperone", "Endoplasmic reticulum folding chaperone induced by proteotoxic or chromatin stress."),
    "HSPA5": ("cytoplasm", "BiP / GRP78 ER Chaperone", "Master unfolded-protein-response sensor in the ER."),
    "HSP90AA1": ("cytoplasm", "HSP90-Alpha Folding Hub", "Major cytosolic chaperone stabilizing signaling kinases and transcription factors."),
    "HSPA8": ("cytoplasm", "HSC70 Folding Chaperone", "Constitutive cytosolic protein-folding chaperone."),
    "ACTB": ("cytoplasm", "Beta-Actin Cytoskeleton", "Core structural microfilament protein."),
    "RPL5": ("cytoplasm", "60S Ribosomal Protein L5", "Core ribosomal subunit and p53/MDM2 nucleolar checkpoint sensor."),
}


class AssetsManager:
    """Downloads, caches, and serves CellGemma datasets, decoders, and gene metadata."""

    def __init__(self, cache_root: Path | None = None) -> None:
        self.cache_root = Path(cache_root) if cache_root else DEFAULT_CACHE_ROOT
        self.cache_root.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._download_thread: threading.Thread | None = None

        self.controls_all: dict[str, Any] = {}
        self.kg_sentences: dict[str, str] = {}
        self.gene_catalog: dict[str, list[str]] = {}
        self.genes_by_ds: dict[str, list[str]] = {}
        self.gene_to_idx_by_ds: dict[str, dict[str, int]] = {}
        self.mean_deltas_by_ds: dict[str, dict[str, float]] = {}
        self._search_index: list[tuple[str, str, str, str, str]] = []

        self.download_state: dict[str, Any] = {
            "status": "idle",
            "current_file": "",
            "bytes_done": 0,
            "bytes_total": 0,
            "files_done": 0,
            "files_total": 0,
            "ready": False,
            "error": "",
        }
        self._try_load_cached_on_boot()

    def _file_path(self, rel_path: str) -> Path:
        return self.cache_root / rel_path

    def core_files_present(self) -> bool:
        required = [
            "controls_sample.json",
            "kg_sentences.json",
            "gene_catalog.json",
            "decoders/tahoe/config.json",
            "decoders/tahoe/mean_delta_global.json",
            "decoders/tahoe/model.safetensors",
            "decoders/k562/config.json",
            "decoders/k562/mean_delta_global.json",
            "decoders/k562/model.safetensors",
        ]
        return all((self._file_path(r).exists() and self._file_path(r).stat().st_size > 0) for r in required)

    def _try_load_cached_on_boot(self) -> None:
        if self.core_files_present():
            try:
                self._load_in_memory()
                self.download_state.update({
                    "status": "ready",
                    "ready": True,
                    "error": "",
                })
            except Exception as exc:
                self.download_state.update({
                    "status": "error",
                    "ready": False,
                    "error": str(exc),
                })

    def _load_in_memory(self) -> None:
        with self._lock:
            controls_path = self._file_path("controls_sample.json")
            kg_path = self._file_path("kg_sentences.json")
            cat_path = self._file_path("gene_catalog.json")

            with controls_path.open("r", encoding="utf-8") as f:
                self.controls_all = json.load(f)
            with kg_path.open("r", encoding="utf-8") as f:
                raw_kg = json.load(f)
                self.kg_sentences = {str(k).upper(): str(v) for k, v in raw_kg.items()}
            with cat_path.open("r", encoding="utf-8") as f:
                raw_cat = json.load(f)
                self.gene_catalog = {str(k).upper(): v for k, v in raw_cat.items()}

            self.genes_by_ds.clear()
            self.gene_to_idx_by_ds.clear()
            self.mean_deltas_by_ds.clear()

            for ds, ds_payload in self.controls_all.items():
                genes = [str(g).upper() for g in ds_payload.get("genes", [])]
                self.genes_by_ds[ds] = genes
                self.gene_to_idx_by_ds[ds] = {g: i for i, g in enumerate(genes)}
                mean_path = self._file_path(f"decoders/{ds}/mean_delta_global.json")
                if mean_path.exists():
                    with mean_path.open("r", encoding="utf-8") as f:
                        raw_deltas = json.load(f)
                    self.mean_deltas_by_ds[ds] = {str(k).upper(): float(v) for k, v in raw_deltas.items()}

            # Build pre-sorted search index (symbol + annotation/nickname) once on load
            universe = sorted(set(self.kg_sentences.keys()) | set(self.gene_catalog.keys()))
            self._search_index = []
            for g in universe:
                loc, nick, _ = self.get_gene_annotation(g)
                has_kg = "true" if g in self.kg_sentences else "false"
                self._search_index.append((g, nick.upper(), loc, nick, has_kg))

    def _download_one(self, url: str, rel_path: str) -> Path:
        dest = self._file_path(rel_path)
        if dest.exists() and dest.stat().st_size > 0:
            return dest
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_suffix(dest.suffix + ".tmp")

        self.download_state["current_file"] = rel_path
        self.download_state["bytes_done"] = 0
        self.download_state["bytes_total"] = 0

        with httpx.Client(follow_redirects=True, timeout=120.0) as client:
            with client.stream("GET", url, headers={"User-Agent": "CellGemmaStudioLocal/0.1"}) as resp:
                resp.raise_for_status()
                total = int(resp.headers.get("content-length") or 0)
                self.download_state["bytes_total"] = total
                done = 0
                with tmp.open("wb") as f:
                    for chunk in resp.iter_bytes(chunk_size=65536):
                        f.write(chunk)
                        done += len(chunk)
                        self.download_state["bytes_done"] = done
        tmp.replace(dest)
        return dest

    def ensure_core_assets(self, force: bool = False) -> dict[str, Any]:
        """Synchronously ensures core HF datasets & default decoders are cached and loaded."""
        if force:
            self.mean_deltas_by_ds.clear()
            for rel in (
                "controls_sample.json",
                "kg_sentences.json",
                "gene_catalog.json",
            ):
                p = self._file_path(rel)
                if p.exists():
                    p.unlink()
            decoders_dir = self._file_path("decoders")
            if decoders_dir.exists():
                for dec_file in decoders_dir.rglob("*"):
                    if dec_file.is_file():
                        dec_file.unlink()

        files_to_fetch: list[tuple[str, str]] = [
            (f"{HF_SPACE_BASE}/gene_catalog.json", "gene_catalog.json"),
            (f"{HF_MODEL_BASE}/kg_sentences.json", "kg_sentences.json"),
            (f"{HF_MODEL_BASE}/controls_sample.json", "controls_sample.json"),
            (f"{HF_MODEL_BASE}/decoders/tahoe/config.json", "decoders/tahoe/config.json"),
            (f"{HF_MODEL_BASE}/decoders/tahoe/mean_delta_global.json", "decoders/tahoe/mean_delta_global.json"),
            (f"{HF_MODEL_BASE}/decoders/tahoe/model.safetensors", "decoders/tahoe/model.safetensors"),
            (f"{HF_MODEL_BASE}/decoders/k562/config.json", "decoders/k562/config.json"),
            (f"{HF_MODEL_BASE}/decoders/k562/mean_delta_global.json", "decoders/k562/mean_delta_global.json"),
            (f"{HF_MODEL_BASE}/decoders/k562/model.safetensors", "decoders/k562/model.safetensors"),
        ]

        self.download_state.update({
            "status": "downloading",
            "files_done": 0,
            "files_total": len(files_to_fetch),
            "ready": False,
            "error": "",
        })

        try:
            for idx, (url, rel) in enumerate(files_to_fetch):
                self._download_one(url, rel)
                self.download_state["files_done"] = idx + 1

            # Inspect controls_sample.json for any additional dataset decoders not yet fetched
            with self._file_path("controls_sample.json").open("r", encoding="utf-8") as f:
                ctrl_preview = json.load(f)
            extra_ds = [ds for ds in ctrl_preview.keys() if ds not in ("tahoe", "k562")]
            for ds in extra_ds:
                for fname in ("config.json", "mean_delta_global.json", "model.safetensors"):
                    rel = f"decoders/{ds}/{fname}"
                    try:
                        self._download_one(f"{HF_MODEL_BASE}/{rel}", rel)
                    except Exception:
                        pass

            self._load_in_memory()
            self.download_state.update({
                "status": "ready",
                "current_file": "",
                "ready": True,
                "error": "",
            })
        except Exception as exc:
            self.download_state.update({
                "status": "error",
                "ready": False,
                "error": str(exc),
            })
            raise
        return dict(self.download_state)

    def start_background_download(
        self,
        force: bool = False,
        on_complete: Callable[[], None] | None = None,
    ) -> dict[str, Any]:
        if self.download_state["status"] == "downloading":
            return dict(self.download_state)
        if not force and self.core_files_present() and self.download_state["ready"]:
            return dict(self.download_state)

        def _worker() -> None:
            try:
                self.ensure_core_assets(force=force)
                if on_complete is not None:
                    on_complete()
            except Exception:
                pass

        self.download_state["status"] = "downloading"
        self.download_state["error"] = ""
        self._download_thread = threading.Thread(target=_worker, daemon=True)
        self._download_thread.start()
        return dict(self.download_state)

    def ensure_decoder_files(self, dataset: str) -> tuple[Path, Path, dict[str, float]]:
        """Lazily ensures a dataset's Stage 2 decoder files exist locally."""
        ds = dataset.strip().lower()
        cfg_rel = f"decoders/{ds}/config.json"
        w_rel = f"decoders/{ds}/model.safetensors"
        m_rel = f"decoders/{ds}/mean_delta_global.json"
        for rel in (cfg_rel, w_rel, m_rel):
            if not self._file_path(rel).exists():
                self._download_one(f"{HF_MODEL_BASE}/{rel}", rel)
        if ds not in self.mean_deltas_by_ds:
            with self._file_path(m_rel).open("r", encoding="utf-8") as f:
                raw_deltas = json.load(f)
            self.mean_deltas_by_ds[ds] = {str(k).upper(): float(v) for k, v in raw_deltas.items()}
        return self._file_path(cfg_rel), self._file_path(w_rel), self.mean_deltas_by_ds[ds]

    def list_datasets(self) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for ds, payload in self.controls_all.items():
            meta = KNOWN_DATASET_INFO.get(ds, {})
            cells = payload.get("cells", [])
            genes = payload.get("genes", [])
            out.append({
                "id": ds,
                "label": meta.get("label", ds.upper()),
                "cell_line": meta.get("cell_line", ds.upper()),
                "default_kind": meta.get("default_kind", "drug"),
                "assay": meta.get("assay", "Perturbation screen"),
                "cell_count": len(cells),
                "gene_count": len(genes),
            })
        return out

    def get_gene_annotation(self, gene: str, partners: list[str] | None = None) -> tuple[str, str, str]:
        sym = gene.strip().upper()
        partner_list = partners or []
        if sym in GENE_ANNOTATIONS:
            return GENE_ANNOTATIONS[sym]
        partner_str = f" Interacts with {', '.join(partner_list[:4])}." if partner_list else ""
        cat = self.gene_catalog.get(sym)
        if isinstance(cat, list) and len(cat) >= 2:
            loc = LOC_CODE_MAP.get(str(cat[0]), "cytoplasm")
            short_name = str(cat[1])
            return (loc, short_name, f"{short_name} ({sym}).{partner_str}")
        if sym.startswith(("RPL", "RPS")):
            return ("cytoplasm", f"Ribosomal Subunit ({sym})", f"Cytoplasmic ribosome protein synthesis subunit.{partner_str}")
        if sym.startswith(("MRPL", "MRPS", "MT-")):
            return ("cytoplasm", f"Mitochondrial Subunit ({sym})", f"Mitochondrial respiratory or translation subunit.{partner_str}")
        if sym.startswith(("H1-", "H2A", "H2B", "H3-", "H4", "HIST", "ZNF", "POLR", "SNRP", "SF3", "SRSF", "HNRNP")):
            return ("nucleus", f"Nuclear Factor ({sym})", f"Nuclear RNA processing or chromatin regulator.{partner_str}")
        if sym.startswith(("SLC", "CD", "HLA-", "ITG", "EPH", "FZD", "GPR", "TMEM", "ATP1", "AQP")):
            return ("surface", f"Membrane Receptor/Channel ({sym})", f"Cell-surface transmembrane transport or signaling protein.{partner_str}")
        if sym.startswith(("HSP", "DNAJ", "BAG")):
            return ("cytoplasm", f"Chaperone ({sym})", f"Cellular protein-folding stress chaperone.{partner_str}")
        return ("cytoplasm", f"{sym} Cellular Factor", f"Differentially expressed protein-coding gene ({sym}).{partner_str}")

    def search_genes(self, query: str, limit: int = 20) -> list[dict[str, str]]:
        q = query.strip().upper()
        if not q:
            return []
        index = self._search_index
        if not index and (self.kg_sentences or self.gene_catalog):
            universe = sorted(set(self.kg_sentences.keys()) | set(self.gene_catalog.keys()))
            index = []
            for g in universe:
                loc, nick, _ = self.get_gene_annotation(g)
                index.append((g, nick.upper(), loc, nick, "true" if g in self.kg_sentences else "false"))
            self._search_index = index

        exact: list[tuple[str, str, str, str, str]] = []
        prefix: list[tuple[str, str, str, str, str]] = []
        contains: list[tuple[str, str, str, str, str]] = []
        annot: list[tuple[str, str, str, str, str]] = []
        search_annot = len(q) >= 3

        for item in index:
            g, nick_up = item[0], item[1]
            if g == q:
                exact.append(item)
            elif g.startswith(q):
                prefix.append(item)
            elif q in g:
                contains.append(item)
            elif search_annot and q in nick_up:
                annot.append(item)

        ranked = (exact + prefix + contains + annot)[:limit]
        return [
            {"gene": g, "loc": loc, "nick": nick, "has_kg": has_kg}
            for g, _, loc, nick, has_kg in ranked
        ]
