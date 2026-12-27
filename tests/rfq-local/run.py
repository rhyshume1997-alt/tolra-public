"""Generate synthetic drawings, serve Tolra's CPU parser on loopback and run the local RFQ checks.
Never start the web app, read a mailbox or use a real database or cloud model.
"""
import argparse
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import sys
import threading
import time
from datetime import datetime, timezone

import uvicorn
from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut
from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
from OCP.IFSelect import IFSelect_RetDone
from OCP.STEPControl import STEPControl_AsIs, STEPControl_Writer
from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
ENGINE = ROOT / "services" / "costing-engine"


def drawing(path, number, pages):
    """Raster-only sheets. Put the specification on the first sheet only."""
    font = ImageFont.load_default(size=52)
    sheets = []
    for page in range(1, pages + 1):
        sheet = Image.new("RGB", (1650, 2338), "white")
        draw = ImageDraw.Draw(sheet)
        draw.rectangle((60, 60, 1590, 2278), outline="black", width=3)
        draw.rectangle((300, 420, 1350, 1450), outline="black", width=6)
        draw.ellipse((620, 730, 1030, 1140), outline="black", width=6)
        draw.line((825, 350, 825, 1520), fill="black", width=2)
        draw.line((220, 935, 1430, 935), fill="black", width=2)
        draw.text((120, 110), f"PART NO: BRK-{number}", fill="black", font=font)
        draw.text((120, 230), f"SHEET {page} OF {pages}", fill="black", font=font)
        if page == 1:
            for i, label in enumerate(("MATERIAL: STEEL", f"QTY {number - 100}", "PRICE 7654.32")):
                draw.text((120, 1700 + i * 155), label, fill="black", font=font)
        sheets.append(sheet)
    sheets[0].save(path, "PDF", resolution=200, save_all=True, append_images=sheets[1:])


def fixtures(folder):
    drawing(folder / "scan.pdf", 112, 1)
    for i in range(5):
        drawing(folder / f"sheet-{i}.pdf", 112 + i, 5)
        # Five plates of known volume, each with one 8 mm through bore.
        length = 30 + i
        blank = BRepPrimAPI_MakeBox(length, 20, 10).Shape()
        axis = gp_Ax2(gp_Pnt(length / 2, 10, -1), gp_Dir(0, 0, 1))
        bore = BRepPrimAPI_MakeCylinder(axis, 4, 12).Shape()
        part = BRepAlgoAPI_Cut(blank, bore).Shape()
        writer = STEPControl_Writer()
        if writer.Transfer(part, STEPControl_AsIs) != IFSelect_RetDone:
            raise RuntimeError("Cannot generate STEP solid")
        name = f"model-{i}.stp" if i % 2 else f"model-{i}.step"
        if writer.Write(str(folder / name)) != IFSelect_RetDone:
            raise RuntimeError("Cannot write STEP file")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--parser-only", action="store_true", help="Only test drawing analysis. No model acceptance result.")
    parser.add_argument("--max-load", action="store_true", help="Use five 5-page scans and five models in the heavy case.")
    parser.add_argument("--model", choices=["qwen3.5:4b", "qwen3.5:9b"], default="qwen3.5:4b")
    parser.add_argument("--heavy-only", action="store_true", help="Only run heavy for a cold comparison.")
    args = parser.parse_args()
    node = shutil.which("node")
    vitest = ROOT / "node_modules/vitest/vitest.mjs"
    if not node or not vitest.exists():
        parser.error("Install Node 22+ and run npm ci in the repository root first.")
    folder = HERE / "runs" / datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S-%fZ")
    folder.mkdir(parents=True)
    print(f"Synthetic inputs and report: {folder}", flush=True)
    fixtures(folder)

    # Use the real service, a disposable credential and an OS-selected local port.
    os.environ["COSTING_ENGINE_TOKEN"] = secrets.token_hex(32)
    sys.path.insert(0, str(ENGINE))
    from app.main import app

    with socket.socket() as sock, socket.socket() as offline:
        # Reserve a non-listening loopback port for real connection refusals.
        offline.bind(("127.0.0.1", 0))
        sock.bind(("127.0.0.1", 0))
        server = uvicorn.Server(uvicorn.Config(app, log_level="warning", access_log=False))
        thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()
        try:
            start = time.monotonic()
            while not server.started:
                if not thread.is_alive() or time.monotonic() - start > 15:
                    raise RuntimeError("Local drawing service failed to start")
                time.sleep(0.05)
            env = dict(os.environ, RFQ_FIXTURES=str(folder), RFQ_PARSER_ONLY=str(int(args.parser_only)),
                       RFQ_MODEL=args.model, RFQ_HEAVY_ONLY=str(int(args.heavy_only)),
                       RFQ_OFFLINE_URL=f"http://127.0.0.1:{offline.getsockname()[1]}",
                       RFQ_LOAD="5" if args.max_load else "3",
                       DRAWING_PARSER_URL=f"http://127.0.0.1:{sock.getsockname()[1]}")
            return subprocess.run([node, str(vitest), "run", "--config", "tests/rfq-local/vitest.config.ts"],
                                  cwd=ROOT, env=env, check=False).returncode
        finally:
            server.should_exit = True
            thread.join(timeout=25)


if __name__ == "__main__":
    sys.exit(main())
