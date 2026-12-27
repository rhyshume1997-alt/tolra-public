# Local drawing analysis

This FastAPI process takes one drawing per request and returns measurements or text. It has no database connection, startup migration, pricing routes, AI model or persistent file store. Run it as a separate service alongside the costing API. Use a dedicated unprivileged OS account on a private host.

## Install and run

Tested with Python 3.12 on x86-64 Linux. The Open CASCADE wheel omits VTK. RapidOCR uses CPU ONNX Runtime and packaged models. On minimal Debian or Ubuntu installations OpenCV may also need `libgl1` and `libglib2.0-0`.

Set `COSTING_ENGINE_TOKEN` to the same nonempty secret in both server environments. Keep the token out of source control and browser configuration.

```sh
cd services/costing-engine
python3.12 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 8011 --workers 1
```

Set the following in the **Tolra server** environment and restart Tolra when the two processes share a host.

```dotenv
DRAWING_PARSER_URL=http://127.0.0.1:8011
```

This optional base URL defaults to `COSTING_ENGINE_URL` for deployments that route both parser endpoints to this process on the existing engine host. Leave the costing URL pointing to the pricing service. Only use a trusted HTTP(S) destination. Use HTTPS between machines. Requests include the customer's drawing bytes, a generic filename, `Authorization: Bearer <COSTING_ENGINE_TOKEN>` and the signed-in company's UUID in `X-Org-Id`. Redirects are refused. Missing configuration or unavailable endpoints leave digital PDF reading available.

## RFQ workflow

With `inbox-flow:on`, an admin or office user can select **Read attachments** on a quote opened from an RFQ. Review the counts and any skipped files. **Use drawing details** adds one model's measurements to the description. Multiple models stay separate for review. **Draft with AI** automatically reads attachments if needed and sends only merged text to the existing AI route. That text goes to the configured AI provider. Check the OCR and assignment of models to parts against the originals. Only a person or costing can supply a price.

Both routes accept a fixed-length multipart POST containing one field named `file`.

- `/parse-step` reads up to 20 MiB of STEP or STP solid geometry. Bounds are axis aligned and sorted largest first. Stock is an estimate with 5 mm added to each overall dimension. Removal ratio is one minus the summed solid volume divided by the bounding box volume. Cylindrical faces include bosses and split surfaces and are not a hole count. Surface-only models and invalid solids are unsupported.
- `/ocr-pdf` reads up to 10 MiB, renders the first five pages at up to 200 DPI (2,600 pixels per side, five megapixels), and returns up to 20,000 characters with a truncation flag. Recognisable commercial rows are discarded. OCR can misread or omit labels and numbers. Never rely on OCR for pricing.

Tolra reads at most five files of each type within the existing 40-second budget. Digital PDFs are processed first. A single worker allows one native job at a time, with an 18-second subprocess timeout and a 3 GiB virtual address space ceiling on Linux. Run one Uvicorn worker on small machines. Busy, unsupported and slow drawings are reported as unread.

## Local tests

```sh
.venv/bin/python -m pip install -r requirements-test.txt
.venv/bin/python -m pytest -q
```

Tests generate solid models and raster-only PDFs locally. No mailbox, database or paid API is required.
