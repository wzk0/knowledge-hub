/**
 * Clipboard transport for favorites.
 *
 * Format (v1):  KHFAV1.<crc32>.<base64url(gzip(JSON export))>
 * Fallback:     KHFAV0.<crc32>.<base64url(JSON export)>   (no CompressionStream)
 *
 * The checksum covers the payload bytes before base64 encoding, so a truncated
 * or corrupted paste is rejected before anything is written. Decoding always
 * hands the original JSON text to `importFavorites`, meaning the same field
 * validation, fingerprint de-duplication and rollback rules apply.
 */
import type { FavoritesExport } from './types';
import { buildExport } from './favorites';

const MAGIC_GZIP = 'KHFAV1';
const MAGIC_PLAIN = 'KHFAV0';

function crc32(bytes: Uint8Array): string {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i] as number;
    for (let k = 0; k < 8; k += 1) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array {
  const normalized = text.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function gzip(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream === 'undefined') throw new Error('CompressionStream unavailable');
  const stream = new CompressionStream('gzip');
  const writer = stream.writable.getWriter();
  void writer.write(bytes as unknown as BufferSource);
  void writer.close();
  return new Uint8Array(await new Response(stream.readable).arrayBuffer());
}

async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') throw new Error('DecompressionStream unavailable');
  const stream = new DecompressionStream('gzip');
  const writer = stream.writable.getWriter();
  void writer.write(bytes as unknown as BufferSource);
  void writer.close();
  return new Uint8Array(await new Response(stream.readable).arrayBuffer());
}

export interface ClipboardExportResult {
  payload: string;
  /** Length of the plain JSON, useful for showing the compression ratio. */
  rawLength: number;
}

export async function encodeFavoritesForClipboard(favorites: FavoritesExport['favorites']): Promise<ClipboardExportResult> {
  const json = JSON.stringify(buildExport(favorites));
  const raw = new TextEncoder().encode(json);
  try {
    const compressed = await gzip(raw);
    return { payload: `${MAGIC_GZIP}.${crc32(compressed)}.${toBase64Url(compressed)}`, rawLength: raw.length };
  } catch {
    return { payload: `${MAGIC_PLAIN}.${crc32(raw)}.${toBase64Url(raw)}`, rawLength: raw.length };
  }
}

/** Decode a clipboard payload back to the JSON text accepted by importFavorites. */
export async function decodeFavoritesFromClipboard(text: string): Promise<string> {
  const trimmed = text.trim();
  if (!trimmed) throw new Error('剪贴板为空');
  // Convenience: allow pasting a plain exported JSON document directly.
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return trimmed;

  const parts = trimmed.split('.');
  if (parts.length !== 3) throw new Error('无法识别的收藏编码');
  const [magic, checksum, body] = parts as [string, string, string];
  if (magic !== MAGIC_GZIP && magic !== MAGIC_PLAIN) throw new Error('不支持的收藏编码版本');

  let bytes: Uint8Array;
  try {
    bytes = fromBase64Url(body);
  } catch {
    throw new Error('收藏编码已损坏（base64 解码失败）');
  }
  if (crc32(bytes) !== checksum.toLowerCase()) throw new Error('收藏编码校验失败，可能复制不完整');

  const raw = magic === MAGIC_GZIP ? await gunzip(bytes) : bytes;
  const json = new TextDecoder().decode(raw);
  // Validate that this really is the export document before importing.
  JSON.parse(json);
  return json;
}
