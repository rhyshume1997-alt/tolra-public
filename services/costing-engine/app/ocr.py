"""Rasterise a bounded number of pages for CPU OCR. Return drawing text only, never pricing."""
import math
import re
from contextlib import closing

import cv2
import pypdfium2 as pdfium
from rapidocr_onnxruntime import RapidOCR

MAX_PAGES = 5
MAX_CHARS = 20_000
COMMERCIAL = re.compile(
    r"[£$€¥₹]|price|pricing|cost|subtotal|amount|discount|unit\s*rate|total\s*(?:due|[:=]|\d)|\bvat(?![a-z])"
    r"|(?<![a-z])(?:GBP|USD|EUR|CAD(?=\s*\d)|AUD|JPY|CHF)(?![a-z])|\d\s*(?:each|/pc)\b", re.I,
)
CONTROLS = re.compile(r"[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]")


def drawing_lines(results):
    # OCR may split a label and its value into different boxes. Keep them on
    # the same row so e.g. a unit price cannot lose its label during filtering.
    row = []
    centre = tolerance = 0
    for points, text, _ in results or []:
        ys = [point[1] for point in points]
        mid = (max(ys) + min(ys)) / 2
        if row and abs(mid - centre) > tolerance:
            yield " ".join(row)
            row = []
        if not row:
            centre = mid
            tolerance = (max(ys) - min(ys)) / 2
        row.append(" ".join(CONTROLS.sub(" ", text).split()))
    if row:
        yield " ".join(row)


def ocr_pdf(data: bytes) -> dict:
    cv2.setNumThreads(1)
    text = ""
    processed = 0
    with closing(pdfium.PdfDocument(data)) as pdf:
        count = len(pdf)
        if not count:
            raise ValueError("Empty PDF")
        engine = RapidOCR(intra_op_num_threads=1, inter_op_num_threads=1)
        for index in range(min(count, MAX_PAGES)):
            with closing(pdf[index]) as page:
                width, height = page.get_size()
                if not all(math.isfinite(v) and v > 0 for v in (width, height)):
                    raise ValueError("Invalid page size")
                # 200 DPI for normal pages, bounded pixels even for A0 drawings.
                scale = min(200 / 72, 2600 / max(width, height), math.sqrt(5_000_000 / (width * height)))
                with closing(page.render(scale=scale)) as bitmap:
                    results, _ = engine(bitmap.to_numpy())
            processed += 1
            lines = []
            rows = list(drawing_lines(results))
            commercial = {i for i, line in enumerate(rows)
                          if COMMERCIAL.search(line) or COMMERCIAL.search(line.replace(" ", ""))}
            for i, line in enumerate(rows):
                if i in commercial or ((i - 1 in commercial or i + 1 in commercial) and re.fullmatch(r"[\d., ]+", line)):
                    continue
                # Recover explicit RFQ cues when OCR joins the label and value.
                line = re.sub(r"^(qty|quantity)(?=\d)", r"\1 ", line, flags=re.I)
                line = re.sub(r"^material[: ]*(?=[a-z0-9])", "Material: ", line, flags=re.I)
                lines.append(line)
            text = "\n".join([text, *lines]).strip()
            if len(text) >= MAX_CHARS:
                break
    return {"pages_processed": processed, "text": text[:MAX_CHARS],
            "truncated": processed < count or len(text) > MAX_CHARS}
