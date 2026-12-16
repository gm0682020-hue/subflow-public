export interface D1Meta {
  duration?: number;
  rows_read?: number;
  rows_written?: number;
  last_row_id?: number;
  changes?: number;
}

export interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta: D1Meta;
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  run<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<T[]>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  dump(): Promise<ArrayBuffer>;
  batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
  exec(query: string): Promise<{ count: number; duration: number }>;
}

export interface AssetsFetcher {
  fetch(input: Request | URL | string, init?: RequestInit): Promise<Response>;
}

export interface R2ObjectBody {
  arrayBuffer(): Promise<ArrayBuffer>;
  httpMetadata?: { contentType?: string };
}

export interface R2Bucket {
  get(key: string): Promise<R2ObjectBody | null>;
  put(
    key: string,
    value: ArrayBuffer | Uint8Array | string,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown>;
  delete(key: string): Promise<void>;
}

export interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
  props: Record<string, unknown>;
}

export interface WorkerEnv {
  DB: D1Database;
  ASSETS?: AssetsFetcher;
  RECEIPTS_R2?: R2Bucket;
  APP_NAME?: string;
  APP_TITLE?: string;
  DEFAULT_LOCALE?: string;
  USERNAME_PREFIX?: string;
  SUPPORT_CONTACT?: string;
  PUBLIC_URL?: string;
  PANEL_DOMAIN?: string;
  MINIAPP_DOMAIN?: string;
  NODE_ENV?: string;
  ALLOW_SETUP_UI?: string;
  ALLOW_LOCAL_PANEL_LOOPBACK?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  WEBHOOK_PATH_SECRET?: string;
  MINIAPP_JWT_SECRET?: string;
  ADMIN_SESSION_SECRET?: string;
  APP_ENCRYPTION_KEY?: string;
  BOOTSTRAP_ADMIN_USERNAME?: string;
  BOOTSTRAP_ADMIN_PASSWORD?: string;
  BOOTSTRAP_ADMIN_TELEGRAM_ID?: string;
  ADMIN_IDS?: string;
  RECEIPT_ARCHIVE_CHANNEL_ID?: string;
  ADMIN_ALERT_CHANNEL_ID?: string;
  MINIAPP_CSP_STYLE_HASH?: string;
}

export interface AdminContextUser {
  id: number;
  username: string;
  sessionId: string;
  csrfToken: string;
  totpEnabled: boolean;
}
