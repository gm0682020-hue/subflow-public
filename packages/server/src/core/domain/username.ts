import crypto from 'node:crypto';
import { ValidationError } from './errors.js';

const CUSTOM_USERNAME_RE = /^[a-zA-Z][a-zA-Z0-9_-]{3,31}$/;

export function normalizeCustomUsername(raw: string): string {
  const trimmed = raw.trim().replace(/^@+/, '');
  if (!CUSTOM_USERNAME_RE.test(trimmed)) {
    throw new ValidationError(
      'نام کاربری باید ۴ تا ۳۲ کاراکتر، با حرف انگلیسی شروع شود و فقط شامل حروف انگلیسی، عدد، خط تیره (-) یا زیرخط (_) باشد.',
      undefined,
      'INVALID_USERNAME',
    );
  }
  return trimmed.toLowerCase();
}

export function tryNormalizeCustomUsername(raw: string): string | null {
  try {
    return normalizeCustomUsername(raw);
  } catch {
    return null;
  }
}

export function generateRandomUsername(prefix = 'sf'): string {
  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9]/g, '').toLowerCase().slice(0, 8) || 'sf';
  const suffix = crypto.randomBytes(4).toString('hex');
  return `${cleanPrefix}_${suffix}`;
}
