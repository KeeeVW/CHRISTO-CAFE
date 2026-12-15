/**
 * ESC/POS commands for 80 mm / 58 mm thermal receipt printers (tested model: Xprinter XP-S200M).
 *
 * The receipt is printed as a 1-bit image, so Arabic text is shaped by the browser and comes
 * out exactly as on screen; printer code pages are never involved.
 */

const ESC = 0x1b;
const GS = 0x1d;

/** Rows sent per raster command; small bands keep within the printer's receive buffer. */
const BAND_ROWS = 128;

export const INITIALIZE = Buffer.from([ESC, 0x40]);
/** Feed 4 lines, then partial cut (GS V 66 n: feed n dots and cut). */
export const FEED_AND_CUT = Buffer.from([ESC, 0x64, 0x04, GS, 0x56, 0x42, 0x00]);
/**
 * Cash drawer kick (ESC p m t1 t2): a 50 ms on / 500 ms off pulse on both drawer pins
 * (pin 2 and pin 5), so the drawer opens whichever pin its cable uses.
 */
export const OPEN_DRAWER = Buffer.from([ESC, 0x70, 0x00, 0x19, 0xfa, ESC, 0x70, 0x01, 0x19, 0xfa]);

export type ReceiptRaster = { widthDots: number; heightDots: number; raster: Buffer };

/** Checks that the image is whole: heightDots rows of widthDots/8 bytes. */
export function assertRaster(image: ReceiptRaster): void {
  if (image.widthDots % 8 !== 0) throw new Error('The receipt image width must be a multiple of 8 dots');
  const expected = (image.widthDots / 8) * image.heightDots;
  if (image.raster.length !== expected) {
    throw new Error(`The receipt image is incomplete (${image.raster.length} of ${expected} bytes)`);
  }
}

/** GS v 0: print raster bit image, normal size, in bands. */
export function rasterCommands(image: ReceiptRaster): Buffer {
  assertRaster(image);
  const bytesPerRow = image.widthDots / 8;
  const parts: Buffer[] = [];
  for (let row = 0; row < image.heightDots; row += BAND_ROWS) {
    const rows = Math.min(BAND_ROWS, image.heightDots - row);
    parts.push(Buffer.from([GS, 0x76, 0x30, 0x00, bytesPerRow & 0xff, bytesPerRow >> 8, rows & 0xff, rows >> 8]));
    parts.push(image.raster.subarray(row * bytesPerRow, (row + rows) * bytesPerRow));
  }
  return Buffer.concat(parts);
}

/** A complete print job: reset, image, feed and cut, then (optionally) open the drawer. */
export function receiptJob(image: ReceiptRaster | null, options: { openDrawer: boolean }): Buffer {
  const parts: Buffer[] = [INITIALIZE];
  if (image) parts.push(rasterCommands(image), FEED_AND_CUT);
  if (options.openDrawer) parts.push(OPEN_DRAWER);
  return Buffer.concat(parts);
}
