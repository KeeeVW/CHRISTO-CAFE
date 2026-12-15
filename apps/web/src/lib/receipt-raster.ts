/**
 * Draws a receipt as a black-and-white image for the thermal receipt printer.
 *
 * The browser lays out the text (so Arabic letters join and run right-to-left correctly),
 * then the picture is turned into the printer's 1-bit raster format: rows of widthDots/8
 * bytes, most significant bit first, 1 = black dot.
 */

export type ReceiptBlock =
  | { kind: 'title'; text: string }
  | { kind: 'center'; text: string; small?: boolean }
  | { kind: 'rule' }
  | { kind: 'pair'; label: string; value: string; bold?: boolean; small?: boolean }
  | { kind: 'text'; text: string; bold?: boolean }
  | { kind: 'total'; label: string; value: string }
  | { kind: 'space' };

export type ReceiptRasterImage = { widthDots: number; heightDots: number; rasterBase64: string };

const FONT_FAMILY = '"Segoe UI", Tahoma, Arial, sans-serif';
/** Dots darker than this (0 = black, 255 = white) print black. */
const BLACK_THRESHOLD = 160;

/** Packs RGBA pixels into 1-bit rows. Transparent pixels count as white. */
export function packMonochrome(rgba: ArrayLike<number>, width: number, height: number, threshold = BLACK_THRESHOLD): Uint8Array {
  if (width % 8 !== 0) throw new Error('The receipt width must be a multiple of 8 dots');
  const bytesPerRow = width / 8;
  const out = new Uint8Array(bytesPerRow * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 4;
      const alpha = (rgba[index + 3] ?? 255) / 255;
      const luminance = (0.299 * (rgba[index] ?? 255) + 0.587 * (rgba[index + 1] ?? 255) + 0.114 * (rgba[index + 2] ?? 255)) * alpha + 255 * (1 - alpha);
      if (luminance < threshold) {
        const byte = y * bytesPerRow + (x >> 3);
        out[byte] = (out[byte] ?? 0) | (0x80 >> (x & 7));
      }
    }
  }
  return out;
}

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

/** Splits text into lines that fit maxWidth (words first, then characters for very long words). */
export function wrapText(text: string, maxWidth: number, measure: (value: string) => number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const candidate = line ? `${line} ${word}` : word;
      if (measure(candidate) <= maxWidth) {
        line = candidate;
        continue;
      }
      if (line) lines.push(line);
      if (measure(word) <= maxWidth) {
        line = word;
        continue;
      }
      let piece = '';
      for (const character of Array.from(word)) {
        if (piece && measure(piece + character) > maxWidth) {
          lines.push(piece);
          piece = '';
        }
        piece += character;
      }
      line = piece;
    }
    lines.push(line);
  }
  return lines;
}

type Layout = { width: number; margin: number; scale: number; rtl: boolean };

/** Runs the layout; draws only when ctx is given. Returns the height used, in dots. */
function layoutReceipt(blocks: ReceiptBlock[], measureCtx: CanvasRenderingContext2D, layout: Layout, ctx?: CanvasRenderingContext2D): number {
  const { width, margin, scale, rtl } = layout;
  const inner = width - margin * 2;
  const startX = rtl ? width - margin : margin;
  const endX = rtl ? margin : width - margin;
  const size = (base: number) => Math.round(base * scale);
  let y = margin;

  const font = (px: number, bold = false) => `${bold ? 'bold ' : ''}${px}px ${FONT_FAMILY}`;
  const measureWith = (px: number, bold: boolean) => (value: string) => {
    measureCtx.font = font(px, bold);
    return measureCtx.measureText(value).width;
  };
  const write = (text: string, px: number, bold: boolean, align: 'start' | 'end' | 'center') => {
    if (ctx) {
      ctx.font = font(px, bold);
      ctx.direction = rtl ? 'rtl' : 'ltr';
      ctx.textBaseline = 'top';
      ctx.fillStyle = '#000';
      ctx.textAlign = align === 'center' ? 'center' : align;
      ctx.fillText(text, align === 'center' ? width / 2 : align === 'start' ? startX : endX, y);
    }
  };
  const lineHeight = (px: number) => Math.round(px * 1.35);

  for (const block of blocks) {
    switch (block.kind) {
      case 'title': {
        const px = size(44);
        for (const line of wrapText(block.text, inner, measureWith(px, true))) {
          write(line, px, true, 'center');
          y += lineHeight(px);
        }
        break;
      }
      case 'center': {
        const px = size(block.small ? 22 : 26);
        for (const line of wrapText(block.text, inner, measureWith(px, false))) {
          write(line, px, false, 'center');
          y += lineHeight(px);
        }
        break;
      }
      case 'rule': {
        y += size(8);
        if (ctx) {
          ctx.fillStyle = '#000';
          for (let x = margin; x < width - margin; x += size(12)) ctx.fillRect(x, y, size(7), Math.max(2, size(2)));
        }
        y += size(14);
        break;
      }
      case 'space':
        y += size(16);
        break;
      case 'text': {
        const px = size(27);
        for (const line of wrapText(block.text, inner, measureWith(px, block.bold ?? false))) {
          write(line, px, block.bold ?? false, 'start');
          y += lineHeight(px);
        }
        break;
      }
      case 'pair':
      case 'total': {
        const px = size(block.kind === 'total' ? 36 : block.small ? 23 : 25);
        const bold = block.kind === 'total' || (block.kind === 'pair' && (block.bold ?? false));
        const measure = measureWith(px, bold);
        const gap = size(16);
        if (measure(block.label) + gap + measure(block.value) <= inner) {
          write(block.label, px, block.kind === 'total', 'start');
          write(block.value, px, bold, 'end');
          y += lineHeight(px);
        } else {
          for (const line of wrapText(block.label, inner, measure)) {
            write(line, px, block.kind === 'total', 'start');
            y += lineHeight(px);
          }
          for (const line of wrapText(block.value, inner, measure)) {
            write(line, px, bold, 'end');
            y += lineHeight(px);
          }
        }
        break;
      }
    }
  }
  return y + margin;
}

/** Draws the receipt and returns it in the printer's raster format. Browser only. */
export function renderReceiptRaster(blocks: ReceiptBlock[], widthDots: number, rtl: boolean): ReceiptRasterImage {
  const measureCanvas = document.createElement('canvas');
  const measureCtx = measureCanvas.getContext('2d');
  if (!measureCtx) throw new Error('This browser cannot draw the receipt for the printer');
  const layout: Layout = { width: widthDots, margin: Math.round(widthDots / 48), scale: Math.max(0.8, widthDots / 576), rtl };
  const height = Math.min(6000, Math.ceil(layoutReceipt(blocks, measureCtx, layout)));

  const canvas = document.createElement('canvas');
  canvas.width = widthDots;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser cannot draw the receipt for the printer');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, widthDots, height);
  layoutReceipt(blocks, measureCtx, layout, ctx);
  const pixels = ctx.getImageData(0, 0, widthDots, height).data;
  return { widthDots, heightDots: height, rasterBase64: toBase64(packMonochrome(pixels, widthDots, height)) };
}
