import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AuditService } from './audit.service.js';

export const DEFAULT_GITHUB_REPO = 'gm0682020-hue/subflow-public';
export const PUBLIC_GITHUB_REPO = DEFAULT_GITHUB_REPO;

export function resolveGithubRepoSlug(override?: string): string {
  const cand = (override ?? process.env.UPDATE_GITHUB_REPO ?? '').trim();
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(cand)) {
    return cand;
  }
  return DEFAULT_GITHUB_REPO;
}
export const CANONICAL_UPGRADE_COMMAND =
  'sudo bash /opt/subflow/scripts/install.sh --upgrade --env-file /etc/subflow/.env';

export interface SystemUpdateStatus {
  currentVersion: string;
  gitCommit: string;
  gitBranch: string;
  repoSlug: string;
  latestVersion: string | null;
  remoteCommit: string | null;
  remoteCommitMessage: string | null;
  remoteCommitUrl: string | null;
  releaseName: string | null;
  releaseUrl: string | null;
  publishedAt: string | null;
  releaseNotes: string | null;
  updateAvailable: boolean;
  updateSource: 'release' | 'commit' | null;
  updaterMode: 'systemd_path' | 'manual_cli';
  updateState: 'idle' | 'queued' | 'running' | 'completed' | 'failed';
  updateMessage: string | null;
  checkedAt: number;
  checkError: string | null;
  manualCommand: string;
  totalInstalls: number | null;
  totalReleaseDownloads: number | null;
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

function isCommitAncestor(appRoot: string, commitSha: string): boolean {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', commitSha, 'HEAD'], {
      cwd: appRoot,
      timeout: 1500,
      stdio: 'ignore',
    });
    return true;
  } catch {
    return false;
  }
}

export class SystemUpdateService {
  private readonly appRoot: string;
  private readonly currentVersion: string;
  private readonly gitCommit: string;
  private readonly gitCommitFull: string;
  private readonly gitBranch: string;
  private readonly requestFile: string;
  private readonly statusFile: string;
  private readonly systemdPathFile: string;
  private readonly envFilePath: string;
  private readonly repoSlug: string;
  private cachedRelease: {
    latestVersion: string | null;
    remoteCommit: string | null;
    remoteCommitFull: string | null;
    remoteCommitMessage: string | null;
    remoteCommitUrl: string | null;
    releaseName: string | null;
    releaseUrl: string | null;
    publishedAt: string | null;
    releaseNotes: string | null;
    totalInstalls: number | null;
    totalReleaseDownloads: number | null;
    checkedAt: number;
    checkError: string | null;
  } | null = null;

  constructor(opts: {
    dataDir: string;
    appRoot?: string;
    envFilePath?: string;
    systemdPathFile?: string;
    auditService?: AuditService;
    githubRepo?: string;
  }) {
    const here = path.dirname(fileURLToPath(import.meta.url));
    this.appRoot = opts.appRoot ?? path.resolve(here, '../../../..');
    this.currentVersion = readPackageVersion(this.appRoot);
    this.gitCommit = runGitShort(this.appRoot, ['rev-parse', '--short', 'HEAD'], 'release');
    this.gitCommitFull = runGitShort(this.appRoot, ['rev-parse', 'HEAD'], '');
    this.gitBranch = runGitShort(this.appRoot, ['rev-parse', '--abbrev-ref', 'HEAD'], 'main');
    this.requestFile = path.join(opts.dataDir, 'update-request.json');
    this.statusFile = path.join(opts.dataDir, 'update-status.json');
    this.systemdPathFile = opts.systemdPathFile ?? '/etc/systemd/system/subflow-update.path';
    this.envFilePath = opts.envFilePath ?? (process.env.ENV_FILE || '/etc/subflow/.env');
    this.repoSlug = resolveGithubRepoSlug(opts.githubRepo);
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

  private readLocalInstallsCount(): number | null {
    try {
      const p = path.join(this.appRoot, 'docs', 'stats', 'installs.json');
      if (!fs.existsSync(p)) return null;
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8')) as {
        stats?: { totalTrackedInstalls?: unknown };
      };
      const n = Number(parsed?.stats?.totalTrackedInstalls);
      return Number.isFinite(n) && n >= 0 ? n : null;
    } catch {
      return null;
    }
  }

  async checkUpdates(forceRefresh = false): Promise<SystemUpdateStatus> {
    const cacheFresh =
      !forceRefresh &&
      this.cachedRelease !== null &&
      Date.now() - this.cachedRelease.checkedAt < 5 * 60_000;

    if (!cacheFresh) {
      let latestVersion: string | null = null;
      let remoteCommit: string | null = null;
      let remoteCommitFull: string | null = null;
      let remoteCommitMessage: string | null = null;
      let remoteCommitUrl: string | null = null;
      let releaseName: string | null = null;
      let releaseUrl: string | null = `https://github.com/${this.repoSlug}/releases`;
      let publishedAt: string | null = null;
      let releaseNotes: string | null = null;
      let totalReleaseDownloads: number | null = null;
      let totalInstalls: number | null = this.readLocalInstallsCount();
      let checkError: string | null = null;

      try {
        const headers = {
          Accept: 'application/vnd.github+json',
          'User-Agent': `SubFlow/${this.currentVersion}`,
        };
        const branchRef = encodeURIComponent(this.gitBranch && this.gitBranch !== 'HEAD' ? this.gitBranch : 'main');
        const [res, commitRes] = await Promise.all([
          fetch(`https://api.github.com/repos/${this.repoSlug}/releases/latest`, {
            headers,
            signal: AbortSignal.timeout(6000),
          }),
          fetch(`https://api.github.com/repos/${this.repoSlug}/commits/${branchRef}`, {
            headers,
            signal: AbortSignal.timeout(6000),
          }).catch(() => null),
        ]);
        if (commitRes?.ok) {
          const cData = (await commitRes.json().catch(() => null)) as {
            sha?: string;
            html_url?: string;
            commit?: { message?: string; author?: { date?: string } };
          } | null;
          if (cData?.sha) {
            remoteCommitFull = cData.sha.trim();
            remoteCommit = remoteCommitFull.slice(0, 7);
            remoteCommitUrl = cData.html_url?.trim() || `https://github.com/${this.repoSlug}/commit/${remoteCommitFull}`;
            remoteCommitMessage = cData.commit?.message?.split(/\r?\n/)[0]?.slice(0, 140) || null;
          }
        }
        if (res.ok) {
          const data = (await res.json()) as {
            tag_name?: string;
            name?: string;
            html_url?: string;
            published_at?: string;
            body?: string;
            assets?: Array<{ download_count?: number }>;
          };
          latestVersion = (data.tag_name ?? '').replace(/^v/i, '').trim() || null;
          releaseName = data.name?.trim() || data.tag_name?.trim() || null;
          releaseUrl = data.html_url?.trim() || releaseUrl;
          publishedAt = data.published_at ?? null;
          releaseNotes = data.body ? data.body.slice(0, 1200) : null;
          if (Array.isArray(data.assets)) {
            totalReleaseDownloads = data.assets.reduce(
              (acc, a) => acc + (Number(a.download_count) || 0),
              0,
            );
          }
        } else if (res.status === 404) {
          const tagRes = await fetch(
            `https://api.github.com/repos/${this.repoSlug}/tags?per_page=1`,
            { headers, signal: AbortSignal.timeout(6000) },
          );
          if (tagRes.ok) {
            const tags = (await tagRes.json()) as Array<{ name?: string }>;
            const firstTag = tags[0]?.name?.trim();
            if (firstTag) {
              latestVersion = firstTag.replace(/^v/i, '');
              releaseName = firstTag;
              releaseUrl = `https://github.com/repos/${this.repoSlug}/releases/tag/${encodeURIComponent(firstTag)}`;
            }
          }
        } else {
          checkError = `GitHub HTTP ${res.status}`;
        }

        const statsRes = await fetch(
          `https://raw.githubusercontent.com/${this.repoSlug}/${branchRef}/docs/stats/installs.json`,
          { signal: AbortSignal.timeout(4000) },
        ).catch(() => null);
        if (statsRes?.ok) {
          const statsJson = (await statsRes.json().catch(() => null)) as {
            stats?: { totalTrackedInstalls?: unknown; releaseDownloads?: unknown };
          } | null;
          const remoteTracked = Number(statsJson?.stats?.totalTrackedInstalls);
          const remoteDl = Number(statsJson?.stats?.releaseDownloads);
          if (Number.isFinite(remoteDl) && remoteDl >= 0) {
            totalReleaseDownloads = Math.max(totalReleaseDownloads ?? 0, remoteDl);
          }
          if (Number.isFinite(remoteTracked) && remoteTracked >= 0) {
            totalInstalls = Math.max(totalInstalls ?? 0, remoteTracked);
          }
        }
        if (totalReleaseDownloads !== null) {
          totalInstalls = Math.max(totalInstalls ?? 0, totalReleaseDownloads);
        }
      } catch (err) {
        checkError = err instanceof Error ? err.message : 'GitHub check unavailable';
      }

      this.cachedRelease = {
        latestVersion,
        remoteCommit,
        remoteCommitFull,
        remoteCommitMessage,
        remoteCommitUrl,
        releaseName,
        releaseUrl,
        publishedAt,
        releaseNotes,
        totalInstalls,
        totalReleaseDownloads,
        checkedAt: Date.now(),
        checkError,
      };
    }

    const rel = this.cachedRelease!;
    const progress = this.readUpdateProgress();
    const releaseAhead =
      Boolean(rel.latestVersion) && compareSemver(rel.latestVersion!, this.currentVersion) > 0;
    const commitAhead =
      Boolean(rel.remoteCommitFull) &&
      Boolean(this.gitCommitFull) &&
      rel.remoteCommitFull !== this.gitCommitFull &&
      !isCommitAncestor(this.appRoot, rel.remoteCommitFull!);
    const updateAvailable = releaseAhead || commitAhead;
    const updateSource: SystemUpdateStatus['updateSource'] = releaseAhead
      ? 'release'
      : commitAhead
        ? 'commit'
        : null;

    return {
      currentVersion: this.currentVersion,
      gitCommit: this.gitCommit,
      gitBranch: this.gitBranch,
      repoSlug: this.repoSlug,
      latestVersion: rel.latestVersion,
      remoteCommit: rel.remoteCommit,
      remoteCommitMessage: rel.remoteCommitMessage,
      remoteCommitUrl: rel.remoteCommitUrl,
      releaseName: rel.releaseName,
      releaseUrl: rel.releaseUrl,
      publishedAt: rel.publishedAt,
      releaseNotes: rel.releaseNotes,
      updateAvailable,
      updateSource,
      updaterMode: this.detectUpdaterMode(),
      updateState: progress.state,
      updateMessage: progress.message,
      checkedAt: rel.checkedAt,
      checkError: rel.checkError,
      manualCommand: CANONICAL_UPGRADE_COMMAND,
      totalInstalls: rel.totalInstalls,
      totalReleaseDownloads: rel.totalReleaseDownloads,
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
