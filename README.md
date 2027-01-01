<img src="assets/icon.svg" width="64" height="64" alt="CellTech Icon">

# CellTech

Run Google DeepMind's **CellGemma** model right on your own PC. Test how drugs, gene knockdowns, or custom experiments affect human cells, and explore DNA/RNA sequences offline.

## Quick Install (Windows)

Download **`CellTech-Setup.exe`** from the [latest release](../../releases/latest) and run it.

- **Requirements:** Windows 10/11 (64-bit) and ~8 GB of free disk space.
- **Automatic setup:** Installs Python, Ollama, the CellGemma model, and starter data for you. No extra tools or admin rights needed.

## What's Inside

| Tab | What it does |
| --- | --- |
| **Single-Cell Studio** | Test drugs, gene knockdowns, or custom experiments using built-in presets or your own options, with visual cell maps and 3D previews. |
| **Batch & Compare** | Run multiple tests at once and compare saved results side by side. |
| **Custom Cell** | Upload or paste your own cell data file to run tests on. |
| **Sequence Lab** | Explore DNA and RNA strands offline and send targets straight to the cell simulator. |

## Run From Source

1. Download and set up the model in Ollama:

```powershell
ollama pull hf.co/Sandeep4235/cellgemma-e4b-GGUF:Q6_K
ollama create cellgemma-e4b -f model/Modelfile.cellgemma-e4b
```

2. Start the app:

```powershell
.\start.ps1
```

3. Open **http://127.0.0.1:8765** in your browser and click **Download Official Assets** on first launch.

## Development

```powershell
# Run tests
.\.venv\Scripts\python.exe -m pytest -v

# Build Windows installer
python installer/build_installer.py
```
