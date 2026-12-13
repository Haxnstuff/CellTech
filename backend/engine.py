"""Core CellGemma local orchestration engine: prompts, custom cells, streaming & batch."""

from __future__ import annotations

import asyncio
import math
import re
import time
from typing import Any, AsyncIterator

import numpy as np

from backend import llm_client
from backend.assets_manager import AssetsManager, KNOWN_DATASET_INFO
from backend.chem import build_gene_graph_viz, parse_smiles_viz
from backend.decoder import NumpyExpressionDecoder, reconstruct_expression
from backend.storage import RunStorage

PREAMBLE = (
    "Examine how the single-cell sample, captured in 'Source:', responds "
    "transcriptionally to the perturbation under the stated experimental "
    "conditions. You are given the dataset-wide average prediction in 'Mean "
    "Global prediction:' and you need to predict the residual from that mean "
    "to the true final expression."
)

CURATED_PRESETS: list[dict[str, Any]] = [
    {
        "id": "panobinostat",
        "dataset": "tahoe",
        "kind": "drug",
        "featured": True,
        "category": "Epigenetic",
        "name": "Panobinostat",
        "role": "HDAC Inhibitor · Unpacks DNA & Raises Surface Flags",
        "smiles": "Cc1[nH]c2ccccc2c1CCNCc1ccc(/C=C/C(=O)NO)cc1",
        "concentration_um": 0.5,
        "cell_idx": 0,
        "summary": "Relaxes tightly packed chromatin in A549 cells, boosting histones (+H1-0, +H3-3B) and 'eat-me' chaperone +CALR while lowering -MDM2.",
    },
    {
        "id": "dasatinib",
        "dataset": "tahoe",
        "kind": "drug",
        "featured": True,
        "category": "Kinase",
        "name": "Dasatinib",
        "role": "Kinase Inhibitor · Blocks Invasion Receptors",
        "smiles": "Cc1nc(Nc2ncc(C(=O)Nc3c(C)cccc3Cl)s2)cc(N2CCN(CCO)CC2)n1",
        "concentration_um": 0.5,
        "cell_idx": 0,
        "summary": "Inhibits SRC/ABL/EPHA2 kinases in A549 cells, lowering invasion receptors (-LRP1) while remodeling cytoskeletal filaments (+VIM) and collagen-matrix enzymes (+PLOD2).",
    },
    {
        "id": "trametinib",
        "dataset": "tahoe",
        "kind": "drug",
        "featured": True,
        "category": "Kinase",
        "name": "Trametinib",
        "role": "MEK1/2 Inhibitor · Cuts MAPK Growth Relay",
        "smiles": "CC(=O)Nc1cccc(-n2c(=O)n(C3CC3)c(=O)c3c(Nc4ccc(I)cc4F)n(C)c(=O)c(C)c32)c1",
        "concentration_um": 0.5,
        "cell_idx": 0,
        "summary": "Blocks MEK1/2 downstream of KRAS in A549 cells, suppressing motility/MAPK feedback genes (-ARHGAP26, -DUSP5) and raising +TXNRD1.",
    },
    {
        "id": "bortezomib",
        "dataset": "tahoe",
        "kind": "drug",
        "featured": True,
        "category": "Proteostasis & Apoptosis",
        "name": "Bortezomib",
        "role": "Proteasome Inhibitor · Triggers ER Unfolded Protein Stress",
        "smiles": "CC(C)C[C@H](NC(=O)[C@H](Cc1ccccc1)NC(=O)c1cnccn1)B(O)O",
        "concentration_um": 0.5,
        "cell_idx": 0,
        "summary": "Blocks 26S proteasome degradation in A549 cells, inducing ER heat-shock chaperones (+HSPA5, +HSP90B1) and proteotoxic stress responses.",
    },
    {
        "id": "bpap",
        "dataset": "tahoe",
        "kind": "drug",
        "featured": True,
        "category": "Neuromodulator",
        "name": "BPAP",
        "drugName": "Benzofuranylpropylaminopentane",
        "role": "(-)-BPAP · Monoaminergic Activity Enhancer (CAE / TAAR1-Linked)",
        "smiles": "CCCN[C@H](CCC)Cc1cc2ccccc2o1",
        "concentration_um": 0.5,
        "cell_idx": 0,
        "summary": "(2R)-1-(1-benzofuran-2-yl)-N-propylpentan-2-amine — potent catecholaminergic/serotonergic activity enhancer (CAE) research compound.",
    },
    {
        "id": "vorinostat",
        "dataset": "tahoe",
        "kind": "drug",
        "featured": False,
        "category": "Epigenetic",
        "name": "Vorinostat",
        "role": "SAHA Class I/II HDAC Inhibitor · Acetylation Remodeler",
        "smiles": "O=C(CCCCCCC(=O)Nc1ccccc1)NO",
        "concentration_um": 1.0,
        "cell_idx": 0,
        "summary": "Promotes histone hyperacetylation and CDKN1A/p21 cell-cycle arrest.",
    },
    {
        "id": "decitabine",
        "dataset": "tahoe",
        "kind": "drug",
        "featured": False,
        "category": "Epigenetic",
        "name": "Decitabine",
        "role": "DNMT Hypomethylating Nucleoside · Reactivates Silenced Loci",
        "smiles": "Nc1ncn([C@H]2C[C@H](O)[C@@H](CO)O2)c(=O)n1",
        "concentration_um": 0.5,
        "cell_idx": 0,
        "summary": "Incorporates into DNA and traps DNMT1, derepressing methylated loci and endogenous stress pathways.",
    },
    {
        "id": "jq1",
        "dataset": "tahoe",
        "kind": "drug",
        "featured": False,
        "category": "Epigenetic",
        "name": "(+)-JQ1",
        "role": "BET Bromodomain BRD4 Inhibitor · Attenuates MYC Super-Enhancers",
        "smiles": "Cc1sc2c(c1C)C(c1ccc(Cl)cc1)=N[C@@H](CC(=O)OC(C)(C)C)c1nnc(C)n1-2",
        "concentration_um": 0.5,
        "cell_idx": 0,
        "summary": "Displaces BRD4 from oncogenic super-enhancers, repressing MYC transcriptional programs.",
    },
    {
        "id": "imatinib",
        "dataset": "tahoe",
        "kind": "drug",
        "featured": False,
        "category": "Kinase",
        "name": "Imatinib",
        "role": "BCR-ABL / KIT / PDGFR Tyrosine Kinase Inhibitor",
        "smiles": "Cc1ccc(NC(=O)c2ccc(CN3CCN(C)CC3)cc2)cc1Nc1nccc(-c2cccnc2)n1",
        "concentration_um": 1.0,
        "cell_idx": 0,
        "summary": "Selective ATP-competitive inhibitor silencing ABL, c-KIT, and PDGFR survival signaling.",
    },
    {
        "id": "erlotinib",
        "dataset": "tahoe",
        "kind": "drug",
        "featured": False,
        "category": "Kinase",
        "name": "Erlotinib",
        "role": "EGFR Tyrosine Kinase Inhibitor · Blocks ErbB1 Mitogenic Axis",
        "smiles": "COCCOc1cc2ncnc(Nc3cccc(C#C)c3)c2cc1OCCOC",
        "concentration_um": 1.0,
        "cell_idx": 0,
        "summary": "Reversible EGFR ATP-pocket inhibitor suppressing RAS/RAF/ERK and PI3K proliferation outputs.",
    },
    {
        "id": "sorafenib",
        "dataset": "tahoe",
        "kind": "drug",
        "featured": False,
        "category": "Kinase",
        "name": "Sorafenib",
        "role": "RAF / VEGFR / PDGFR Multi-Kinase Inhibitor",
        "smiles": "CNC(=O)c1cc(Oc2ccc(NC(=O)Nc3ccc(Cl)c(C(F)(F)F)c3)cc2)ccn1",
        "concentration_um": 1.0,
        "cell_idx": 0,
        "summary": "Dual CRAF/BRAF and angiogenic receptor kinase blocker altering MAPK and ER stress genes.",
    },
    {
        "id": "palbociclib",
        "dataset": "tahoe",
        "kind": "drug",
        "featured": False,
        "category": "Kinase",
        "name": "Palbociclib",
        "role": "CDK4/6 Inhibitor · Enforces G1 Rb-E2F Cell-Cycle Arrest",
        "smiles": "CC(=O)c1c(C)c2cnc(Nc3ccc(N4CCNCC4)cn3)nc2n(C2CCCC2)c1=O",
        "concentration_um": 0.5,
        "cell_idx": 0,
        "summary": "Prevents Rb phosphorylation and shuts down S-phase E2F replication targets (PCNA, MCM, TOP2A).",
    },
    {
        "id": "alpelisib",
        "dataset": "tahoe",
        "kind": "drug",
        "featured": False,
        "category": "Kinase",
        "name": "Alpelisib",
        "role": "PI3K-alpha Selective Inhibitor · Cuts AKT/mTOR Growth Signal",
        "smiles": "Cc1nc(NC(=O)N2CCC[C@H]2C(N)=O)sc1-c1ccnc(C(C)(C)C(F)(F)F)c1",
        "concentration_um": 1.0,
        "cell_idx": 0,
        "summary": "Targets PIK3CA catalytic activity, downregulating anabolic translation and AKT survival genes.",
    },
    {
        "id": "sunitinib",
        "dataset": "tahoe",
        "kind": "drug",
        "featured": False,
        "category": "Kinase",
        "name": "Sunitinib",
        "role": "Broad RTK Inhibitor (VEGFR2 / PDGFR / KIT / FLT3)",
        "smiles": "CCN(CC)CCNC(=O)c1c(C)[nH]c(/C=C2\\C(=O)Nc3ccc(F)cc32)c1C",
        "concentration_um": 1.0,
        "cell_idx": 0,
        "summary": "Multi-targeted receptor tyrosine kinase inhibitor modulating metabolic and stress signatures.",
    },
    {
        "id": "staurosporine",
        "dataset": "tahoe",
        "kind": "drug",
        "featured": False,
        "category": "Kinase",
        "name": "Staurosporine",
        "role": "Pan-Kinase Benchmark Inhibitor · Broad Apoptosis Trigger",
        "smiles": "CN[C@@H]1C[C@H]2O[C@@](C)([C@@H]1OC)n1c3ccccc3c3c4c(c5c6ccccc6n2c5c31)C(=O)NC4",
        "concentration_um": 0.1,
        "cell_idx": 0,
        "summary": "Potent ATP-competitive pan-kinase alkaloid inducing rapid checkpoint and caspase responses.",
    },
    {
        "id": "geldanamycin",
        "dataset": "tahoe",
        "kind": "drug",
        "featured": False,
        "category": "Proteostasis & Apoptosis",
        "name": "Geldanamycin",
        "role": "HSP90 Chaperone Inhibitor · Induces Heat-Shock Response",
        "smiles": "COC1=C2C[C@@H](C)C[C@H](OC)[C@H](O)[C@@H](C)/C=C(\\C)[C@H](OC(N)=O)[C@@H](OC)/C=C\\C=C(/C)C(=O)NC(=CC1=O)C2=O",
        "concentration_um": 0.25,
        "cell_idx": 0,
        "summary": "Inhibits HSP90 ATPase folding cycle, destabilizing client kinases while sharply boosting HSPA1A/DNAJB1.",
    },
    {
        "id": "venetoclax",
        "dataset": "tahoe",
        "kind": "drug",
        "featured": False,
        "category": "Proteostasis & Apoptosis",
        "name": "Venetoclax",
        "role": "BCL-2 BH3 Mimetic · Primes Mitochondrial Apoptosis",
        "smiles": "CC1(C)CCC(c2ccc(Cl)cc2)=C(CN2CCN(c3ccc(C(=O)NS(=O)(=O)c4ccc(NCC5CCOCC5)c([N+](=O)[O-])c4)c(Oc4cnc5[nH]ccc5c4)c3)CC2)C1",
        "concentration_um": 0.5,
        "cell_idx": 0,
        "summary": "Selectively antagonizes anti-apoptotic BCL-2 protein to sensitize mitochondrial priming.",
    },
    {
        "id": "doxorubicin",
        "dataset": "tahoe",
        "kind": "drug",
        "featured": False,
        "category": "DNA Damage & Signaling",
        "name": "Doxorubicin",
        "role": "Topoisomerase II Poison · Triggers TP53 DNA Damage Response",
        "smiles": "COc1cccc2c1C(=O)c1c(O)c3c(c(O)c1C2=O)C[C@@](O)(C(=O)CO)C[C@@H]3O[C@H]1C[C@H](N)[C@H](O)[C@H](C)O1",
        "concentration_um": 0.5,
        "cell_idx": 0,
        "summary": "Generates double-strand DNA breaks, activating TP53 targets (+CDKN1A, +MDM2, +BAX).",
    },
    {
        "id": "olaparib",
        "dataset": "tahoe",
        "kind": "drug",
        "featured": False,
        "category": "DNA Damage & Signaling",
        "name": "Olaparib",
        "role": "PARP1/2 Inhibitor · Synthetic Lethality in DNA Repair",
        "smiles": "O=C(c1cc(Cc2n[nH]c(=O)c3ccccc23)ccc1F)N1CCN(C(=O)C2CC2)CC1",
        "concentration_um": 1.0,
        "cell_idx": 0,
        "summary": "Traps PARP1/2 at single-strand lesions, activating homologous-recombination and checkpoint signals.",
    },
    {
        "id": "sirolimus",
        "dataset": "tahoe",
        "kind": "drug",
        "featured": False,
        "category": "DNA Damage & Signaling",
        "name": "Sirolimus (Rapamycin)",
        "role": "mTORC1 Allosteric Inhibitor · Halts Cap Translation",
        "smiles": "CO[C@@H]1C[C@H](C[C@@H](C)[C@@H]2CC(=O)[C@H](C)/C=C(\\C)[C@@H](O)[C@@H](OC)C(=O)[C@H](C)C[C@H](C)/C=C/C=C/C=C(\\C)[C@H](C[C@@H]3CC[C@@H](C)[C@@](O)(O3)C(=O)C(=O)N3CCCC[C@H]3C(=O)O2)OC)CC[C@H]1O",
        "concentration_um": 0.1,
        "cell_idx": 0,
        "summary": "Forms FKBP12-mTORC1 complex, suppressing ribosomal biogenesis and activating autophagy genes.",
    },
    {
        "id": "dexamethasone",
        "dataset": "tahoe",
        "kind": "drug",
        "featured": False,
        "category": "DNA Damage & Signaling",
        "name": "Dexamethasone",
        "role": "Glucocorticoid Receptor Agonist · Anti-Inflammatory Switch",
        "smiles": "C[C@@H]1C[C@H]2[C@@H]3CCC4=CC(=O)C=C[C@]4(C)[C@@]3(F)[C@@H](O)C[C@]2(C)[C@@]1(O)C(=O)CO",
        "concentration_um": 1.0,
        "cell_idx": 0,
        "summary": "Activates nuclear NR3C1 transcription (+TSC22D3, +FKBP5) while repressing NF-kB/AP-1 cytokines.",
    },
    {
        "id": "myc_kd",
        "dataset": "k562",
        "kind": "crispr",
        "featured": True,
        "category": "CRISPRi",
        "name": "Mute MYC",
        "role": "Master Growth Oncogene · Collapses Ribosome Factories",
        "gene": "MYC",
        "concentration_um": 1.0,
        "cell_idx": 0,
        "summary": "CRISPRi knockdown of MYC in K562 leukemia cells shuts down ribosome & polyamine factories (-C1QBP, -SRM, -WDR43, -RRP1B) and switches on globins (+GYPB, +HBZ).",
    },
    {
        "id": "dnmt1_kd",
        "dataset": "k562",
        "kind": "crispr",
        "featured": True,
        "category": "CRISPRi",
        "name": "Mute DNMT1",
        "role": "Epigenetic Methylation Lock · Unmasks Surface Proteins",
        "gene": "DNMT1",
        "concentration_um": 1.0,
        "cell_idx": 0,
        "summary": "CRISPRi knockdown of DNMT1 lifts repressive DNA methylation, turning up surface transporters (+SLC7A8, +LGALS1) while slowing nucleolar assembly (-NOLC1, -MRTO4).",
    },
    {
        "id": "tp53_kd",
        "dataset": "k562",
        "kind": "crispr",
        "featured": True,
        "category": "CRISPRi",
        "name": "Mute TP53",
        "role": "TP53-Null K562 Control · Low-Effect Specificity Baseline",
        "gene": "TP53",
        "concentration_um": 1.0,
        "cell_idx": 0,
        "summary": "K562 is TP53-null/frameshift-deficient (trace transcript in only 16/100 baseline cells), making TP53 CRISPRi a low-effect specificity baseline control rather than releasing active p53 arrest.",
    },
    {
        "id": "rpl5_kd",
        "dataset": "k562",
        "kind": "crispr",
        "featured": True,
        "category": "CRISPRi",
        "name": "Mute RPL5",
        "role": "60S Ribosomal Subunit · Nucleolar Stress Sensor",
        "gene": "RPL5",
        "concentration_um": 1.0,
        "cell_idx": 0,
        "summary": "Disrupts 60S ribosomal biogenesis and alters nucleolar translation-checkpoint signaling.",
    },
    {
        "id": "kras_kd",
        "dataset": "k562",
        "kind": "crispr",
        "featured": False,
        "category": "CRISPRi",
        "name": "Mute KRAS",
        "role": "RAS GTPase Switch · Silences Mitogenic MAPK Drive",
        "gene": "KRAS",
        "concentration_um": 1.0,
        "cell_idx": 0,
        "summary": "Attenuates RAS-RAF-MEK-ERK signaling and metabolic effectors in human single cells.",
    },
    {
        "id": "ezh2_kd",
        "dataset": "k562",
        "kind": "crispr",
        "featured": False,
        "category": "CRISPRi",
        "name": "Mute EZH2",
        "role": "PRC2 H3K27me3 Writer · Derepresses Developmental Loci",
        "gene": "EZH2",
        "concentration_um": 1.0,
        "cell_idx": 0,
        "summary": "Depletes Polycomb Repressive Complex 2 methyltransferase activity to reactivate differentiation programs.",
    },
]

FEATURED_CRISPR_GENES = [
    "MYC", "DNMT1", "TP53", "RPL5", "GATA1", "RPS19",
    "BCR", "NPM1", "EZH2", "CDK4", "KRAS", "MYB",
    "BCL2", "MTOR", "BRCA1", "STAT3", "HDAC1", "HSP90AA1",
]

RAW_PERTURBATION_TEMPLATES: list[dict[str, str]] = [
    {
        "id": "ifng",
        "label": "IFN-gamma 10 ng/mL",
        "dataset": "tahoe",
        "text": "Cytokine: Interferon-gamma\nConcentration: 10 ng/mL\nDuration: 24 h",
    },
    {
        "id": "tnfa",
        "label": "TNF-alpha + NF-kB",
        "dataset": "tahoe",
        "text": "Cytokine: Tumor necrosis factor alpha (TNF-alpha)\nConcentration: 20 ng/mL\nDuration: 6 h",
    },
    {
        "id": "tgfb1",
        "label": "TGF-beta1 EMT",
        "dataset": "tahoe",
        "text": "Cytokine: Transforming growth factor beta-1 (TGF-beta1)\nConcentration: 5 ng/mL\nContext: Epithelial-to-mesenchymal transition induction",
    },
    {
        "id": "heatshock",
        "label": "Heat Shock 42 C",
        "dataset": "tahoe",
        "text": "Environmental stress: Thermal heat shock at 42 C\nDuration: 1 h followed by 2 h recovery",
    },
    {
        "id": "hypoxia",
        "label": "Hypoxia 1% O2",
        "dataset": "tahoe",
        "text": "Environmental stress: Hypoxia (1% O2, HIF1A stabilization)\nDuration: 24 h",
    },
    {
        "id": "combo_hdac_myc",
        "label": "Combo Panobinostat + MYC KD",
        "dataset": "k562",
        "text": "Combination perturbation: Panobinostat 0.25 uM + CRISPRi knockdown of MYC\nEndpoint: Chromatin relaxation and ribosome biogenesis repression",
    },
]


class CellGemmaStudioEngine:
    """Coordinates assets, Stage 1 local LLM streaming, Stage 2 NumPy decoding, and batch screens."""

    def __init__(self, assets: AssetsManager | None = None, storage: RunStorage | None = None) -> None:
        self.assets = assets or AssetsManager()
        self.storage = storage or RunStorage()
        self._decoders_cache: dict[str, NumpyExpressionDecoder] = {}
        self._mean_vec_cache: dict[str, np.ndarray] = {}

    def clear_caches(self) -> None:
        """Clears cached Stage 2 decoders and per-dataset mean delta vectors."""
        self._decoders_cache.clear()
        self._mean_vec_cache.clear()

    def _get_mean_vec(self, ds: str, genes: list[str], mean_deltas: dict[str, float]) -> np.ndarray:
        mean_vec = self._mean_vec_cache.get(ds)
        if mean_vec is None or len(mean_vec) != len(genes):
            mean_vec = np.array([mean_deltas.get(g, 0.0) for g in genes], dtype=np.float32)
            self._mean_vec_cache[ds] = mean_vec
        return mean_vec

    def get_decoder(self, dataset: str) -> tuple[NumpyExpressionDecoder, dict[str, float]]:
        ds = dataset.strip().lower()
        cfg_path, w_path, mean_deltas = self.assets.ensure_decoder_files(ds)
        if ds not in self._decoders_cache:
            self._decoders_cache[ds] = NumpyExpressionDecoder(cfg_path, w_path)
        return self._decoders_cache[ds], mean_deltas

    def get_cell_baseline_summary(self, dataset: str, cell_idx: int = 0) -> dict[str, Any]:
        ds = dataset.strip().lower()
        if ds not in self.assets.controls_all:
            raise ValueError(f"Unknown dataset '{ds}'. Ensure official assets are downloaded.")
        cells = self.assets.controls_all[ds]["cells"]
        idx = max(0, min(len(cells) - 1, int(cell_idx)))
        vec = np.array(cells[idx]["expression"], dtype=np.float32)
        genes = self.assets.genes_by_ds[ds]
        nz_count = int(np.sum(vec > 0))
        top_order = np.argsort(-vec)[:10]
        top_list = [
            {"gene": genes[int(i)], "expr": round(float(vec[int(i)]), 2)}
            for i in top_order
            if vec[int(i)] > 0
        ]
        meta = KNOWN_DATASET_INFO.get(ds, {})
        return {
            "dataset": ds,
            "cell_idx": idx,
            "cell_id": cells[idx]["cell_id"],
            "cell_line": meta.get("cell_line", ds.upper()),
            "total_genes": len(genes),
            "expressed_genes": nz_count,
            "top_baseline_genes": top_list,
        }

    def parse_custom_cell_text(self, raw_text: str, dataset: str) -> dict[str, Any]:
        """Parses either two-column gene,expression CSV/TSV or a ranked space/newline gene list."""
        ds = dataset.strip().lower()
        if ds not in self.assets.genes_by_ds:
            raise ValueError(f"Dataset '{ds}' is not loaded yet.")
        genes = self.assets.genes_by_ds[ds]
        g2i = self.assets.gene_to_idx_by_ds[ds]
        _, mean_deltas = self.get_decoder(ds)

        cleaned = raw_text.lstrip("\ufeff").strip()
        if not cleaned:
            raise ValueError("Custom cell input is empty.")

        lines = [ln.strip() for ln in cleaned.splitlines() if ln.strip()]
        parsed_pairs: list[tuple[str, float]] = []
        mode_detected = "ranked_list"

        # Detect tabular two-column gene,expr vs plain ranked list
        has_numeric_pairs = False
        for ln in lines[:10]:
            parts = [p.strip() for p in re.split(r"[\t,;]+", ln) if p.strip()]
            if len(parts) >= 2:
                try:
                    float(parts[1])
                    has_numeric_pairs = True
                    break
                except ValueError:
                    continue

        if has_numeric_pairs:
            mode_detected = "csv_expression"
            for ln in lines:
                parts = [p.strip() for p in re.split(r"[\t,;]+", ln) if p.strip()]
                if len(parts) < 2:
                    continue
                sym = parts[0].strip().strip('"').strip("'").upper()
                if sym in ("GENE", "SYMBOL", "GENE_SYMBOL", "FEATURE", "ID"):
                    continue
                try:
                    val = float(parts[1])
                except ValueError:
                    continue
                if math.isfinite(val) and val > 0:
                    parsed_pairs.append((sym, val))
        else:
            # Ranked list of gene tokens (space/comma/newline separated)
            tokens = [t.strip().strip('"').strip("'").upper() for t in re.split(r"[\s,;]+", cleaned) if t.strip()]
            seen_tok: set[str] = set()
            ordered = []
            for t in tokens:
                if t not in seen_tok and t not in ("GENE", "SYMBOL"):
                    seen_tok.add(t)
                    ordered.append(t)
            n = max(1, len(ordered))
            for rank, sym in enumerate(ordered):
                # Synthetic log-normalized rank curve (roughly 6.2 down to 0.6)
                val = 6.2 * math.exp(-2.1 * (rank / max(1, n)))
                parsed_pairs.append((sym, round(val, 4)))

        if not parsed_pairs:
            raise ValueError("Could not parse any genes or expression values from input.")

        ctrl_expr = np.zeros(len(genes), dtype=np.float32)
        matched = 0
        unmatched_sample: list[str] = []
        seen_genes: set[str] = set()

        for sym, val in parsed_pairs:
            if sym in g2i:
                if sym not in seen_genes:
                    matched += 1
                    seen_genes.add(sym)
                ctrl_expr[g2i[sym]] = float(val)
            else:
                if len(unmatched_sample) < 15:
                    unmatched_sample.append(sym)

        if matched < 5:
            raise ValueError(
                f"Only {matched} gene(s) matched the '{ds}' vocabulary ({len(genes)} genes); "
                "at least 5 recognized human HGNC genes are required (e.g., TMSB4X, EEF1A1, ACTB, GAPDH, MYC)."
            )

        mean_vec = self._get_mean_vec(ds, genes, mean_deltas)
        baseline = np.maximum(0.0, ctrl_expr + mean_vec)

        top_order = np.argsort(-ctrl_expr)[:12]
        top_list = [
            {"gene": genes[int(i)], "expr": round(float(ctrl_expr[int(i)]), 2)}
            for i in top_order
            if ctrl_expr[int(i)] > 0
        ]

        return {
            "dataset": ds,
            "mode_detected": mode_detected,
            "input_gene_count": len(parsed_pairs),
            "matched_genes": matched,
            "vocab_coverage_pct": round(100.0 * matched / max(1, len(parsed_pairs)), 1),
            "unmatched_sample": unmatched_sample,
            "top_baseline_genes": top_list,
            "ctrl_expr": ctrl_expr,
            "baseline": baseline,
        }

    def preview_input(
        self,
        dataset: str,
        cell_idx: int,
        kind: str,
        smiles: str = "",
        gene: str = "",
        custom_cell_text: str = "",
    ) -> dict[str, Any]:
        ds = dataset.strip().lower()
        if custom_cell_text.strip():
            parsed = self.parse_custom_cell_text(custom_cell_text, ds)
            baseline_info = {
                "dataset": ds,
                "cell_idx": -1,
                "cell_id": f"custom_cell_{parsed['matched_genes']}g",
                "cell_line": f"Custom Cell ({KNOWN_DATASET_INFO.get(ds, {}).get('cell_line', ds.upper())})",
                "total_genes": len(self.assets.genes_by_ds[ds]),
                "expressed_genes": parsed["matched_genes"],
                "top_baseline_genes": parsed["top_baseline_genes"],
            }
        else:
            baseline_info = self.get_cell_baseline_summary(ds, cell_idx)

        if kind == "drug":
            viz = parse_smiles_viz(smiles)
        elif kind == "crispr":
            viz = build_gene_graph_viz(gene, self.assets.kg_sentences)
            g_sym = str(viz.get("gene", "")).upper()
            viz["in_dataset"] = g_sym in self.assets.gene_to_idx_by_ds.get(ds, {})
        else:
            viz = {"mode": "raw", "nodes": [], "edges": []}

        return {"baseline": baseline_info, "viz": viz}

    def prepare_prompt_and_baseline(
        self,
        dataset: str,
        cell_idx: int,
        kind: str,
        drug_name: str = "",
        smiles: str = "",
        concentration_um: float = 0.5,
        gene: str = "",
        raw_perturbation: str = "",
        custom_cell_text: str = "",
    ) -> dict[str, Any]:
        ds = dataset.strip().lower()
        if ds not in self.assets.controls_all:
            raise ValueError(f"Unknown dataset '{ds}'.")

        genes = self.assets.genes_by_ds[ds]
        _, mean_deltas = self.get_decoder(ds)
        meta = KNOWN_DATASET_INFO.get(ds, {})

        if custom_cell_text.strip():
            parsed_custom = self.parse_custom_cell_text(custom_cell_text, ds)
            ctrl_expr = parsed_custom["ctrl_expr"]
            baseline = parsed_custom["baseline"]
            cell_id = f"custom_{parsed_custom['matched_genes']}g"
            cell_line = f"Custom Cell ({meta.get('cell_line', ds.upper())})"
            eff_cell_idx = -1
            is_custom_cell = True
        else:
            cells = self.assets.controls_all[ds]["cells"]
            eff_cell_idx = max(0, min(len(cells) - 1, int(cell_idx)))
            ctrl_expr = np.array(cells[eff_cell_idx]["expression"], dtype=np.float32)
            mean_vec = self._get_mean_vec(ds, genes, mean_deltas)
            baseline = np.maximum(0.0, ctrl_expr + mean_vec)
            cell_id = str(cells[eff_cell_idx]["cell_id"])
            cell_line = meta.get("cell_line", ds.upper())
            is_custom_cell = False

        if kind == "drug":
            viz = parse_smiles_viz(smiles)
            safe_name = re.sub(r"[^A-Za-z0-9 \-()_/+.]", "", drug_name or "Custom Compound")[:80].strip() or "Custom Compound"
            perturbation_text = (
                f"Drug name: {safe_name}\n"
                f"Drug SMILES: {viz['canonical_smiles']}\n"
                f"Concentration: {concentration_um} uM"
            )
            perturbation_label = safe_name
            run_title = f"{safe_name} ({concentration_um} uM)"
            run_subtitle = f"{cell_line} · {'Custom Cell' if is_custom_cell else f'Cell #{eff_cell_idx}'}"
        elif kind == "crispr":
            sym = gene.strip().upper()
            viz = build_gene_graph_viz(sym, self.assets.kg_sentences)
            kg_sent = viz["kg_sentence"]
            perturbation_text = f"Gene knockdown: {kg_sent}"
            perturbation_label = f"{sym} CRISPRi"
            run_title = f"CRISPR KD: {sym}"
            run_subtitle = f"{cell_line} · {'Custom Cell' if is_custom_cell else f'Cell #{eff_cell_idx}'}"
        elif kind == "raw":
            pert = re.sub(r"<\|?(?:turn|bos|eos|thought)\|?>", "", raw_perturbation).strip()
            if not pert:
                raise ValueError("Raw perturbation description cannot be empty.")
            perturbation_text = pert
            viz = {"mode": "raw", "nodes": [], "edges": []}
            perturbation_label = pert.splitlines()[0][:48]
            run_title = perturbation_label
            run_subtitle = f"{cell_line} · {'Custom Cell' if is_custom_cell else f'Cell #{eff_cell_idx}'}"
        else:
            raise ValueError("kind must be 'drug', 'crispr', or 'raw'.")

        def _top_k_genes(vec: np.ndarray, k: int = 1000) -> str:
            order = np.argsort(vec)[::-1]
            ranked = [genes[int(i)] for i in order if vec[int(i)] > 0][:k]
            return " ".join(ranked)

        prompt_body = (
            f"{PREAMBLE}\n\n{perturbation_text}\n\n"
            f"Source: {_top_k_genes(ctrl_expr)}\n\n"
            f"Mean Global prediction: {_top_k_genes(baseline)}\n"
            "Target: "
        )

        return {
            "dataset": ds,
            "kind": kind,
            "perturbation_label": perturbation_label,
            "cell_idx": eff_cell_idx,
            "cell_id": cell_id,
            "cell_line": cell_line,
            "is_custom_cell": is_custom_cell,
            "ctrl_expr": ctrl_expr,
            "baseline": baseline,
            "prompt": prompt_body,
            "viz": viz,
            "title": run_title,
            "subtitle": run_subtitle,
        }

    async def stream_predict(
        self,
        dataset: str,
        cell_idx: int,
        kind: str,
        drug_name: str = "",
        smiles: str = "",
        concentration_um: float = 0.5,
        gene: str = "",
        raw_perturbation: str = "",
        custom_cell_text: str = "",
        max_new_tokens: int = 512,
        temperature: float = 0.0,
        top_k: int = 64,
        top_p: float = 0.95,
        num_ctx: int = 8192,
        provider: str = "ollama",
        base_url: str | None = None,
        model: str = "cellgemma-e4b:latest",
        save_history: bool = True,
    ) -> AsyncIterator[dict[str, Any]]:
        """Runs Stage 1 streaming via local LLM and Stage 2 continuous NumPy decoding."""
        prep = self.prepare_prompt_and_baseline(
            dataset=dataset,
            cell_idx=cell_idx,
            kind=kind,
            drug_name=drug_name,
            smiles=smiles,
            concentration_um=concentration_um,
            gene=gene,
            raw_perturbation=raw_perturbation,
            custom_cell_text=custom_cell_text,
        )
        decoder, _ = self.get_decoder(prep["dataset"])
        ctrl_expr = prep["ctrl_expr"]
        baseline = prep["baseline"]
        prompt_body = prep["prompt"]
        approx_prompt_tokens = len(prompt_body.split()) + 45

        yield {
            "type": "started",
            "step": 2,
            "phase": "encoding_cell",
            "provider": provider,
            "model": model,
            "prompt_tokens": approx_prompt_tokens,
            "max_new_tokens": max_new_tokens,
            "input_viz": prep["viz"],
            "message": f"Encoding {prep['cell_line']} (~{approx_prompt_tokens:,} tokens) via {model}...",
        }

        t0 = time.perf_counter()
        chunks: list[str] = []
        last_reconstruct_count = 0
        eval_count = 0
        prompt_eval_count = approx_prompt_tokens

        async for evt in llm_client.stream_raw_completion(
            prompt_body=prompt_body,
            provider=provider,
            base_url=base_url,
            model=model,
            max_new_tokens=max_new_tokens,
            temperature=temperature,
            top_k=top_k,
            top_p=top_p,
            num_ctx=num_ctx,
        ):
            if evt["text"]:
                chunks.append(evt["text"])
            if evt.get("eval_count"):
                eval_count = int(evt["eval_count"])
            if evt.get("prompt_eval_count"):
                prompt_eval_count = int(evt["prompt_eval_count"])

            full_text = "".join(chunks)
            words = full_text.split()
            complete_words = words if full_text.endswith((" ", "\n")) else words[:-1]
            toks = [t for t in complete_words if len(t) >= 2 and t[0] in ("+", "-")]
            elapsed = max(1e-3, time.perf_counter() - t0)

            if len(toks) >= 1 and (last_reconstruct_count == 0 or len(toks) - last_reconstruct_count >= 3):
                last_reconstruct_count = len(toks)
                partial_state = reconstruct_expression(
                    assets=self.assets,
                    decoder=decoder,
                    dataset=prep["dataset"],
                    cell_idx=prep["cell_idx"],
                    cell_id=prep["cell_id"],
                    cell_line=prep["cell_line"],
                    raw_text=" ".join(toks),
                    ctrl_expr=ctrl_expr,
                    baseline=baseline,
                    is_truncated=True,
                    kind=prep["kind"],
                    perturbation_label=prep["perturbation_label"],
                )
                latest_sym = toks[-1]
                bare = latest_sym[1:].upper()
                _, latest_nick, _ = self.assets.get_gene_annotation(bare)
                yield {
                    "type": "partial",
                    "step": 3,
                    "phase": "streaming_genes",
                    "elapsed_s": round(elapsed, 2),
                    "tok_per_s": round(len(toks) / elapsed, 1),
                    "gene_count": partial_state["count_up"] + partial_state["count_down"],
                    "latest_gene": {"sym": latest_sym, "nick": latest_nick},
                    "recent_tokens": toks[-10:],
                    "state": partial_state,
                }

        total_elapsed = max(1e-3, time.perf_counter() - t0)
        final_text = "".join(chunks).strip()
        final_word_count = len(final_text.split())
        subword_approx = eval_count if eval_count > 0 else (final_word_count * 2)
        hit_cap = subword_approx >= int(max_new_tokens * 0.85) and int(max_new_tokens) < 2048

        final_state = reconstruct_expression(
            assets=self.assets,
            decoder=decoder,
            dataset=prep["dataset"],
            cell_idx=prep["cell_idx"],
            cell_id=prep["cell_id"],
            cell_line=prep["cell_line"],
            raw_text=final_text,
            ctrl_expr=ctrl_expr,
            baseline=baseline,
            is_truncated=hit_cap,
            include_all_genes=True,
            kind=prep["kind"],
            perturbation_label=prep["perturbation_label"],
        )

        effective_toks = eval_count or max(1, final_state["count_up"] + final_state["count_down"])
        tok_per_s = round(effective_toks / total_elapsed, 1)

        saved_meta: dict[str, Any] | None = None
        if save_history:
            saved_meta = self.storage.save_run({
                "title": prep["title"],
                "subtitle": prep["subtitle"],
                "dataset": prep["dataset"],
                "kind": kind,
                "is_custom_cell": prep["is_custom_cell"],
                "request": {
                    "dataset": prep["dataset"],
                    "cell_idx": prep["cell_idx"],
                    "kind": kind,
                    "drug_name": drug_name,
                    "smiles": smiles,
                    "concentration_um": concentration_um,
                    "gene": gene,
                    "raw_perturbation": raw_perturbation,
                    "max_new_tokens": max_new_tokens,
                    "temperature": temperature,
                    "model": model,
                    "provider": provider,
                },
                "elapsed_s": round(total_elapsed, 2),
                "tok_per_s": tok_per_s,
                "prompt_tokens": prompt_eval_count,
                "prompt": prompt_body,
                "raw_text": final_text,
                "input_viz": prep["viz"],
                "state": final_state,
            })

        yield {
            "type": "complete",
            "step": 4,
            "phase": "complete",
            "run_id": saved_meta["id"] if saved_meta else None,
            "title": prep["title"],
            "subtitle": prep["subtitle"],
            "elapsed_s": round(total_elapsed, 2),
            "tok_per_s": tok_per_s,
            "prompt_tokens": prompt_eval_count,
            "prompt": prompt_body,
            "raw_text": final_text,
            "input_viz": prep["viz"],
            "state": final_state,
        }

    async def stream_batch(
        self,
        items: list[dict[str, Any]],
        tracked_genes: list[str] | None = None,
        max_new_tokens: int = 256,
        temperature: float = 0.0,
        top_k: int = 64,
        top_p: float = 0.95,
        num_ctx: int = 8192,
        provider: str = "ollama",
        base_url: str | None = None,
        model: str = "cellgemma-e4b:latest",
        save_history: bool = True,
    ) -> AsyncIterator[dict[str, Any]]:
        """Runs a batch of virtual perturbations sequentially, building a perturbation x gene LFC matrix."""
        total = len(items)
        tracked = [g.strip().upper() for g in (tracked_genes or []) if g.strip()]

        yield {
            "type": "batch_started",
            "total": total,
            "tracked_genes": tracked,
        }

        completed_results: list[dict[str, Any]] = []
        failed_count = 0
        for idx, item in enumerate(items):
            label = str(item.get("label") or f"Item #{idx + 1}")
            yield {
                "type": "item_started",
                "index": idx,
                "total": total,
                "label": label,
            }

            final_evt: dict[str, Any] | None = None
            try:
                async for ev in self.stream_predict(
                    dataset=str(item.get("dataset", "tahoe")),
                    cell_idx=int(item.get("cell_idx", 0)),
                    kind=str(item.get("kind", "drug")),
                    drug_name=str(item.get("drug_name", "")),
                    smiles=str(item.get("smiles", "")),
                    concentration_um=float(item.get("concentration_um", 0.5)),
                    gene=str(item.get("gene", "")),
                    raw_perturbation=str(item.get("raw_perturbation", "")),
                    custom_cell_text=str(item.get("custom_cell_text", "")),
                    max_new_tokens=max_new_tokens,
                    temperature=temperature,
                    top_k=top_k,
                    top_p=top_p,
                    num_ctx=num_ctx,
                    provider=provider,
                    base_url=base_url,
                    model=model,
                    save_history=save_history,
                ):
                    if ev["type"] == "partial":
                        yield {
                            "type": "item_progress",
                            "index": idx,
                            "total": total,
                            "label": label,
                            "gene_count": ev["gene_count"],
                            "tok_per_s": ev["tok_per_s"],
                        }
                    elif ev["type"] == "complete":
                        final_evt = ev
            except Exception as exc:
                failed_count += 1
                yield {
                    "type": "item_error",
                    "index": idx,
                    "total": total,
                    "label": label,
                    "error": str(exc),
                    "message": str(exc),
                }
                await asyncio.sleep(0)
                continue

            if final_evt is not None:
                st = final_evt["state"]
                entries = st.get("all_genes") or (st.get("top_up", []) + st.get("top_down", []))
                lfc_map = {e["gene"]: float(e["lfc"]) for e in entries}
                tracked_vals = {g: round(lfc_map.get(g, 0.0), 4) for g in tracked}
                row = {
                    "index": idx,
                    "label": label,
                    "run_id": final_evt.get("run_id"),
                    "dataset": st["dataset"],
                    "cell_idx": st["cell_idx"],
                    "count_up": st["count_up"],
                    "count_down": st["count_down"],
                    "elapsed_s": final_evt["elapsed_s"],
                    "tok_per_s": final_evt["tok_per_s"],
                    "top_up": [e["sym"] for e in st.get("top_up", [])[:4]],
                    "top_down": [e["sym"] for e in st.get("top_down", [])[:4]],
                    "tracked_lfc": tracked_vals,
                    "lfc_map": lfc_map,
                }
                completed_results.append(row)
                yield {
                    "type": "item_complete",
                    "index": idx,
                    "total": total,
                    "row": {k: v for k, v in row.items() if k != "lfc_map"},
                }
            await asyncio.sleep(0)

        # Build matrix columns: tracked genes first, else top genes with highest cross-item variance/magnitude
        if tracked:
            matrix_genes = tracked
        else:
            score_map: dict[str, float] = {}
            for r in completed_results:
                for g, val in r["lfc_map"].items():
                    score_map[g] = score_map.get(g, 0.0) + abs(val)
            matrix_genes = [g for g, _ in sorted(score_map.items(), key=lambda kv: -kv[1])[:24]]

        matrix_rows = []
        for r in completed_results:
            matrix_rows.append({
                "label": r["label"],
                "run_id": r["run_id"],
                "count_up": r["count_up"],
                "count_down": r["count_down"],
                "values": [round(r["lfc_map"].get(g, 0.0), 4) for g in matrix_genes],
            })

        # Compute mean LFC across batch items (especially helpful for multi-cell replicate averages)
        mean_lfc_top: list[dict[str, Any]] = []
        if completed_results:
            all_g = set()
            for r in completed_results:
                all_g.update(r["lfc_map"].keys())
            n_items = len(completed_results)
            agg = []
            for g in all_g:
                vals = [r["lfc_map"].get(g, 0.0) for r in completed_results]
                mean_v = sum(vals) / n_items
                nonzero = sum(1 for v in vals if abs(v) > 1e-6)
                agg.append({
                    "gene": g,
                    "mean_lfc": round(mean_v, 4),
                    "consistency": f"{nonzero}/{n_items}",
                })
            agg.sort(key=lambda x: -abs(x["mean_lfc"]))
            mean_lfc_top = agg[:30]

        yield {
            "type": "batch_complete",
            "total": total,
            "failed_count": failed_count,
            "matrix_genes": matrix_genes,
            "matrix_rows": matrix_rows,
            "mean_lfc_top": mean_lfc_top,
        }
