// 4.1 Decode: bytes to text.
//
// The byte-order mark decides UTF-8, UTF-16 LE or UTF-16 BE (Excel's "Unicode text" export is
// UTF-16). Without a BOM the bytes must be valid UTF-8; if they aren't, they are read as
// Windows-1252 and a warning is recorded instead of mangling the text silently.
//
// This is written in plain TypeScript rather than with TextDecoder because the engine may not
// use platform APIs (section 3); TextDecoder is a Web and Node API, not part of the language.

import type { Encoding } from "../model/types";

export const MAX_FILE_BYTES = 200 * 1024 * 1024;

export type Decoded = { text: string; encoding: Encoding; warnings: string[] };

export class DecodeError extends Error {}

const CHUNK = 32768;

function fromCodeUnits(units: Uint16Array, length: number): string {
  const parts: string[] = [];
  for (let i = 0; i < length; i += CHUNK) {
    // apply() takes any array-like, so a typed-array view avoids copying into a plain array.
    parts.push(String.fromCharCode.apply(null, units.subarray(i, Math.min(length, i + CHUNK)) as unknown as number[]));
  }
  return parts.join("");
}

function decodeUtf16(bytes: Uint8Array, start: number, littleEndian: boolean): string {
  const n = Math.floor((bytes.length - start) / 2);
  const units = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    const a = bytes[start + 2 * i] ?? 0;
    const b = bytes[start + 2 * i + 1] ?? 0;
    units[i] = littleEndian ? a | (b << 8) : (a << 8) | b;
  }
  return fromCodeUnits(units, n);
}

/** Bytes that are all ASCII, as a string, without copying them into code units first. */
function asciiOrNull(bytes: Uint8Array, start: number): string | null {
  for (let i = start; i < bytes.length; i++) if (bytes[i]! >= 0x80) return null;
  const parts: string[] = [];
  for (let i = start; i < bytes.length; i += CHUNK) {
    parts.push(String.fromCharCode.apply(null, bytes.subarray(i, Math.min(bytes.length, i + CHUNK)) as unknown as number[]));
  }
  return parts.join("");
}

/** Strict UTF-8: returns null on any invalid sequence (overlong, surrogate, past U+10FFFF, cut off). */
export function decodeUtf8Fatal(bytes: Uint8Array, start = 0): string | null {
  const ascii = asciiOrNull(bytes, start);
  if (ascii !== null) return ascii;
  const units = new Uint16Array(bytes.length - start);
  let n = 0;
  let i = start;
  const len = bytes.length;
  while (i < len) {
    const b0 = bytes[i]!;
    if (b0 < 0x80) {
      units[n++] = b0;
      i++;
      continue;
    }
    let need: number;
    let cp: number;
    let min: number;
    if (b0 >= 0xc2 && b0 <= 0xdf) {
      need = 1;
      cp = b0 & 0x1f;
      min = 0x80;
    } else if (b0 >= 0xe0 && b0 <= 0xef) {
      need = 2;
      cp = b0 & 0x0f;
      min = 0x800;
    } else if (b0 >= 0xf0 && b0 <= 0xf4) {
      need = 3;
      cp = b0 & 0x07;
      min = 0x10000;
    } else {
      return null;
    }
    for (let k = 1; k <= need; k++) {
      const b = bytes[i + k];
      if (b === undefined || (b & 0xc0) !== 0x80) return null;
      cp = (cp << 6) | (b & 0x3f);
    }
    if (cp < min || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return null;
    if (cp >= 0x10000) {
      const v = cp - 0x10000;
      units[n++] = 0xd800 + (v >> 10);
      units[n++] = 0xdc00 + (v & 0x3ff);
    } else {
      units[n++] = cp;
    }
    i += need + 1;
  }
  return fromCodeUnits(units, n);
}

// Windows-1252 bytes 0x80–0x9F. Bytes the code page leaves undefined map to the same code
// point, as the WHATWG Encoding standard does.
const CP1252_HIGH = [
  0x20ac, 0x81, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x8d, 0x017d,
  0x8f, 0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x9d,
  0x017e, 0x0178,
];

export function decodeWindows1252(bytes: Uint8Array): string {
  const units = new Uint16Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    units[i] = b >= 0x80 && b <= 0x9f ? CP1252_HIGH[b - 0x80]! : b;
  }
  return fromCodeUnits(units, bytes.length);
}

/**
 * A strict UTF-8 decoder the caller may supply, returning null on invalid bytes. The browser
 * worker passes the native TextDecoder({ fatal: true }), which is many times faster; the engine
 * itself never touches platform APIs, and falls back to its own decoder when none is given.
 */
export type Utf8Decoder = (bytes: Uint8Array) => string | null;

export function decode(bytes: Uint8Array, utf8: Utf8Decoder = (b) => decodeUtf8Fatal(b)): Decoded {
  if (bytes.length > MAX_FILE_BYTES) {
    throw new DecodeError(
      `This file is ${Math.round(bytes.length / 1024 / 1024)} MB. The limit is 200 MB; a monthly export is usually a few MB. Export a shorter date range and try again.`,
    );
  }
  const [b0, b1, b2] = [bytes[0], bytes[1], bytes[2]];
  if (b0 === 0xef && b1 === 0xbb && b2 === 0xbf) {
    const text = utf8(bytes.subarray(3));
    if (text !== null) return { text, encoding: "utf-8", warnings: [] };
    return {
      text: decodeWindows1252(bytes.subarray(3)),
      encoding: "windows-1252",
      warnings: ["The file starts with a UTF-8 marker but isn't valid UTF-8, so it was read as Windows-1252. Check names with accents."],
    };
  }
  if (b0 === 0xff && b1 === 0xfe) return { text: decodeUtf16(bytes, 2, true), encoding: "utf-16le", warnings: [] };
  if (b0 === 0xfe && b1 === 0xff) return { text: decodeUtf16(bytes, 2, false), encoding: "utf-16be", warnings: [] };

  const text = utf8(bytes);
  if (text !== null) return { text, encoding: "utf-8", warnings: [] };
  return {
    text: decodeWindows1252(bytes),
    encoding: "windows-1252",
    warnings: ["The file isn't valid UTF-8, so it was read as Windows-1252 (the encoding older Excel versions use). Check names with accents."],
  };
}
