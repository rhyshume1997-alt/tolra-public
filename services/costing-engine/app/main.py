"""Authenticated, read-only drawing uploads in, bounded drawing facts out. No database or pricing."""
import asyncio
import hmac
import json
import os
from pathlib import Path
import subprocess
import sys
from uuid import UUID

from fastapi import FastAPI, HTTPException, Request
from starlette.datastructures import UploadFile

TOKEN = os.environ.get("COSTING_ENGINE_TOKEN", "").strip()
if not TOKEN:
    raise RuntimeError("COSTING_ENGINE_TOKEN is required")

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
MIB = 1024 * 1024
busy = asyncio.Lock()


def run_parser(kind: str, data: bytes) -> dict:
    # Isolate untrusted native parsers. A timeout kills the child, including work
    # that would otherwise continue after Tolra gives up on a slow drawing.
    try:
        result = subprocess.run(
            [sys.executable, "-m", "app.worker", kind],
            cwd=Path(__file__).resolve().parents[1],
            input=data, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            env={"OPENBLAS_NUM_THREADS": "1", "OMP_NUM_THREADS": "1", "MKL_NUM_THREADS": "1"},
            timeout=18,
        )
        if result.returncode:
            raise HTTPException(400, "Invalid or unsupported drawing.")
        return json.loads(result.stdout)
    except subprocess.TimeoutExpired:
        raise HTTPException(504, "Drawing analysis timed out.") from None


async def analyse(request: Request, kind: str, limit: int) -> dict:
    # Authenticate before multipart parsing, including for these non-/api routes.
    supplied = request.headers.get("authorization", "").encode()
    if not hmac.compare_digest(supplied, f"Bearer {TOKEN}".encode()):
        raise HTTPException(401, "Unauthorized")
    try:
        UUID(request.headers.get("x-org-id", ""))
    except ValueError:
        raise HTTPException(400, "Invalid X-Org-Id") from None

    # Tolra sends a fixed-length FormData body. Bound the envelope before
    # spooling, then enforce the exact file limit independently of metadata.
    length = request.headers.get("content-length", "")
    if not length.isdecimal() or len(length) > 10 or int(length) > limit + 65536:
        raise HTTPException(413, "Missing or excessive upload length.")
    if busy.locked():
        raise HTTPException(503, "Drawing parser busy.")
    async with busy:
        async with request.form(max_files=1, max_fields=0) as form:
            file = form.get("file")
            if not isinstance(file, UploadFile):
                raise HTTPException(400, "One file is required.")
            data = await file.read(limit + 1)
            if len(data) > limit:
                raise HTTPException(413, "File too large.")
            if kind == "step":
                if not (file.filename or "").lower().endswith((".stp", ".step")) or not data.lstrip().startswith(b"ISO-10303-21;"):
                    raise HTTPException(400, "Expected a STEP file.")
            elif not data.startswith(b"%PDF-"):
                raise HTTPException(400, "Expected a PDF.")
        return await asyncio.to_thread(run_parser, kind, data)


@app.post("/parse-step")
async def parse_step(request: Request):
    return await analyse(request, "step", 20 * MIB)


@app.post("/ocr-pdf")
async def ocr_pdf(request: Request):
    return await analyse(request, "pdf", 10 * MIB)
