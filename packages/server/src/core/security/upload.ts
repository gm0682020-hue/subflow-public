import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const MAX_RECEIPT_BYTES = 5 * 1024 * 1024;

export function detectImageExtension(buf: Buffer): '.jpg' | '.png' | '.webp' | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return '.jpg';
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return '.png';
  }
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return '.webp';
  }
  return null;
}

export function saveReceiptImageBuffer(buf: Buffer, receiptsDir: string): string {
  if (buf.length === 0 || buf.length > MAX_RECEIPT_BYTES) {
    throw new Error('Receipt image must be between 1 byte and 5 MB');
  }
  const ext = detectImageExtension(buf);
  if (!ext) {
    throw new Error('Unsupported receipt image format (only JPEG, PNG, WebP allowed)');
  }
  fs.mkdirSync(receiptsDir, { recursive: true });
  const fileName = `${crypto.randomUUID()}${ext}`;
  const fullPath = path.resolve(receiptsDir, fileName);
  fs.writeFileSync(fullPath, buf, { mode: 0o600 });
  return fileName;
}

export function removeReceiptImageSafe(receiptsDir: string, fileName: string | null): void {
  if (!fileName) return;
  try {
    const safePath = path.resolve(receiptsDir, path.basename(fileName));
    if (fs.existsSync(safePath)) {
      fs.unlinkSync(safePath);
    }
  } catch {
    // Ignore file cleanup errors
  }
}
