const SENSITIVE_KEY_RE =
  /token|secret|password|passwd|api[_-]?key|authorization|cookie|set-cookie|totp|recovery|card[_-]?number|pan|initdata|private[_-]?key/i;

export function scrubSecretString(input: string): string {
  return input
    .replace(/(^|[^0-9])\d{7,12}:AA[A-Za-z0-9_-]{20,}/g, '$1[REDACTED_BOT_TOKEN]')
    .replace(/(https?:\/\/)[^:\s/@]+:[^@\s]+@/gi, '$1[REDACTED]@')
    .replace(/([?&](?:token|api_key|apikey|secret|password|passwd|auth|key)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/\bpg_key_[A-Za-z0-9_-]+\b/g, '[REDACTED]')
    .replace(/\b(?:ghp|gho|ghu|ghs)_[A-Za-z0-9]{20,}\b/g, '[REDACTED]')
    .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '[REDACTED]')
    .replace(/\bAIza[0-9A-Za-z_-]{35}\b/g, '[REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{20,}\b/g, '[REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[REDACTED_JWT]')
    .replace(/\bBearer\s+[A-Za-z0-9._-]{16,}\b/gi, 'Bearer [REDACTED]')
    .replace(/\b[a-f0-9]{48,}\b/gi, '[REDACTED]')
    .replace(/\b(?:\d[ -]?){15}\d\b/g, '[REDACTED_CARD]')
    .replace(/[A-Za-z]:\\Users\\[^\\\s"']+/gi, '[REDACTED_HOME]')
    .replace(/\/(?:Users|home)\/[^/\s"']+/g, '[REDACTED_HOME]');
}

export function redactLogValue(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[MAX_DEPTH]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return scrubSecretString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Error) {
    return {
      name: value.name,
      message: scrubSecretString(value.message),
    };
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactLogValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactLogValue(v, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

export type LogLevel = 'info' | 'warn' | 'error';

export interface StructuredLogEntry {
  ts: string;
  level: LogLevel;
  reqId?: string;
  module: string;
  msg: string;
  meta?: Record<string, unknown>;
}

type LogSink = (entry: StructuredLogEntry) => void;
let systemLogSink: LogSink | null = null;

export function setSystemLogSink(sink: LogSink | null): void {
  systemLogSink = sink;
}

export function writeLog(
  level: LogLevel,
  moduleName: string,
  msg: string,
  meta?: Record<string, unknown>,
  reqId?: string,
): void {
  const redactedMeta = meta ? (redactLogValue(meta) as Record<string, unknown>) : undefined;
  const entry: StructuredLogEntry = {
    ts: new Date().toISOString(),
    level,
    ...(reqId ? { reqId } : {}),
    module: moduleName,
    msg: scrubSecretString(msg),
    ...(redactedMeta ? { meta: redactedMeta } : {}),
  };
  const line = JSON.stringify(entry);
  if (level === 'error') {
    process.stderr.write(`${line}\n`);
  } else {
    process.stdout.write(`${line}\n`);
  }
  if (systemLogSink) {
    try {
      systemLogSink(entry);
    } catch {
      // Never break runtime logging if persistent sink fails
    }
  }
}

export const logger = {
  info: (moduleName: string, msg: string, meta?: Record<string, unknown>, reqId?: string) =>
    writeLog('info', moduleName, msg, meta, reqId),
  warn: (moduleName: string, msg: string, meta?: Record<string, unknown>, reqId?: string) =>
    writeLog('warn', moduleName, msg, meta, reqId),
  error: (moduleName: string, msg: string, meta?: Record<string, unknown>, reqId?: string) =>
    writeLog('error', moduleName, msg, meta, reqId),
};
