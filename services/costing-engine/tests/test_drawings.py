"""Local ASGI tests using generated solids and raster pages. No mail, database or external API."""
import asyncio
from io import BytesIO
import math
import os
from unittest.mock import patch

import httpx
from PIL import Image, ImageDraw, ImageFont
import pytest

with patch.dict(os.environ, COSTING_ENGINE_TOKEN="test-only"):
    from app.main import MIB, app

HEADERS = {"Authorization": "Bearer test-only", "X-Org-Id": "12345678-1234-4234-8234-123456789abc"}


def upload(name, data, headers=HEADERS):
    async def call():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            return await client.post("/ocr-pdf" if name.endswith(".pdf") else "/parse-step",
                                     headers=headers, files={"file": (name, data)})
    return asyncio.run(call())


def step_fixture(tmp_path, cylinder=False):
    from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
    from OCP.STEPControl import STEPControl_AsIs, STEPControl_Writer
    writer = STEPControl_Writer()
    shape = BRepPrimAPI_MakeCylinder(5, 30) if cylinder else BRepPrimAPI_MakeBox(10, 30, 20)
    writer.Transfer(shape.Shape(), STEPControl_AsIs)
    path = tmp_path / "drawing.step"
    writer.Write(str(path))
    return path.read_bytes()


def test_box(tmp_path):
    data = step_fixture(tmp_path)
    assert data.startswith(b"ISO-10303-21;")
    result = upload("PRICE 100.00.STP", data)
    assert result.status_code == 200
    facts = result.json()
    assert facts == upload("box.step", data).json()
    assert facts == {
        "units": "mm", "bounding_box_mm": {"length": 30, "width": 20, "height": 10},
        "recommended_stock_mm": {"length": 35, "width": 25, "height": 15},
        "stock_is_estimate": True, "stock_allowance_mm_per_axis": 5,
        "volume_cm3": 6, "bounding_box_volume_cm3": 6, "removal_ratio": 0,
        "surface_area_cm2": 22, "solid_count": 1, "cylindrical_face_count": 0,
        "summary": facts["summary"],
    }
    assert "estimated stock 35.0 × 25.0 × 15.0 mm" in facts["summary"]
    assert "price" not in result.text.lower()


def test_cylinder(tmp_path):
    facts = upload("part.step", step_fixture(tmp_path, True)).json()
    assert facts["cylindrical_face_count"] == 1
    assert facts["volume_cm3"] == pytest.approx(0.75 * math.pi)
    assert facts["removal_ratio"] == pytest.approx(1 - math.pi / 4, abs=1e-6)


def scan(pages=1):
    page = Image.new("RGB", (900, 400), "white")
    draw = ImageDraw.Draw(page)
    font = ImageFont.load_default(size=48)
    draw.text((70, 70), "MATERIAL STEEL", fill="black", font=font)
    draw.text((70, 210), "PRICE 123.45", fill="black", font=font)
    data = BytesIO()
    page.save(data, "PDF", resolution=200, save_all=True, append_images=[page] * (pages - 1))
    return data.getvalue()


@pytest.mark.parametrize("pages", [1, 6])
def test_real_scan(pages):
    result = upload("scan.pdf", scan(pages))
    assert result.status_code == 200
    answer = result.json()
    assert answer["pages_processed"] == min(5, pages)
    assert answer["truncated"] is (pages > 5)
    assert answer["text"].upper().count("STEEL") == min(5, pages)
    assert "123" not in answer["text"]


@pytest.mark.parametrize(("name", "data"), [
    ("bad.step", b"bad"), ("bad.stp", b"ISO-10303-21;\ninvalid\nEND-ISO-10303-21;"),
    ("bad.exe", b"ISO-10303-21;"), ("bad.pdf", b"bad"), ("bad.pdf", b"%PDF-garbage"),
])
def test_malformed(name, data):
    assert upload(name, data).status_code == 400


@pytest.mark.parametrize(("name", "mb"), [("big.step", 20), ("big.pdf", 10)])
def test_upload_limit(name, mb):
    assert upload(name, b"x" * (mb * MIB + 1)).status_code == 413


def test_auth_before_file_parsing():
    assert upload("box.step", b"", {}).status_code == 401
    assert upload("scan.pdf", b"", {**HEADERS, "Authorization": "Bearer wrong"}).status_code == 401
    assert upload("box.step", b"", {**HEADERS, "X-Org-Id": "bad"}).status_code == 400


def test_input_units_are_normalised(tmp_path):
    millimetres = step_fixture(tmp_path)
    centimetres = millimetres.replace(b".MILLI.,.METRE.", b".CENTI.,.METRE.")
    facts = upload("part.step", centimetres).json()
    assert facts["units"] == "mm"
    assert facts["bounding_box_mm"] == {"length": 300, "width": 200, "height": 100}
    assert facts["volume_cm3"] == 6000


def test_text_cap_and_split_price_labels(monkeypatch):
    from app import ocr

    def box(y, value):
        return ([[0, y], [100, y], [100, y + 10], [0, y + 10]], value, 0.99)

    rows = [box(0, "QTY32"), box(20, "UNIT"), box(20, "PRICE"), box(40, "123.45"),
            box(60, "Material: EN24T"), box(80, "a" * 21000)]
    monkeypatch.setattr(ocr, "RapidOCR", lambda **kwargs: lambda image: (rows, None))
    result = ocr.ocr_pdf(scan())
    assert result["text"].startswith("QTY 32\nMaterial: EN24T\n")
    assert len(result["text"]) == 20000
    assert result["truncated"]
