"""Async local inference client for Ollama (raw completion) and llama.cpp server."""

from __future__ import annotations

import json
import re
import time
from typing import Any, AsyncIterator

import httpx

SANITY_TOKEN_RE = re.compile(r"^[+-][A-Z0-9_\-]+$")

SANITY_PROMPT_BODY = (
    "Examine how the single-cell sample, captured in 'Source:', responds "
    "transcriptionally to the perturbation under the stated experimental "
    "conditions. You are given the dataset-wide average prediction in 'Mean "
    "Global prediction:' and you need to predict the residual from that mean "
    "to the true final expression.\n\n"
    "Drug name: Panobinostat\n"
    "Drug SMILES: Cc1[nH]c2ccccc2c1CCNCc1ccc(/C=C/C(=O)NO)cc1\n"
    "Concentration: 0.5 uM\n\n"
    "Source: MALAT1 TMSB4X B2M EEF1A1 ACTB FTL RPL13 RPS18 RPLP1 TPT1 H1-0 CALR MDM2\n\n"
    "Mean Global prediction: MALAT1 TMSB4X B2M EEF1A1 ACTB FTL RPL13 RPS18 RPLP1 TPT1 H1-0 CALR MDM2\n"
    "Target: "
)


def format_gemma4_raw_prompt(prompt_body: str) -> str:
    """Wraps CellGemma body in Gemma 4 turn tags WITHOUT <bos> (GGUF adds <bos> automatically)."""
    return f"<|turn>user\n{prompt_body}<turn|>\n<|turn>model\n"


def default_base_url(provider: str) -> str:
    return "http://127.0.0.1:8080" if provider == "llamacpp" else "http://127.0.0.1:11434"


async def check_backend_health(provider: str = "ollama", base_url: str | None = None) -> dict[str, Any]:
    """Probes local Ollama or llama.cpp server and enumerates available models."""
    url = (base_url or default_base_url(provider)).rstrip("/")
    async with httpx.AsyncClient(timeout=3.5) as client:
        if provider == "llamacpp":
            try:
                r = await client.get(f"{url}/health")
                r.raise_for_status()
                models = ["llama-server-loaded"]
                try:
                    pr = await client.get(f"{url}/props")
                    if pr.status_code == 200:
                        pdata = pr.json()
                        mpath = pdata.get("model_path") or pdata.get("model_alias")
                        if mpath:
                            models = [str(mpath)]
                except Exception:
                    pass
                return {
                    "connected": True,
                    "provider": "llamacpp",
                    "base_url": url,
                    "models": models,
                    "cellgemma_models": models,
                    "error": "",
                }
            except Exception as exc:
                return {
                    "connected": False,
                    "provider": "llamacpp",
                    "base_url": url,
                    "models": [],
                    "cellgemma_models": [],
                    "error": str(exc),
                }

        try:
            r = await client.get(f"{url}/api/tags")
            r.raise_for_status()
            data = r.json()
            models = [str(m.get("name", "")) for m in data.get("models", []) if m.get("name")]
            cg_models = [m for m in models if "cellgemma" in m.lower()]
            return {
                "connected": True,
                "provider": "ollama",
                "base_url": url,
                "models": models,
                "cellgemma_models": cg_models,
                "error": "",
            }
        except Exception as exc:
            return {
                "connected": False,
                "provider": "ollama",
                "base_url": url,
                "models": [],
                "cellgemma_models": [],
                "error": str(exc),
            }


async def stream_raw_completion(
    prompt_body: str,
    provider: str = "ollama",
    base_url: str | None = None,
    model: str = "cellgemma-e4b:latest",
    max_new_tokens: int = 512,
    temperature: float = 0.0,
    top_k: int = 64,
    top_p: float = 0.95,
    min_p: float = 0.0,
    num_ctx: int = 8192,
) -> AsyncIterator[dict[str, Any]]:
    """Streams raw completion tokens from Ollama (/api/generate raw=true) or llama.cpp (/completion)."""
    url = (base_url or default_base_url(provider)).rstrip("/")
    wrapped = format_gemma4_raw_prompt(prompt_body)

    timeout = httpx.Timeout(connect=10.0, read=600.0, write=30.0, pool=10.0)
    async with httpx.AsyncClient(timeout=timeout) as client:
        if provider == "llamacpp":
            payload = {
                "prompt": wrapped,
                "n_predict": int(max_new_tokens),
                "temperature": float(temperature),
                "top_k": int(top_k),
                "top_p": float(top_p),
                "min_p": float(min_p),
                "samplers": ["temperature", "top_k", "top_p"],
                "stop": ["<turn|>"],
                "stream": True,
            }
            async with client.stream("POST", f"{url}/completion", json=payload) as resp:
                resp.raise_for_status()
                async for line in resp.aiter_lines():
                    if not line or not line.startswith("data:"):
                        continue
                    raw_json = line[5:].strip()
                    if not raw_json or raw_json == "[DONE]":
                        continue
                    evt = json.loads(raw_json)
                    yield {
                        "text": str(evt.get("content", "")),
                        "done": bool(evt.get("stop", False)),
                        "eval_count": evt.get("tokens_predicted"),
                        "prompt_eval_count": evt.get("tokens_evaluated"),
                    }
            return

        payload = {
            "model": model,
            "prompt": wrapped,
            "raw": True,
            "stream": True,
            "options": {
                "num_predict": int(max_new_tokens),
                "temperature": float(temperature),
                "top_k": int(top_k),
                "top_p": float(top_p),
                "min_p": float(min_p),
                "num_ctx": int(num_ctx),
                "stop": ["<turn|>"],
            },
        }
        async with client.stream("POST", f"{url}/api/generate", json=payload) as resp:
            if resp.status_code >= 400:
                body = await resp.aread()
                raise RuntimeError(f"Ollama returned HTTP {resp.status_code}: {body.decode('utf-8', errors='replace')}")
            async for line in resp.aiter_lines():
                if not line:
                    continue
                evt = json.loads(line)
                if evt.get("error"):
                    raise RuntimeError(f"Ollama error: {evt['error']}")
                yield {
                    "text": str(evt.get("response", "")),
                    "done": bool(evt.get("done", False)),
                    "eval_count": evt.get("eval_count"),
                    "prompt_eval_count": evt.get("prompt_eval_count"),
                }


async def run_sanity_check(
    provider: str = "ollama",
    base_url: str | None = None,
    model: str = "cellgemma-e4b:latest",
    num_ctx: int = 8192,
) -> dict[str, Any]:
    """Runs a quick 24-token deterministic verification confirming raw mode & gene-token integrity."""
    t0 = time.perf_counter()
    chunks: list[str] = []
    eval_count = 0
    async for evt in stream_raw_completion(
        prompt_body=SANITY_PROMPT_BODY,
        provider=provider,
        base_url=base_url,
        model=model,
        max_new_tokens=24,
        temperature=0.0,
        num_ctx=num_ctx,
    ):
        if evt["text"]:
            chunks.append(evt["text"])
        if evt.get("eval_count"):
            eval_count = int(evt["eval_count"])

    elapsed = max(1e-3, time.perf_counter() - t0)
    raw_out = "".join(chunks).strip()
    tokens = [t.strip() for t in raw_out.split() if t.strip()]
    valid = [t for t in tokens if SANITY_TOKEN_RE.match(t.upper())]
    ratio = (len(valid) / len(tokens)) if tokens else 0.0
    passed = len(tokens) >= 4 and ratio >= 0.8

    return {
        "passed": passed,
        "provider": provider,
        "model": model,
        "token_count": len(tokens),
        "valid_count": len(valid),
        "valid_pct": round(ratio * 100.0, 1),
        "eval_count": eval_count or len(tokens),
        "elapsed_s": round(elapsed, 2),
        "tok_per_s": round((eval_count or len(tokens)) / elapsed, 1),
        "raw_output": raw_out,
        "message": (
            f"Verified raw CellGemma completion ({len(valid)}/{len(tokens)} clean gene tokens, {round((eval_count or len(tokens)) / elapsed, 1)} tok/s)."
            if passed
            else f"Warning: unexpected output format ({len(valid)}/{len(tokens)} valid gene tokens). Check model name and raw-mode support."
        ),
    }
