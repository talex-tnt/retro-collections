import sharp from 'sharp';

/*
 * Photo processing. sharp drops EXIF/GPS/XMP unless asked to keep them, so
 * every image this service stores, shows or uploads is metadata-free. The
 * EXIF orientation is applied (rotate()) before it's dropped.
 */

/** Crop box as fractions (0-1) of the photo after rotation. */
export interface CropBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type Rotation = 0 | 90 | 180 | 270;

export interface PhotoEdit {
  rotation: Rotation;
  crop: CropBox | null;
}

export const ingestPhoto = async (input: Buffer) => {
  const { data, info } = await sharp(input, { failOn: 'none' })
    .rotate()
    .jpeg({ quality: 95, mozjpeg: true })
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, mimeType: 'image/jpeg' };
};

const clamp = (value: number) => Math.min(1, Math.max(0, value));

export const normalizeCrop = (crop: CropBox | null): CropBox | null => {
  if (!crop) return null;
  const x = clamp(crop.x);
  const y = clamp(crop.y);
  const width = clamp(Math.min(crop.width, 1 - x));
  const height = clamp(Math.min(crop.height, 1 - y));
  if (width < 0.02 || height < 0.02) return null;
  if (x < 0.001 && y < 0.001 && width > 0.999 && height > 0.999) return null;
  return { x, y, width, height };
};

/** Size of the photo once rotated. */
export const rotatedSize = (width: number, height: number, rotation: Rotation) =>
  rotation === 90 || rotation === 270 ? { width: height, height: width } : { width, height };

/** Applies rotation, then crop, then an optional resize; JPEG out, no metadata. */
export const renderPhoto = async (
  original: Buffer,
  edit: PhotoEdit,
  { maxSize = 0, quality = 90 }: { maxSize?: number; quality?: number } = {}
) => {
  const rotated = await sharp(original).rotate(edit.rotation).toBuffer({ resolveWithObject: true });
  let pipeline = sharp(rotated.data);
  const crop = normalizeCrop(edit.crop);
  if (crop) {
    const { width, height } = rotated.info;
    const left = Math.round(crop.x * width);
    const top = Math.round(crop.y * height);
    pipeline = pipeline.extract({
      left,
      top,
      width: Math.max(1, Math.min(width - left, Math.round(crop.width * width))),
      height: Math.max(1, Math.min(height - top, Math.round(crop.height * height))),
    });
  }
  if (maxSize > 0) {
    pipeline = pipeline.resize({ width: maxSize, height: maxSize, fit: 'inside', withoutEnlargement: true });
  }
  const { data, info } = await pipeline.jpeg({ quality, mozjpeg: true }).toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, mimeType: 'image/jpeg' };
};
