"""Automated tests for CellGemma Studio local decoder, token hygiene, prompts, chemistry, and comparisons."""

from __future__ import annotations

import asyncio
from pathlib import Path

import numpy as np
import pytest
from pydantic import ValidationError

from backend.assets_manager import AssetsManager
from backend.chem import _diagnose_smiles_error, build_gene_graph_viz, parse_smiles_viz
from backend.decoder import parse_and_clean_tokens, reconstruct_expression, synthesize_verdict
from backend.engine import (
    CURATED_PRESETS,
    FEATURED_CRISPR_GENES,
    PREAMBLE,
    RAW_PERTURBATION_TEMPLATES,
    CellGemmaStudioEngine,
)
from backend.llm_client import format_gemma4_raw_prompt
from backend.main import BatchItemRequest, BatchStreamRequest
from backend.storage import RunStorage


@pytest.fixture(scope="module")
def studio_engine(tmp_path_factory) -> CellGemmaStudioEngine:
    cache_root = Path(__file__).resolve().parent.parent / ".cache" / "cellgemma"
    if not (cache_root / "controls_sample.json").exists():
        pytest.skip("Official CellGemma assets not cached yet in .cache/cellgemma/")
    assets = AssetsManager(cache_root=cache_root)
    runs_dir = tmp_path_factory.mktemp("runs")
    storage = RunStorage(runs_dir=runs_dir)
    return CellGemmaStudioEngine(assets=assets, storage=storage)


def test_numpy_expression_decoder_tahoe_and_k562(studio_engine: CellGemmaStudioEngine) -> None:
    for ds in ("tahoe", "k562"):
        dec, _ = studio_engine.get_decoder(ds)
        feats = np.array(
            [
                [1.0, 0.0, 550.0, 550.0, 0, 0, 0, 0, 0, 0, 0, 1.0],
                [0.0, 0.0, 550.0, 550.0, 0, 0, 0, 0, 0, 0, 0, 1.0],
            ],
            dtype=np.float32,
        )
        ctrl = np.array([2.5, 2.5], dtype=np.float32)
        out = dec.forward(feats, ctrl)
        assert out.shape == (2,)
        assert np.all(np.isfinite(out))
        # Upregulated rank 0 should be positive delta, downregulated rank 0 should be negative delta
        assert out[0] > 0.0
        assert out[1] < 0.0

        # Also check realistic lower baseline (0.5)
        out_low = dec.forward(feats, np.array([0.5, 0.5], dtype=np.float32))
        assert out_low[0] > 0.0
        assert out_low[1] < 0.0


def test_token_hygiene_strips_duplicates_and_subword_leaks() -> None:
    valid_genes = {"CHD2", "CALR", "MDM2", "MYC", "GYPB"}
    noisy = "+CHD2 -CHD2 +CHD2 +radiol +Z -MDM2 +CALR -MYC -MDM2 +"
    res = parse_and_clean_tokens(noisy, valid_genes)
    assert res["up"] == ["CHD2", "CALR"]
    assert res["down"] == ["MDM2", "MYC"]
    assert res["hygiene"]["duplicates_filtered"] == 3
    assert res["hygiene"]["invalid_count"] == 3
    assert res["hygiene"]["valid_count"] == 4


def test_prompt_format_and_no_duplicate_bos(studio_engine: CellGemmaStudioEngine) -> None:
    prep = studio_engine.prepare_prompt_and_baseline(
        dataset="tahoe",
        cell_idx=0,
        kind="drug",
        drug_name="Panobinostat",
        smiles="Cc1[nH]c2ccccc2c1CCNCc1ccc(/C=C/C(=O)NO)cc1",
        concentration_um=0.5,
    )
    prompt_body = prep["prompt"]
    assert prompt_body.startswith(PREAMBLE)
    assert "\nDrug name: Panobinostat\n" in prompt_body
    assert "\nSource: " in prompt_body
    assert "\nMean Global prediction: " in prompt_body
    assert prompt_body.endswith("\nTarget: ")

    wrapped = format_gemma4_raw_prompt(prompt_body)
    assert wrapped.startswith("<|turn>user\n")
    assert not wrapped.startswith("<bos>")
    assert wrapped.endswith("<turn|>\n<|turn>model\n")


def test_smiles_and_gene_graph_viz(studio_engine: CellGemmaStudioEngine) -> None:
    drug_viz = parse_smiles_viz("Cc1[nH]c2ccccc2c1CCNCc1ccc(/C=C/C(=O)NO)cc1")
    assert drug_viz["mode"] == "drug"
    assert drug_viz["num_atoms"] > 10
    assert len(drug_viz["nodes"]) == drug_viz["num_atoms"]
    assert len(drug_viz["edges"]) >= drug_viz["num_atoms"]

    gene_viz = build_gene_graph_viz("MYC", studio_engine.assets.kg_sentences)
    assert gene_viz["mode"] == "crispr"
    assert gene_viz["gene"] == "MYC"
    assert gene_viz["has_kg"] is True
    assert len(gene_viz["nodes"]) > 1
    assert gene_viz["nodes"][0]["isHub"] is True


def test_custom_cell_csv_and_ranked_parsing(studio_engine: CellGemmaStudioEngine) -> None:
    csv_text = "gene,expression\nTMSB4X,6.2\nEEF1A1,5.9\nACTB,5.5\nGAPDH,5.1\nMYC,3.2\nCALR,2.8\nFAKEGENE123,4.0\n"
    parsed_csv = studio_engine.parse_custom_cell_text(csv_text, "tahoe")
    assert parsed_csv["mode_detected"] == "csv_expression"
    assert parsed_csv["matched_genes"] == 6
    assert "FAKEGENE123" in parsed_csv["unmatched_sample"]

    ranked_text = "TMSB4X EEF1A1 ACTB GAPDH MYC CALR"
    parsed_rank = studio_engine.parse_custom_cell_text(ranked_text, "k562")
    assert parsed_rank["mode_detected"] == "ranked_list"
    assert parsed_rank["matched_genes"] == 6


def test_reconstruct_and_run_comparison(studio_engine: CellGemmaStudioEngine) -> None:
    dec, _ = studio_engine.get_decoder("tahoe")
    prep = studio_engine.prepare_prompt_and_baseline(
        dataset="tahoe",
        cell_idx=0,
        kind="drug",
        drug_name="TestDrug",
        smiles="CCO",
        concentration_um=1.0,
    )
    st_a = reconstruct_expression(
        assets=studio_engine.assets,
        decoder=dec,
        dataset="tahoe",
        cell_idx=0,
        cell_id=prep["cell_id"],
        cell_line=prep["cell_line"],
        raw_text="+CALR +H1-0 -MDM2 -MYC",
        ctrl_expr=prep["ctrl_expr"],
        baseline=prep["baseline"],
        is_truncated=True,
        include_all_genes=True,
    )
    st_b = reconstruct_expression(
        assets=studio_engine.assets,
        decoder=dec,
        dataset="tahoe",
        cell_idx=0,
        cell_id=prep["cell_id"],
        cell_line=prep["cell_line"],
        raw_text="+CALR -H1-0 -MDM2 +MYC",
        ctrl_expr=prep["ctrl_expr"],
        baseline=prep["baseline"],
        is_truncated=True,
        include_all_genes=True,
    )
    r_a = studio_engine.storage.save_run({"title": "Run A", "subtitle": "A", "dataset": "tahoe", "state": st_a})
    r_b = studio_engine.storage.save_run({"title": "Run B", "subtitle": "B", "dataset": "tahoe", "state": st_b})

    cmp_res = studio_engine.storage.compare_runs(r_a["id"], r_b["id"])
    assert cmp_res["shared_gene_count"] == 4
    assert any(x["gene"] == "CALR" for x in cmp_res["shared_up"])
    assert any(x["gene"] == "MDM2" for x in cmp_res["shared_down"])
    opp_genes = {x["gene"] for x in cmp_res["opposite"]}
    assert {"H1-0", "MYC"} <= opp_genes
    csv_out = studio_engine.storage.export_run_csv(r_a["id"])
    assert "CALR" in csv_out and "MDM2" in csv_out


def test_all_curated_presets_and_smiles_diagnostics(studio_engine: CellGemmaStudioEngine) -> None:
    drug_presets = [p for p in CURATED_PRESETS if p["kind"] == "drug"]
    crispr_presets = [p for p in CURATED_PRESETS if p["kind"] == "crispr"]
    assert len(drug_presets) >= 21
    assert any(p["id"] == "bpap" for p in drug_presets)
    assert len(crispr_presets) >= 4
    assert len(RAW_PERTURBATION_TEMPLATES) >= 6

    bpap_viz = parse_smiles_viz("CCCN[C@H](CCC)Cc1cc2ccccc2o1")
    assert bpap_viz["formula"] == "C16H23NO"

    for p in CURATED_PRESETS:
        prep = studio_engine.prepare_prompt_and_baseline(
            dataset=p["dataset"],
            cell_idx=p.get("cell_idx", 0),
            kind=p["kind"],
            drug_name=p.get("name", ""),
            smiles=p.get("smiles", ""),
            concentration_um=p.get("concentration_um", 0.5),
            gene=p.get("gene", ""),
        )
        assert len(prep["viz"].get("nodes", [])) >= 1
        assert prep["prompt"].endswith("\nTarget: ")

    trimmed = parse_smiles_viz("  CCO \n ")
    assert trimmed["canonical_smiles"] == "CCO"

    with pytest.raises(ValueError, match="Unrecognized lowercase SMILES token"):
        parse_smiles_viz("Cc1[nH]c2cccuc2c1")


def test_smiles_diagnostics_two_char_elements_aromatic_bp_and_kekulize() -> None:
    # ClC1CC has a valid 2-char element 'Cl' and an unclosed ring '1' — must not misdiagnose lowercase aromatic.
    with pytest.raises(ValueError) as exc_info:
        parse_smiles_viz("ClC1CC")
    msg = str(exc_info.value)
    assert "Unrecognized lowercase SMILES token" not in msg
    assert "Lowercase aromatic" not in msg
    assert "ring" in msg.lower()

    # Lowercase aromatic 'p' (phosphinine) parses cleanly and 'b'/'p' never trigger false lowercase errors.
    phosphinine = parse_smiles_viz("p1ccccc1")
    assert phosphinine["num_atoms"] == 6
    assert any(n["elem"] == "P" for n in phosphinine["nodes"])

    diag_b = _diagnose_smiles_error("b1cccc")
    assert "Unrecognized lowercase SMILES token" not in diag_b
    assert "ring" in diag_b.lower()
    diag_p = _diagnose_smiles_error("p1cccc")
    assert "Unrecognized lowercase SMILES token" not in diag_p
    assert "ring" in diag_p.lower()

    # Aromatic rings emit kekulized alternating single/double bonds in 3D (not all order=1).
    benzene = parse_smiles_viz("c1ccccc1")
    orders = [e["order"] for e in benzene["edges"]]
    assert orders.count(2) == 3
    assert orders.count(1) == 3


def test_gene_validation_allows_underscores_and_long_symbols(studio_engine: CellGemmaStudioEngine) -> None:
    for sym in ("C4B_2", "GTF2H2C_2", "XNDC1N-ZNF705EP-ALG1L9P"):
        viz = build_gene_graph_viz(sym, studio_engine.assets.kg_sentences)
        assert viz["mode"] == "crispr"
        assert viz["gene"] == sym


def test_preview_input_normalizes_uppercase_dataset(studio_engine: CellGemmaStudioEngine) -> None:
    res = studio_engine.preview_input(
        dataset="TAHOE",
        cell_idx=0,
        kind="drug",
        smiles="CCO",
        custom_cell_text="TMSB4X EEF1A1 ACTB GAPDH MYC CALR",
    )
    assert res["baseline"]["dataset"] == "tahoe"
    assert res["baseline"]["expressed_genes"] == 6
    assert res["viz"]["mode"] == "drug"

    res_ctrl = studio_engine.preview_input(dataset="K562", cell_idx=0, kind="crispr", gene="MYC")
    assert res_ctrl["baseline"]["dataset"] == "k562"
    assert res_ctrl["viz"]["gene"] == "MYC"


def test_parse_custom_cell_text_rejects_inf_and_nan(studio_engine: CellGemmaStudioEngine) -> None:
    all_nonfinite = "gene,expression\nTMSB4X,inf\nEEF1A1,-inf\nACTB,nan\nGAPDH,inf\nMYC,nan\n"
    with pytest.raises(ValueError):
        studio_engine.parse_custom_cell_text(all_nonfinite, "tahoe")

    mixed_csv = (
        "gene,expression\n"
        "TMSB4X,6.2\nEEF1A1,5.9\nACTB,5.5\nGAPDH,5.1\nMYC,3.2\n"
        "CALR,inf\nVIM,-inf\nB2M,nan\n"
    )
    parsed = studio_engine.parse_custom_cell_text(mixed_csv, "tahoe")
    assert parsed["matched_genes"] == 5
    assert np.all(np.isfinite(parsed["ctrl_expr"]))
    assert np.all(np.isfinite(parsed["baseline"]))
    g2i = studio_engine.assets.gene_to_idx_by_ds["tahoe"]
    for rejected_sym in ("CALR", "VIM", "B2M"):
        if rejected_sym in g2i:
            assert parsed["ctrl_expr"][g2i[rejected_sym]] == 0.0


def test_synthesize_verdict_uses_dynamic_cell_line_and_neutral_attribution() -> None:
    up = [{"gene": "GYPB", "sym": "+GYPB", "nick": "Glycophorin B"}]
    down = [{"gene": "C1QBP", "sym": "-C1QBP", "nick": "Mitochondrial p32"}]
    verdict = synthesize_verdict(
        dataset="tahoe",
        cell_line="A549 Lung Carcinoma",
        up_entries=up,
        down_entries=down,
        count_up=10,
        count_down=12,
        kind="drug",
        perturbation_label="(+)-JQ1",
    )
    combined = f"{verdict['badge']} {verdict['headline']} {verdict['summary']}"
    assert "Leukemia Cell" not in combined
    assert "muting MYC" not in combined
    assert "A549 Lung Carcinoma" in combined
    assert "(+)-JQ1" in combined

    # Empty cell_line falls back cleanly without double spaces
    fallback = synthesize_verdict(
        dataset="tahoe",
        cell_line="",
        up_entries=[{"gene": "TXNRD1", "sym": "+TXNRD1", "nick": "TXNRD1"}],
        down_entries=[{"gene": "ARHGAP26", "sym": "-ARHGAP26", "nick": "ARHGAP26"}],
        count_up=1,
        count_down=1,
        kind="drug",
        perturbation_label="BPAP",
    )
    assert "Blocking MEK1/2" not in f"{fallback['headline']} {fallback['summary']}"
    assert "  " not in fallback["summary"]
    assert "BPAP" in fallback["summary"]


def test_curated_presets_metadata_and_batch_validation() -> None:
    by_id = {p["id"]: p for p in CURATED_PRESETS}
    for pid in ("bortezomib", "geldanamycin", "venetoclax"):
        assert by_id[pid]["category"] == "Proteostasis & Apoptosis"
    assert "remodeling cytoskeletal filaments (+VIM) and collagen-matrix enzymes (+PLOD2)" in by_id["dasatinib"]["summary"]
    assert "TP53-null" in by_id["tp53_kd"]["summary"]
    assert "MYB" in FEATURED_CRISPR_GENES
    assert "EGFR" not in FEATURED_CRISPR_GENES

    # BatchItemRequest bounds aligned with PredictStreamRequest
    with pytest.raises(ValidationError):
        BatchItemRequest(concentration_um=0.0)
    with pytest.raises(ValidationError):
        BatchItemRequest(cell_idx=501)
    with pytest.raises(ValidationError):
        BatchItemRequest(gene="X" * 25)
    req = BatchStreamRequest(items=[BatchItemRequest(drug_name="A" * 80, smiles="CCO")], save_history=False)
    assert req.save_history is False


def test_assets_force_refresh_clears_cached_decoders(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    assets = AssetsManager(cache_root=tmp_path)
    dec_file = tmp_path / "decoders" / "tahoe" / "model.safetensors"
    dec_file.parent.mkdir(parents=True, exist_ok=True)
    dec_file.write_bytes(b"stale-weights")
    assert dec_file.exists()

    def _stop_download(url: str, rel_path: str) -> Path:
        raise RuntimeError("stop-before-network")

    monkeypatch.setattr(assets, "_download_one", _stop_download)
    with pytest.raises(RuntimeError, match="stop-before-network"):
        assets.ensure_core_assets(force=True)
    assert not dec_file.exists()


def test_stream_batch_isolates_item_errors_and_honors_save_history(
    studio_engine: CellGemmaStudioEngine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from backend import llm_client

    async def _fake_stream(**kwargs):
        yield {"text": "+CALR -MDM2 ", "eval_count": 4, "prompt_eval_count": 100}

    monkeypatch.setattr(llm_client, "stream_raw_completion", _fake_stream)

    runs_before = len(studio_engine.storage.list_runs())

    async def _collect():
        events = []
        async for evt in studio_engine.stream_batch(
            items=[
                {"label": "Bad SMILES", "dataset": "tahoe", "kind": "drug", "drug_name": "Bad", "smiles": "ClC1CC"},
                {"label": "Good Ethanol", "dataset": "tahoe", "kind": "drug", "drug_name": "Ethanol", "smiles": "CCO"},
            ],
            tracked_genes=["CALR", "MDM2"],
            save_history=False,
        ):
            events.append(evt)
        return events

    events = asyncio.run(_collect())
    types = [e["type"] for e in events]
    assert "item_error" in types
    assert "item_complete" in types
    assert types[-1] == "batch_complete"
    err_evt = next(e for e in events if e["type"] == "item_error")
    assert err_evt["label"] == "Bad SMILES"
    comp_evt = next(e for e in events if e["type"] == "item_complete")
    assert comp_evt["row"]["label"] == "Good Ethanol"
    assert comp_evt["row"]["run_id"] is None
    assert len(studio_engine.storage.list_runs()) == runs_before


def test_smiles_drug_name_hint_cache_isolation_bom_and_annotation_search(
    studio_engine: CellGemmaStudioEngine,
) -> None:
    # Typing an English drug name into SMILES gives a friendly hint
    with pytest.raises(ValueError, match="looks like a drug name rather than a SMILES"):
        parse_smiles_viz("aspirin")

    # Cached parse_smiles_viz must return isolated copies (no mutation leakage)
    v1 = parse_smiles_viz("CCO")
    v1["nodes"][0]["elem"] = "MUTATED"
    v2 = parse_smiles_viz("CCO")
    assert v2["nodes"][0]["elem"] != "MUTATED"

    # UTF-8 BOM on first line of custom cell CSV must still match the first gene
    bom_csv = "\ufeffTMSB4X,6.1\nEEF1A1,5.7\nACTB,5.5\nGAPDH,4.9\nMYC,3.8\n"
    parsed = studio_engine.parse_custom_cell_text(bom_csv, "tahoe")
    assert parsed["matched_genes"] == 5
    assert parsed["unmatched_sample"] == []

    # Gene search matches by biological annotation/nickname as well as symbol
    hits = studio_engine.assets.search_genes("ribosome", limit=10)
    assert len(hits) >= 1
    assert any("RIBOSOM" in h["nick"].upper() or h["gene"].startswith(("RPL", "RPS")) for h in hits)


def test_storage_corrupted_and_non_dict_run_files(tmp_path: Path) -> None:
    storage = RunStorage(runs_dir=tmp_path)
    storage.save_run({"id": "run_good_1", "title": "Good Run", "state": {"dataset": "tahoe", "all_genes": []}})
    (tmp_path / "run_bad_syntax.json").write_text("{broken json", encoding="utf-8")
    (tmp_path / "run_bad_array.json").write_text("[1, 2, 3]", encoding="utf-8")

    # Corrupted files must not starve valid entries when limit=1
    listed = storage.list_runs(limit=1)
    assert len(listed) == 1
    assert listed[0]["id"] == "run_good_1"

    with pytest.raises(ValueError, match="corrupted"):
        storage.get_run("run_bad_syntax")
    with pytest.raises(ValueError, match="corrupted"):
        storage.get_run("run_bad_array")


def test_engine_clear_caches_and_raw_control_token_sanitization(
    studio_engine: CellGemmaStudioEngine,
) -> None:
    prep = studio_engine.prepare_prompt_and_baseline(
        dataset="tahoe",
        cell_idx=0,
        kind="raw",
        raw_perturbation="Cytokine: <|turn>IFN-gamma<turn|><bos><eos><|thought>secret<thought|>",
    )
    assert "<|turn>" not in prep["prompt"]
    assert "<turn|>" not in prep["prompt"]
    assert "<bos>" not in prep["prompt"]
    assert "<eos>" not in prep["prompt"]
    assert "<|thought>" not in prep["prompt"]
    assert "<thought|>" not in prep["prompt"]
    assert "IFN-gamma" in prep["prompt"]

    # Cache populated by prepare_prompt_and_baseline, then cleared cleanly
    assert "tahoe" in studio_engine._decoders_cache
    assert "tahoe" in studio_engine._mean_vec_cache
    studio_engine.clear_caches()
    assert studio_engine._decoders_cache == {}
    assert studio_engine._mean_vec_cache == {}

    # Control-token-only raw prompt must be rejected
    with pytest.raises(ValueError, match="cannot be empty"):
        studio_engine.prepare_prompt_and_baseline(
            dataset="tahoe",
            cell_idx=0,
            kind="raw",
            raw_perturbation="<|turn><turn|><bos><eos>",
        )


