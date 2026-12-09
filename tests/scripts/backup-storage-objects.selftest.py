#!/usr/bin/env python3
"""Self-test of scripts/backup-storage-objects.py against a fake Storage API on 127.0.0.1 (synthetic files only)."""
import hashlib, http.server, json, os, subprocess, sys, tempfile, threading
FILES = {("job-drawings", "org1/a.pdf"): b"A" * 10, ("job-drawings", "org1/sub/b.png"): b"B" * 250_000, ("org-logos", "org2/logo.png"): b"L"}
FILES.update({("quote-attachments", f"org1/f{i:03}.txt"): b"x" * i for i in range(1, 131)})  # > one page of 100
MUTATE = {"on": False}
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def _auth(self):
        return self.headers.get("Authorization") == "Bearer testkey"
    def do_GET(self):
        if not self._auth(): self.send_response(401); self.end_headers(); return
        if self.path == "/storage/v1/bucket":
            body = json.dumps([{"id": b} for b in sorted({b for b, _ in FILES})]).encode()
        elif self.path.startswith("/storage/v1/object/"):
            b, p = self.path[len("/storage/v1/object/"):].split("/", 1)
            from urllib.parse import unquote
            body = FILES.get((unquote(b), unquote(p)))
            if body is None: self.send_response(404); self.end_headers(); return
            if MUTATE["on"]: FILES[("org-logos", "org2/late.png")] = b"late"
        else: self.send_response(404); self.end_headers(); return
        self.send_response(200); self.end_headers(); self.wfile.write(body)
    def do_POST(self):
        if not self._auth(): self.send_response(401); self.end_headers(); return
        bucket = self.path.rsplit("/", 1)[1]
        req = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        prefix = req["prefix"]; seen = {}
        for (b, p), data in sorted(FILES.items()):
            if b != bucket or not p.startswith(prefix): continue
            rest = p[len(prefix):]
            if "/" in rest: seen.setdefault(rest.split("/")[0], None)
            else: seen[rest] = {"id": "x", "updated_at": "2026-01-01", "metadata": {"size": len(data), "mimetype": "text/plain"}}
        rows = [{"name": n, "id": (m or {}).get("id"), "updated_at": (m or {}).get("updated_at"), "metadata": (m or {}).get("metadata")} for n, m in sorted(seen.items())]
        rows = rows[req["offset"]:req["offset"] + req["limit"]]
        body = json.dumps(rows).encode(); self.send_response(200); self.end_headers(); self.wfile.write(body)
srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H); threading.Thread(target=srv.serve_forever, daemon=True).start()
env = {**os.environ, "BACKUP_SUPABASE_URL": f"http://127.0.0.1:{srv.server_port}", "BACKUP_SERVICE_KEY": "testkey"}
script = os.path.join(os.path.dirname(__file__), "..", "..", "scripts", "backup-storage-objects.py")
def run(out, *extra): return subprocess.run([sys.executable, script, out, *extra], env=env, capture_output=True, text=True)
with tempfile.TemporaryDirectory() as d:
    r = run(d, "--expect-count", str(len(FILES))); assert r.returncode == 0, r.stdout + r.stderr
    rows = [l.split("\t") for l in open(os.path.join(d, "manifest.tsv")).read().splitlines()]
    assert len(rows) == len(FILES), len(rows)
    for b, p, n, sha, *_ in rows:
        data = FILES[(b, p)]; assert int(n) == len(data) and sha == hashlib.sha256(data).hexdigest(), (b, p)
        assert open(os.path.join(d, "files", b, p), "rb").read() == data
    print("ok: every object listed (incl. nested folder and a >100 object folder), downloaded, size and sha256 match")
with tempfile.TemporaryDirectory() as d:
    r = run(d, "--expect-count", "5"); assert r.returncode == 1 and "expected 5" in r.stderr, r.stderr; print("ok: wrong expected count fails")
with tempfile.TemporaryDirectory() as d:
    MUTATE["on"] = True; r = run(d); assert r.returncode == 1 and "changed during the copy" in r.stderr, r.stdout + r.stderr; print("ok: an object added during the copy fails the run")
bad = dict(env, BACKUP_SERVICE_KEY="wrong")
with tempfile.TemporaryDirectory() as d:
    r = subprocess.run([sys.executable, script, d], env=bad, capture_output=True, text=True); assert r.returncode != 0; assert "wrong" not in (r.stdout + r.stderr); print("ok: bad key fails and the key is never printed")
