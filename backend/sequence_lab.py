"""Deterministic DNA/RNA nearest-neighbor biophysics, folding, motif, and ORF engine."""

from __future__ import annotations

import math
import re
from typing import Any

# SantaLucia (1998/2004) Unified DNA Nearest-Neighbor Parameters (dH kcal/mol, dS cal/(mol*K))
DNA_NN: dict[str, tuple[float, float]] = {
    "AA": (-7.9, -22.2), "TT": (-7.9, -22.2),
    "AT": (-7.2, -20.4),
    "TA": (-7.2, -21.3),
    "CA": (-8.5, -22.7), "TG": (-8.5, -22.7),
    "GT": (-8.4, -22.4), "AC": (-8.4, -22.4),
    "CT": (-7.8, -21.0), "AG": (-7.8, -21.0),
    "GA": (-8.2, -22.2), "TC": (-8.2, -22.2),
    "CG": (-10.6, -27.2),
    "GC": (-9.8, -24.4),
    "GG": (-8.0, -19.9), "CC": (-8.0, -19.9),
}

# Peyret et al. (1999) stabilizing G.G mismatch flanked by GC/CG
GG_MISMATCH_NN: dict[tuple[str, str], tuple[float, float]] = {
    ("CG", "GG"): (-4.9, -15.3),
    ("GC", "GG"): (-6.0, -15.8),
    ("GG", "CG"): (-6.0, -15.8),
    ("GG", "GC"): (-4.9, -15.3),
}

# Average internal 1x1 mismatch penalties (approx SantaLucia 2004)
MISMATCH_PENALTY: dict[frozenset[str], tuple[float, float]] = {
    frozenset({"G", "T"}): (-1.0, -4.0),
    frozenset({"G", "G"}): (-1.5, -5.5),
    frozenset({"A", "C"}): (2.0, 2.0),
    frozenset({"C", "T"}): (2.5, 3.0),
    frozenset({"A", "G"}): (1.2, 0.5),
    frozenset({"T", "T"}): (1.5, 1.0),
    frozenset({"C", "C"}): (3.0, 4.0),
    frozenset({"A", "A"}): (2.2, 2.5),
}

LOOP_PENALTY_37C: dict[int, float] = {
    3: 3.5, 4: 3.5, 5: 3.3, 6: 4.0, 7: 4.2, 8: 4.3, 9: 4.5,
}

DNA_MW = {"A": 313.21, "T": 304.20, "C": 289.18, "G": 329.21}
RNA_MW = {"A": 329.21, "U": 306.17, "C": 305.18, "G": 345.21}
DNA_EPS = {"A": 15400, "T": 8700, "C": 7400, "G": 11500}
RNA_EPS = {"A": 15400, "U": 9900, "C": 7200, "G": 11500}

RESTRICTION_ENZYMES: list[tuple[str, str, str]] = [
    ("EcoRI", "GAATTC", "6-bp palindrome (5'-G|AATTC)"),
    ("BamHI", "GGATCC", "6-bp palindrome (5'-G|GATCC)"),
    ("HindIII", "AAGCTT", "6-bp palindrome (5'-A|AGCTT)"),
    ("SphI", "GCATGC", "6-bp palindrome (5'-GCATG|C)"),
    ("PvuI", "CGATCG", "6-bp palindrome (5'-CGAT|CG)"),
    ("NotI", "GCGGCCGC", "8-bp rare cutter (5'-GC|GGCCGC)"),
    ("XhoI", "CTCGAG", "6-bp palindrome (5'-C|TCGAG)"),
    ("NdeI", "CATATG", "6-bp palindrome (5'-CA|TATG)"),
    ("EcoRV", "GATATC", "6-bp blunt cutter (5'-GAT|ATC)"),
    ("PstI", "CTGCAG", "6-bp palindrome (5'-CTGCA|G)"),
    ("KpnI", "GGTACC", "6-bp palindrome (5'-GGTAC|C)"),
    ("SacI", "GAGCTC", "6-bp palindrome (5'-GAGCT|C)"),
    ("SalI", "GTCGAC", "6-bp palindrome (5'-G|TCGAC)"),
    ("BglII", "AGATCT", "6-bp palindrome (5'-A|GATCT)"),
    ("XbaI", "TCTAGA", "6-bp palindrome (5'-T|CTAGA)"),
    ("NcoI", "CCATGG", "6-bp palindrome (5'-C|CATGG)"),
    ("BsaI", "GGTCTC", "Type IIS Golden Gate recognition"),
    ("BsmBI", "CGTCTC", "Type IIS Golden Gate recognition"),
    ("HpaII / MspI", "CCGG", "4-bp CCGG (HpaII CpG-methylation-sensitive; MspI insensitive)"),
    ("HaeIII", "GGCC", "4-bp blunt cutter"),
    ("TaqI", "TCGA", "4-bp palindrome"),
]

CODON_TABLE: dict[str, str] = {
    "TTT": "F", "TTC": "F", "TTA": "L", "TTG": "L",
    "CTT": "L", "CTC": "L", "CTA": "L", "CTG": "L",
    "ATT": "I", "ATC": "I", "ATA": "I", "ATG": "M",
    "GTT": "V", "GTC": "V", "GTA": "V", "GTG": "V",
    "TCT": "S", "TCC": "S", "TCA": "S", "TCG": "S",
    "CCT": "P", "CCC": "P", "CCA": "P", "CCG": "P",
    "ACT": "T", "ACC": "T", "ACA": "T", "ACG": "T",
    "GCT": "A", "GCC": "A", "GCA": "A", "GCG": "A",
    "TAT": "Y", "TAC": "Y", "TAA": "*", "TAG": "*",
    "CAT": "H", "CAC": "H", "CAA": "Q", "CAG": "Q",
    "AAT": "N", "AAC": "N", "AAA": "K", "AAG": "K",
    "GAT": "D", "GAC": "D", "GAA": "E", "GAG": "E",
    "TGT": "C", "TGC": "C", "TGA": "*", "TGG": "W",
    "CGT": "R", "CGC": "R", "CGA": "R", "CGG": "R",
    "AGT": "S", "AGC": "S", "AGA": "R", "AGG": "R",
    "GGT": "G", "GGC": "G", "GGA": "G", "GGG": "G",
}

SEQUENCE_PRESETS: list[dict[str, Any]] = [
    {
        "id": "user_50mers",
        "name": "50-mer Probe Pair (Palindrome Competition)",
        "description": "Two 50-nt non-complementary DNA strands containing competing SphI (GCATGC) and PvuI (CGATCG) homodimer palindromes.",
        "temp_c": 37.0,
        "na_mm": 150.0,
        "conc_um": 1.0,
        "target_gene": "",
        "strands": [
            {"name": "Strand 1 (50-mer)", "seq": "5'- TCCATCGGCCTGACCTACACAAGCGACATATTAGGCATGCAGAGTATCTC -3'"},
            {"name": "Strand 2 (50-mer)", "seq": "5'- AGCCTCTTGTGGCCGCGATCGGGGTATCTCTTCATTCTGGTAAGTGCCGG -3'"},
        ],
    },
    {
        "id": "crispr_myc_guide",
        "name": "CRISPR MYC sgRNA + Target DNA",
        "description": "20-nt MYC exon-2 sgRNA spacer hybridized against its complementary genomic target DNA strand with an immediate 0-nt-gap NGG (GGG) PAM directly 3' of the protospacer.",
        "temp_c": 37.0,
        "na_mm": 150.0,
        "conc_um": 1.0,
        "target_gene": "MYC",
        "strands": [
            {"name": "MYC sgRNA Spacer (RNA)", "seq": "5'- GGCUGGGAGGGGGUGCAGCG -3'"},
            {"name": "MYC Genomic Target + PAM", "seq": "5'- ACCCCCGCTGCACCCCCTCCCAGCC -3'"},
        ],
    },
    {
        "id": "antisense_duplex",
        "name": "Antisense 25-bp Duplex",
        "description": "High-affinity 25-mer antisense oligonucleotide paired with its exact complementary sense target.",
        "temp_c": 37.0,
        "na_mm": 150.0,
        "conc_um": 1.0,
        "target_gene": "CALR",
        "strands": [
            {"name": "Antisense ASO", "seq": "5'- GCTGACCTACACAAGCGACATATTA -3'"},
            {"name": "Sense Target", "seq": "5'- TAATATGTCGCTTGTGTAGGTCAGC -3'"},
        ],
    },
    {
        "id": "molecular_beacon",
        "name": "Molecular Beacon Hairpin",
        "description": "Self-folding 30-nt stem-loop molecular beacon competing with an open complementary target oligo (intramolecular hairpin competition lowers the coupled melting midpoint below the isolated duplex Tm).",
        "temp_c": 37.0,
        "na_mm": 150.0,
        "conc_um": 1.0,
        "target_gene": "TP53",
        "strands": [
            {"name": "Beacon Hairpin", "seq": "5'- GCGAGCACTTTGTGATGCGATATTGCTCGC -3'"},
            {"name": "Target Oligo", "seq": "5'- ATATCGCATCACAAAGT -3'"},
        ],
    },
    {
        "id": "primer_dimer_trap",
        "name": "3' Primer-Dimer Trap",
        "description": "PCR forward and reverse primers sharing an 8-bp 3'-terminal complementary overlap prone to polymerase extension.",
        "temp_c": 37.0,
        "na_mm": 50.0,
        "conc_um": 0.5,
        "target_gene": "MDM2",
        "strands": [
            {"name": "Fwd Primer", "seq": "5'- ACTGCTAGTGACCTACGCGTACGT -3'"},
            {"name": "Rev Primer", "seq": "5'- CGTTAGTCAGGATCCAACGTACGC -3'"},
        ],
    },
]

R_KCAL = 0.0019872


def clean_sequence(raw: str, name: str = "Strand") -> dict[str, str]:
    """Strips 5'/3' markers, whitespace, digits, FASTA headers; validates ACGTU."""
    lines = [ln.strip() for ln in str(raw or "").splitlines() if ln.strip() and not ln.strip().startswith(">")]
    joined = " ".join(lines).upper()
    joined = re.sub(r"[53]\s*['\u2032]?\s*[-:]?", "", joined)
    joined = re.sub(r"[-:]?\s*[53]\s*['\u2032]?", "", joined)
    cleaned = re.sub(r"[\s0-9\-\.\|]+", "", joined)
    if not cleaned:
        raise ValueError(f"{name}: sequence is empty.")
    invalid = sorted({ch for ch in cleaned if ch not in "ACGTU"})
    if invalid:
        raise ValueError(
            f"{name}: unsupported base character(s) {', '.join(invalid)}. Only A, C, G, T, U are allowed."
        )
    if len(cleaned) > 1200:
        raise ValueError(f"{name}: sequence length {len(cleaned)} exceeds maximum 1,200 nt.")
    has_u = "U" in cleaned
    has_t = "T" in cleaned
    seq_type = "RNA" if has_u and not has_t else ("Mixed DNA/RNA" if has_u and has_t else "DNA")
    dna_equiv = cleaned.replace("U", "T")
    return {"name": name, "seq": cleaned, "dna": dna_equiv, "type": seq_type}


_DNA_COMP_TRANS = str.maketrans("ACGT", "TGCA")


def revcomp(dna: str, as_rna: bool = False) -> str:
    rc = dna.translate(_DNA_COMP_TRANS)[::-1]
    return rc.replace("T", "U") if as_rna else rc


def wc_match(a: str, b: str) -> bool:
    return (a == "A" and b == "T") or (a == "T" and b == "A") or (a == "C" and b == "G") or (a == "G" and b == "C")


def _stem_dh_ds(stem_dna: str, is_self_comp: bool = False) -> tuple[float, float, int]:
    dH = 0.2
    dS = -5.7 + (-1.4 if is_self_comp else 0.0)
    if stem_dna[0] in "AT":
        dH += 2.2
        dS += 6.9
    if stem_dna[-1] in "AT":
        dH += 2.2
        dS += 6.9
    for i in range(len(stem_dna) - 1):
        h, s = DNA_NN[stem_dna[i : i + 2]]
        dH += h
        dS += s
    return dH, dS, len(stem_dna) - 1


def _duplex_thermo(
    dH: float,
    dS: float,
    n_steps: int,
    temp_c: float,
    na_mm: float,
    conc_um: float,
    is_homo: bool = False,
) -> dict[str, Any]:
    na_m = max(1e-4, na_mm / 1000.0)
    dS_salt = dS + 0.368 * max(0, n_steps) * math.log(na_m)
    T = temp_c + 273.15
    dG = dH - T * (dS_salt / 1000.0)
    # Clamp exponent to avoid overflow
    arg = max(-80.0, min(80.0, dG / (R_KCAL * T)))
    kd_m = math.exp(arg)
    tau_s = 1.0 / max(1e-18, 1e6 * kd_m)

    # Bimolecular Tm for equal per-strand concentration [S1]_0 = [S2]_0 = ct_m:
    # Total strand concentration C_total = 2 * ct_m, so the heterodimer midpoint
    # C_total / 4 = ct_m / 2 aligns Tm with the 50% bound point on the coupled curve.
    # For a homodimer (2 S <-> S2), the 50% bound midpoint uses ct_m directly.
    ct_m = max(1e-12, conc_um * 1e-6)
    c_eff = ct_m if is_homo else (ct_m / 2.0)
    denom = dS_salt + 1.9872 * math.log(c_eff)
    tm_c = (dH * 1000.0 / denom - 273.15) if denom < -1e-6 else -273.15

    return {
        "dH": round(dH, 2),
        "dS": round(dS_salt, 2),
        "dG": round(dG, 2),
        "kd_um": kd_m * 1e6,
        "kd_display": _fmt_kd(kd_m),
        "tau_s": tau_s,
        "tau_display": _fmt_tau(tau_s),
        "tm_c": round(max(-50.0, min(140.0, tm_c)), 1),
        "n_steps": n_steps,
        "_dH": dH,
        "_dS_salt": dS_salt,
    }


def _fmt_kd(kd_m: float) -> str:
    if kd_m < 1e-12:
        return f"{kd_m * 1e15:.1f} fM"
    if kd_m < 1e-9:
        return f"{kd_m * 1e12:.1f} pM"
    if kd_m < 1e-6:
        return f"{kd_m * 1e9:.1f} nM"
    if kd_m < 1e-3:
        return f"{kd_m * 1e6:.1f} µM"
    if kd_m < 1.0:
        return f"{kd_m * 1e3:.1f} mM"
    return f"{kd_m:.2f} M"


def _fmt_tau(tau_s: float) -> str:
    if tau_s < 1e-6:
        return f"{tau_s * 1e9:.0f} ns"
    if tau_s < 1e-3:
        return f"{tau_s * 1e6:.0f} µs"
    if tau_s < 1.0:
        return f"{tau_s * 1e3:.1f} ms"
    if tau_s < 60.0:
        return f"{tau_s:.1f} s"
    if tau_s < 3600.0:
        return f"{tau_s / 60.0:.1f} min"
    return f"{tau_s / 3600.0:.1f} hr"


def _scan_hairpins(dna: str, temp_c: float, na_mm: float, display_seq: str) -> list[dict[str, Any]]:
    n = len(dna)
    if n < 11:
        return []
    na_m = max(1e-4, na_mm / 1000.0)
    log_na = math.log(na_m)
    T = temp_c + 273.15
    comp_dna = dna.translate(_DNA_COMP_TRANS)
    candidates: list[dict[str, Any]] = []

    # Expand outward from every valid loop [ls .. le] (3 <= loop_len <= 28):
    # O(n * 26) instead of O(n^2) while finding every maximal stem of length >= 4.
    for ls in range(4, n - 6):
        max_loop = min(28, n - 4 - ls)
        for loop_len in range(3, max_loop + 1):
            le = ls + loop_len - 1
            # If loop >= 5 and inner bases match, the inward extension belongs to loop_len - 2
            if loop_len >= 5 and comp_dna[ls] == dna[le]:
                continue
            k = 0
            left = ls - 1
            right = le + 1
            while left >= 0 and right < n and comp_dna[left] == dna[right]:
                k += 1
                left -= 1
                right += 1
            if k < 4:
                continue

            i = ls - k
            j = le + k
            stem = dna[i : i + k]
            dH = 0.0
            dS = 0.0
            for idx in range(k - 1):
                h, s = DNA_NN[stem[idx : idx + 2]]
                dH += h
                dS += s
            if stem[0] in "AT":
                dH += 2.2
                dS += 6.9
            if stem[-1] in "AT":
                dH += 2.2
                dS += 6.9
            dS_salt = dS + 0.368 * (k - 1) * log_na
            stem_dg = dH - T * (dS_salt / 1000.0)

            if loop_len in LOOP_PENALTY_37C:
                lp37 = LOOP_PENALTY_37C[loop_len]
            else:
                lp37 = 4.5 + 1.75 * R_KCAL * 310.15 * math.log(loop_len / 9.0)
            lp_T = lp37 * (T / 310.15)
            total_dg = stem_dg + lp_T
            eff_ds = dS_salt - (lp37 * 1000.0 / 310.15)
            tm_c = (dH * 1000.0 / eff_ds - 273.15) if eff_ds < -1e-6 else -273.15

            candidates.append({
                "stem_5to3": display_seq[i : i + k],
                "stem_3to5_arm": display_seq[j - k + 1 : j + 1],
                "loop": display_seq[i + k : j - k + 1],
                "stem_len": k,
                "loop_len": loop_len,
                "start_1b": i + 1,
                "end_1b": j + 1,
                "dG": round(total_dg, 2),
                "tm_c": round(max(-50.0, min(140.0, tm_c)), 1),
                "_dH": dH,
                "_dS_eff": eff_ds,
            })

    # Deduplicate overlapping hairpins by keeping best per (center)
    candidates.sort(key=lambda x: x["dG"])
    kept: list[dict[str, Any]] = []
    used_spans: list[tuple[int, int]] = []
    for c in candidates:
        s0, e0 = c["start_1b"], c["end_1b"]
        overlap = any(not (e0 < s1 + 2 or s0 > e1 - 2) for s1, e1 in used_spans)
        if not overlap:
            kept.append(c)
            used_spans.append((s0, e0))
        if len(kept) >= 5:
            break
    return kept


def _scan_motifs(dna: str) -> dict[str, Any]:
    enzymes_found: list[dict[str, Any]] = []
    for name, site, note in RESTRICTION_ENZYMES:
        rc_site = revcomp(site)
        fwd_pos = [m.start() + 1 for m in re.finditer(f"(?={site})", dna)]
        if rc_site == site:
            if fwd_pos:
                enzymes_found.append({
                    "name": name,
                    "site": site,
                    "strand": "+/-",
                    "positions_1b": fwd_pos,
                    "hits": [{"pos_1b": p, "strand": "+/-"} for p in fwd_pos],
                    "note": note,
                })
        else:
            rev_pos = [m.start() + 1 for m in re.finditer(f"(?={rc_site})", dna)]
            if fwd_pos or rev_pos:
                if fwd_pos and rev_pos:
                    strand = "+/-"
                    site_label = f"{site} (+)/{rc_site} (-)"
                elif fwd_pos:
                    strand = "+"
                    site_label = f"{site} (+)"
                else:
                    strand = "-"
                    site_label = f"{rc_site} (-)"
                hits = sorted(
                    [{"pos_1b": p, "strand": "+"} for p in fwd_pos]
                    + [{"pos_1b": p, "strand": "-"} for p in rev_pos],
                    key=lambda h: (h["pos_1b"], h["strand"]),
                )
                enzymes_found.append({
                    "name": name,
                    "site": site_label,
                    "canonical_site": site,
                    "revcomp_site": rc_site,
                    "strand": strand,
                    "positions_1b": sorted(fwd_pos + rev_pos),
                    "positions_plus_1b": fwd_pos,
                    "positions_minus_1b": rev_pos,
                    "hits": hits,
                    "note": f"{note} (5'-{site} on + / 5'-{rc_site} on -)",
                })

    pams_fwd = [m.start() + 1 for m in re.finditer(r"(?=[ACGT]GG)", dna)]
    pams_rev = [m.start() + 1 for m in re.finditer(r"(?=CC[ACGT])", dna)]
    cpg_count = len(re.findall(r"(?=CG)", dna))
    gc_runs = len(re.findall(r"[GC]{5,}", dna))

    return {
        "restriction_sites": enzymes_found,
        "cas9_ngg_pams": len(pams_fwd) + len(pams_rev),
        "cpg_dinucleotides": cpg_count,
        "gc_clamps_5plus": gc_runs,
    }


def _translate_frame(dna: str, frame: int) -> str:
    aa: list[str] = []
    for i in range(frame, len(dna) - 2, 3):
        aa.append(CODON_TABLE.get(dna[i : i + 3], "X"))
    return "".join(aa)


def _scan_orfs(dna: str) -> dict[str, Any]:
    rc = revcomp(dna)
    frames: list[dict[str, Any]] = []
    best_orf: dict[str, Any] | None = None

    for strand_label, seq in (("+", dna), ("-", rc)):
        for f in range(3):
            prot = _translate_frame(seq, f)
            # Find longest ORF (ATG..stop or open span between stops)
            for m in re.finditer(r"M[^*]*\*?", prot):
                orf_aa = m.group(0)
                orf_len = len(orf_aa.rstrip("*"))
                if best_orf is None or orf_len > best_orf["length_aa"]:
                    best_orf = {
                        "frame": f"{strand_label}{f + 1}",
                        "aa": orf_aa,
                        "length_aa": orf_len,
                    }
            frames.append({
                "frame": f"{strand_label}{f + 1}",
                "aa": prot,
            })

    return {
        "frame_plus_1": frames[0]["aa"] if frames else "",
        "all_frames": frames,
        "longest_start_orf": best_orf,
    }


def _scan_dimers(
    seq_a_dna: str,
    seq_b_dna: str,
    disp_a: str,
    disp_b: str,
    name_a: str,
    name_b: str,
    is_homo: bool,
    temp_c: float,
    na_mm: float,
    conc_um: float,
) -> list[dict[str, Any]]:
    """Finds top ungapped Watson-Crick stems & mismatch-tolerant local duplexes."""
    b_rev_dna = seq_b_dna[::-1]
    comp_b_rev = b_rev_dna.translate(_DNA_COMP_TRANS)
    len_a = len(seq_a_dna)
    len_b = len(seq_b_dna)
    if len_a < 4 or len_b < 4:
        return []

    motifs: list[dict[str, Any]] = []
    seen_keys: set[tuple[int, int, str]] = set()

    def _build_seg(i_start: int, i_end: int, offset: int) -> list[tuple[int, int, str, str, bool]]:
        return [
            (ii, ii - offset, seq_a_dna[ii], b_rev_dna[ii - offset], seq_a_dna[ii] == comp_b_rev[ii - offset])
            for ii in range(i_start, i_end)
        ]

    # Single-pass scan per diagonal using direct complement comparison (avoids allocating
    # millions of pair tuples on long 1,200-nt strands).
    for offset in range(-(len_b - 4), len_a - 3):
        i0 = offset if offset > 0 else 0
        i1 = len_a if len_a < len_b + offset else len_b + offset
        ov = i1 - i0
        if ov < 4:
            continue

        sub_a = seq_a_dna[i0:i1]
        sub_cb = comp_b_rev[i0 - offset : i1 - offset]

        run_start = -1
        best_score = 0.0
        best_s = 0
        best_e = 0
        cur = 0.0
        cur_start = 0

        for idx in range(ov):
            ca = sub_a[idx]
            if ca == sub_cb[idx]:
                if run_start == -1:
                    run_start = idx
                val = 1.6 if (ca == "G" or ca == "C") else 0.9
            else:
                if run_start != -1:
                    if idx - run_start >= 4:
                        _append_motif(
                            motifs, seen_keys, _build_seg(i0 + run_start, i0 + idx, offset),
                            seq_a_dna, seq_b_dna, disp_a, disp_b,
                            name_a, name_b, offset, is_homo, temp_c, na_mm, conc_um,
                        )
                    run_start = -1
                val = -1.5

            nxt = cur + val
            if nxt > 0.0:
                if cur == 0.0:
                    cur_start = idx
                cur = nxt
                if cur > best_score:
                    best_score = cur
                    best_s = cur_start
                    best_e = idx + 1
            else:
                cur = 0.0

        if run_start != -1 and ov - run_start >= 4:
            _append_motif(
                motifs, seen_keys, _build_seg(i0 + run_start, i0 + ov, offset),
                seq_a_dna, seq_b_dna, disp_a, disp_b,
                name_a, name_b, offset, is_homo, temp_c, na_mm, conc_um,
            )

        if best_score >= 6.5 and (best_e - best_s) >= 6:
            s0, s1 = best_s, best_e
            while s0 < s1 and sub_a[s0] != sub_cb[s0]:
                s0 += 1
            while s1 > s0 and sub_a[s1 - 1] != sub_cb[s1 - 1]:
                s1 -= 1
            if s1 - s0 >= 6:
                seg = _build_seg(i0 + s0, i0 + s1, offset)
                if any(not x[4] for x in seg):
                    _append_motif(
                        motifs, seen_keys, seg, seq_a_dna, seq_b_dna, disp_a, disp_b,
                        name_a, name_b, offset, is_homo, temp_c, na_mm, conc_um,
                    )

    motifs.sort(key=lambda m: (m["dG"], -m["matches"]))
    return motifs[:6]


def _append_motif(
    motifs: list[dict[str, Any]],
    seen_keys: set[tuple[int, int, str]],
    seg: list[tuple[int, int, str, str, bool]],
    seq_a_dna: str,
    seq_b_dna: str,
    disp_a: str,
    disp_b: str,
    name_a: str,
    name_b: str,
    offset: int,
    is_homo: bool,
    temp_c: float,
    na_mm: float,
    conc_um: float,
) -> None:
    stem_a = "".join(x[2] for x in seg)
    stem_b_rev = "".join(x[3] for x in seg)
    mismatches = sum(1 for x in seg if not x[4])

    # Compute exact NN thermodynamics
    if mismatches == 0:
        # Check palindromic self-complementarity
        is_self = is_homo and (stem_a == revcomp(stem_a))
        dH, dS, n_steps = _stem_dh_ds(stem_a, is_self_comp=is_self)
    else:
        is_self = is_homo and (stem_a == stem_b_rev[::-1])
        dH = 0.2
        dS = -5.7 + (-1.4 if is_self else 0.0)
        if stem_a[0] in "AT":
            dH += 2.2
            dS += 6.9
        if stem_a[-1] in "AT":
            dH += 2.2
            dS += 6.9
        n_steps = len(stem_a) - 1
        for k in range(n_steps):
            din_a = stem_a[k : k + 2]
            din_b = stem_b_rev[k : k + 2]
            if seg[k][4] and seg[k + 1][4]:
                h, s = DNA_NN[din_a]
                dH += h
                dS += s
            elif (din_a, din_b) in GG_MISMATCH_NN:
                h, s = GG_MISMATCH_NN[(din_a, din_b)]
                dH += h
                dS += s
            else:
                # Penalize non-WC step based on mismatched bases
                mm_pair = frozenset({seg[k][2], seg[k][3]}) if not seg[k][4] else frozenset({seg[k + 1][2], seg[k + 1][3]})
                h, s = MISMATCH_PENALTY.get(mm_pair, (1.8, 1.5))
                dH += h
                dS += s

    thermo = _duplex_thermo(dH, dS, n_steps, temp_c, na_mm, conc_um, is_homo=is_homo)

    # Build full aligned display strings with context padding
    a_s = seg[0][0]
    a_e = seg[-1][0]
    b_rev_s = seg[0][1]
    b_rev_e = seg[-1][1]
    key = (offset, a_s, stem_a)
    if key in seen_keys:
        return
    seen_keys.add(key)

    len_a = len(seq_a_dna)
    len_b = len(seq_b_dna)
    b_rev_disp = disp_b[::-1]
    min_i = min(0, offset)
    max_i = max(len_a, len_b + offset)

    # Compact window around full overlap (max 64 cols for clean monospace display)
    win_start = max(min_i, a_s - 12)
    win_end = min(max_i, a_e + 13)

    line_top: list[str] = []
    line_mid: list[str] = []
    line_bot: list[str] = []
    for idx in range(win_start, win_end):
        ca = disp_a[idx] if 0 <= idx < len_a else " "
        j = idx - offset
        cb = b_rev_disp[j] if 0 <= j < len_b else " "
        in_core = a_s <= idx <= a_e
        if ca != " " and cb != " ":
            ca_d = ca.replace("U", "T")
            cb_d = cb.replace("U", "T")
            if wc_match(ca_d, cb_d):
                line_mid.append("|" if in_core else ":")
            elif ca_d == "G" and cb_d == "G" and in_core:
                line_mid.append("·")
            elif in_core:
                line_mid.append("x")
            else:
                line_mid.append(" ")
        else:
            line_mid.append(" ")
        line_top.append(ca)
        line_bot.append(cb)

    # Convert b_rev indices back to 5'->3' 1-based indices on strand B
    b_5to3_start = len_b - b_rev_e
    b_5to3_end = len_b - b_rev_s
    touches_3p_a = (a_e == len_a - 1) and (seg[-1][4] and seg[-2][4])
    touches_3p_b = (b_5to3_end == len_b) and (seg[0][4] and seg[1][4])

    motifs.append({
        "pair_label": f"{name_a} · {name_b}",
        "stem_seq": disp_a[a_s : a_e + 1],
        "length": len(stem_a),
        "matches": len(stem_a) - mismatches,
        "mismatches": mismatches,
        "gc_pct": round(100.0 * sum(1 for ch in stem_a if ch in "GC") / len(stem_a), 1),
        "a_range_1b": [a_s + 1, a_e + 1],
        "b_range_1b": [b_5to3_start, b_5to3_end],
        "touches_3prime": touches_3p_a or touches_3p_b,
        "offset": offset,
        "align_top": ("..." if win_start > min_i else "5'-") + "".join(line_top) + ("..." if win_end < max_i else "-3'"),
        "align_mid": "   " + "".join(line_mid),
        "align_bot": ("..." if win_start > min_i else "3'-") + "".join(line_bot) + ("..." if win_end < max_i else "-5'"),
        **thermo,
    })


def _solve_coupled_at_temp(
    temp_c: float,
    conc_um: float,
    het_list: list[dict[str, Any]],
    hom1_list: list[dict[str, Any]],
    hom2_list: list[dict[str, Any]],
    hp1_list: list[dict[str, Any]],
    hp2_list: list[dict[str, Any]],
) -> dict[str, float]:
    """Solves coupled monomer/hairpin/homodimer/heterodimer equilibria in log-concentration space.

    Log-space Newton eliminates overflow/underflow even on 400-1200 bp high-affinity duplexes
    (K >> 1e30 M^-1) and guarantees exact mass conservation across 0..100 C.
    """
    T = temp_c + 273.15
    c_tot = max(1e-12, conc_um * 1e-6)
    ln_c = math.log(c_tot)

    def _lse(vals: list[float]) -> float:
        m = max(vals)
        if m == -math.inf:
            return -math.inf
        return m + math.log(sum(math.exp(v - m) for v in vals))

    def _sum_log_K(items: list[dict[str, Any]]) -> float:
        if not items:
            return -math.inf
        logs = []
        for it in items:
            dG = it["_dH"] - T * (it["_dS_salt"] / 1000.0)
            logs.append(max(-300.0, min(300.0, -dG / (R_KCAL * T))))
        return _lse(logs)

    def _hp_log_K(items: list[dict[str, Any]]) -> float:
        if not items:
            return -math.inf
        best = items[0]
        dG = best["_dH"] - T * (best["_dS_eff"] / 1000.0)
        return max(-300.0, min(300.0, -dG / (R_KCAL * T)))

    lK12 = _sum_log_K(het_list[:2])
    lK11 = _sum_log_K(hom1_list[:1])
    lK22 = _sum_log_K(hom2_list[:1])
    lKh1 = _hp_log_K(hp1_list)
    lKh2 = _hp_log_K(hp2_list)

    # ln(1 + Kh) via log-sum-exp(0, lKh)
    la1 = _lse([0.0, lKh1]) if lKh1 > -math.inf else 0.0
    la2 = _lse([0.0, lKh2]) if lKh2 > -math.inf else 0.0
    l2K11 = (math.log(2.0) + lK11) if lK11 > -math.inf else -math.inf
    l2K22 = (math.log(2.0) + lK22) if lK22 > -math.inf else -math.inf

    # Good initial guess in log-concentration space
    u = ln_c - la1
    v = ln_c - la2
    if l2K11 > -math.inf:
        u = min(u, 0.5 * (ln_c - l2K11))
    if l2K22 > -math.inf:
        v = min(v, 0.5 * (ln_c - l2K22))
    if lK12 > -math.inf:
        uv_het = 0.5 * (ln_c - lK12)
        u = min(u, uv_het)
        v = min(v, uv_het)

    for _ in range(60):
        t1_m = la1 + u
        t1_h = (l2K11 + 2.0 * u) if l2K11 > -math.inf else -math.inf
        t1_d = (lK12 + u + v) if lK12 > -math.inf else -math.inf
        S1 = _lse([t1_m, t1_h, t1_d])
        f1 = S1 - ln_c

        t2_m = la2 + v
        t2_h = (l2K22 + 2.0 * v) if l2K22 > -math.inf else -math.inf
        t2_d = t1_d
        S2 = _lse([t2_m, t2_h, t2_d])
        f2 = S2 - ln_c

        if abs(f1) + abs(f2) < 1e-12:
            break

        w1_m = math.exp(t1_m - S1)
        w1_h = math.exp(t1_h - S1) if t1_h > -math.inf else 0.0
        w1_d = math.exp(t1_d - S1) if t1_d > -math.inf else 0.0

        w2_m = math.exp(t2_m - S2)
        w2_h = math.exp(t2_h - S2) if t2_h > -math.inf else 0.0
        w2_d = math.exp(t2_d - S2) if t2_d > -math.inf else 0.0

        j11 = w1_m + 2.0 * w1_h + w1_d
        j12 = w1_d
        j21 = w2_d
        j22 = w2_m + 2.0 * w2_h + w2_d
        det = j11 * j22 - j12 * j21

        if det < 1e-12:
            # Degenerate 100% heterodimer limit: satisfy u + v = ln_c - lK12 cleanly
            step = -0.5 * (f1 + f2) * 0.5
            u += max(-8.0, min(8.0, step))
            v += max(-8.0, min(8.0, step))
        else:
            du = -(j22 * f1 - j12 * f2) / det
            dv = -(-j21 * f1 + j11 * f2) / det
            step_scale = min(1.0, 8.0 / max(1e-12, abs(du), abs(dv)))
            u += du * step_scale
            v += dv * step_scale

    # Compute exact normalized species fractions
    t1_m = la1 + u
    t1_h = (l2K11 + 2.0 * u) if l2K11 > -math.inf else -math.inf
    t1_d = (lK12 + u + v) if lK12 > -math.inf else -math.inf
    S1 = _lse([t1_m, t1_h, t1_d])

    t2_m = la2 + v
    t2_h = (l2K22 + 2.0 * v) if l2K22 > -math.inf else -math.inf
    S2 = _lse([t2_m, t2_h, t1_d])

    free1 = math.exp(u - S1)
    hp1 = math.exp(lKh1 + u - S1) if lKh1 > -math.inf else 0.0
    hom1 = math.exp(t1_h - S1) if t1_h > -math.inf else 0.0
    het1 = math.exp(t1_d - S1) if t1_d > -math.inf else 0.0

    free2 = math.exp(v - S2)
    hp2 = math.exp(lKh2 + v - S2) if lKh2 > -math.inf else 0.0
    hom2 = math.exp(t2_h - S2) if t2_h > -math.inf else 0.0
    het2 = math.exp(t1_d - S2) if t1_d > -math.inf else 0.0
    het = 0.5 * (het1 + het2)

    return {
        "temp_c": round(temp_c, 1),
        "free1_pct": round(100.0 * free1, 2),
        "free2_pct": round(100.0 * free2, 2),
        "hairpin1_pct": round(100.0 * hp1, 2),
        "hairpin2_pct": round(100.0 * hp2, 2),
        "hetero_pct": round(100.0 * het, 2),
        "homo1_pct": round(100.0 * hom1, 2),
        "homo2_pct": round(100.0 * hom2, 2),
    }


def _strand_summary(parsed: dict[str, str], temp_c: float, na_mm: float, conc_um: float) -> dict[str, Any]:
    seq = parsed["seq"]
    dna = parsed["dna"]
    n = len(dna)
    counts = {b: seq.count(b) for b in ("A", "C", "G", "T", "U")}
    gc_pct = round(100.0 * (counts["G"] + counts["C"]) / n, 1)

    if parsed["type"] == "RNA":
        mw_tbl, eps_tbl = RNA_MW, RNA_EPS
    elif parsed["type"] == "Mixed DNA/RNA":
        mw_tbl = {**DNA_MW, "U": RNA_MW["U"]}
        eps_tbl = {**DNA_EPS, "U": RNA_EPS["U"]}
    else:
        mw_tbl, eps_tbl = DNA_MW, DNA_EPS
    mw = sum(mw_tbl.get(b, 310.0) for b in seq) - 61.96
    eps260 = sum(eps_tbl.get(b, 10000) for b in seq)

    if n >= 2:
        dH, dS, n_steps = _stem_dh_ds(dna, is_self_comp=False)
        perfect_duplex_tm = _duplex_thermo(dH, dS, n_steps, temp_c, na_mm, conc_um)["tm_c"]
    else:
        perfect_duplex_tm = 0.0

    hairpins = _scan_hairpins(dna, temp_c, na_mm, seq)
    motifs = _scan_motifs(dna)
    orfs = _scan_orfs(dna)

    return {
        "name": parsed["name"],
        "seq": seq,
        "dna": dna,
        "type": parsed["type"],
        "length": n,
        "gc_pct": gc_pct,
        "counts": counts,
        "revcomp_5to3": revcomp(dna, as_rna=(parsed["type"] == "RNA")),
        "mw_da": round(mw, 1),
        "eps260": eps260,
        "perfect_duplex_tm_c": perfect_duplex_tm,
        "hairpins": [{k: v for k, v in h.items() if not k.startswith("_")} for h in hairpins],
        "_hairpins_raw": hairpins,
        "motifs": motifs,
        "orfs": orfs,
    }


def analyze_sequences(
    strands_input: list[dict[str, str]],
    temp_c: float = 37.0,
    na_mm: float = 150.0,
    conc_um: float = 1.0,
) -> dict[str, Any]:
    """Runs full thermodynamic, structural, motif, and equilibrium analysis for 1+ strands."""
    cleaned_inputs: list[dict[str, str]] = []
    for idx, item in enumerate(strands_input):
        raw_seq = str(item.get("seq", "")).strip()
        if not raw_seq:
            continue
        label = str(item.get("name") or f"Strand {idx + 1}").strip()
        cleaned_inputs.append(clean_sequence(raw_seq, name=label))

    if not cleaned_inputs:
        raise ValueError("Provide at least one DNA or RNA sequence.")

    strand_reports = [_strand_summary(p, temp_c, na_mm, conc_um) for p in cleaned_inputs]
    s1 = strand_reports[0]
    s2 = strand_reports[1] if len(strand_reports) > 1 else None

    hom1_raw = _scan_dimers(
        s1["dna"], s1["dna"], s1["seq"], s1["seq"],
        s1["name"], s1["name"], True, temp_c, na_mm, conc_um,
    )
    hom2_raw = (
        _scan_dimers(
            s2["dna"], s2["dna"], s2["seq"], s2["seq"],
            s2["name"], s2["name"], True, temp_c, na_mm, conc_um,
        )
        if s2
        else []
    )
    het_raw = (
        _scan_dimers(
            s1["dna"], s2["dna"], s1["seq"], s2["seq"],
            s1["name"], s2["name"], False, temp_c, na_mm, conc_um,
        )
        if s2
        else []
    )

    # Extra pairwise heterodimers when >2 strands provided
    extra_pairs: list[dict[str, Any]] = []
    for i in range(len(strand_reports)):
        for j in range(i + 1, len(strand_reports)):
            if i == 0 and j == 1:
                continue
            sa, sb = strand_reports[i], strand_reports[j]
            hits = _scan_dimers(
                sa["dna"], sb["dna"], sa["seq"], sb["seq"],
                sa["name"], sb["name"], False, temp_c, na_mm, conc_um,
            )
            if hits:
                extra_pairs.append({k: v for k, v in hits[0].items() if not k.startswith("_")})

    eq_now = _solve_coupled_at_temp(
        temp_c, conc_um, het_raw, hom1_raw, hom2_raw,
        s1["_hairpins_raw"], s2["_hairpins_raw"] if s2 else [],
    )
    melting_curve = [
        _solve_coupled_at_temp(
            float(t_val), conc_um, het_raw, hom1_raw, hom2_raw,
            s1["_hairpins_raw"], s2["_hairpins_raw"] if s2 else [],
        )
        for t_val in range(4, 96, 2)
    ]

    # Warnings & plain-English biophysical verdict
    min_pair_len = min(s1["length"], s2["length"]) if s2 else 0
    is_full_het_duplex = bool(
        s2
        and het_raw
        and het_raw[0]["matches"] >= 0.85 * min_pair_len
    )

    warnings: list[str] = []
    # Reserve 3'-end primer-dimer extension warnings for partial/off-target dimers;
    # suppress false positives when strands form an intended full-length complementary duplex.
    if not is_full_het_duplex:
        dimer_candidates: list[tuple[dict[str, Any], int]] = [
            *((m, min_pair_len) for m in het_raw),
            *((m, s1["length"]) for m in hom1_raw),
        ]
        if s2:
            dimer_candidates.extend((m, s2["length"]) for m in hom2_raw)
        for m, ref_len in dimer_candidates:
            is_full_overlap = ref_len > 0 and m["matches"] >= 0.85 * ref_len
            if m.get("touches_3prime") and m.get("dG", 0.0) <= -2.5 and not is_full_overlap:
                warnings.append(
                    f"3'-end overlap ({m['stem_seq']}) in {m['pair_label']} risks primer-dimer extension if polymerase is present."
                )
                break

    for sr in strand_reports:
        if sr["hairpins"] and sr["hairpins"][0]["dG"] <= -1.5:
            hp0 = sr["hairpins"][0]
            warnings.append(
                f"{sr['name']} folds into a stable hairpin ({hp0['stem_len']} bp stem, ΔG={hp0['dG']} kcal/mol, Tm={hp0['tm_c']}°C)."
            )

    # Detect competing intramolecular hairpin depression of coupled melting midpoint vs isolated duplex Tm.
    coupled_het_tm: float | None = None
    if s2 and het_raw:
        for idx_pt in range(len(melting_curve) - 1):
            p0 = melting_curve[idx_pt]
            p1 = melting_curve[idx_pt + 1]
            if p0["hetero_pct"] >= 50.0 and p1["hetero_pct"] < 50.0:
                frac = (p0["hetero_pct"] - 50.0) / max(1e-6, p0["hetero_pct"] - p1["hetero_pct"])
                coupled_het_tm = round(p0["temp_c"] + frac * (p1["temp_c"] - p0["temp_c"]), 1)
                break

    has_competing_hairpin = any(
        sr["hairpins"] and sr["hairpins"][0]["dG"] <= -1.5 for sr in strand_reports
    )
    hairpin_competition_note = ""
    if s2 and het_raw and has_competing_hairpin:
        iso_tm = het_raw[0]["tm_c"]
        if coupled_het_tm is not None and (iso_tm - coupled_het_tm) >= 2.0:
            hairpin_competition_note = (
                f"Competing intramolecular hairpin folding lowers the coupled heteroduplex melting midpoint "
                f"(~{coupled_het_tm:.1f} °C) below the isolated duplex Tm ({iso_tm:.1f} °C)."
            )
            warnings.append(hairpin_competition_note)
        elif (
            coupled_het_tm is None
            and iso_tm > melting_curve[0]["temp_c"] + 5.0
            and max(p["hetero_pct"] for p in melting_curve) < 50.0
        ):
            hairpin_competition_note = (
                f"Competing intramolecular hairpin folding suppresses coupled heteroduplex formation below 50% "
                f"relative to the isolated duplex Tm ({iso_tm:.1f} °C)."
            )
            warnings.append(hairpin_competition_note)

    if any(sr["type"] in ("RNA", "Mixed DNA/RNA") for sr in strand_reports):
        warnings.append(
            "Thermodynamics approximation: RNA or mixed strands (containing U) are evaluated using "
            "SantaLucia DNA-equivalent U->T nearest-neighbor parameters as an approximation."
        )

    if not s2:
        top_hp = s1["hairpins"][0] if s1["hairpins"] else None
        top_hom = hom1_raw[0] if hom1_raw else None
        if top_hp and top_hp["dG"] <= -1.5:
            badge = "Self-Folding Hairpin"
            headline = f"{s1['name']} Forms an Intramolecular Stem-Loop (Tm {top_hp['tm_c']} °C)"
            summary = f"{eq_now['hairpin1_pct']}% of {s1['name']} molecules fold into a {top_hp['stem_len']}-bp hairpin ({top_hp['stem_5to3']}) at {temp_c} °C."
        elif top_hom and eq_now["homo1_pct"] >= 15.0:
            badge = "Self-Complementary Homodimer"
            headline = f"{s1['name']} Self-Pairs via {top_hom['stem_seq']} ({eq_now['homo1_pct']}% bound)"
            summary = f"Strongest homodimer patch is {top_hom['length']} nt (ΔG = {top_hom['dG']} kcal/mol, lifetime {top_hom['tau_display']})."
        else:
            badge = "Open Random Coil"
            headline = f"{s1['name']} Remains Unfolded Single-Stranded ({eq_now['free1_pct']}% free)"
            summary = f"No stable intramolecular hairpin or homodimer forms at {temp_c} °C and {na_mm:.0f} mM Na⁺."
    else:
        best_het = het_raw[0] if het_raw else None
        het_pct = eq_now["hetero_pct"]
        hom_max = max(eq_now["homo1_pct"], eq_now["homo2_pct"])
        if het_pct >= 50.0 and best_het:
            badge = "Stable Cross-Strand Duplex"
            headline = f"Strands Hybridize Strongly ({het_pct:.1f}% S1·S2 Duplex, Tm {best_het['tm_c']} °C)"
            summary = f"Matched {best_het['matches']}/{best_het['length']} bp ({best_het['stem_seq']}) yields ΔG = {best_het['dG']} kcal/mol and {best_het['tau_display']} bound lifetime."
        elif hom_max > max(10.0, het_pct * 2.0):
            which = s2["name"] if eq_now["homo2_pct"] >= eq_now["homo1_pct"] else s1["name"]
            badge = "Homodimers Outcompete Cross-Pairing"
            headline = f"Self-Pairing Dominates ({which} Homodimer {hom_max:.1f}% vs. S1·S2 {het_pct:.1f}%)"
            het_note = f"Best cross-strand kiss is only {best_het['stem_seq']} (τ={best_het['tau_display']})." if best_het else "Zero >=4 bp cross-strand stems exist."
            summary = f"The two strands are largely non-complementary; self-complementary palindromes outcompete heterodimerization at {temp_c} °C. {het_note}"
        elif best_het:
            badge = "Transient Millisecond Kisses"
            headline = f"Non-Complementary Strands ({het_pct:.1f}% S1·S2 at {temp_c} °C)"
            summary = f"Best cross-strand overlap is {best_het['stem_seq']} ({best_het['matches']} bp, ΔG={best_het['dG']} kcal/mol, Kd={best_het['kd_display']}, τ={best_het['tau_display']}); strands remain mostly free."
        else:
            badge = "Zero Significant Pairing"
            headline = f"No ≥4 bp Complementary Patch Found ({eq_now['free1_pct']:.1f}% Free)"
            summary = f"At {temp_c} °C and {na_mm:.0f} mM Na⁺, strands diffuse independently without stable duplex formation."
        if hairpin_competition_note:
            summary = f"{summary} {hairpin_competition_note}"

    def _strip(lst: list[dict[str, Any]]) -> list[dict[str, Any]]:
        return [{k: v for k, v in item.items() if not k.startswith("_")} for item in lst]

    clean_strands = [{k: v for k, v in s.items() if not k.startswith("_")} for s in strand_reports]

    return {
        "conditions": {"temp_c": temp_c, "na_mm": na_mm, "conc_um": conc_um},
        "strands": clean_strands,
        "equilibrium": eq_now,
        "melting_curve": melting_curve,
        "heterodimers": _strip(het_raw),
        "homodimers_1": _strip(hom1_raw),
        "homodimers_2": _strip(hom2_raw),
        "extra_pairs": extra_pairs,
        "verdict": {
            "badge": badge,
            "headline": headline,
            "summary": summary,
            "warnings": warnings,
        },
    }
