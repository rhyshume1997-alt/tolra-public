/**
 * BOUNDARY (modules 4 and 7): the .zip several PDFs are downloaded in (lib/zip-store). Every archive is read back twice: by fflate, which
 * shares no code with the writer, and by the strict reader below, which checks each field of the format. The CRC32 is checked against zlib's.
 */
import { gzipSync } from "node:zlib";
import { unzipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { crc32, safeZipName, uniqueZipNames, ZIP_MAX_BYTES, ZIP_MAX_FILES, zipLimitProblem, ZipLimitError, zipStore } from "@/lib/zip-store";

const text = (value: string) => new TextEncoder().encode(value);
const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());
/** zlib writes the CRC32 of the data in a gzip file's last eight bytes. */
const zlibCrc = (data: Uint8Array) => { const gz = gzipSync(data); return gz.readUInt32LE(gz.length - 8); };

/** Reads a stored .zip and throws at the first thing the format doesn't allow: every byte of the file must be accounted for. */
function readStrictly(zip: Uint8Array) {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const need = (ok: boolean, what: string) => { if (!ok) throw new Error(`Bad zip: ${what}`); };
  const decode = (from: number, length: number) => new TextDecoder("utf-8", { fatal: true }).decode(zip.subarray(from, from + length));
  const end = zip.length - 22;
  need(view.getUint32(end, true) === 0x06054b50, "end record");
  need(view.getUint16(end + 4, true) === 0 && view.getUint16(end + 6, true) === 0 && view.getUint16(end + 20, true) === 0, "disks or comment");
  const count = view.getUint16(end + 10, true);
  need(view.getUint16(end + 8, true) === count, "file counts differ");
  const directory = view.getUint32(end + 16, true);
  need(directory + view.getUint32(end + 12, true) === end, "directory size or position");
  const files: Array<{ name: string; data: Uint8Array; date: number; time: number }> = [];
  let at = directory;
  let next = 0;
  for (let i = 0; i < count; i++) {
    need(view.getUint32(at, true) === 0x02014b50, "directory entry");
    const nameLength = view.getUint16(at + 28, true);
    const local = view.getUint32(at + 42, true);
    need(local === next, "gap or overlap between files");
    need(view.getUint32(local, true) === 0x04034b50, "file header");
    for (let b = 0; b < 26; b++) need(zip[at + 6 + b] === zip[local + 4 + b], "the two headers of a file differ");
    need(view.getUint16(local + 6, true) === 0x0800, "UTF-8 flag");
    need(view.getUint16(local + 8, true) === 0, "method");
    const size = view.getUint32(local + 18, true);
    need(view.getUint32(local + 22, true) === size, "sizes differ");
    const name = decode(at + 46, nameLength);
    need(decode(local + 30, nameLength) === name, "names differ");
    const data = zip.subarray(local + 30 + nameLength, local + 30 + nameLength + size);
    need(data.length === size, "cut short");
    need(view.getUint32(local + 14, true) === zlibCrc(data), "CRC32");
    files.push({ name, data, time: view.getUint16(local + 10, true), date: view.getUint16(local + 12, true) });
    next = local + 30 + nameLength + size;
    at += 46 + nameLength;
  }
  need(next === directory && at === end, "bytes left over");
  return files;
}

describe("a .zip of several files", () => {
  it("reads back byte for byte: a name with accents, an empty file, a large one", async () => {
    const large = new Uint8Array(12 * 1024 * 1024).map((_, i) => (i * 31 + (i >>> 8)) & 0xff);
    const files = [{ name: "invoice-INV-0001.pdf", data: text("%PDF-1.3 one") }, { name: "Société £ 請求書.pdf", data: text("two") }, { name: "empty.pdf", data: new Uint8Array(0) }, { name: "large.pdf", data: large }];
    const blob = zipStore(files);
    expect(blob.type).toBe("application/zip");
    const zip = await bytesOf(blob);
    const strict = readStrictly(zip);
    const fflate = unzipSync(zip);
    expect(strict.map((file) => file.name)).toEqual(files.map((file) => file.name));
    expect(Object.keys(fflate)).toEqual(files.map((file) => file.name));
    files.forEach((file, i) => {
      expect(Buffer.compare(strict[i].data, file.data)).toBe(0);
      expect(Buffer.compare(fflate[file.name], file.data)).toBe(0);
    });
  });

  it("the strict reader does notice one changed byte", async () => {
    const zip = await bytesOf(zipStore([{ name: "a.pdf", data: text("hello") }]));
    zip[30 + 5] ^= 1;
    expect(() => readStrictly(zip)).toThrow("CRC32");
  });

  it("writes the time in the format's own way, and copes with a clock set before 1980", async () => {
    const [file] = readStrictly(await bytesOf(zipStore([{ name: "a.pdf", data: text("x") }], new Date(2026, 11, 23, 14, 35, 42))));
    expect([file.date >> 9, (file.date >> 5) & 15, file.date & 31]).toEqual([46, 12, 23]);
    expect([file.time >> 11, (file.time >> 5) & 63, (file.time & 31) * 2]).toEqual([14, 35, 42]);
    const [old] = readStrictly(await bytesOf(zipStore([{ name: "a.pdf", data: text("x") }], new Date(1970, 0, 1))));
    expect([old.date, old.time]).toEqual([33, 0]);
  });

  it("CRC32 is the standard one", () => {
    expect(crc32(text("123456789"))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array(0))).toBe(0);
  });
});

describe("file names in the .zip", () => {
  it.each([
    ["../../etc/passwd.pdf", "etc-passwd.pdf"],
    ["C:\\Users\\acme\\a.pdf", "C-Users-acme-a.pdf"],
    ["/invoice-INV/001.pdf", "invoice-INV-001.pdf"],
    ["a\u202Efdp.exe\u0000.pdf", "afdp.exe.pdf"],
    ["..", "file"],
    ["", "file"],
    [".pdf", "pdf"],
    ["con.pdf", "_con.pdf"],
    ["trailing. ", "trailing"],
    ["half\ud800.pdf", "half.pdf"],
  ])("%j is saved as %j", (raw, safe) => expect(safeZipName(raw)).toBe(safe));

  it("a very long name is shortened and keeps its extension", () => {
    const name = safeZipName(`${"😀".repeat(400)}.pdf`);
    expect([...name]).toHaveLength(120);
    expect(name.endsWith("😀.pdf")).toBe(true);
  });

  it("a repeated name is numbered, without upper and lower case, and never takes a name already used", async () => {
    const names = ["a.pdf", "A.pdf", "a (2).pdf", "a.pdf", "x/a.pdf", "x-a.pdf"];
    const unique = uniqueZipNames(names);
    expect(unique).toEqual(["a.pdf", "A (2).pdf", "a (2) (2).pdf", "a (3).pdf", "x-a.pdf", "x-a (2).pdf"]);
    const files = readStrictly(await bytesOf(zipStore(names.map((name, i) => ({ name, data: text(String(i)) })))));
    expect(files.map((file) => [file.name, new TextDecoder().decode(file.data)])).toEqual(unique.map((name, i) => [name, String(i)]));
  });
});

describe("what the classic format can't hold is refused", () => {
  it("65,535 files fit and one more doesn't", () => {
    const files = Array.from({ length: ZIP_MAX_FILES + 1 }, () => ({ nameBytes: 5, size: 0 }));
    expect(zipLimitProblem(files.slice(1))).toBeNull();
    expect(zipLimitProblem(files)).toContain("65,535");
  });

  it("the writer refuses before writing anything", () => {
    const tooBig = { length: ZIP_MAX_BYTES } as unknown as Uint8Array;
    expect(() => zipStore([{ name: "a.pdf", data: tooBig }])).toThrow(ZipLimitError);
  });

  it("4 GB is counted with the headers, to the byte", () => {
    const headers = 30 + 46 + 2 * 5 + 22;
    expect(zipLimitProblem([{ nameBytes: 5, size: ZIP_MAX_BYTES - headers }])).toBeNull();
    expect(zipLimitProblem([{ nameBytes: 5, size: ZIP_MAX_BYTES - headers + 1 }])).toContain("4 GB");
    expect(zipLimitProblem([{ nameBytes: 5, size: 3e9 }, { nameBytes: 5, size: 3e9 }])).toContain("4 GB");
  });
});
