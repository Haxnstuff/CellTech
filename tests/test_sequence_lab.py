"""Automated tests for Sequence Lab biophysics, cache-busting headers, and sequence endpoints."""

from __future__ import annotations

from fastapi.testclient import TestClient

from backend.main import app
from backend.sequence_lab import SEQUENCE_PRESETS, analyze_sequences, clean_sequence, revcomp


def test_user_50mers_thermodynamics_and_motifs() -> None:
    preset = next(p for p in SEQUENCE_PRESETS if p["id"] == "user_50mers")
    res = analyze_sequences(preset["strands"], temp_c=37.0, na_mm=150.0, conc_um=1.0)

    assert len(res["strands"]) == 2
    s1, s2 = res["strands"]
    assert s1["length"] == 50 and s1["gc_pct"] == 50.0
    assert s2["length"] == 50 and s2["gc_pct"] == 58.0

    # Heterodimer stems CGGCC and CACAAG detected, low bound fraction at 37C
    het_stems = {h["stem_seq"] for h in res["heterodimers"]}
    assert "CGGCC" in het_stems
    assert "CACAAG" in het_stems
    assert res["equilibrium"]["hetero_pct"] < 1.0

    # Homodimer palindromes detected
    assert any("GCATGC" in h["stem_seq"] for h in res["homodimers_1"])
    assert any("CGATCG" in h["stem_seq"] for h in res["homodimers_2"])

    # Restriction enzyme detection
    s1_enz = {r["name"] for r in s1["motifs"]["restriction_sites"]}
    s2_enz = {r["name"] for r in s2["motifs"]["restriction_sites"]}
    assert "SphI" in s1_enz
    assert "PvuI" in s2_enz


def test_crispr_rna_dna_duplex_high_stability() -> None:
    preset = next(p for p in SEQUENCE_PRESETS if p["id"] == "crispr_myc_guide")
    res = analyze_sequences(preset["strands"], temp_c=37.0, na_mm=150.0, conc_um=1.0)
    assert res["strands"][0]["type"] == "RNA"
    assert res["strands"][1]["type"] == "DNA"
    assert res["heterodimers"][0]["matches"] == 20
    assert res["heterodimers"][0]["tm_c"] > 60.0
    assert res["equilibrium"]["hetero_pct"] > 95.0


def test_hairpin_and_orf_and_sanitizer() -> None:
    preset = next(p for p in SEQUENCE_PRESETS if p["id"] == "molecular_beacon")
    res = analyze_sequences([preset["strands"][0]], temp_c=20.0, na_mm=150.0, conc_um=1.0)
    assert len(res["strands"][0]["hairpins"]) >= 1
    assert res["strands"][0]["hairpins"][0]["stem_len"] >= 6

    orf_res = analyze_sequences([{"name": "ORF", "seq": "ATGAAAGGGTTTTAA"}], temp_c=37.0)
    assert orf_res["strands"][0]["orfs"]["frame_plus_1"] == "MKGF*"
    assert orf_res["strands"][0]["orfs"]["longest_start_orf"]["aa"] == "MKGF*"

    try:
        clean_sequence("5'-ATCGXYZ-3'", "Bad")
        assert False, "Expected ValueError"
    except ValueError as exc:
        assert "X" in str(exc)


def test_sequence_routes_and_no_store_cache_headers() -> None:
    client = TestClient(app)
    r_index = client.get("/")
    assert r_index.status_code == 200
    assert "no-store" in r_index.headers.get("cache-control", "")
    assert "?v=" in r_index.text

    r_js = client.get("/static/js/app.js")
    assert r_js.status_code == 200
    assert "no-store" in r_js.headers.get("cache-control", "")

    r_presets = client.get("/api/sequence/presets")
    assert r_presets.status_code == 200
    assert len(r_presets.json()["presets"]) >= 4

    r_analyze = client.post(
        "/api/sequence/analyze",
        json={
            "strands": [
                {"name": "S1", "seq": "5'- TCCATCGGCCTGACCTACACAAGCGACATATTAGGCATGCAGAGTATCTC -3'"},
                {"name": "S2", "seq": "5'- AGCCTCTTGTGGCCGCGATCGGGGTATCTCTTCATTCTGGTAAGTGCCGG -3'"},
            ],
            "temp_c": 37.0,
            "na_mm": 150.0,
            "conc_um": 1.0,
        },
    )
    assert r_analyze.status_code == 200
    data = r_analyze.json()
    assert data["verdict"]["badge"]
    assert len(data["melting_curve"]) > 10


def test_heterodimer_tm_matches_coupled_midpoint() -> None:
    # Clean non-hairpin 25-bp heteroduplex: Tm must match 50% coupled bound fraction within 0.5 C.
    s1 = "GCTGACCTACACAAGCGACATATTA"
    s2 = revcomp(s1)
    res = analyze_sequences(
        [{"name": "S1", "seq": s1}, {"name": "S2", "seq": s2}],
        temp_c=37.0,
        na_mm=150.0,
        conc_um=1.0,
    )
    assert res["strands"][0]["hairpins"] == []
    assert res["strands"][1]["hairpins"] == []
    iso_tm = res["heterodimers"][0]["tm_c"]

    # Locate the exact coupled 50% heterodimer melting midpoint via fine scan around iso_tm
    at_tm = analyze_sequences(
        [{"name": "S1", "seq": s1}, {"name": "S2", "seq": s2}],
        temp_c=iso_tm,
        na_mm=150.0,
        conc_um=1.0,
    )
    assert 49.0 <= at_tm["equilibrium"]["hetero_pct"] <= 51.0

    # Verify the coupled 50% crossing temperature is within 0.5 C of iso_tm
    lo = analyze_sequences(
        [{"name": "S1", "seq": s1}, {"name": "S2", "seq": s2}],
        temp_c=iso_tm - 0.5,
        na_mm=150.0,
        conc_um=1.0,
    )
    hi = analyze_sequences(
        [{"name": "S1", "seq": s1}, {"name": "S2", "seq": s2}],
        temp_c=iso_tm + 0.5,
        na_mm=150.0,
        conc_um=1.0,
    )
    assert lo["equilibrium"]["hetero_pct"] > 50.0 > hi["equilibrium"]["hetero_pct"]


def test_crispr_myc_guide_exact_pam_and_no_false_primer_dimer_warning() -> None:
    preset = next(p for p in SEQUENCE_PRESETS if p["id"] == "crispr_myc_guide")
    res = analyze_sequences(preset["strands"], temp_c=37.0, na_mm=150.0, conc_um=1.0)

    protospacer = res["strands"][0]["dna"]
    assert protospacer == "GGCTGGGAGGGGGTGCAGCG"
    assert len(protospacer) == 20

    # Non-target strand (5'->3') is revcomp of Strand 2; PAM must sit at exact 0-nt gap 3' of protospacer.
    target_dna = res["strands"][1]["dna"]
    non_target = revcomp(target_dna)
    idx = non_target.find(protospacer)
    assert idx != -1
    pam = non_target[idx + len(protospacer) : idx + len(protospacer) + 3]
    assert len(pam) == 3 and pam[1:] == "GG"

    # Full-length intended duplex must not emit false-positive primer-dimer extension warnings.
    warnings = res["verdict"]["warnings"]
    assert not any("risks primer-dimer extension" in w for w in warnings)
    # RNA strand triggers explicit SantaLucia DNA-equivalent U->T approximation note.
    assert any("SantaLucia" in w and "U->T" in w for w in warnings)

    # Molecular beacon also suppresses false-positive primer-dimer warning and notes hairpin competition.
    beacon = next(p for p in SEQUENCE_PRESETS if p["id"] == "molecular_beacon")
    b_res = analyze_sequences(beacon["strands"], temp_c=37.0, na_mm=150.0, conc_um=1.0)
    assert not any("risks primer-dimer extension" in w for w in b_res["verdict"]["warnings"])
    assert "Competing intramolecular hairpin" in b_res["verdict"]["summary"]


def test_non_palindromic_bsai_revcomp_hpaii_note_and_orf_tiebreak() -> None:
    # BsaI reverse complement GAGACC on '-' strand + HpaII/MspI CCGG site
    res = analyze_sequences(
        [{"name": "MotifProbe", "seq": "5'- AAAAGAGACCTTTCCGGAAA -3'"}],
        temp_c=37.0,
        na_mm=150.0,
        conc_um=1.0,
    )
    sites = {r["name"]: r for r in res["strands"][0]["motifs"]["restriction_sites"]}
    assert "BsaI" in sites
    assert sites["BsaI"]["strand"] == "-"
    assert sites["BsaI"]["positions_1b"] == [5]
    assert sites["BsaI"]["hits"] == [{"pos_1b": 5, "strand": "-"}]

    assert "HpaII / MspI" in sites
    assert sites["HpaII / MspI"]["note"] == "4-bp CCGG (HpaII CpG-methylation-sensitive; MspI insensitive)"

    # ORF tie-break: 5-aa unterminated ORF (MKGFA, len=5) must beat 4-aa stop-terminated ORF (MAAA*, len=5 with '*')
    # Frame +1: ATG GCT GCT GCT TAA (MAAA*, 4 aa)
    # Frame +2 (shifted by 1): let's place MAAA* in frame +1 and MKGFA (unterminated 5 aa) later in frame +1
    seq_orf = "ATGGCTGCTGCTTAAATGAAAGGCTTTGCT"  # MAAA* (4 aa) followed by MKGFA (5 aa)
    orf_res = analyze_sequences([{"name": "TieBreak", "seq": seq_orf}], temp_c=37.0)
    longest = orf_res["strands"][0]["orfs"]["longest_start_orf"]
    assert longest["aa"] == "MKGFA"
    assert longest["length_aa"] == 5

    # Preset rename check
    p50 = next(p for p in SEQUENCE_PRESETS if p["id"] == "user_50mers")
    assert p50["name"] == "50-mer Probe Pair (Palindrome Competition)"


def test_chimeric_dna_rna_mw_and_long_sequence_mass_conservation() -> None:
    # Mixed DNA/RNA strand uses RNA_MW/RNA_EPS for U rather than fallback constants
    res = analyze_sequences([{"name": "Chimera", "seq": "ATGCAUGCATGC"}], temp_c=37.0)
    s0 = res["strands"][0]
    assert s0["type"] == "Mixed DNA/RNA"
    # Exact check: 3*A + 3*C + 3*G + 2*T + 1*U
    expected_mw = round(3 * 313.21 + 3 * 289.18 + 3 * 329.21 + 2 * 304.20 + 1 * 306.17 - 61.96, 1)
    assert s0["mw_da"] == expected_mw
    expected_eps = 3 * 15400 + 3 * 7400 + 3 * 11500 + 2 * 8700 + 1 * 9900
    assert s0["eps260"] == expected_eps

    # Long 400-nt sequence preserves mass conservation across every melting curve point
    long_a = ("ATCGATCGCTAG" * 34)[:400]
    long_b = ("CTAGCGATCGAT" * 34)[:400]
    long_res = analyze_sequences([{"name": "L1", "seq": long_a}, {"name": "L2", "seq": long_b}], temp_c=37.0)
    for pt in long_res["melting_curve"]:
        s1_sum = pt["free1_pct"] + pt["hairpin1_pct"] + pt["hetero_pct"] + pt["homo1_pct"]
        s2_sum = pt["free2_pct"] + pt["hairpin2_pct"] + pt["hetero_pct"] + pt["homo2_pct"]
        assert abs(s1_sum - 100.0) <= 0.2
        assert abs(s2_sum - 100.0) <= 0.2

