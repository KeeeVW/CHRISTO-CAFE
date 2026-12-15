import { describe, expect, it } from 'vitest';
import { packMonochrome, toBase64, wrapText } from './receipt-raster';

describe('receipt printer image', () => {
  it('packs dark pixels as 1 bits, most significant bit first, row by row', () => {
    const width = 16;
    const height = 2;
    const rgba = new Uint8ClampedArray(width * height * 4).fill(255);
    const paint = (x: number, y: number, value: number, alpha = 255) => {
      const index = (y * width + x) * 4;
      rgba[index] = value; rgba[index + 1] = value; rgba[index + 2] = value; rgba[index + 3] = alpha;
    };
    paint(0, 0, 0);
    paint(7, 0, 100);
    paint(8, 1, 0);
    paint(15, 1, 200); // light grey stays white
    paint(9, 1, 0, 0); // transparent counts as white
    expect(Array.from(packMonochrome(rgba, width, height))).toEqual([0b10000001, 0, 0, 0b10000000]);
  });

  it('refuses widths the printer cannot take', () => {
    expect(() => packMonochrome(new Uint8ClampedArray(12 * 4), 12, 1)).toThrow(/multiple of 8/);
  });

  it('encodes large images to base64 without overflowing the call stack', () => {
    const bytes = new Uint8Array(200_000).fill(0xff);
    const encoded = toBase64(bytes);
    expect(encoded.length).toBe(Math.ceil(200_000 / 3) * 4);
    expect(encoded.startsWith('////')).toBe(true);
  });

  it('wraps long names by words, and splits a single long word', () => {
    const measure = (value: string) => value.length * 10;
    expect(wrapText('Iced caramel latte large', 100, measure)).toEqual(['Iced', 'caramel', 'latte', 'large']);
    expect(wrapText('Iced latte', 100, measure)).toEqual(['Iced latte']);
    expect(wrapText('ABCDEFGHIJKLMN', 50, measure)).toEqual(['ABCDE', 'FGHIJ', 'KLMN']);
    expect(wrapText('قهوة تركي سادة', 90, measure)).toEqual(['قهوة تركي', 'سادة']);
  });
});
