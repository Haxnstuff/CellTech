"""FastAPI server and SSE streaming endpoints for CellGemma Studio (Local)."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
from pathlib import Path
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import HTMLResponse, JSONResponse, PlainTextResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from backend import llm_client
from backend.chem import HAS_RDKIT
from backend.engine import CURATED_PRESETS, FEATURED_CRISPR_GENES, RAW_PERTURBATION_TEMPLATES, CellGemmaStudioEngine
from backend.sequence_lab import SEQUENCE_PRESETS, analyze_sequences

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("cellgemma.local")

PROJECT_ROOT = Path(__file__).resolve().parent.parent
FRONTEND_DIR = PROJECT_ROOT / "frontend"
ASSETS_DIR = PROJECT_ROOT / "assets"

engine = CellGemmaStudioEngine()

app = FastAPI(title="CellGemma Studio (Local)", version="0.1.0")


@app.middleware("http")
async def no_stale_frontend_cache(request: Request, call_next):
    response = await call_next(request)
    path = request.url.path
    if path == "/" or path.startswith("/static/") or path.startswith("/assets/"):
        response.headers["Cache-Control"] = "no-store, must-revalidate"
        response.headers["Pragma"] = "no-cache"
    return response


def _compute_asset_version() -> str:
    h = hashlib.sha256()
    candidates = [
        ASSETS_DIR / "icon.svg",
        FRONTEND_DIR / "index.html",
        FRONTEND_DIR / "css" / "styles.css",
        *sorted((FRONTEND_DIR / "js").glob("*.js")),
    ]
    for p in candidates:
        if p.exists():
            h.update(p.read_bytes())
    return h.hexdigest()[:10]


if FRONTEND_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(FRONTEND_DIR)), name="static")
if ASSETS_DIR.exists():
    app.mount("/assets", StaticFiles(directory=str(ASSETS_DIR)), name="assets")


class DownloadRequest(BaseModel):
    force: bool = False


class SanityCheckRequest(BaseModel):
    provider: Literal["ollama", "llamacpp"] = "ollama"
    base_url: str | None = None
    model: str = "cellgemma-e4b:latest"
    num_ctx: int = Field(default=8192, ge=2048, le=32768)


class PreviewInputRequest(BaseModel):
    dataset: str = "tahoe"
    cell_idx: int = Field(default=0, ge=0, le=500)
    kind: Literal["drug", "crispr", "raw"] = "drug"
    smiles: str = ""
    gene: str = ""
    custom_cell_text: str = ""


class CustomCellParseRequest(BaseModel):
    dataset: str = "tahoe"
    raw_text: str


class PredictStreamRequest(BaseModel):
    dataset: str = "tahoe"
    cell_idx: int = Field(default=0, ge=0, le=500)
    kind: Literal["drug", "crispr", "raw"] = "drug"
    drug_name: str = Field(default="Custom Compound", max_length=80)
    smiles: str = Field(default="", max_length=450)
    concentration_um: float = Field(default=0.5, ge=0.0001, le=1000.0)
    gene: str = Field(default="", max_length=24)
    raw_perturbation: str = Field(default="", max_length=1500)
    custom_cell_text: str = Field(default="", max_length=200000)
    max_new_tokens: int = Field(default=512, ge=24, le=8192)
    temperature: float = Field(default=0.0, ge=0.0, le=1.5)
    top_k: int = Field(default=64, ge=1, le=200)
    top_p: float = Field(default=0.95, ge=0.1, le=1.0)
    num_ctx: int = Field(default=8192, ge=2048, le=32768)
    provider: Literal["ollama", "llamacpp"] = "ollama"
    base_url: str | None = None
    model: str = "cellgemma-e4b:latest"
    save_history: bool = True


class BatchItemRequest(BaseModel):
    label: str = Field(default="", max_length=120)
    dataset: str = Field(default="tahoe", max_length=40)
    cell_idx: int = Field(default=0, ge=0, le=500)
    kind: Literal["drug", "crispr", "raw"] = "drug"
    drug_name: str = Field(default="", max_length=80)
    smiles: str = Field(default="", max_length=450)
    concentration_um: float = Field(default=0.5, ge=0.0001, le=1000.0)
    gene: str = Field(default="", max_length=24)
    raw_perturbation: str = Field(default="", max_length=2000)
    custom_cell_text: str = Field(default="", max_length=200000)


class BatchStreamRequest(BaseModel):
    items: list[BatchItemRequest] = Field(..., min_length=1, max_length=32)
    tracked_genes: list[str] = Field(default_factory=list)
    max_new_tokens: int = Field(default=256, ge=24, le=4096)
    temperature: float = Field(default=0.0, ge=0.0, le=1.5)
    top_k: int = Field(default=64, ge=1, le=200)
    top_p: float = Field(default=0.95, ge=0.1, le=1.0)
    num_ctx: int = Field(default=8192, ge=2048, le=32768)
    provider: Literal["ollama", "llamacpp"] = "ollama"
    base_url: str | None = None
    model: str = "cellgemma-e4b:latest"
    save_history: bool = True


class SequenceStrandInput(BaseModel):
    name: str = Field(default="Strand", max_length=60)
    seq: str = Field(default="", max_length=3000)


class SequenceAnalyzeRequest(BaseModel):
    strands: list[SequenceStrandInput] = Field(..., min_length=1, max_length=12)
    temp_c: float = Field(default=37.0, ge=0.0, le=100.0)
    na_mm: float = Field(default=150.0, ge=1.0, le=2000.0)
    conc_um: float = Field(default=1.0, ge=0.001, le=500.0)


def _sse_pack(payload: dict[str, Any]) -> str:
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"


@app.get("/")
async def index() -> HTMLResponse:
    index_path = FRONTEND_DIR / "index.html"
    if not index_path.exists():
        raise HTTPException(status_code=404, detail="Frontend index.html not found.")
    ver = _compute_asset_version()
    html = index_path.read_text(encoding="utf-8")
    html = html.replace("/static/css/styles.css", f"/static/css/styles.css?v={ver}")
    html = html.replace("/static/js/app.js", f"/static/js/app.js?v={ver}")
    html = html.replace("/assets/icon.svg", f"/assets/icon.svg?v={ver}")
    return HTMLResponse(
        content=html,
        headers={"Cache-Control": "no-store, must-revalidate", "Pragma": "no-cache"},
    )


@app.get("/api/health")
async def api_health(
    provider: Literal["ollama", "llamacpp"] = Query(default="ollama"),
    base_url: str | None = Query(default=None),
) -> JSONResponse:
    llm_info = await llm_client.check_backend_health(provider=provider, base_url=base_url)
    return JSONResponse({
        "ok": True,
        "llm": llm_info,
        "assets": engine.assets.download_state,
        "datasets": engine.assets.list_datasets(),
        "has_rdkit": HAS_RDKIT,
    })


@app.get("/api/assets/status")
async def api_assets_status() -> JSONResponse:
    return JSONResponse({
        "assets": engine.assets.download_state,
        "datasets": engine.assets.list_datasets(),
    })


@app.post("/api/assets/download")
async def api_assets_download(req: DownloadRequest) -> JSONResponse:
    if req.force:
        engine.clear_caches()
    state = engine.assets.start_background_download(
        force=req.force,
        on_complete=engine.clear_caches,
    )
    return JSONResponse({"assets": state})


@app.post("/api/sanity-check")
async def api_sanity_check(req: SanityCheckRequest) -> JSONResponse:
    try:
        result = await llm_client.run_sanity_check(
            provider=req.provider,
            base_url=req.base_url,
            model=req.model,
            num_ctx=req.num_ctx,
        )
        return JSONResponse(result)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.get("/api/config")
async def api_config() -> JSONResponse:
    return JSONResponse({
        "presets": CURATED_PRESETS,
        "featured_crispr_genes": FEATURED_CRISPR_GENES,
        "raw_templates": RAW_PERTURBATION_TEMPLATES,
        "datasets": engine.assets.list_datasets(),
        "assets": engine.assets.download_state,
        "has_rdkit": HAS_RDKIT,
    })


@app.get("/api/genes/search")
async def api_genes_search(q: str = Query(default="", max_length=30)) -> JSONResponse:
    results = await asyncio.to_thread(engine.assets.search_genes, q, 24)
    return JSONResponse({"results": results})


@app.post("/api/preview/input")
async def api_preview_input(req: PreviewInputRequest) -> JSONResponse:
    try:
        res = await asyncio.to_thread(
            engine.preview_input,
            dataset=req.dataset,
            cell_idx=req.cell_idx,
            kind=req.kind,
            smiles=req.smiles,
            gene=req.gene,
            custom_cell_text=req.custom_cell_text,
        )
        return JSONResponse(res)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/custom-cell/parse")
async def api_custom_cell_parse(req: CustomCellParseRequest) -> JSONResponse:
    try:
        res = await asyncio.to_thread(engine.parse_custom_cell_text, req.raw_text, req.dataset)
        return JSONResponse({
            "dataset": res["dataset"],
            "mode_detected": res["mode_detected"],
            "input_gene_count": res["input_gene_count"],
            "matched_genes": res["matched_genes"],
            "vocab_coverage_pct": res["vocab_coverage_pct"],
            "unmatched_sample": res["unmatched_sample"],
            "top_baseline_genes": res["top_baseline_genes"],
        })
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/predict/stream")
async def api_predict_stream(req: PredictStreamRequest) -> StreamingResponse:
    async def event_gen():
        try:
            async for evt in engine.stream_predict(
                dataset=req.dataset,
                cell_idx=req.cell_idx,
                kind=req.kind,
                drug_name=req.drug_name,
                smiles=req.smiles,
                concentration_um=req.concentration_um,
                gene=req.gene,
                raw_perturbation=req.raw_perturbation,
                custom_cell_text=req.custom_cell_text,
                max_new_tokens=req.max_new_tokens,
                temperature=req.temperature,
                top_k=req.top_k,
                top_p=req.top_p,
                num_ctx=req.num_ctx,
                provider=req.provider,
                base_url=req.base_url,
                model=req.model,
                save_history=req.save_history,
            ):
                yield _sse_pack(evt)
        except Exception as exc:
            logger.exception("Prediction streaming error")
            yield _sse_pack({"type": "error", "message": str(exc)})

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.post("/api/batch/stream")
async def api_batch_stream(req: BatchStreamRequest) -> StreamingResponse:
    async def event_gen():
        try:
            items = [it.model_dump() for it in req.items]
            async for evt in engine.stream_batch(
                items=items,
                tracked_genes=req.tracked_genes,
                max_new_tokens=req.max_new_tokens,
                temperature=req.temperature,
                top_k=req.top_k,
                top_p=req.top_p,
                num_ctx=req.num_ctx,
                provider=req.provider,
                base_url=req.base_url,
                model=req.model,
                save_history=req.save_history,
            ):
                yield _sse_pack(evt)
        except Exception as exc:
            logger.exception("Batch streaming error")
            yield _sse_pack({"type": "error", "message": str(exc)})

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.get("/api/runs")
async def api_list_runs() -> JSONResponse:
    runs = await asyncio.to_thread(engine.storage.list_runs)
    return JSONResponse({"runs": runs})


@app.get("/api/runs/{run_id}")
async def api_get_run(run_id: str) -> JSONResponse:
    try:
        rec = await asyncio.to_thread(engine.storage.get_run, run_id)
        return JSONResponse(rec)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.delete("/api/runs/{run_id}")
async def api_delete_run(run_id: str) -> JSONResponse:
    try:
        deleted = await asyncio.to_thread(engine.storage.delete_run, run_id)
        if not deleted:
            raise HTTPException(status_code=404, detail="Run not found.")
        return JSONResponse({"deleted": True, "id": run_id})
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/runs/{run_id}/csv")
async def api_export_run_csv(run_id: str) -> PlainTextResponse:
    try:
        csv_text = await asyncio.to_thread(engine.storage.export_run_csv, run_id)
        return PlainTextResponse(
            content=csv_text,
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="{run_id}.csv"'},
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/sequence/presets")
async def api_sequence_presets() -> JSONResponse:
    return JSONResponse({"presets": SEQUENCE_PRESETS})


@app.post("/api/sequence/analyze")
async def api_sequence_analyze(req: SequenceAnalyzeRequest) -> JSONResponse:
    try:
        res = await asyncio.to_thread(
            analyze_sequences,
            strands_input=[s.model_dump() for s in req.strands],
            temp_c=req.temp_c,
            na_mm=req.na_mm,
            conc_um=req.conc_um,
        )
        return JSONResponse(res)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Sequence analysis error")
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/compare")
async def api_compare_runs(a: str = Query(...), b: str = Query(...)) -> JSONResponse:
    try:
        cmp_res = await asyncio.to_thread(engine.storage.compare_runs, a, b)
        return JSONResponse(cmp_res)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
