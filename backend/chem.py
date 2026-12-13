"""Molecular SMILES parser (RDKit with pure-Python 3D layout fallback) and STRING gene network builder."""

from __future__ import annotations

import copy
import functools
import math
import re
from collections import Counter
from typing import Any

import numpy as np

SMILES_ALLOW_RE = re.compile(r"^[A-Za-z0-9@+\-\[\]\(\)=#$%/\\.,:]{1,400}$")
GENE_ALLOW_RE = re.compile(r"^[A-Z0-9_\-]{1,24}$")

_TWO_CHAR_ELEMENTS_RE = re.compile(
    r"(?:Cl|Br|Si|Se|Na|Ca|Fe|Zn|Mg|Pt|As|Al|Li|Cu|Mn|Hg|Sn|Ag|Au|"
    r"Ba|Bi|Cd|Co|Cr|Cs|Ga|Ge|In|Pb|Pd|Rb|Rh|Ru|Sb|Sr|Te|Ti|Tl|Zr|"
    r"Ni|Be|Mo|Ir|Os|Re|Ta|Hf|Nb|Sc|Tc|He|Ne|Ar|Kr|Xe|La|Ce|Pr|Nd|"
    r"Pm|Sm|Eu|Gd|Tb|Dy|Ho|Er|Tm|Yb|Lu|Ac|Th|Pa|Np|Pu|Am|Cm|Bk|Cf|"
    r"Es|Fm|Md|No|Lr|Fr|Ra|Po|At|Rn)"
)

try:
    from rdkit import Chem
    from rdkit.Chem import AllChem, Descriptors, rdDepictor, rdMolDescriptors

    HAS_RDKIT = True
except ImportError:
    HAS_RDKIT = False

ATOMIC_WEIGHTS: dict[str, float] = {
    "H": 1.008, "B": 10.81, "C": 12.011, "N": 14.007, "O": 15.999,
    "F": 18.998, "P": 30.974, "S": 32.06, "Cl": 35.45, "Br": 79.904, "I": 126.904,
}


def _parse_smiles_fallback(cleaned: str) -> dict[str, Any]:
    """Pure-Python SMILES topology parser + deterministic 3D spring layout.

    Note: when RDKit is absent, implicit hydrogens are not reconstructed, so the
    emitted formula and approximate molecular weight sum heavy atoms only
    (hydrogen-omitted approximation).
    """
    nodes: list[dict[str, Any]] = []
    edges: list[dict[str, Any]] = []
    ring_anchors: dict[str, tuple[int, int]] = {}
    branch_stack: list[int] = []
    prev_atom: int | None = None
    pending_order = 1
    disconnected = False

    i = 0
    n = len(cleaned)
    two_char = {"Cl", "Br", "Si", "Se", "Na", "Ca", "Fe", "Zn", "Mg"}

    while i < n:
        ch = cleaned[i]
        if ch in ("(",):
            if prev_atom is not None:
                branch_stack.append(prev_atom)
            i += 1
        elif ch == ")":
            if branch_stack:
                prev_atom = branch_stack.pop()
            pending_order = 1
            i += 1
        elif ch == ".":
            prev_atom = None
            pending_order = 1
            disconnected = True
            i += 1
        elif ch == "=":
            pending_order = 2
            i += 1
        elif ch == "#":
            pending_order = 3
            i += 1
        elif ch in ("-", "/", "\\", ":"):
            pending_order = 1
            i += 1
        elif ch == "%" and i + 2 < n and cleaned[i + 1 : i + 3].isdigit():
            ring_id = cleaned[i + 1 : i + 3]
            if prev_atom is not None:
                if ring_id in ring_anchors:
                    other, r_ord = ring_anchors.pop(ring_id)
                    edges.append({"a": other, "b": prev_atom, "order": max(pending_order, r_ord)})
                else:
                    ring_anchors[ring_id] = (prev_atom, pending_order)
            pending_order = 1
            i += 3
        elif ch.isdigit():
            ring_id = ch
            if prev_atom is not None:
                if ring_id in ring_anchors:
                    other, r_ord = ring_anchors.pop(ring_id)
                    edges.append({"a": other, "b": prev_atom, "order": max(pending_order, r_ord)})
                else:
                    ring_anchors[ring_id] = (prev_atom, pending_order)
            pending_order = 1
            i += 1
        elif ch == "[":
            end = cleaned.find("]", i + 1)
            if end == -1:
                raise ValueError("Unclosed bracket atom in SMILES.")
            inner = cleaned[i + 1 : end]
            m = re.search(r"([A-Za-z][a-z]?)", inner)
            if not m:
                raise ValueError(f"Could not parse bracket atom [{inner}].")
            elem_raw = m.group(1)
            elem = elem_raw[0].upper() + (elem_raw[1:].lower() if len(elem_raw) > 1 else "")
            if elem_raw in ("n", "c", "o", "s", "p", "b") and len(elem_raw) == 1:
                elem = elem_raw.upper()
            idx = len(nodes)
            nodes.append({"id": idx, "elem": elem, "aromatic": elem_raw.islower()})
            if prev_atom is not None and not disconnected:
                edges.append({"a": prev_atom, "b": idx, "order": pending_order})
            prev_atom = idx
            disconnected = False
            pending_order = 1
            i = end + 1
        elif ch.isalpha():
            if i + 1 < n and cleaned[i : i + 2] in two_char:
                elem = cleaned[i : i + 2]
                aromatic = False
                i += 2
            else:
                aromatic = ch.islower()
                elem = ch.upper()
                i += 1
            idx = len(nodes)
            nodes.append({"id": idx, "elem": elem, "aromatic": aromatic})
            if prev_atom is not None and not disconnected:
                order = 2 if (aromatic and prev_atom is not None and nodes[prev_atom]["aromatic"] and pending_order == 1 and idx % 2 == 1) else pending_order
                edges.append({"a": prev_atom, "b": idx, "order": order})
            prev_atom = idx
            disconnected = False
            pending_order = 1
        else:
            i += 1

    if not nodes or len(nodes) > 200:
        raise ValueError("Could not parse SMILES into a valid molecule (1-200 heavy atoms).")

    # Deterministic 3D spring force-directed embedding
    num_atoms = len(nodes)
    rng = np.random.default_rng(42)
    pos = np.zeros((num_atoms, 3), dtype=np.float64)
    for k in range(num_atoms):
        ang = k * 0.65
        pos[k] = [math.cos(ang) * (0.4 + k * 0.08), math.sin(ang) * (0.4 + k * 0.08), math.sin(k * 1.3) * 0.35]
    pos += rng.normal(0.0, 0.08, size=(num_atoms, 3))

    adj_pairs = [(e["a"], e["b"]) for e in edges]
    for _ in range(90):
        disp = np.zeros_like(pos)
        # Repulsion
        diff = pos[:, None, :] - pos[None, :, :]
        dist2 = np.sum(diff * diff, axis=2) + 0.05
        np.fill_diagonal(dist2, 1.0)
        dist = np.sqrt(dist2)
        rep = 0.28 / dist2
        np.fill_diagonal(rep, 0.0)
        disp += np.sum(diff / dist[:, :, None] * rep[:, :, None], axis=1)
        # Spring attraction on bonds
        for a, b in adj_pairs:
            dvec = pos[a] - pos[b]
            d = float(np.linalg.norm(dvec)) + 1e-6
            force = (d - 0.55) * 0.28
            step = (dvec / d) * force
            disp[a] -= step
            disp[b] += step
        # Slight Z-flattening to make 2D/3D bond projection super legible
        disp[:, 2] -= pos[:, 2] * 0.05
        pos += np.clip(disp, -0.25, 0.25)

    pos -= pos.mean(axis=0, keepdims=True)
    max_r = float(np.max(np.linalg.norm(pos, axis=1))) if num_atoms > 1 else 1.0
    pos *= 1.85 / max(1.0, max_r)

    # NOTE: Fallback formula and approximate MW sum heavy atoms only
    # (hydrogen-omitted approximation) because implicit H atoms are not inferred
    # when RDKit is absent.
    counts = Counter(nd["elem"] for nd in nodes)
    formula_parts = []
    for el in ["C", "H", "N", "O", "F", "Cl", "Br", "I", "P", "S"]:
        if counts[el]:
            formula_parts.append(f"{el}{counts[el] if counts[el] > 1 else ''}")
    for el, cnt in sorted(counts.items()):
        if el not in {"C", "H", "N", "O", "F", "Cl", "Br", "I", "P", "S"}:
            formula_parts.append(f"{el}{cnt if cnt > 1 else ''}")

    approx_mw = sum(ATOMIC_WEIGHTS.get(nd["elem"], 12.0) for nd in nodes)
    out_nodes = []
    for k, nd in enumerate(nodes):
        out_nodes.append({
            "id": k,
            "elem": nd["elem"],
            "x": round(float(pos[k, 0]), 4),
            "y": round(float(pos[k, 1]), 4),
            "z": round(float(pos[k, 2]), 4),
        })

    return {
        "mode": "drug",
        "rdkit": False,
        "canonical_smiles": cleaned,
        "formula": "".join(formula_parts),
        "mw": round(approx_mw, 1),
        "logp": None,
        "num_atoms": num_atoms,
        "nodes": out_nodes,
        "edges": edges,
    }


def _diagnose_smiles_error(cleaned: str) -> str:
    """Returns a readable reason when RDKit cannot parse a user-entered SMILES string."""
    if cleaned.count("(") != cleaned.count(")"):
        return "Unmatched parentheses '(' or ')' in SMILES string."
    if cleaned.count("[") != cleaned.count("]"):
        return "Unclosed square bracket '[' or ']' in SMILES string."
    # Plain English word typed into SMILES box (e.g. "aspirin", "caffeine", "Panobinostat")
    if re.fullmatch(r"[A-Za-z][a-z]{3,}", cleaned):
        return (
            f"'{cleaned[:32]}' looks like a drug name rather than a SMILES chemical formula. "
            "Pick a compound from the Verified Drug Library above, or paste a valid SMILES string "
            "(e.g., CC(=O)Oc1ccccc1C(=O)O for aspirin)."
        )
    stripped_brackets = re.sub(r"\[[^\]]*\]", "", cleaned)
    # Strip valid 2-character element symbols (e.g. Cl, Br, Na, Fe, Pt) before
    # checking stray lowercase characters so tokens like 'Cl' do not trigger
    # false-positive aromatic-atom diagnostics.
    stripped_elements = _TWO_CHAR_ELEMENTS_RE.sub("", stripped_brackets)
    # Outside brackets, valid lowercase aromatic symbols are b, c, n, o, p, s.
    bad_lower = re.findall(r"[a-z]*[adefghijklmqrtuvwxyz][a-z]*", stripped_elements)
    if bad_lower:
        sample = bad_lower[0][:16]
        return (
            f"Unrecognized lowercase SMILES token near '{sample}' — aromatic atoms outside brackets "
            "must be c, n, o, s, p, or b (or use a verified compound from the Drug Library)."
        )

    # Check for unclosed / unpaired ring-closure digits outside brackets.
    ring_counts: Counter[str] = Counter()

    def _collect_pct_ring(match: re.Match[str]) -> str:
        ring_counts[match.group(0)] += 1
        return ""

    rem_rings = re.sub(r"%\d\d", _collect_pct_ring, stripped_brackets)
    for digit in re.findall(r"\d", rem_rings):
        ring_counts[digit] += 1
    unclosed_rings = [r for r, cnt in ring_counts.items() if cnt % 2 == 1]
    if unclosed_rings:
        rings_list = ", ".join(unclosed_rings)
        return (
            f"Unclosed ring closure (ring {rings_list}) in SMILES "
            f"'{cleaned[:48]}{'...' if len(cleaned) > 48 else ''}'. "
            "Check ring numbers/bonds or pick a compound from the Drug Library."
        )

    return (
        f"Invalid SMILES syntax for '{cleaned[:48]}{'...' if len(cleaned) > 48 else ''}'. "
        "Check ring numbers/bonds or pick a compound from the Drug Library."
    )


@functools.lru_cache(maxsize=256)
def _parse_smiles_viz_cached(cleaned: str, has_rdkit: bool) -> dict[str, Any]:
    if not has_rdkit:
        return _parse_smiles_fallback(cleaned)

    mol = Chem.MolFromSmiles(cleaned)
    if mol is None or mol.GetNumAtoms() == 0:
        raise ValueError(_diagnose_smiles_error(cleaned))
    if mol.GetNumAtoms() > 200:
        raise ValueError(f"Molecule too large ({mol.GetNumAtoms()} heavy atoms; max 200).")

    canonical = Chem.MolToSmiles(mol, canonical=True)
    mol_base = Chem.MolFromSmiles(canonical)
    assert mol_base is not None

    rdDepictor.Compute2DCoords(mol_base)
    conf_2d = mol_base.GetConformer()
    coords_3d: list[tuple[float, float, float]] = []

    try:
        mol_h = Chem.AddHs(Chem.MolFromSmiles(canonical))
        params = AllChem.ETKDGv3()
        params.randomSeed = 42
        if AllChem.EmbedMolecule(mol_h, params) == 0:
            try:
                AllChem.MMFFOptimizeMolecule(mol_h, maxIters=100)
            except Exception:
                pass
            mol_3d = Chem.RemoveHs(mol_h)
            conf_3d = mol_3d.GetConformer()
            for idx in range(mol_3d.GetNumAtoms()):
                p = conf_3d.GetAtomPosition(idx)
                coords_3d.append((float(p.x), float(p.y), float(p.z)))
    except Exception:
        coords_3d = []

    if len(coords_3d) != mol_base.GetNumAtoms():
        coords_3d = []
        for idx in range(mol_base.GetNumAtoms()):
            p = conf_2d.GetAtomPosition(idx)
            coords_3d.append((float(p.x), float(-p.y), math.sin(idx * 0.9) * 0.25))

    arr = np.array(coords_3d, dtype=np.float64)
    arr -= arr.mean(axis=0, keepdims=True)
    max_r = float(np.max(np.linalg.norm(arr, axis=1))) if len(arr) > 1 else 1.0
    arr *= 1.85 / max(1.0, max_r)

    nodes = []
    for idx, atom in enumerate(mol_base.GetAtoms()):
        nodes.append({
            "id": idx,
            "elem": atom.GetSymbol(),
            "x": round(float(arr[idx, 0]), 4),
            "y": round(float(arr[idx, 1]), 4),
            "z": round(float(arr[idx, 2]), 4),
        })

    # Kekulize a copy so aromatic rings emit alternating double/single bonds in 3D.
    mol_bonds = Chem.Mol(mol_base)
    try:
        Chem.Kekulize(mol_bonds, clearAromaticFlags=True)
    except Exception:
        mol_bonds = mol_base

    edges = []
    for bond in mol_bonds.GetBonds():
        bt = bond.GetBondTypeAsDouble()
        if bt == 2.0:
            order = 2
        elif bt == 3.0:
            order = 3
        elif bt == 1.5:
            order = 2 if (bond.GetIdx() % 2 == 0) else 1
        else:
            order = 1
        edges.append({
            "a": bond.GetBeginAtomIdx(),
            "b": bond.GetEndAtomIdx(),
            "order": order,
        })

    return {
        "mode": "drug",
        "rdkit": True,
        "canonical_smiles": canonical,
        "formula": rdMolDescriptors.CalcMolFormula(mol_base),
        "mw": round(float(Descriptors.MolWt(mol_base)), 2),
        "logp": round(float(Descriptors.MolLogP(mol_base)), 2),
        "num_atoms": mol_base.GetNumAtoms(),
        "nodes": nodes,
        "edges": edges,
    }


def parse_smiles_viz(smiles: str) -> dict[str, Any]:
    """Validates SMILES and computes 3D coordinates (RDKit ETKDGv3/MMFF94 or Python fallback)."""
    cleaned = re.sub(r"\s+", "", smiles or "")
    if not cleaned:
        raise ValueError("SMILES string is empty. Choose a compound from the Drug Library or enter a valid SMILES.")
    if not SMILES_ALLOW_RE.match(cleaned):
        raise ValueError("Invalid characters or length in SMILES string (1-400 allowed chars).")
    return copy.deepcopy(_parse_smiles_viz_cached(cleaned, HAS_RDKIT))


def build_gene_graph_viz(gene: str, kg_sentences: dict[str, str], max_spokes: int = 10) -> dict[str, Any]:
    """Extracts STRING functional interaction spokes in 3D Fibonacci-sphere coordinates."""
    sym = gene.strip().upper()
    if not GENE_ALLOW_RE.match(sym):
        raise ValueError(f"Invalid gene symbol format: {sym}")

    raw_kg = kg_sentences.get(sym, "").strip()
    lines = raw_kg.splitlines() if raw_kg else []
    partners: list[str] = []
    for line in lines[1:]:
        parts = line.split()
        if len(parts) >= 3 and parts[1] == "functional":
            other = parts[2].upper()
            if other != sym and other not in partners:
                partners.append(other)
        if len(partners) >= max_spokes:
            break

    nodes: list[dict[str, Any]] = [{"id": 0, "elem": sym, "x": 0.0, "y": 0.0, "z": 0.0, "isHub": True}]
    edges: list[dict[str, Any]] = []
    n = max(1, len(partners))
    golden = math.pi * (3.0 - math.sqrt(5.0))
    for idx, p_sym in enumerate(partners):
        y_norm = 1.0 - (2.0 * (idx + 0.5) / n)
        rad_xy = math.sqrt(max(0.0, 1.0 - y_norm * y_norm))
        theta = golden * idx
        r = 1.65
        nodes.append({
            "id": idx + 1,
            "elem": p_sym,
            "x": round(math.cos(theta) * rad_xy * r, 4),
            "y": round(y_norm * r * 0.85, 4),
            "z": round(math.sin(theta) * rad_xy * r, 4),
            "isSpoke": True,
        })
        edges.append({"a": 0, "b": idx + 1, "order": 1, "dashed": True})

    return {
        "mode": "crispr",
        "gene": sym,
        "has_kg": bool(raw_kg),
        "kg_sentence": raw_kg or f"Target gene {sym} perturbation.",
        "total_edges": max(0, len(lines) - 1),
        "partners": partners,
        "nodes": nodes,
        "edges": edges,
    }
