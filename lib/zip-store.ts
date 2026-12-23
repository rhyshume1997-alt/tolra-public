/**
 * BOUNDARY (modules 4 and 7): puts several files into one .zip, stored as they are (PDFs are already compressed, so nothing is gained by
 * squeezing them again). Pure: no browser, database or network access.
 * Inputs: files as a name and bytes. Output: the .zip as a Blob, with every file under its own safe name.
 * Must not change: a name never holds a folder, drive or parent path; two files never share a name (compared without upper and lower case,
 * as Windows does); every file carries its CRC32 so a damaged one is noticed; and anything the classic format can't hold (4 GB, 65,535
 * files) is refused with a message, never written as a file that won't open.
 */

/** The classic format's limits: sizes and positions are 32-bit, the number of files 16-bit. */
export const ZIP_MAX_BYTES = 0xffffffff;
export const ZIP_MAX_FILES = 0xffff;

const LOCAL_HEADER = 30;
const CENTRAL_HEADER = 46;
const END_RECORD = 22;
/** 2.0, what a plain stored file needs. */
const VERSION = 20;
/** General purpose bit 11: the file names are UTF-8. */
const UTF8_NAMES = 0x0800;
/** Characters kept of a name, the extension included. */
const MAX_NAME = 120;

export type ZipFile = { name: string; data: Uint8Array };

/** The files can't go in one .zip. The message is safe to show. */
export class ZipLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZipLimitError";
  }
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let bit = 0; bit < 8; bit++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  return c;
});

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** "invoice-1.pdf" as ["invoice-1", ".pdf"]; no extension when there isn't a short plain one. */
function splitExtension(name: string): [string, string] {
  const extension = /\.[A-Za-z0-9]{1,8}$/.exec(name)?.[0] ?? "";
  return [name.slice(0, name.length - extension.length), extension];
}

/** One file name with no path in it, that Windows, macOS and Linux can all save. */
export function safeZipName(raw: string): string {
  const cleaned = raw
    .normalize("NFC")
    // Control characters, invisible direction marks (they can disguise an extension) and broken halves of a character.
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/gu, "")
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/^[\s.-]+/, "")
    .replace(/[\s.]+$/, "");
  const [stem, extension] = splitExtension(cleaned);
  const short = [...stem].slice(0, MAX_NAME - extension.length).join("").trimEnd() || "file";
  // Windows keeps these names for devices, with or without an extension.
  const reserved = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(short);
  return `${reserved ? "_" : ""}${short}${extension}`;
}

/** Safe names in the same order, a repeated one numbered: "a.pdf", "a (2).pdf". */
export function uniqueZipNames(names: string[]): string[] {
  const used = new Set<string>();
  const counts = new Map<string, number>();
  return names.map((raw) => {
    const name = safeZipName(raw);
    const base = name.toLowerCase();
    const [stem, extension] = splitExtension(name);
    let candidate = name;
    let count = counts.get(base) ?? 1;
    while (used.has(candidate.toLowerCase())) candidate = `${stem} (${++count})${extension}`;
    counts.set(base, count);
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

/** Why these files can't go in one classic .zip, or null when they fit. `nameBytes` and `size` are per file. */
export function zipLimitProblem(files: Array<{ nameBytes: number; size: number }>): string | null {
  if (files.length > ZIP_MAX_FILES) return "There are too many files for one .zip (65,535 at most). Do them in two goes.";
  const total = files.reduce((sum, file) => sum + LOCAL_HEADER + CENTRAL_HEADER + 2 * file.nameBytes + file.size, END_RECORD);
  return total > ZIP_MAX_BYTES ? "These files are too big for one .zip (4 GB at most). Do them in two goes." : null;
}

/** The two 16-bit fields a zip keeps a local date and time in (1980 to 2107, to the even second). */
function dosDateTime(when: Date): { date: number; time: number } {
  const year = when.getFullYear();
  if (!(year >= 1980)) return { date: (1 << 5) | 1, time: 0 };
  if (year > 2107) return { date: (127 << 9) | (12 << 5) | 31, time: 0 };
  return {
    date: ((year - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate(),
    time: (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1),
  };
}

/** One .zip holding every file, in order. Throws ZipLimitError when they don't fit. */
export function zipStore(files: ZipFile[], when: Date = new Date()): Blob {
  const encoder = new TextEncoder();
  const names = uniqueZipNames(files.map((file) => file.name)).map((name) => encoder.encode(name));
  const problem = zipLimitProblem(files.map((file, i) => ({ nameBytes: names[i].length, size: file.data.length })));
  if (problem) throw new ZipLimitError(problem);

  const { date, time } = dosDateTime(when);
  const body: Uint8Array[] = [];
  const directory: Uint8Array[] = [];
  let offset = 0;
  let directorySize = 0;

  files.forEach(({ data }, i) => {
    const name = names[i];
    // The 26 bytes both headers share: version needed, flags, method 0 (stored), time, date, CRC, both sizes, name length, no extra field.
    const shared = new DataView(new ArrayBuffer(26));
    shared.setUint16(0, VERSION, true);
    shared.setUint16(2, UTF8_NAMES, true);
    shared.setUint16(6, time, true);
    shared.setUint16(8, date, true);
    shared.setUint32(10, crc32(data), true);
    shared.setUint32(14, data.length, true);
    shared.setUint32(18, data.length, true);
    shared.setUint16(22, name.length, true);
    const common = new Uint8Array(shared.buffer);

    const local = new Uint8Array(LOCAL_HEADER);
    new DataView(local.buffer).setUint32(0, 0x04034b50, true);
    local.set(common, 4);
    body.push(local, name, data);

    const central = new Uint8Array(CENTRAL_HEADER);
    const view = new DataView(central.buffer);
    view.setUint32(0, 0x02014b50, true);
    view.setUint16(4, VERSION, true);
    central.set(common, 6);
    view.setUint32(42, offset, true);
    directory.push(central, name);

    offset += LOCAL_HEADER + name.length + data.length;
    directorySize += CENTRAL_HEADER + name.length;
  });

  const end = new DataView(new ArrayBuffer(END_RECORD));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, directorySize, true);
  end.setUint32(16, offset, true);
  return new Blob([...body, ...directory, new Uint8Array(end.buffer)] as BlobPart[], { type: "application/zip" });
}
