import { FEED_AND_CUT, OPEN_DRAWER, rasterCommands, receiptJob } from './escpos';

describe('ESC/POS receipt jobs', () => {
  const image = (heightDots: number) => ({ widthDots: 16, heightDots, raster: Buffer.alloc(2 * heightDots, 0xaa) });

  it('sends the image in bands of at most 128 rows', () => {
    const commands = rasterCommands(image(130));
    expect(commands.subarray(0, 8)).toEqual(Buffer.from([0x1d, 0x76, 0x30, 0x00, 2, 0, 128, 0]));
    const secondBand = 8 + 2 * 128;
    expect(commands.subarray(secondBand, secondBand + 8)).toEqual(Buffer.from([0x1d, 0x76, 0x30, 0x00, 2, 0, 2, 0]));
    expect(commands.length).toBe(8 + 256 + 8 + 4);
  });

  it('refuses an incomplete image', () => {
    expect(() => rasterCommands({ widthDots: 16, heightDots: 3, raster: Buffer.alloc(5) })).toThrow(/incomplete/);
    expect(() => rasterCommands({ widthDots: 12, heightDots: 1, raster: Buffer.alloc(2) })).toThrow(/multiple of 8/);
  });

  it('resets, prints, cuts, then opens the drawer only when asked', () => {
    const withDrawer = receiptJob(image(1), { openDrawer: true });
    expect(withDrawer.subarray(0, 2)).toEqual(Buffer.from([0x1b, 0x40]));
    expect(withDrawer.subarray(withDrawer.length - OPEN_DRAWER.length)).toEqual(OPEN_DRAWER);
    expect(withDrawer.indexOf(FEED_AND_CUT)).toBeLessThan(withDrawer.indexOf(OPEN_DRAWER));
    expect(receiptJob(image(1), { openDrawer: false }).includes(OPEN_DRAWER)).toBe(false);
    expect(receiptJob(null, { openDrawer: true })).toEqual(Buffer.concat([Buffer.from([0x1b, 0x40]), OPEN_DRAWER]));
  });
});
