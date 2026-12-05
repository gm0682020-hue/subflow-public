import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AuditService } from './audit.service.js';

export const PUBLIC_GITHUB_REPO = 'gm0682020-hue/subflow-public';
export const CANONICAL_UPGRADE_COMMAND =
  'sudo bash /opt/subflow/scripts/install.sh --upgrade --env-file /etc/subflow/.env';

export interface SystemUpdateStatus {
  currentVersion: string;
  gitCommit: string;
  gitBranch: string;
  repoSlug: string;
  latestVersion: string | null;
  releaseName: string | null;
  releaseUrl: string | null;
  publishedAt: string | null;
  releaseNotes: string | null;
  updateAvailable: boolean;
  updaterMode: 'systemd_path' | 'manual_cli';
  updateState: 'idle' | 'queued' | 'running' | 'completed' | 'failed';
  updateMessage: string | null;
  checkedAt: number;
  checkError: string | null;
  manualCommand: string;
}

export function normalizeSemver(raw: string): [number, number, number] | null {
  const m = raw.trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function compareSemver(a: string, b: string): number {
  const pa = normalizeSemver(a);
  const pb = normalizeSemver(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa[i]! > pb[i]!) return 1;
    if (pa[i]! < pb[i]!) return -1;
  }
  return 0;
}

function readPackageVersion(appRoot: string): string {
  const candidates = [
    path.join(appRoot, 'package.json'),
    path.join(appRoot, 'packages', 'server', 'package.json'),
  ];
  for (const filePath of candidates) {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as { version?: string };
      if (typeof parsed.version === 'string' && parsed.version.trim()) {
        return parsed.version.trim();
      }
    } catch {
      // Try next candidate
    }
  }
  return '1.0.0';
}

function runGitShort(appRoot: string, args: string[], fallback: string): string {
  try {
    const out = execFileSync('git', args, {
      cwd: appRoot,
      encoding: 'utf8',
      timeout: 1500,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return out || fallback;
  } catch {
    return fallback;
  }
}

export class SystemUpdateService {
  private readonly appRoot: string;
  private readonly currentVersion: string;
  private readonly gitCommit: string;
  private readonly gitBranch: string;
  private readonly requestFile: string;
  private readonly statusFile: string;
  private readonly systemdPathFile: string;
  private readonly envFilePath: string;
  private cachedRelease: {
    latestVersion: string | null;
    releaseName: string | null;
    releaseUrl: string | null;
    publishedAt: string | null;
    releaseNotes: string | null;
    checkedAt: number;
    checkError: string | null;
  } | null = null;

  constructor(opts: {
    dataDir: string;
    appRoot?: string;
    envFilePath?: string;
    systemdPathFile?: string;
    auditService?: AuditService;
  }) {
    const here = path.dirname(fileURLToPath(import.meta.url));
    this.appRoot = opts.appRoot ?? path.resolve(here, '../../../..');
    this.currentVersion = readPackageVersion(this.appRoot);
    this.gitCommit = runGitShort(this.appRoot, ['rev-parse', '--short', 'HEAD'], 'release');
    this.gitBranch = runGitShort(this.appRoot, ['rev-parse', '--abbrev-ref', 'HEAD'], 'main');
    this.requestFile = path.join(opts.dataDir, 'update-request.json');
    this.statusFile = path.join(opts.dataDir, 'update-status.json');
    this.systemdPathFile = opts.systemdPathFile ?? '/etc/systemd/system/subflow-update.path';
    this.envFilePath = opts.envFilePath ?? (process.env.ENV_FILE || '/etc/subflow/.env');
    this.auditService = opts.auditService;
  }

  private readonly auditService?: AuditService;

  getCurrentVersion(): string {
    return this.currentVersion;
  }

  private detectUpdaterMode(): 'systemd_path' | 'manual_cli' {
    try {
      return fs.existsSync(this.systemdPathFile) ? 'systemd_path' : 'manual_cli';
    } catch {
      return 'manual_cli';
    }
  }

  private readUpdateProgress(): {
    state: SystemUpdateStatus['updateState'];
    message: string | null;
  } {
    try {
      if (fs.existsSync(this.requestFile)) {
        return { state: 'queued', message: null };
      }
      if (fs.existsSync(this.statusFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.statusFile, 'utf8')) as {
          state?: string;
          message?: string;
        };
        const st = parsed.state;
        if (st === 'queued' || st === 'running' || st === 'completed' || st === 'failed') {
          return { state: st, message: typeof parsed.message === 'string' ? parsed.message : null };
        }
      }
    } catch {
      // Ignore malformed status file
    }
    return { state: 'idle', message: null };
  }

  async checkUpdates(forceRefresh = false): Promise<SystemUpdateStatus> {
    const cacheFresh =
      !forceRefresh &&
      this.cachedRelease !== null &&
      Date.now() - this.cachedRelease.checkedAt < 5 * 60_000;

    if (!cacheFresh) {
      let latestVersion: string | null = null;
      let releaseName: string | null = null;
      let releaseUrl: string | null = `https://github.com/${PUBLIC_GITHUB_REPO}/releases`;
      let publishedAt: string | null = null;
      let releaseNotes: string | null = null;
      let checkError: string | null = null;

      try {
        const headers = {
          Accept: 'application/vnd.github+json',
          'User-Agent': `SubFlow/${this.currentVersion}`,
        };
        const res = await fetch(
          `https://api.github.com/repos/${PUBLIC_GITHUB_REPO}/releases/latest`,
          { headers, signal: AbortSignal.timeout(6000) },
        );
        if (res.ok) {
          const data = (await res.json()) as {
            tag_name?: string;
            name?: string;
            html_url?: string;
            published_at?: string;
            body?: string;
          };
          latestVersion = (data.tag_name ?? '').replace(/^v/i, '').trim() || null;
          releaseName = data.name?.trim() || data.tag_name?.trim() || null;
          releaseUrl = data.html_url?.trim() || releaseUrl;
          publishedAt = data.published_at ?? null;
          releaseNotes = data.body ? data.body.slice(0, 1200) : null;
        } else if (res.status === 404) {
          const tagRes = await fetch(
            `https://api.github.com/repos/${PUBLIC_GITHUB_REPO}/tags?per_page=1`,
            { headers, signal: AbortSignal.timeout(6000) },
          );
          if (tagRes.ok) {
            const tags = (await tagRes.json()) as Array<{ name?: string }>;
            const firstTag = tags[0]?.name?.trim();
            if (firstTag) {
              latestVersion = firstTag.replace(/^v/i, '');
              releaseName = firstTag;
              releaseUrl = `https://github.com/${PUBLIC_GITHUB_REPO}/releases/tag/${encodeURIComponent(firstTag)}`;
            }
          }
        } else {
          checkError = `GitHub HTTP ${res.status}`;
        }
      } catch (err) {
        checkError = err instanceof Error ? err.message : 'GitHub check unavailable';
      }

      this.cachedRelease = {
        latestVersion,
        releaseName,
        releaseUrl,
        publishedAt,
        releaseNotes,
        checkedAt: Date.now(),
        checkError,
      };
    }

    const rel = this.cachedRelease!;
    const progress = this.readUpdateProgress();
    const updateAvailable =
      Boolean(rel.latestVersion) && compareSemver(rel.latestVersion!, this.currentVersion) > 0;

    return {
      currentVersion: this.currentVersion,
      gitCommit: this.gitCommit,
      gitBranch: this.gitBranch,
      repoSlug: PUBLIC_GITHUB_REPO,
      latestVersion: rel.latestVersion,
      releaseName: rel.releaseName,
      releaseUrl: rel.releaseUrl,
      publishedAt: rel.publishedAt,
      releaseNotes: rel.releaseNotes,
      updateAvailable,
      updaterMode: this.detectUpdaterMode(),
      updateState: progress.state,
      updateMessage: progress.message,
      checkedAt: rel.checkedAt,
      checkError: rel.checkError,
      manualCommand: CANONICAL_UPGRADE_COMMAND,
    };
  }

  triggerUpdate(
    adminUserId: number,
    meta: { ipAddress?: string; userAgent?: string } = {},
    locale = 'fa-IR',
  ): {
    started: boolean;
    mode: 'systemd_path' | 'manual_cli';
    manualCommand: string;
    message: string;
  } {
    const manualCommand = CANONICAL_UPGRADE_COMMAND;
    const mode = this.detectUpdaterMode();
    const isEn = locale === 'en-US';

    this.auditService?.record({
      adminUserId,
      action: 'system.update_trigger',
      targetType: 'system',
      targetId: this.currentVersion,
      ...meta,
      payload: { mode, branch: this.gitBranch },
    });

    if (mode !== 'systemd_path') {
      return {
        started: false,
        mode,
        manualCommand,
        message: isEn
          ? 'Automatic systemd updater is not active on this host; run the server upgrade CLI command.'
          : 'سرویس آپدیت خودکار systemd فعال نیست؛ از دستور ارتقای سرور استفاده کنید.',
      };
    }

    const dir = path.dirname(this.requestFile);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      this.requestFile,
      JSON.stringify({ requestedAt: Date.now(), requestedByAdminId: adminUserId }) + '\n',
      'utf8',
    );
    return {
      started: true,
      mode,
      manualCommand,
      message: isEn
        ? 'Update request queued via systemd; backup, rebuild, and safe restart will run momentarily.'
        : 'درخواست ارتقا به سرویس systemd ارسال شد؛ بکاپ دیتابیس، بیلد و ری‌استارت تا چند لحظه انجام می‌شود.',
    };
  }
}
