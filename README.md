<img src="assets/icon.svg" width="64" height="64" alt="CellTech Icon">

# CellTech

Local web app for running Google DeepMind's **CellGemma E4B** (`cellgemma-e4b`) on your own PC. Predicts how drugs, CRISPR gene knockdowns, or custom perturbations shift gene expression inside single human cells, plus includes a local DNA/RNA Sequence Lab.

## What You Need

- **Windows 10 or 11** (64-bit)
- **~8 GB free disk space** (6.8 GB for the `cellgemma-e4b` Q6_K model + ~94 MB for reference datasets and decoders)
- **Ollama** (or `llama-server`) for running the model locally. The Windows installer installs Ollama and `cellgemma-e4b` for you automatically if you don't already have them.

## Install (Windows `.exe`)

Download **`CellTech-Setup.exe`** from the [Releases](../../releases/latest) page and run it. No Python, Git, or admin rights needed.

What the installer does:
- Installs CellTech into `%LOCALAPPDATA%\CellTech` (or any folder you pick)
- Sets up its own Python 3.12 environment via `uv`
- Checks for **Ollama** and **`cellgemma-e4b:latest`** and installs whichever is missing using [`model/Modelfile.cellgemma-e4b`](model/Modelfile.cellgemma-e4b) (skips the 6.8 GB download if you already have the model)
- Optionally downloads the ~94 MB CellGemma control cells, STRING graph, and Stage 2 decoders during setup
- Lets you create a **Start Menu** shortcut (right-click **CellTech Studio** -> **Pin to Start**), a **Desktop** shortcut, and an optional **Launch at startup** entry
- Installs a windowless tray launcher (`CellTech.exe`) and registers a normal uninstaller in Windows **Settings -> Installed Apps**

## Manual Setup (From Source)

1. Pull and create the `cellgemma-e4b` Ollama model:

```powershell
ollama pull hf.co/Sandeep4235/cellgemma-e4b-GGUF:Q6_K
ollama create cellgemma-e4b -f model/Modelfile.cellgemma-e4b
```

   You can also use `llama-server` (`http://127.0.0.1:8080`) and switch to it in **Settings -> Backend & Assets**.

2. Start the server:

```powershell
.\start.ps1
```

3. Open **http://127.0.0.1:8765** in your browser (or the printed `http://<LAN-IP>:8765` link from another device on the same Wi-Fi).
4. On a fresh manual setup, click **Download Official Assets** in the top banner to pull the ~94 MB datasets into `.cache/cellgemma/`.

Optional environment variables for `start.ps1`:
- `$env:CELLGEMMA_HOST` (default `0.0.0.0`, set to `127.0.0.1` for localhost only)
- `$env:CELLGEMMA_PORT` (default `8765`)

## Why Not Just Use a Normal Chat UI?

`google/cellgemma-e4b` isn't a chat model. It was trained to output ranked `+GENE` / `-GENE` residual tokens from a fixed prompt format (`PREAMBLE`, perturbation, `Source:`, `Mean Global prediction:`, `Target:`). Running it through a regular chat frontend adds system prompts and duplicate `<bos>` tokens that cause repetition loops and broken gene symbols.

CellTech handles the low-level details:
- **Raw completion mode:** Sends exact Gemma 4 turn markers (`<|turn>user ... <turn|>\n<|turn>model\n`) to Ollama `/api/generate` (`"raw": true`) or `llama-server` `/completion` with no chat wrapper.
- **Token hygiene filter:** Strips duplicates, subword junk, and repeat loops while tracking valid HGNC gene percentage live.
- **Pure-NumPy Stage 2 decoder:** Reconstructs continuous expression values and log-fold changes (`LFC`) straight from Google's `model.safetensors` MLP weights and `mean_delta_global.json`, without needing PyTorch.

## Workspace Tabs

1. **Single-Cell Studio**
   - Test **Drugs (SMILES)**, **CRISPR gene knockdowns**, or **Custom perturbation prompts**.
   - Includes 21 curated drugs across 5 classes (including `(2R)-(-)-BPAP`), 6 CRISPR presets, 18 quick-pick gene chips, autocomplete across 19,881 genes, and custom saved presets.
   - Live single-cell compartment map (`Nucleus`, `Cytoplasm`, `Surface`), rotatable 3D RDKit drug viewer / STRING neighbor network, equalizer bars, baseline-vs-shift scatter plot, filterable gene table, prompt inspector, and PNG / CSV / JSON export.
2. **Batch & Compare**
   - Queue 1 to 32 runs (dose sweeps, multi-cell replicate averages, or drug panels) and view a Perturbation x Gene LFC heatmap matrix with CSV export.
   - Load saved runs from `data/runs/` and compare any two runs side by side (`Pearson r`, `Spearman ρ`, shared/opposite gene lists, and filterable scatter plot).
3. **Custom Cell**
   - Paste or upload a `.csv`, `.tsv`, or `.txt` expression profile (`gene,expression` or a ranked gene list), check vocabulary coverage, and run perturbations against your own baseline cell.
4. **Sequence Lab**
   - Local DNA/RNA thermodynamics (SantaLucia nearest-neighbor parameters, with `U->T` DNA-equivalent estimation for RNA), coupled monomer/heterodimer/homodimer/hairpin equilibrium, and 1 to 12 strand FASTA support.
   - Includes a live 2D strand-contact simulation, clickable melting curve, dimer/hairpin/restriction-site/Cas9-PAM/6-frame-ORF inspector, and a bridge button to test any target gene directly in CellGemma CRISPR mode.

Includes **10 built-in color themes** (4 simple light/dark + 6 high-contrast themes), live accent color pickers, and custom SVG icons throughout the UI.

## Local Datasets & Storage

Reference assets live in `.cache/cellgemma/` (~94 MB) and saved runs live in `data/runs/` (both gitignored):

| Dataset | Cell Line | Coverage |
| --- | --- | --- |
| `tahoe` | A549 (Lung Carcinoma) | 100 control cells, 19,720 genes + Stage 2 decoder |
| `k562` | K562 (Chronic Myeloid Leukemia) | 100 control cells, 18,238 genes + Stage 2 decoder |
| `kg_sentences.json` & `gene_catalog.json` | Human HGNC + STRING | 19,881 genes (descriptions, compartments, neighbors) |

## Building the Installer & Running Tests

Rebuild `dist/CellTech.exe` and `dist/CellTech-Setup.exe`:

```powershell
python installer/build_installer.py
```

Run the test suite:

```powershell
.\.venv\Scripts\python.exe -m pytest -v
```

## API Routes

`backend/main.py` serves the UI at `GET /` plus 17 JSON/SSE endpoints:
- `GET /api/health`, `GET /api/config`, `POST /api/sanity-check`
- `GET /api/assets/status`, `POST /api/assets/download`
- `GET /api/genes/search`, `POST /api/preview/input`, `POST /api/custom-cell/parse`
- `POST /api/predict/stream`, `POST /api/batch/stream`
- `GET /api/runs`, `GET /api/runs/{run_id}`, `DELETE /api/runs/{run_id}`, `GET /api/runs/{run_id}/csv`, `GET /api/compare`
- `GET /api/sequence/presets`, `POST /api/sequence/analyze`
