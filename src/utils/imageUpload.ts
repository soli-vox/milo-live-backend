import fs from 'node:fs';
import path from 'node:path';

export interface SavedImageResult {
  ok: true;
  publicUrl: string;
  fileName: string;
}

export interface SavedImageError {
  ok: false;
  error: string;
}

const MAX_IMAGE_BYTES = 6 * 1024 * 1024;

export function saveBase64Image(params: {
  rawBase64: string;
  targetDir: string;
  urlPrefix: string;
  filePrefix: string;
  mimeType?: string;
  defaultExt?: 'jpg' | 'png';
  emptyError?: string;
}): SavedImageResult | SavedImageError {
  const trimmed = params.rawBase64.trim();
  if (!trimmed) {
    return { ok: false, error: params.emptyError ?? 'Missing imageBase64.' };
  }
  const cleanB64 = trimmed.replace(/^data:image\/\w+;base64,/, '');
  const buf = Buffer.from(cleanB64, 'base64');
  if (buf.length === 0 || buf.length > MAX_IMAGE_BYTES) {
    return {
      ok: false,
      error: params.emptyError ?? 'Image must be non-empty and under 6 MB.',
    };
  }
  const mime = (params.mimeType ?? 'image/jpeg').toLowerCase();
  const ext = params.defaultExt ?? (mime.includes('png') ? 'png' : 'jpg');
  const fileName = `${params.filePrefix}_${Date.now()}.${ext}`;
  fs.mkdirSync(params.targetDir, { recursive: true });
  fs.writeFileSync(path.join(params.targetDir, fileName), buf);
  return {
    ok: true,
    fileName,
    publicUrl: `${params.urlPrefix}/${fileName}`,
  };
}
