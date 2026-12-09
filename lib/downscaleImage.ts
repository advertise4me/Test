import "server-only";
import sharp from "sharp";

// Shrinks a creative image before it's sent to Claude's vision input for the
// campaign draft call (new-campaign-widget spec, section "One cheap Claude
// call for recommendations") - keeps that call's input small and cheap. The
// Meta-facing upload (app/api/media/upload/route.ts) is untouched; this is a
// separate, throwaway copy only ever used for the one draft request.

export const DRAFT_IMAGE_MAX_DIMENSION = 512;

export async function downscaleImageForDraft(buffer: Buffer): Promise<string> {
  const resized = await sharp(buffer)
    .resize(DRAFT_IMAGE_MAX_DIMENSION, DRAFT_IMAGE_MAX_DIMENSION, { fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 80 })
    .toBuffer();
  return resized.toString("base64");
}
