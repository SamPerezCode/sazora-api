import sharp from "sharp";

import { AppError } from "../errors/app-error";

const preparePrintLogo = async (source: Buffer): Promise<Buffer> => {
  const { data, info } = await sharp(source, {
    limitInputPixels: 20_000_000,
  })
    .rotate()
    .flatten({ background: "#ffffff" })
    .grayscale()
    .raw()
    .toBuffer({ resolveWithObject: true });

  let borderPixels = 0;
  let darkBorderPixels = 0;

  for (let y = 0; y < info.height; y += 1) {
    for (let x = 0; x < info.width; x += 1) {
      const isBorder =
        x === 0 || y === 0 || x === info.width - 1 || y === info.height - 1;

      if (!isBorder) {
        continue;
      }

      borderPixels += 1;

      if ((data[y * info.width + x] ?? 255) < 128) {
        darkBorderPixels += 1;
      }
    }
  }

  const invert = darkBorderPixels > borderPixels * 0.6;
  const pixels = Buffer.alloc(data.length);

  let inkPixels = 0;

  for (let index = 0; index < data.length; index += 1) {
    const original = data[index] ?? 255;
    const value = invert ? 255 - original : original;
    const pixel = value < 180 ? 0 : 255;

    pixels[index] = pixel;

    if (pixel === 0) {
      inkPixels += 1;
    }
  }

  if (inkPixels === 0 || inkPixels === pixels.length) {
    throw new AppError(
      "El logo no contiene una marca distinguible para impresión",
      409,
      "PRINT_LOGO_NOT_PRINTABLE",
    );
  }

  return sharp(pixels, {
    raw: {
      width: info.width,
      height: info.height,
      channels: 1,
    },
  })
    .trim({
      background: "#ffffff",
      threshold: 10,
    })
    .resize({
      width: 576,
      height: 160,
      fit: "inside",
      withoutEnlargement: true,
    })
    .threshold(180)
    .extend({
      top: 6,
      bottom: 6,
      left: 6,
      right: 6,
      background: "#ffffff",
    })
    .png()
    .toBuffer();
};

export { preparePrintLogo };
