import { crc32, Inflate, inflateSync } from 'node:zlib';
import type { WebContentsView } from 'electron';

export interface ImageSize {
  width: number;
  height: number;
}

export interface WebpFrame extends ImageSize {
  bytes: Buffer;
  checkAlpha?: boolean;
}

export type DecodeWebp = (frames: readonly WebpFrame[]) => Promise<boolean>;

export function sandboxWebpDecoder(createView: () => WebContentsView, url: string): DecodeWebp {
  return async (frames) => {
    const view = createView();
    try {
      const contents = view.webContents;
      await contents.loadURL(url);
      for (const { bytes, width, height, checkAlpha = true } of frames) {
        const code = `(async () => {
          const data = Uint8Array.fromBase64(${JSON.stringify(bytes.toString('base64'))});
          const decoder = new ImageDecoder({ type: 'image/webp', data });
          try {
            const { complete, image } = await decoder.decode({ completeFramesOnly: true });
            try {
              if (!complete || image.codedWidth !== ${width} || image.codedHeight !== ${height})
                return false;
              if (!${checkAlpha}) return true;
              const canvas = new OffscreenCanvas(${width}, ${height});
              const context = canvas.getContext('2d', { willReadFrequently: true });
              context.drawImage(image, 0, 0);
              const pixels = context.getImageData(0, 0, ${width}, ${height}).data;
              let transparent = false;
              let visible = false;
              for (let i = 3; i < pixels.length; i += 4) {
                if (pixels[i] === 0) transparent = true;
                else visible = true;
                if (transparent && visible) return true;
              }
              return false;
            } finally {
              image.close();
            }
          } finally {
            decoder.close();
          }
        })()`;
        if ((await contents.executeJavaScriptInIsolatedWorld(1, [{ code }])) !== true) return false;
      }
      return true;
    } catch {
      return false;
    } finally {
      if (!view.webContents.isDestroyed()) view.webContents.close();
    }
  };
}

const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');
const PNG_DEPTHS = new Map([
  [0, [1, 2, 4, 8, 16]],
  [2, [8, 16]],
  [3, [1, 2, 4, 8]],
  [4, [8, 16]],
  [6, [8, 16]],
]);
const PNG_CHANNELS = [1, 0, 3, 1, 2, 0, 4];
const ADAM7 = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
] as const;
// The compressed file limit does not bound the space needed for scanlines or a decoded frame.
const MAX_DECODED_BYTES = 64 * 1024 * 1024;

function paeth(left: number, above: number, upperLeft: number): number {
  const prediction = left + above - upperLeft;
  const dl = Math.abs(prediction - left);
  const da = Math.abs(prediction - above);
  const du = Math.abs(prediction - upperLeft);
  if (dl <= da && dl <= du) return left;
  return da <= du ? above : upperLeft;
}

function unfilterPngRow(
  row: Buffer,
  previous: Buffer,
  bytesPerPixel: number,
  filter: number,
): void {
  if (filter === 0) return;
  for (let i = 0; i < row.length; i++) {
    const left = i < bytesPerPixel ? 0 : row.readUInt8(i - bytesPerPixel);
    const above = previous.readUInt8(i);
    const upperLeft = i < bytesPerPixel ? 0 : previous.readUInt8(i - bytesPerPixel);
    let predictor: number;
    switch (filter) {
      case 1:
        predictor = left;
        break;
      case 2:
        predictor = above;
        break;
      case 3:
        predictor = (left + above) >>> 1;
        break;
      default:
        predictor = paeth(left, above, upperLeft);
    }
    row.writeUInt8((row.readUInt8(i) + predictor) & 0xff, i);
  }
}

function pngSample(row: Buffer, index: number, depth: number): number {
  if (depth === 16) return row.readUInt16BE(index * 2);
  const bit = index * depth;
  return (row.readUInt8(bit >>> 3) >>> (8 - (bit % 8) - depth)) & ((1 << depth) - 1);
}

export function pngSize(bytes: Buffer): ImageSize | undefined {
  if (
    bytes.length < 45 ||
    !bytes.subarray(0, 8).equals(PNG_SIGNATURE) ||
    bytes.readUInt32BE(8) !== 13 ||
    bytes.toString('ascii', 12, 16) !== 'IHDR'
  )
    return;

  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const depth = bytes.readUInt8(24);
  const color = bytes.readUInt8(25);
  const channels = PNG_CHANNELS[color];
  const interlace = bytes.readUInt8(28);
  if (
    width === 0 ||
    height === 0 ||
    width > 0x7fffffff ||
    height > 0x7fffffff ||
    !channels ||
    !PNG_DEPTHS.get(color)?.includes(depth) ||
    bytes.readUInt8(26) !== 0 ||
    bytes.readUInt8(27) !== 0 ||
    interlace > 1
  )
    return;

  const passes = interlace === 0 ? [[0, 0, 1, 1] as const] : ADAM7;
  const rows = passes.flatMap(([x, y, dx, dy]) => {
    const columns = Math.ceil((width - x) / dx);
    const count = Math.ceil((height - y) / dy);
    return columns > 0 && count > 0
      ? [{ count, columns, stride: 1 + Math.ceil((columns * channels * depth) / 8) }]
      : [];
  });
  const decodedLength = rows.reduce((sum, { count, stride }) => sum + count * stride, 0);
  if (decodedLength > MAX_DECODED_BYTES) return;

  const compressed: Buffer[] = [];
  let paletteSize = 0;
  let transparency: Buffer | undefined;
  let afterImageData = false;
  let ended = false;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const end = offset + 8 + length;
    const tag = bytes.toString('latin1', offset + 4, offset + 8);
    if (
      end + 4 > bytes.length ||
      !/^[a-zA-Z]{2}[A-Z][a-zA-Z]$/u.test(tag) ||
      crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end)
    )
      return;

    if (tag === 'IHDR') {
      if (offset !== 8) return;
    } else if (tag === 'IEND') {
      if (length !== 0 || end + 4 !== bytes.length) return;
      ended = true;
      break;
    } else if (tag === 'PLTE') {
      if (
        paletteSize ||
        transparency ||
        compressed.length ||
        color === 0 ||
        color === 4 ||
        length === 0 ||
        length % 3 !== 0 ||
        length > 3 * (color === 3 ? 2 ** depth : 256)
      )
        return;
      paletteSize = length / 3;
    } else if (tag === 'tRNS') {
      if (
        transparency ||
        compressed.length ||
        (color === 0
          ? length !== 2
          : color === 2
            ? length !== 6
            : color !== 3 || length === 0 || length > paletteSize)
      )
        return;
      transparency = bytes.subarray(offset + 8, end);
    } else if (tag === 'IDAT') {
      if (afterImageData || (color === 3 && !paletteSize)) return;
      compressed.push(bytes.subarray(offset + 8, end));
    } else if (/^[A-Z]/u.test(tag)) {
      return; // Unknown critical chunk.
    }
    if (tag !== 'IDAT' && compressed.length) afterImageData = true;
    offset = end + 4;
  }
  const hasAlpha = color === 4 || color === 6;
  if (!ended || !compressed.length || (!hasAlpha && !transparency)) return;
  const transparentColor =
    transparency && color !== 3
      ? Array.from({ length: channels }, (_, index) => transparency.readUInt16BE(index * 2))
      : [];
  const bytesPerPixel = Math.ceil((channels * depth) / 8);
  try {
    const input = Buffer.concat(compressed);
    const inflated: unknown = inflateSync(input, { info: true, maxOutputLength: decodedLength });
    if (
      typeof inflated !== 'object' ||
      inflated === null ||
      !('buffer' in inflated) ||
      !Buffer.isBuffer(inflated.buffer) ||
      !('engine' in inflated) ||
      !(inflated.engine instanceof Inflate)
    )
      return;
    const { buffer, engine } = inflated;
    if (buffer.length !== decodedLength || engine.bytesWritten !== input.length) return;
    let hasTransparent = false;
    let hasVisible = false;
    let offset = 0;
    for (const { count, columns, stride } of rows) {
      let previous: Buffer = Buffer.alloc(stride - 1);
      for (let row = 0; row < count; row++, offset += stride) {
        const filter = buffer.readUInt8(offset);
        if (filter > 4) return;
        if (hasTransparent && hasVisible && color !== 3) continue;
        const pixels = buffer.subarray(offset + 1, offset + stride);
        unfilterPngRow(pixels, previous, bytesPerPixel, filter);
        previous = pixels;
        for (let column = 0; column < columns; column++) {
          const sample = column * channels;
          let transparent: boolean;
          if (color === 3) {
            const index = pngSample(pixels, sample, depth);
            if (index >= paletteSize) return;
            transparent = transparency?.[index] === 0;
          } else if (hasAlpha) {
            transparent = pngSample(pixels, sample + channels - 1, depth) === 0;
          } else {
            transparent = transparentColor.every(
              (value, channel) => pngSample(pixels, sample + channel, depth) === value,
            );
          }
          if (transparent) hasTransparent = true;
          else hasVisible = true;
          if (hasTransparent && hasVisible && color !== 3) break;
        }
      }
    }
    return hasTransparent && hasVisible ? { width, height } : undefined;
  } catch {
    return undefined;
  }
}

interface WebpChunk {
  tag: string;
  data: Buffer;
  encoded: Buffer;
}

function webpChunks(bytes: Buffer, offset: number): WebpChunk[] | undefined {
  const chunks: WebpChunk[] = [];
  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) return;
    const length = bytes.readUInt32LE(offset + 4);
    const end = offset + 8 + length;
    const padded = end + (length % 2);
    if (padded > bytes.length || (padded !== end && bytes[end] !== 0)) return;
    chunks.push({
      tag: bytes.toString('latin1', offset, offset + 4),
      data: bytes.subarray(offset + 8, end),
      encoded: bytes.subarray(offset, padded),
    });
    offset = padded;
  }
  return chunks;
}

function webpFrameSize(frame: WebpChunk): ImageSize | undefined {
  const { tag, data } = frame;
  if (tag === 'VP8L' && data.length > 5 && data[0] === 0x2f) {
    const bits = data.readUInt32LE(1);
    if (bits >>> 29 === 0)
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (tag === 'VP8 ' && data.length > 10 && data.readUIntBE(3, 3) === 0x9d012a) {
    const flags = data.readUIntLE(0, 3);
    if ((flags & 0x11) !== 0x10 || ((flags >> 1) & 7) > 3 || flags >> 5 >= data.length - 10) return;
    const width = data.readUInt16LE(6) & 0x3fff;
    const height = data.readUInt16LE(8) & 0x3fff;
    if (width && height) return { width, height };
  }
  return undefined;
}

function webpDimensions(data: Buffer, offset: number): ImageSize {
  return { width: data.readUIntLE(offset, 3) + 1, height: data.readUIntLE(offset + 3, 3) + 1 };
}

function staticWebp(chunks: WebpChunk[], canvas?: ImageSize): WebpFrame | undefined {
  const frames = chunks.filter(({ tag }) => tag === 'VP8 ' || tag === 'VP8L');
  const frame = frames[0];
  if (!frame || frames.length !== 1) return;
  const size = webpFrameSize(frame);
  if (!size || size.width * size.height * 4 > MAX_DECODED_BYTES) return;
  if (canvas && (canvas.width !== size.width || canvas.height !== size.height)) return;
  const alphaChunks = chunks.filter(({ tag }) => tag === 'ALPH');
  const alpha = alphaChunks[0];
  if (alpha) {
    const flags = alpha.data[0];
    if (
      !canvas ||
      frame.tag !== 'VP8 ' ||
      alphaChunks.length !== 1 ||
      chunks.indexOf(alpha) > chunks.indexOf(frame) ||
      flags === undefined ||
      (flags & 0xe2) !== 0 ||
      alpha.data.length <= 1 ||
      ((flags & 1) === 0 && alpha.data.length !== 1 + size.width * size.height)
    )
      return;
  }

  const header = Buffer.from('RIFF....WEBP', 'ascii');
  const contents: Buffer[] = [header];
  if (alpha) {
    const extended = Buffer.alloc(18);
    extended.write('VP8X');
    extended.writeUInt32LE(10, 4);
    extended[8] = 0x10;
    extended.writeUIntLE(size.width - 1, 12, 3);
    extended.writeUIntLE(size.height - 1, 15, 3);
    contents.push(extended, alpha.encoded);
  }
  contents.push(frame.encoded);
  header.writeUInt32LE(
    contents.reduce((sum, chunk) => sum + chunk.length, -8),
    4,
  );
  return { ...size, bytes: Buffer.concat(contents) };
}

export function webpImage(bytes: Buffer): { size: ImageSize; frames: WebpFrame[] } | undefined {
  if (
    bytes.length < 20 ||
    bytes.toString('latin1', 0, 4) !== 'RIFF' ||
    bytes.toString('latin1', 8, 12) !== 'WEBP' ||
    bytes.readUInt32LE(4) + 8 !== bytes.length
  )
    return;
  const chunks = webpChunks(bytes, 12);
  if (!chunks) return;
  const extended = chunks.filter(({ tag }) => tag === 'VP8X');
  const header = extended[0];
  const flags = header?.data[0] ?? 0;
  if (
    header &&
    (extended.length !== 1 ||
      header !== chunks[0] ||
      header.data.length !== 10 ||
      (flags & 0xc1) !== 0 ||
      header.data.readUIntBE(1, 3) !== 0)
  )
    return;
  const canvas = header && webpDimensions(header.data, 4);
  if (canvas && canvas.width * canvas.height * 4 > MAX_DECODED_BYTES) return;
  const animations = chunks.filter(({ tag }) => tag === 'ANIM' || tag === 'ANMF');
  if ((flags & 2) === 0) {
    if (animations.length) return;
    if (chunks.some(({ tag }) => tag === 'ALPH') && (flags & 0x10) === 0) return;
    const frame = staticWebp(chunks, canvas);
    if (frame) return { size: frame, frames: [frame] };
    return;
  }

  if (
    !canvas ||
    animations[0]?.tag !== 'ANIM' ||
    animations[0].data.length !== 6 ||
    chunks.some(({ tag }) => tag === 'VP8L' || tag === 'VP8 ' || tag === 'ALPH')
  )
    return;
  const frames: WebpFrame[] = [];
  let pixels = 0;
  for (const { tag, data } of animations.slice(1)) {
    if (tag !== 'ANMF' || data.length < 24 || (data.readUInt8(15) & 0xfc) !== 0) return;
    const size = webpDimensions(data, 6);
    const x = data.readUIntLE(0, 3) * 2;
    const y = data.readUIntLE(3, 3) * 2;
    if (x + size.width > canvas.width || y + size.height > canvas.height) return;
    pixels += size.width * size.height;
    if (pixels * 4 > MAX_DECODED_BYTES) return;
    const subchunks = webpChunks(data, 16);
    if (!subchunks || subchunks.some(({ tag }) => ['VP8X', 'ANIM', 'ANMF', 'ICCP'].includes(tag)))
      return;
    const frame = staticWebp(subchunks, size);
    if (!frame) return;
    frames.push({ ...frame, checkAlpha: false });
  }
  if (!frames.length) return;
  // Pillow checks the first composited frame on the canvas. Still decode every subframe.
  return { size: canvas, frames: [{ ...canvas, bytes }, ...frames] };
}
