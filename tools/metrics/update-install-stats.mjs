#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const DRY_RUN = process.argv.includes('--dry-run');
const REPO = (process.env.GITHUB_REPOSITORY || process.env.UPDATE_GITHUB_REPO || 'gm0682020-hue/subflow-public').trim();
const GH_TOKEN = (process.env.TRAFFIC_TOKEN || process.env.GITHUB_TOKEN || '').trim();
const COUNTER_URL = (process.env.SUBFLOW_COUNTER_URL || '').trim();
const STATS_FILE = path.resolve('docs/stats/installs.json');

function formatCompact(n) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

async function fetchJson(url, headers = {}) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) return null;
  return res.json().catch(() => null);
}

async function main() {
  let current = {
    schemaVersion: 1,
    label: 'installs',
    message: '0',
    color: '0f766e',
    namedLogo: 'github',
    stats: {
      releaseDownloads: 0,
      cumulativeClones: 0,
      cumulativeUniqueClones: 0,
      installerHits: 0,
      totalTrackedInstalls: 0,
      dailyClones: {},
      updatedAt: new Date(0).toISOString(),
    },
  };
  if (fs.existsSync(STATS_FILE)) {
    try {
      current = JSON.parse(fs.readFileSync(STATS_FILE, 'utf8'));
    } catch {
      // Keep default structure
    }
  }

  const stats = current.stats ?? {};
  const dailyClones = { ...(stats.dailyClones || {}) };

  const ghHeaders = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'SubFlow-Install-Stats/1.0',
    ...(GH_TOKEN ? { Authorization: `Bearer ${GH_TOKEN}` } : {}),
  };

  let releaseDownloads = Number(stats.releaseDownloads) || 0;
  const releases = await fetchJson(`https://api.github.com/repos/${REPO}/releases?per_page=100`, ghHeaders);
  if (Array.isArray(releases)) {
    let sum = 0;
    for (const rel of releases) {
      if (Array.isArray(rel?.assets)) {
        for (const a of rel.assets) {
          sum += Number(a?.download_count) || 0;
        }
      }
    }
    releaseDownloads = Math.max(releaseDownloads, sum);
  }

  if (process.env.TRAFFIC_TOKEN) {
    const traffic = await fetchJson(`https://api.github.com/repos/${REPO}/traffic/clones?per=day`, ghHeaders);
    if (Array.isArray(traffic?.clones)) {
      for (const entry of traffic.clones) {
        const day = String(entry?.timestamp || '').slice(0, 10);
        if (!day) continue;
        const prev = dailyClones[day] || { count: 0, uniques: 0 };
        dailyClones[day] = {
          count: Math.max(Number(prev.count) || 0, Number(entry.count) || 0),
          uniques: Math.max(Number(prev.uniques) || 0, Number(entry.uniques) || 0),
        };
      }
    }
  }

  let cumulativeClones = 0;
  let cumulativeUniqueClones = 0;
  for (const val of Object.values(dailyClones)) {
    cumulativeClones += Number(val?.count) || 0;
    cumulativeUniqueClones += Number(val?.uniques) || 0;
  }
  cumulativeClones = Math.max(cumulativeClones, Number(stats.cumulativeClones) || 0);
  cumulativeUniqueClones = Math.max(cumulativeUniqueClones, Number(stats.cumulativeUniqueClones) || 0);

  let installerHits = Number(stats.installerHits) || 0;
  if (COUNTER_URL) {
    const cData = await fetchJson(COUNTER_URL);
    const n = Number(cData?.count ?? cData?.message);
    if (Number.isFinite(n) && n > installerHits) {
      installerHits = n;
    }
  }

  const totalTrackedInstalls = releaseDownloads + cumulativeUniqueClones + installerHits;
  const next = {
    schemaVersion: 1,
    label: 'installs',
    message: formatCompact(totalTrackedInstalls),
    color: '0f766e',
    namedLogo: 'github',
    stats: {
      releaseDownloads,
      cumulativeClones,
      cumulativeUniqueClones,
      installerHits,
      totalTrackedInstalls,
      dailyClones,
      updatedAt: new Date().toISOString(),
    },
  };

  if (DRY_RUN) {
    console.log(JSON.stringify(next, null, 2));
    return;
  }

  const prevComparable = JSON.stringify({ ...current, stats: { ...current.stats, updatedAt: '' } });
  const nextComparable = JSON.stringify({ ...next, stats: { ...next.stats, updatedAt: '' } });
  if (prevComparable === nextComparable) {
    console.log('Install stats unchanged:', next.message);
    return;
  }

  fs.mkdirSync(path.dirname(STATS_FILE), { recursive: true });
  fs.writeFileSync(STATS_FILE, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  console.log(`Updated ${STATS_FILE}: ${next.message} (total=${totalTrackedInstalls})`);
}

void main();
