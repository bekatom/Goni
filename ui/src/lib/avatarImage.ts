/** Side of the square my avatar is saved at, in pixels (crisp at 40 px on a 2x screen and above). */
export const AVATAR_SIZE = 256;
/** Largest saved avatar, matching Rust's MY_AVATAR_MAX_BYTES (base64 adds a third). */
const MAX_DATA_URL = Math.floor(((256 * 1024) / 3) * 4);
/** Largest photo I can pick before it is shrunk. */
export const AVATAR_SOURCE_MAX_BYTES = 20 * 1024 * 1024;
export const AVATAR_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

/**
 * Crops a picked photo to its centre square and shrinks it to AVATAR_SIZE, as a PNG `data:` URL,
 * or a JPEG one when the PNG is too big. It never leaves this computer.
 */
export async function squareAvatar(file: File): Promise<string> {
  if (!AVATAR_TYPES.includes(file.type)) throw new Error("Pick a PNG, JPEG, WebP or GIF image.");
  if (file.size > AVATAR_SOURCE_MAX_BYTES) throw new Error("Pick an image of at most 20 MB.");
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("Goni couldn't read that image.");
  }
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = AVATAR_SIZE;
  canvas.height = AVATAR_SIZE;
  const context = canvas.getContext("2d");
  if (!context || side === 0) throw new Error("Goni couldn't read that image.");
  context.imageSmoothingQuality = "high";
  const draw = () =>
    context.drawImage(
      bitmap,
      (bitmap.width - side) / 2,
      (bitmap.height - side) / 2,
      side,
      side,
      0,
      0,
      AVATAR_SIZE,
      AVATAR_SIZE,
    );
  draw();
  const png = canvas.toDataURL("image/png");
  if (png.length <= MAX_DATA_URL) return png;
  // A detailed photo: JPEG has no transparency, so put it on white first.
  context.fillStyle = "#fff";
  context.fillRect(0, 0, AVATAR_SIZE, AVATAR_SIZE);
  draw();
  const jpeg = canvas.toDataURL("image/jpeg", 0.88);
  if (jpeg.length <= MAX_DATA_URL) return jpeg;
  throw new Error("That image is too detailed to use as an avatar.");
}
