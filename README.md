<img src="assets/icon.svg" width="64" height="64" alt="CellTech Icon">

# CellTech — CellGemma Studio (Local)

A local FastAPI + Canvas web studio wrapping Google DeepMind's **`cellgemma-e4b`** (running via local **Ollama** or **llama.cpp**) with an interactive single-cell perturbation studio, pure-NumPy Stage 2 `ExpressionDecoder` reconstruction, virtual batch screening, differential run comparison, custom control cell ingestion, and a deterministic DNA/RNA Sequence Lab.

## Why This Wrapper Exists

`google/cellgemma-e4b` is a non-conversational foundation model fine-tuned exclusively to emit ranked residual differentially expressed human genes (`+GENE` / `-GENE`) from a fixed prompt schema (`PREAMBLE` -> perturbation -> `Source:` -> `Mean Global prediction:` -> `Target:`). Calling it through a generic chat harness causes out-of-distribution repetition loops and subword leaks.

**CellGemma Studio (Local)** solves that cleanly:

1. **Strict Raw-Completion Protocol:** Calls Ollama `/api/generate` with `"raw": true` (or `llama-server` `/completion`) using exact Gemma 4 turn markers (`<|turn>user ... <turn|>\n<|turn>model\n`) without duplicate `<bos>` tokens, system prompts, or thinking tags.
2. **Real-Time Token Hygiene Guard:** Filters duplicate emissions, out-of-vocabulary subwords, and repetition loops while tracking valid HGNC gene token percentages in real time.
3. **Pure-NumPy Stage 2 `ExpressionDecoder`:** Reconstructs continuous post-perturbation expression and log-fold changes (`LFC`) directly from Google's official `model.safetensors` MLP weights and `mean_delta_global.json` — no PyTorch installation required.
4. **RDKit 3D Geometry & Deterministic Sequence Biophysics:** Generates rotatable 3D molecular conformers and SMILES diagnostics with RDKit, builds STRING knowledge-graph neighbor networks for CRISPR targets, and runs local SantaLucia nearest-neighbor DNA/RNA thermodynamics with zero LLM latency.

## 4 Workspace Tabs

1. **Single-Cell Studio**
   - Supports three perturbation modalities: **Drug / SMILES**, **CRISPR KD**, and **Raw Prompt** (custom cytokine, stress, or combinatorial perturbation blocks).
   - Select any single control cell (`Cell #0-#99` or random picker), tune token depth (`180`, `512`, `1024`, `2048`) and sampling temperature (`0.0-1.0`), inspect exact Stage 1 prompts and raw emitted tokens, and export runs to **CSV** or **JSON**.
2. **Batch & Compare**
   - **Virtual Screen Builder:** Sequential batch queue (1-32 perturbation specs) with quick templates (Panobinostat Dose Sweep, Multi-Cell Replicate Average across Cells `#0-#4`, and Oncology Drug Panel), custom tracked genes, live progress tracking, a color-coded **Perturbation x Gene LFC Matrix**, cross-screen mean LFC chips, and **Matrix CSV** export.
   - **Saved Runs & Differential Comparison:** Browse saved local runs in `data/runs/` and compare Run A vs. Run B with `Pearson r`, `Spearman ρ`, shared `+UP` / `-DOWN` / opposite-sign gene lists, and an interactive **Compare Scatter Plot**.
3. **Custom Cell**
   - Bring Your Own Control Cell: paste or upload a `.csv`, `.tsv`, or `.txt` file (`gene,expression` pairs or a ranked HGNC gene list), validate vocabulary coverage against any cached decoder, and apply the custom baseline cell directly in Single-Cell Studio.
4. **Sequence Lab**
   - Deterministic DNA/RNA biophysics engine (`backend/sequence_lab.py`): SantaLucia nearest-neighbor thermodynamics (with DNA-equivalent `U->T` approximation for RNA strands), coupled monomer / heterodimer (`S1·S2`) / homodimer (`S1·S1`, `S2·S2`) / hairpin equilibria, kinetic bound lifetimes, multi-strand FASTA input (up to 12 strands), and interactive temperature (`4-95 °C`), `[Na+]` (`10-1000 mM`), and concentration (`0.05-50 µM`) sliders.
   - Includes a live **2D Strand Contact Simulation**, clickable **Coupled Equilibrium Melting Curve**, **Structure & Motif Inspector** (heterodimers, homodimers, hairpins, 21 restriction enzymes including CpG-methylation-sensitive `HpaII` / methylation-insensitive `MspI` and Type IIS Golden Gate `BsaI`/`BsmBI`, SpCas9 `NGG` PAM scanning, and 6-frame ORF translation), JSON export, and a **CellGemma Bridge** that sends any designed sgRNA or antisense target gene straight into the K562 CRISPR knockdown studio.

## Curated Presets & Libraries

- **21 Curated Drugs across 5 Classes** (5 featured quick-access pills in the preset bar):
  - `Epigenetic` (4): Panobinostat, Vorinostat, Decitabine, (+)-JQ1
  - `Kinase` (9): Dasatinib, Trametinib, Imatinib, Erlotinib, Sorafenib, Palbociclib, Alpelisib, Sunitinib, Staurosporine
  - `Proteostasis & Apoptosis` (3): Bortezomib, Geldanamycin, Venetoclax
  - `DNA Damage & Signaling` (4): Doxorubicin, Olaparib, Sirolimus (Rapamycin), Dexamethasone
  - `Neuromodulator` (1): `(2R)-(-)-BPAP` (`Benzofuranylpropylaminopentane`)
- **6 Curated CRISPRi Presets** (`MYC`, `DNMT1`, `TP53`, `RPL5`, `KRAS`, `EZH2`; 4 featured quick-access pills).
- **18 Featured CRISPR Gene Chips:** `MYC`, `DNMT1`, `TP53`, `RPL5`, `GATA1`, `RPS19`, `BCR`, `NPM1`, `EZH2`, `CDK4`, `KRAS`, `MYB`, `BCL2`, `MTOR`, `BRCA1`, `STAT3`, `HDAC1`, `HSP90AA1` (plus live autocomplete across all 19,881 catalog genes).
- **6 Raw Perturbation Templates:** `IFN-gamma 10 ng/mL`, `TNF-alpha + NF-kB`, `TGF-beta1 EMT`, `Heat Shock 42 C`, `Hypoxia 1% O2`, and `Combo Panobinostat + MYC KD`.
- **5 Sequence Lab Presets:** 50-mer Probe Pair (competing `SphI`/`PvuI` homodimers), CRISPR `MYC` sgRNA + Target DNA (`NGG` PAM), Antisense 25-bp Duplex, Molecular Beacon Hairpin, and 3' Primer-Dimer Trap.
- **User-Saved Custom Presets:** Save and reload any custom experiment setup locally in browser storage.

## Interactive Visualizations & PNG Export

All canvas diagrams feature dedicated toolbars, hover tooltips, reset controls, and one-click **PNG** export (and tabular readouts export to **CSV** / **JSON**):

1. **Live Single-Cell Bio-HUD Compartment Diagram:** Maps upregulated and downregulated transcripts across `Nucleus`, `Cytoplasm`, and `Surface` with compartment/direction/label filters, reticles toggle, pause/resume, zoom/pan, hover tooltips, click-to-pin cards, and PNG export.
2. **3D Conformer Molecule & STRING Gene Network Viewer:** Drag-to-orbit 3D RDKit conformer preview (drugs) or STRING interaction graph (CRISPR targets) with auto-spin toggle, atom/gene labels toggle, view reset, and PNG export.
3. **Top Shifts Equalizer Bars & Baseline vs. Shift (Volcano) Plot:** Dual-column top `+UP`/`-DOWN` bars alongside an interactive scatter plot with Y-axis toggle (Predicted LFC vs. Stage 2 Residual), direction/compartment coloring, dynamic label count slider, gene search highlighting, reset, and PNG export.
4. **Batch Comparison Matrix:** Perturbation x Gene LFC heatmap table with cross-screen mean LFC chips and Matrix CSV export.
5. **Compare Scatter Plot:** Run A vs. Run B differential LFC scatter with 5 toggleable category filters (`Shared +UP`, `Shared -DN`, `Opposite`, `A Only`, `B Only`), label-count slider, reset, and PNG export.
6. **Sequence Lab Dual Canvases (Strand Contact Simulation + Melting Curve):** Real-time 2D Brownian collision & duplex formation simulator (strand count selector, speed slider, pause, thermal shake, PNG export) paired with an interactive coupled equilibrium melting curve (clickable temperature crosshair, toggleable species curves, PNG export).

## 10 Named Themes, Settings Studio & Zero-Emoji SVG UI

- **10 Built-In Color Themes** across two collections:
  - *Easy-Going & Simple:* **Velvet Mocha** (`mocha`), **Oat Latte** (`latte`), **Clean Slate** (`obsidian`), **Lab Notebook** (`paper`)
  - *Vivid Fluorescence:* **Biolume Dusk** (`netrunner`, default), **Heme Pulse** (`crimson`), **Rhodamine** (`synth`), **Cryo Glass** (`ice`), **GFP Assay** (`toxic`), **Daylight Assay** (`light`)
- **3-Tab Settings & Theme Studio:**
  - **Appearance:** 10 visual swatch cards, 5 live custom accent channel overrides (`Accent`, `Action`, `Cyan HUD`, `+UP`, `-DOWN`), corner geometry (`Chamfered`, `Sharp`, `Soft`), neon glow intensity slider, CRT scanlines, background grid, and reduced-motion toggles.
  - **Diagrams:** Default label density, animation speed, Bio-HUD reticles & guides toggle, and 3D auto-rotate toggle.
  - **Backend & Assets:** Runtime switcher (`Ollama` vs. `llama.cpp`), base URL, model tag selector, `num_ctx`, `top_k`, `top_p`, 24-token Raw-Mode Sanity Check, and Hugging Face asset cache controls.
- **Zero-Emoji Bespoke SVG UI:** Every UI icon is rendered from a custom 19-symbol geometric SVG sprite (`#ic-*` in `frontend/index.html` via `iconSvg(...)` in `frontend/js/icons.js`) with zero emojis or generic Unicode UI symbols.

## Datasets, Local Cache & Storage

Official CellGemma reference data and Stage 2 decoders are stored locally in **`.cache/cellgemma/`** (~93.6 MiB / ~98 MB total on disk), and saved prediction runs are stored as JSON files in **`data/runs/`** (both paths are gitignored):

| Asset / Dataset | Cell Line / Coverage | Details |
| --- | --- | --- |
| `tahoe` | **A549** (`CVCL_0023`, Lung Carcinoma) | 100 control cells, **19,720 genes** + Stage 2 `model.safetensors` & `mean_delta_global.json` |
| `k562` | **K562** (`CVCL_0004`, Chronic Myeloid Leukemia) | 100 control cells, **18,238 genes** + Stage 2 `model.safetensors` & `mean_delta_global.json` |
| `kg_sentences.json` & `gene_catalog.json` | Human HGNC + STRING KG | **19,881 genes** (biological summaries, localization, neighbor graphs, autocomplete) |

> **First-Boot Asset Sync:** On server startup, CellGemma Studio loads any assets already present in `.cache/cellgemma/` and does **not** automatically download from Hugging Face before the server starts. On a fresh install, click **Download Official Assets** in the top asset banner (or call `POST /api/assets/download`) to populate `.cache/cellgemma/`.

## Windows One-Click Installer (`CellTech-Setup.exe`)

Download **`CellTech-Setup.exe`** from the [GitHub Releases](../../releases/latest) page and double-click it — no administrator rights, Python, or command-line setup required:

- **Shortcuts & Pin to Start:** Creates a Start Menu entry (right-click **CellTech Studio** → **Pin to Start**) and an optional Desktop shortcut with the custom CellTech icon.
- **Optional Launch at Startup:** Checkbox to start CellTech quietly in the background tray when Windows boots.
- **Automatic Ollama & CellGemma E4B Setup:** Detects whether **Ollama** and **`cellgemma-e4b:latest`** (6.8 GB, via [`model/Modelfile.cellgemma-e4b`](model/Modelfile.cellgemma-e4b) pulling `hf.co/Sandeep4235/cellgemma-e4b-GGUF:Q6_K`) are installed; automatically installs whichever is missing and skips downloading if already present.
- **Zero-Prerequisite Python Runtime & Datasets:** Provisions a self-contained Python 3.12 `.venv` via `uv` inside `%LOCALAPPDATA%\CellTech` and optionally pre-downloads the ~94 MB official CellGemma datasets and Stage 2 decoders.
- **Windowless Tray Launcher (`CellTech.exe`):** Runs cleanly in the Windows system tray (Open Studio, Copy Local/LAN URL, Open Saved Runs, Restart Backend, Quit) with zero console windows.
- **Clean Uninstaller:** Registered in Windows **Settings → Installed Apps** (with options to preserve saved runs and the Ollama model).

### Building the Installer from Source

```powershell
python installer/build_installer.py
```

Outputs `dist/CellTech.exe`, `dist/CellTech-Setup.exe`, and `dist/CellTech-Setup.exe.sha256`.

## Manual Quickstart & Configuration

1. Ensure your local inference backend is running with `cellgemma-e4b` loaded — e.g. Ollama (`http://127.0.0.1:11434`):

```powershell
ollama pull hf.co/Sandeep4235/cellgemma-e4b-GGUF:Q6_K
ollama create cellgemma-e4b -f model/Modelfile.cellgemma-e4b
```

   Or point Settings to an existing `llama-server` (`http://127.0.0.1:8080`).
2. Launch the server with PowerShell:

```powershell
.\start.ps1
```

Or run `uvicorn` directly from an existing `.venv`:

```powershell
.\.venv\Scripts\python.exe -m uvicorn backend.main:app --host 0.0.0.0 --port 8765
```

3. Open **http://127.0.0.1:8765** locally (or the printed `http://<LAN-IP>:8765` address from another device on the same Wi-Fi).
4. On first launch, click **Download Official Assets** in the top banner to populate `.cache/cellgemma/`, then open **Settings -> Backend & Assets** if you want to switch between Ollama and `llama.cpp`, change the base URL/model tag, or run the 24-token Raw-Mode Sanity Check.

### Supported Launch Environment Variables (`start.ps1`)

| Variable | Default | Purpose |
| --- | --- | --- |
| `$env:CELLGEMMA_HOST` | `0.0.0.0` | Network interface bound by `uvicorn` (set to `127.0.0.1` for localhost-only access). |
| `$env:CELLGEMMA_PORT` | `8765` | HTTP port served by `uvicorn`. |

Inference backend selection (`ollama` / `llamacpp`), base URL, model tag, and sampling defaults (`num_ctx`, `top_k`, `top_p`) are configured at runtime in **Settings -> Backend & Assets** (persisted in browser `localStorage`) or per API request payload.

### Running Tests

```powershell
.\.venv\Scripts\python.exe -m pytest -v
```

## API Reference

`backend/main.py` exposes 18 FastAPI routes (`GET /` plus 17 `/api/*` HTTP/SSE endpoints), alongside static mounts at `/static` (`frontend/`) and `/assets` (`assets/`):

| Method | Route | Description |
| --- | --- | --- |
| `GET` | `/` | Serves `frontend/index.html` with SHA-256 asset cache-busting query hashes and `no-store` headers. |
| `GET` | `/api/health` | Probes local Ollama or `llama.cpp` backend (`?provider=ollama\|llamacpp&base_url=...`) and returns model list, asset state, datasets, and RDKit availability. |
| `GET` | `/api/assets/status` | Returns current Hugging Face asset cache/download status and registered dataset metadata. |
| `POST` | `/api/assets/download` | Starts background download of official CellGemma datasets and Stage 2 decoders into `.cache/cellgemma/` (`{"force": false}`). |
| `POST` | `/api/sanity-check` | Runs a 24-token raw-completion probe verifying Gemma 4 raw mode and valid HGNC gene token generation. |
| `GET` | `/api/config` | Returns curated drug/CRISPR presets, featured CRISPR genes, raw perturbation templates, datasets, asset state, and RDKit status. |
| `GET` | `/api/genes/search` | Searches the 19,881-gene catalog by HGNC symbol or annotation (`?q=...`, up to 24 results). |
| `POST` | `/api/preview/input` | Returns baseline cell summary plus RDKit 3D conformer geometry (drugs) or STRING neighbor graph (CRISPR targets). |
| `POST` | `/api/custom-cell/parse` | Parses and validates pasted/uploaded `gene,expression` CSV/TSV or ranked gene lists against a target decoder vocabulary. |
| `POST` | `/api/predict/stream` | SSE endpoint streaming Stage 1 raw completion tokens, live Token Hygiene metrics, and Stage 2 pure-NumPy `ExpressionDecoder` reconstruction. |
| `POST` | `/api/batch/stream` | SSE endpoint executing sequential virtual screening queues (1-32 items) and aggregating a Perturbation x Gene LFC matrix. |
| `GET` | `/api/runs` | Lists saved prediction runs in `data/runs/` sorted by most recent. |
| `GET` | `/api/runs/{run_id}` | Returns full persisted payload and reconstructed state for a saved run. |
| `DELETE` | `/api/runs/{run_id}` | Deletes a saved run JSON from `data/runs/`. |
| `GET` | `/api/runs/{run_id}/csv` | Downloads a saved run's reconstructed gene expression and LFC table as `{run_id}.csv`. |
| `GET` | `/api/compare` | Computes side-by-side differential comparison between two saved runs (`?a={run_a}&b={run_b}`: `Pearson r`, `Spearman ρ`, shared/opposite gene lists, scatter points). |
| `GET` | `/api/sequence/presets` | Returns the 5 curated Sequence Lab oligo and CRISPR presets. |
| `POST` | `/api/sequence/analyze` | Computes deterministic DNA/RNA SantaLucia nearest-neighbor thermodynamics, coupled equilibria, melting curves, restriction/motif/PAM hits, and 6-frame ORFs for 1-12 strands. |

---
Created in [T3 Code](https://t3.codes).
