import zlib from 'node:zlib';
import { ERROR_CODES, type FaviconUploadResponse } from '@gate-manager/shared';
import { AppError } from './errors.js';

const MAX_FAVICON_BYTES = 2 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// Standard IEEE 802.3 CRC-32 table for PNG chunk encoding
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

interface DecodedPng {
  width: number;
  height: number;
  rgba: Uint8Array;
}

function decodeSimplePng(buffer: Buffer): DecodedPng | null {
  if (buffer.length < 24 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return null;
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idatChunks: Buffer[] = [];
  let palette: Buffer | null = null;
  let trns: Buffer | null = null;

  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buffer.length) break;
    const data = buffer.subarray(dataStart, dataEnd);
    offset = dataEnd + 4;

    if (type === 'IHDR' && data.length >= 13) {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'PLTE') {
      palette = data;
    } else if (type === 'tRNS') {
      trns = data;
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }

  if (width <= 0 || height <= 0 || width > 4096 || height > 4096) return null;
  // Support non-interlaced 8-bit PNGs (RGB, RGBA, Grayscale, Grayscale+Alpha, Indexed)
  if (bitDepth !== 8 || interlace !== 0) return null;

  let bpp = 0;
  if (colorType === 0) bpp = 1;
  else if (colorType === 2) bpp = 3;
  else if (colorType === 3) bpp = 1;
  else if (colorType === 4) bpp = 2;
  else if (colorType === 6) bpp = 4;
  else return null;

  const inflated = zlib.inflateSync(Buffer.concat(idatChunks));
  const stride = width * bpp;
  if (inflated.length < height * (stride + 1)) return null;

  const recon = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = inflated[y * (stride + 1)];
    const rowIn = y * (stride + 1) + 1;
    const rowOut = y * stride;

    for (let x = 0; x < stride; x++) {
      const raw = inflated[rowIn + x];
      const a = x >= bpp ? recon[rowOut + x - bpp] : 0;
      const b = y > 0 ? recon[rowOut - stride + x] : 0;
      const c = x >= bpp && y > 0 ? recon[rowOut - stride + x - bpp] : 0;

      let val = raw;
      if (filter === 1) val = (raw + a) & 0xff;
      else if (filter === 2) val = (raw + b) & 0xff;
      else if (filter === 3) val = (raw + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (raw + paethPredictor(a, b, c)) & 0xff;
      recon[rowOut + x] = val;
    }
  }

  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const outIdx = i * 4;
    if (colorType === 6) {
      rgba[outIdx] = recon[outIdx];
      rgba[outIdx + 1] = recon[outIdx + 1];
      rgba[outIdx + 2] = recon[outIdx + 2];
      rgba[outIdx + 3] = recon[outIdx + 3];
    } else if (colorType === 2) {
      const inIdx = i * 3;
      rgba[outIdx] = recon[inIdx];
      rgba[outIdx + 1] = recon[inIdx + 1];
      rgba[outIdx + 2] = recon[inIdx + 2];
      rgba[outIdx + 3] = 255;
    } else if (colorType === 0) {
      const g = recon[i];
      rgba[outIdx] = g;
      rgba[outIdx + 1] = g;
      rgba[outIdx + 2] = g;
      rgba[outIdx + 3] = 255;
    } else if (colorType === 4) {
      const inIdx = i * 2;
      const g = recon[inIdx];
      rgba[outIdx] = g;
      rgba[outIdx + 1] = g;
      rgba[outIdx + 2] = g;
      rgba[outIdx + 3] = recon[inIdx + 1];
    } else if (colorType === 3 && palette) {
      const pIdx = recon[i];
      rgba[outIdx] = palette[pIdx * 3] ?? 0;
      rgba[outIdx + 1] = palette[pIdx * 3 + 1] ?? 0;
      rgba[outIdx + 2] = palette[pIdx * 3 + 2] ?? 0;
      rgba[outIdx + 3] = trns && pIdx < trns.length ? trns[pIdx] : 255;
    }
  }

  return { width, height, rgba };
}

function encodeRgbaPng(width: number, height: number, rgba: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const rowOut = y * (stride + 1);
    raw[rowOut] = 0; // filter: None
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), rowOut + 1);
  }

  const compressed = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function centerCropAndResize64(src: DecodedPng): Buffer {
  if (src.width === 64 && src.height === 64) {
    return encodeRgbaPng(64, 64, src.rgba);
  }

  const cropSize = Math.min(src.width, src.height);
  const startX = Math.floor((src.width - cropSize) / 2);
  const startY = Math.floor((src.height - cropSize) / 2);

  const dst = new Uint8Array(64 * 64 * 4);
  for (let y = 0; y < 64; y++) {
    const sy = startY + ((y + 0.5) * cropSize) / 64 - 0.5;
    const y0 = Math.max(0, Math.min(src.height - 1, Math.floor(sy)));
    const y1 = Math.max(0, Math.min(src.height - 1, y0 + 1));
    const fy = Math.max(0, Math.min(1, sy - y0));

    for (let x = 0; x < 64; x++) {
      const sx = startX + ((x + 0.5) * cropSize) / 64 - 0.5;
      const x0 = Math.max(0, Math.min(src.width - 1, Math.floor(sx)));
      const x1 = Math.max(0, Math.min(src.width - 1, x0 + 1));
      const fx = Math.max(0, Math.min(1, sx - x0));

      const i00 = (y0 * src.width + x0) * 4;
      const i10 = (y0 * src.width + x1) * 4;
      const i01 = (y1 * src.width + x0) * 4;
      const i11 = (y1 * src.width + x1) * 4;

      const out = (y * 64 + x) * 4;
      for (let c = 0; c < 4; c++) {
        const top = src.rgba[i00 + c] * (1 - fx) + src.rgba[i10 + c] * fx;
        const bot = src.rgba[i01 + c] * (1 - fx) + src.rgba[i11 + c] * fx;
        dst[out + c] = Math.round(top * (1 - fy) + bot * fy);
      }
    }
  }

  return encodeRgbaPng(64, 64, dst);
}

function detectImageFormat(buf: Buffer): 'png' | 'jpeg' | 'webp' | null {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return 'png';
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'jpeg';
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp';
  }
  return null;
}

/**
 * Validates and normalizes an uploaded favicon buffer into a Minecraft-ready 64x64 PNG data URI.
 */
export function processFaviconBuffer(buffer: Buffer): FaviconUploadResponse {
  if (!buffer || buffer.length === 0) {
    throw new AppError(400, ERROR_CODES.INVALID_REQUEST, 'Empty image payload.');
  }
  if (buffer.length > MAX_FAVICON_BYTES) {
    throw new AppError(400, ERROR_CODES.INVALID_REQUEST, 'Image exceeds the 2 MB maximum limit.');
  }

  const format = detectImageFormat(buffer);
  if (!format) {
    throw new AppError(
      400,
      ERROR_CODES.INVALID_REQUEST,
      'Unsupported image format. Please upload a PNG, JPEG, or WebP image.',
    );
  }

  if (format === 'png') {
    // Check IHDR dimensions directly
    const width = buffer.length >= 24 ? buffer.readUInt32BE(16) : 64;
    const height = buffer.length >= 24 ? buffer.readUInt32BE(20) : 64;

    if (width === 64 && height === 64) {
      return {
        favicon: `data:image/png;base64,${buffer.toString('base64')}`,
        width: 64,
        height: 64,
        bytes: buffer.length,
      };
    }

    try {
      const decoded = decodeSimplePng(buffer);
      if (decoded) {
        const resized = centerCropAndResize64(decoded);
        return {
          favicon: `data:image/png;base64,${resized.toString('base64')}`,
          width: 64,
          height: 64,
          bytes: resized.length,
        };
      }
    } catch {
      // Fallback: if PNG uses an exotic bit depth/interlacing, pass through only if 64x64
    }

    throw new AppError(
      400,
      ERROR_CODES.INVALID_REQUEST,
      `PNG could not be resized from ${width}x${height}; please upload a standard 8-bit PNG (recommended 64x64).`,
    );
  }

  // Non-PNG uploads (JPEG/WebP): Minecraft Server List Ping strictly requires PNG data URIs.
  // The frontend canvas pre-converts JPEG/WebP to 64x64 PNG before upload; if raw JPEG/WebP arrives directly,
  // reject with a helpful message.
  throw new AppError(
    400,
    ERROR_CODES.INVALID_REQUEST,
    `Minecraft server favicons require PNG format (received ${format.toUpperCase()}). Convert to PNG or upload through the browser editor.`,
  );
}

export function decodeDataUriToBuffer(dataUri: string): Buffer {
  const match = /^data:image\/([a-zA-Z0-9+.-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUri.trim());
  if (!match) {
    throw new AppError(
      400,
      ERROR_CODES.INVALID_REQUEST,
      'Invalid image data URI. Expected "data:image/png;base64,...".',
    );
  }
  return Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
}
