import zlib from "node:zlib";

export interface ZipEntry {
  name: string;
  data: Buffer;
}

const MAX_ZIP_ENTRIES = 300;
const MAX_ENTRY_BYTES = 5 * 1024 * 1024; // 5 MB per file
const MAX_TOTAL_BYTES = 25 * 1024 * 1024; // 25 MB total uncompressed

const UNSAFE_EXTENSIONS = new Set([
  ".exe",
  ".bat",
  ".cmd",
  ".sh",
  ".ps1",
  ".vbs",
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".php",
  ".py",
  ".rb",
  ".pl",
  ".dll",
  ".so",
  ".dylib",
  ".msi",
  ".app",
  ".scr",
  ".jar",
  ".html",
  ".htm",
  ".svg",
]);

export function getExtension(filename: string): string {
  const base = filename.split(/[\\/]/).pop() ?? "";
  const idx = base.lastIndexOf(".");
  return idx >= 0 ? base.slice(idx).toLowerCase() : "";
}

export function isUnsafeFilename(filename: string): boolean {
  const normalized = filename.replace(/\\/g, "/");
  if (!normalized || normalized.startsWith("/") || normalized.includes("..")) return true;
  if (normalized.includes("\0")) return true;
  const ext = getExtension(normalized);
  return UNSAFE_EXTENSIONS.has(ext);
}

/**
 * Pure Node.js PKZIP reader (supports STORE method 0 and DEFLATE method 8).
 * Enforces zip-bomb size/count caps and rejects unsafe paths/extensions.
 */
export function extractZipEntries(buffer: Buffer): ZipEntry[] {
  if (buffer.length < 22) {
    throw new Error("Invalid or empty ZIP archive.");
  }

  // Locate End of Central Directory (EOCD: 0x06054b50)
  let eocdOffset = -1;
  const minOffset = Math.max(0, buffer.length - 65_557);
  for (let i = buffer.length - 22; i >= minOffset; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error("Invalid ZIP archive: missing end-of-central-directory record.");
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new Error(`ZIP archive contains too many entries (max ${MAX_ZIP_ENTRIES}).`);
  }
  if (cdOffset >= buffer.length) {
    throw new Error("Corrupt ZIP archive: invalid central directory offset.");
  }

  const entries: ZipEntry[] = [];
  let cursor = cdOffset;
  let totalUncompressed = 0;

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error("Corrupt ZIP archive: invalid central directory entry.");
    }
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = buffer.readUInt32LE(cursor + 42);

    const nameStart = cursor + 46;
    const rawName = buffer.subarray(nameStart, nameStart + nameLen).toString("utf8");
    cursor = nameStart + nameLen + extraLen + commentLen;

    // Skip directory entries and macOS metadata
    if (rawName.endsWith("/") || rawName.startsWith("__MACOSX/")) {
      continue;
    }
    if (isUnsafeFilename(rawName)) {
      throw new Error(`Rejected unsafe file inside ZIP archive: "${rawName}"`);
    }
    if (uncompressedSize > MAX_ENTRY_BYTES) {
      throw new Error(`File "${rawName}" exceeds the 5 MB per-file limit.`);
    }
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_TOTAL_BYTES) {
      throw new Error("ZIP archive exceeds the 25 MB total uncompressed size limit.");
    }

    if (localHeaderOffset + 30 > buffer.length || buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Corrupt ZIP local header for "${rawName}".`);
    }
    const lhNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const lhExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buffer.length) {
      throw new Error(`Truncated ZIP entry data for "${rawName}".`);
    }

    const compressed = buffer.subarray(dataStart, dataEnd);
    let data: Buffer;
    if (method === 0) {
      data = Buffer.from(compressed);
    } else if (method === 8) {
      data = zlib.inflateRawSync(compressed, { maxOutputLength: MAX_ENTRY_BYTES });
    } else {
      throw new Error(`Unsupported ZIP compression method (${method}) for "${rawName}".`);
    }

    if (data.length > MAX_ENTRY_BYTES) {
      throw new Error(`Decompressed file "${rawName}" exceeds 5 MB limit.`);
    }
    entries.push({ name: rawName.replace(/\\/g, "/"), data });
  }

  return entries;
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

function colRefToIndex(ref: string): number {
  const letters = ref.replace(/[^A-Z]/gi, "").toUpperCase();
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, idx - 1);
}

/**
 * Extracts rows from an XLSX archive (reads xl/sharedStrings.xml and first worksheet).
 */
export function parseXlsxBuffer(buffer: Buffer): string[][] {
  const entries = extractZipEntries(buffer);
  const sharedEntry = entries.find((e) => e.name.toLowerCase() === "xl/sharedstrings.xml");
  const sheetEntry =
    entries.find((e) => e.name.toLowerCase() === "xl/worksheets/sheet1.xml") ??
    entries.find((e) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(e.name));

  if (!sheetEntry) {
    throw new Error("Invalid XLSX file: no worksheet found.");
  }

  const sharedStrings: string[] = [];
  if (sharedEntry) {
    const ssXml = sharedEntry.data.toString("utf8");
    const siMatches = ssXml.match(/<si\b[^>]*>[\s\S]*?<\/si>/g) ?? [];
    for (const si of siMatches) {
      const tParts = [...si.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => decodeXmlEntities(m[1]));
      sharedStrings.push(tParts.join(""));
    }
  }

  const sheetXml = sheetEntry.data.toString("utf8");
  const rows: string[][] = [];
  const rowMatches = sheetXml.match(/<row\b[^>]*>[\s\S]*?<\/row>/g) ?? [];
  for (const rowXml of rowMatches) {
    const rowVals: string[] = [];
    const cellRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
    let m: RegExpExecArray | null;
    while ((m = cellRegex.exec(rowXml)) !== null) {
      const attrs = m[1];
      const inner = m[2];
      const refMatch = attrs.match(/\br="([A-Z]+\d+)"/i);
      const typeMatch = attrs.match(/\bt="([^"]+)"/i);
      const colIdx = refMatch ? colRefToIndex(refMatch[1]) : rowVals.length;
      const cellType = typeMatch?.[1] ?? "";

      let val = "";
      if (cellType === "inlineStr") {
        const isMatch = inner.match(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/);
        val = isMatch ? decodeXmlEntities(isMatch[1]) : "";
      } else {
        const vMatch = inner.match(/<v>([\s\S]*?)<\/v>/);
        if (vMatch) {
          if (cellType === "s") {
            val = sharedStrings[Number(vMatch[1])] ?? "";
          } else {
            val = decodeXmlEntities(vMatch[1]);
          }
        }
      }
      rowVals[colIdx] = val.trim();
    }
    if (rowVals.some((v) => v && v.length > 0)) {
      rows.push(rowVals.map((v) => v ?? ""));
    }
  }
  return rows;
}

/**
 * Extracts readable text lines from a DOCX archive (word/document.xml).
 */
export function parseDocxBuffer(buffer: Buffer): string {
  const entries = extractZipEntries(buffer);
  const docEntry = entries.find((e) => e.name.toLowerCase() === "word/document.xml");
  if (!docEntry) {
    throw new Error("Invalid DOCX file: word/document.xml not found.");
  }
  const xml = docEntry.data.toString("utf8");
  return decodeXmlEntities(
    xml
      .replace(/<\/w:tc>/g, " | ")
      .replace(/<\/w:p>/g, "\n")
      .replace(/<\/w:tr>/g, "\n")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Extracts literal text operators from uncompressed or FlateDecode PDF streams.
 */
export function extractPdfText(buffer: Buffer): string {
  const raw = buffer.toString("latin1");
  const chunks: string[] = [];

  const collectTextOps = (content: string) => {
    const matches = content.matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*(?:Tj|'|")/g);
    for (const m of matches) {
      const cleaned = m[1]
        .replace(/\\n/g, "\n")
        .replace(/\\r/g, " ")
        .replace(/\\t/g, "\t")
        .replace(/\\\(/g, "(")
        .replace(/\\\)/g, ")")
        .replace(/\\\\/g, "\\");
      if (cleaned.trim()) chunks.push(cleaned);
    }
    const tjArrays = content.matchAll(/\[([\s\S]*?)\]\s*TJ/g);
    for (const arr of tjArrays) {
      const parts = [...arr[1].matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)/g)].map((p) =>
        p[1].replace(/\\\(/g, "(").replace(/\\\)/g, ")").replace(/\\\\/g, "\\"),
      );
      if (parts.length > 0) chunks.push(parts.join(""));
    }
  };

  collectTextOps(raw);

  // Also decompress FlateDecode streams
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let sm: RegExpExecArray | null;
  while ((sm = streamRegex.exec(raw)) !== null) {
    const streamBytes = Buffer.from(sm[1], "latin1");
    try {
      const inflated = zlib.inflateSync(streamBytes, { maxOutputLength: MAX_ENTRY_BYTES }).toString("latin1");
      collectTextOps(inflated);
    } catch {
      /* stream not flate-encoded or non-text */
    }
  }

  return chunks.join("\n").trim();
}

/**
 * RFC-4180 compliant CSV parser.
 */
export function parseCsvText(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field.trim());
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((c) => c.length > 0)) rows.push(row);
  return rows;
}
