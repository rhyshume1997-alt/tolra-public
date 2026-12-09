#!/usr/bin/env python3
"""Storage object backup through the Storage API only (no database access), with a checksum manifest.

  BACKUP_SUPABASE_URL='https://<ref>.supabase.co'  BACKUP_SERVICE_KEY='<service role key>'  (read from the environment, never printed)
  scripts/backup-storage-objects.py <output dir> [--buckets a,b,c] [--expect-count N]

Lists every bucket (GET /storage/v1/bucket), walks every folder (POST /storage/v1/object/list/<bucket>, paged), downloads every object
(GET /storage/v1/object/<bucket>/<path>) into <output dir>/files/<bucket>/<path>, and writes <output dir>/manifest.tsv:
bucket, path, bytes, sha256, content-type, updated_at. Read-only: nothing is written to Storage or the database. Fails (exit 1) on any
listing or download error, on a size that differs from the API's size, on a second listing that differs from the first (an object changed
during the copy), or when --expect-count N is given and N objects were not found. Encrypting and storing the result is the caller's job
(never upload it to GitHub; see docs/release/BACKUP_AND_RESTORE_PROCEDURE.md).
"""
import hashlib, json, os, sys, urllib.parse, urllib.request, urllib.error

PAGE = 100

def req(base, key, method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(base + path, data=data, method=method, headers={
        "Authorization": "Bearer " + key, "apikey": key, **({"Content-Type": "application/json"} if data else {})})
    return urllib.request.urlopen(r, timeout=120)

def list_folder(base, key, bucket, prefix):
    """Yields (name, meta-or-None) for one folder level, all pages. A folder has no id in the listing."""
    offset = 0
    while True:
        with req(base, key, "POST", f"/storage/v1/object/list/{urllib.parse.quote(bucket)}",
                 {"prefix": prefix, "limit": PAGE, "offset": offset, "sortBy": {"column": "name", "order": "asc"}}) as resp:
            rows = json.load(resp)
        for row in rows:
            yield row
        if len(rows) < PAGE:
            return
        offset += PAGE

def walk(base, key, bucket, prefix=""):
    found = []
    for row in list_folder(base, key, bucket, prefix):
        path = prefix + row["name"]
        if row.get("id") is None:  # a folder
            found += walk(base, key, bucket, path + "/")
        else:
            meta = row.get("metadata") or {}
            found.append((path, int(meta.get("size") or 0), meta.get("mimetype") or "", row.get("updated_at") or ""))
    return found

def snapshot(base, key, buckets):
    return sorted((b, *o) for b in buckets for o in walk(base, key, b))

def main(argv):
    if len(argv) < 2:
        sys.exit(__doc__)
    out = argv[1]
    base, key = os.environ.get("BACKUP_SUPABASE_URL", "").rstrip("/"), os.environ.get("BACKUP_SERVICE_KEY", "")
    if not base or not key:
        sys.exit("BACKUP_SUPABASE_URL and BACKUP_SERVICE_KEY must be set")
    only = argv[argv.index("--buckets") + 1].split(",") if "--buckets" in argv else None
    expect = int(argv[argv.index("--expect-count") + 1]) if "--expect-count" in argv else None
    with req(base, key, "GET", "/storage/v1/bucket") as resp:
        buckets = sorted(b["id"] for b in json.load(resp))
    if only:
        buckets = [b for b in buckets if b in only]
    first = snapshot(base, key, buckets)
    os.makedirs(os.path.join(out, "files"), exist_ok=True)
    lines = []
    for bucket, path, size, mime, updated in first:
        target = os.path.join(out, "files", bucket, path)
        os.makedirs(os.path.dirname(target), exist_ok=True)
        h, n = hashlib.sha256(), 0
        with req(base, key, "GET", f"/storage/v1/object/{urllib.parse.quote(bucket)}/{urllib.parse.quote(path)}") as resp, open(target, "wb") as f:
            for chunk in iter(lambda: resp.read(1 << 20), b""):
                f.write(chunk); h.update(chunk); n += len(chunk)
        if size and n != size:
            sys.exit(f"FAIL {bucket}/{path}: {n} bytes, the API says {size}")
        lines.append(f"{bucket}\t{path}\t{n}\t{h.hexdigest()}\t{mime}\t{updated}")
    if snapshot(base, key, buckets) != first:
        sys.exit("FAIL: the listing changed during the copy (an object was added, replaced or deleted); run again")
    if expect is not None and len(lines) != expect:
        sys.exit(f"FAIL: found {len(lines)} objects, expected {expect}")
    with open(os.path.join(out, "manifest.tsv"), "w") as f:
        f.write("\n".join(lines) + ("\n" if lines else ""))
    print(f"[done] {len(lines)} objects in {len(buckets)} bucket(s); manifest.tsv written (names and checksums only printed to the file)")

if __name__ == "__main__":
    main(sys.argv)
