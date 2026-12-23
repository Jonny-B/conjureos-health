/**
 * A photo made ready for the AI: an upright JPEG no longer than MAX_EDGE on
 * its long side. A phone's own photo is several MB, and ConjureOS refuses an
 * image over 2 MB on the free plan (bug hunt D8 H12).
 */

/** The size the AI reads an image at; more pixels only make a bigger file. */
export const MAX_EDGE = 1568;

/** Said when the picked file does not open as a picture here, e.g. an iPhone's HEIC in Chrome. */
export const PHOTO_NOT_READ = "This photo can't be opened here. Choose a JPEG or PNG photo, or take a new one.";

/** Part of `source` as a JPEG at most MAX_EDGE long. Null when the browser cannot draw it. */
export async function drawJpeg(
  source: CanvasImageSource,
  crop: { x: number; y: number; w: number; h: number },
): Promise<Blob | null> {
  const scale = Math.min(1, MAX_EDGE / Math.max(crop.w, crop.h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(crop.w * scale));
  canvas.height = Math.max(1, Math.round(crop.h * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  // A see-through PNG would come out black.
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, crop.x, crop.y, crop.w, crop.h, 0, 0, canvas.width, canvas.height);
  return new Promise((res) => canvas.toBlob(res, "image/jpeg", 0.9));
}

/** A picked file, ready to send. Null when it cannot be opened as a picture. */
export async function shrinkPhoto(file: Blob): Promise<Blob | null> {
  const url = URL.createObjectURL(file);
  try {
    // An <img> applies the photo's own rotation, and opens HEIC where the
    // system can.
    const img = new Image();
    img.src = url;
    await img.decode();
    return await drawJpeg(img, { x: 0, y: 0, w: img.naturalWidth, h: img.naturalHeight });
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}
