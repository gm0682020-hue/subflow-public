import { useEffect, useState } from 'preact/hooks';
import {
  adminApi,
  type AdminUiCopy,
  type BackupDiagnosticsPayload,
  type DatabaseAnalyticsPayload,
  type SystemLogEntry,
} from '../api/client.js';
import { Field, fmtNum, fmtTime } from '../components/Field.js';
import { HelpTip } from '../components/HelpTip.js';

function formatBytes(bytes: number | null | undefined, locale?: string): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${fmtNum(bytes, locale)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function CompactJsonCell(props: { raw: string }) {
  const txt = props.raw || '{}';
  if (txt.length <= 52) {
    return <span class="ltr-code audit-payload">{txt}</span>;
  }
  return (
    <details>
      <summary class="ltr-code audit-summary">{txt.slice(0, 52)}…</summary>
      <div class="ltr-code audit-payload">{txt}</div>
    </details>
  );
}

export function AuditLogsTab(props: {
  uiCopy: AdminUiCopy;
  initialSubtab?: 'system' | 'audit' | 'database';
  auditActionFilter: string;
  auditLogs: Array<{
    id: number;
    adminUserId: number | null;
    action: string;
    targetType: string | null;
    targetId: string | null;
    ipAddress: string | null;
    payloadJson: string;
    createdAt: number;
  }>;
  systemLogs: SystemLogEntry[];
  systemCounts: { info: number; warn: number; error: number };
  sysLevel: 'all' | 'info' | 'warn' | 'error';
  sysQuery: string;
  database: DatabaseAnalyticsPayload | null;
  backups: BackupDiagnosticsPayload | null;
  busyKey: string | null;
  onChangeAuditFilter: (v: string) => void;
  onReloadAudit: () => Promise<void>;
  onChangeSysFilter: (level: 'all' | 'info' | 'warn' | 'error', q: string) => void;
  onReloadSystem: () => Promise<void>;
  onReloadDatabase: () => Promise<void>;
  setFeedback: (msg: string, isErr?: boolean) => void;
}) {
  const { uiCopy } = props;
  const loc = uiCopy.locale;
  const [subtab, setSubtab] = useState<'system' | 'audit' | 'database'>(props.initialSubtab ?? 'system');
  const [showAllSys, setShowAllSys] = useState(false);
  const [showAllAudit, setShowAllAudit] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [uploadInputKey, setUploadInputKey] = useState(0);
  const [migStatus, setMigStatus] = useState<{
    runtime: 'vps' | 'cloudflare';
    totalRows: number;
    receiptBlobsCount: number;
    receiptsBytes: number;
    supportsDirectCloudflareSync: boolean;
  } | null>(null);
  const [migBusy, setMigBusy] = useState(false);
  const [migIncludeReceipts, setMigIncludeReceipts] = useState(true);
  const [migSqlFile, setMigSqlFile] = useState<File | null>(null);
  const [migSqlKey, setMigSqlKey] = useState(0);
  const [cfAccountId, setCfAccountId] = useState('');
  const [cfDatabaseId, setCfDatabaseId] = useState('');
  const [cfApiToken, setCfApiToken] = useState('');
  const sysSlice = showAllSys ? props.systemLogs : props.systemLogs.slice(0, 30);
  const auditSlice = showAllAudit ? props.auditLogs : props.auditLogs.slice(0, 30);

  useEffect(() => {
    if (props.initialSubtab) {
      setSubtab(props.initialSubtab);
    }
  }, [props.initialSubtab]);

  const loadMigrationStatus = async () => {
    try {
      const st = await adminApi.getMigrationStatus();
      setMigStatus(st);
    } catch {
      // non-fatal
    }
  };

  useEffect(() => {
    if (subtab === 'database') {
      void loadMigrationStatus();
    }
  }, [subtab]);

  const handleImportD1Sql = async () => {
    if (!migSqlFile) return;
    if (!window.confirm(`${uiCopy.metrics.cfBridgeConfirmImport} (${migSqlFile.name})`)) return;
    setMigBusy(true);
    try {
      const r = await adminApi.uploadD1MigrationSql(migSqlFile);
      setMigSqlFile(null);
      setMigSqlKey((k) => k + 1);
      props.setFeedback(
        `${uiCopy.metrics.cfBridgeImportDone} (${fmtNum(r.extractedReceiptBlobs ?? 0, loc)})`,
      );
      if (r.swapScheduled) {
        await new Promise((resolve) => setTimeout(resolve, 600));
      }
      await loadMigrationStatus();
      await props.onReloadDatabase();
    } catch (err) {
      props.setFeedback(err instanceof Error ? err.message : 'Error', true);
    } finally {
      setMigBusy(false);
    }
  };

  const handlePushToCloudflare = async () => {
    if (!cfAccountId.trim() || !cfDatabaseId.trim() || !cfApiToken.trim()) {
      props.setFeedback(uiCopy.metrics.cfBridgeMissingFields, true);
      return;
    }
    if (!window.confirm(uiCopy.metrics.cfBridgeConfirmPush)) return;
    setMigBusy(true);
    try {
      const r = await adminApi.pushToCloudflare({
        accountId: cfAccountId.trim(),
        databaseId: cfDatabaseId.trim(),
        apiToken: cfApiToken.trim(),
        includeReceipts: migIncludeReceipts,
      });
      props.setFeedback(
        `${uiCopy.metrics.cfBridgePushDone} (${fmtNum(r.statementCount, loc)}, ${fmtNum(r.receiptBlobsCount, loc)})`,
      );
    } catch (err) {
      props.setFeedback(err instanceof Error ? err.message : 'Error', true);
    } finally {
      setMigBusy(false);
    }
  };

  const handlePullFromCloudflare = async () => {
    if (!cfAccountId.trim() || !cfDatabaseId.trim() || !cfApiToken.trim()) {
      props.setFeedback(uiCopy.metrics.cfBridgeMissingFields, true);
      return;
    }
    if (!window.confirm(uiCopy.metrics.cfBridgeConfirmPull)) return;
    setMigBusy(true);
    try {
      const r = await adminApi.pullFromCloudflare({
        accountId: cfAccountId.trim(),
        databaseId: cfDatabaseId.trim(),
        apiToken: cfApiToken.trim(),
      });
      props.setFeedback(
        `${uiCopy.metrics.cfBridgePullDone} (${fmtNum(r.extractedReceiptBlobs ?? 0, loc)})`,
      );
      if (r.swapScheduled) {
        await new Promise((resolve) => setTimeout(resolve, 600));
      }
      await loadMigrationStatus();
      await props.onReloadDatabase();
    } catch (err) {
      props.setFeedback(err instanceof Error ? err.message : 'Error', true);
    } finally {
      setMigBusy(false);
    }
  };

  const handleRunBackup = async (mode: 'verify' | 'archive') => {
    setBackupBusy(true);
    try {
      const r = await adminApi.runBackup(mode);
      props.setFeedback(
        `${uiCopy.statusFeedback.actionOk} (${r.integrity}, ${formatBytes(r.sizeBytes, loc)})`,
      );
      await props.onReloadDatabase();
    } catch (err) {
      props.setFeedback(err instanceof Error ? err.message : 'Error', true);
    } finally {
      setBackupBusy(false);
    }
  };

  const finishRestoreSuccess = async (r: {
    sourceName: string;
    migrationsApplied: number;
    counts: { users: number; orders: number };
    swapScheduled: boolean;
  }) => {
    props.setFeedback(
      `${uiCopy.metrics.backupRestoreDonePrefix}: ${r.sourceName} (+${fmtNum(r.migrationsApplied, loc)}, ${fmtNum(r.counts.users, loc)})`,
    );
    if (r.swapScheduled) {
      await new Promise((resolve) => setTimeout(resolve, 600));
    }
    try {
      await props.onReloadDatabase();
    } catch {
      window.location.reload();
    }
  };

  const handleRestoreLatest = async () => {
    if (!window.confirm(uiCopy.metrics.backupRestoreConfirmLatest)) return;
    setBackupBusy(true);
    try {
      const r = await adminApi.restoreLatestBackup();
      await finishRestoreSuccess(r);
    } catch (err) {
      props.setFeedback(err instanceof Error ? err.message : 'Error', true);
    } finally {
      setBackupBusy(false);
    }
  };

  const handleRestoreNamedFile = async (fileName: string) => {
    if (!window.confirm(`${uiCopy.metrics.backupRestoreConfirmFile} (${fileName})`)) return;
    setBackupBusy(true);
    try {
      const r = await adminApi.restoreBackupFile(fileName);
      await finishRestoreSuccess(r);
    } catch (err) {
      props.setFeedback(err instanceof Error ? err.message : 'Error', true);
    } finally {
      setBackupBusy(false);
    }
  };

  const handleUploadRestore = async () => {
    if (!restoreFile) return;
    if (!window.confirm(`${uiCopy.metrics.backupRestoreConfirmUpload} (${restoreFile.name})`)) return;
    setBackupBusy(true);
    try {
      const r = await adminApi.uploadAndRestoreBackup(restoreFile);
      setRestoreFile(null);
      setUploadInputKey((k) => k + 1);
      await finishRestoreSuccess(r);
    } catch (err) {
      props.setFeedback(err instanceof Error ? err.message : 'Error', true);
    } finally {
      setBackupBusy(false);
    }
  };

  return (
    <div class="stack-md">
      <div class="page-intro">
        <div class="stack-xs">
          <strong>{uiCopy.tabs.audit}</strong>
          <p class="muted">{uiCopy.tooltips.auditIntro}</p>
        </div>
      </div>
      <section class="card stack-sm">
      <div class="subtabs">
        <button
          type="button"
          class={`btn ${subtab === 'system' ? 'btn-primary' : ''}`}
          onClick={() => setSubtab('system')}
        >
          {uiCopy.audit.subtabSystemLogs}{' '}
          <span class="num">
            ({fmtNum(props.systemCounts.error, loc)} / {fmtNum(props.systemCounts.warn, loc)})
          </span>
        </button>
        <button
          type="button"
          class={`btn ${subtab === 'audit' ? 'btn-primary' : ''}`}
          onClick={() => setSubtab('audit')}
        >
          {uiCopy.audit.subtabAdminAudit}
        </button>
        <button
          type="button"
          class={`btn ${subtab === 'database' ? 'btn-primary' : ''}`}
          onClick={() => setSubtab('database')}
        >
          {uiCopy.audit.subtabDatabase}
        </button>
      </div>

      {subtab === 'system' && (
        <>
          <div class="row-between">
            <div class="tabs">
              {(['all', 'error', 'warn', 'info'] as const).map((lv) => {
                const labelKey =
                  lv === 'all'
                    ? 'levelAll'
                    : lv === 'error'
                      ? 'levelError'
                      : lv === 'warn'
                        ? 'levelWarn'
                        : 'levelInfo';
                const cnt = lv === 'all' ? undefined : props.systemCounts[lv];
                return (
                  <button
                    key={lv}
                    type="button"
                    class={`btn ${props.sysLevel === lv ? 'btn-primary' : ''}`}
                    onClick={() => props.onChangeSysFilter(lv, props.sysQuery)}
                  >
                    {uiCopy.audit[labelKey]}
                    {typeof cnt === 'number' && <span class="num"> ({fmtNum(cnt, loc)})</span>}
                  </button>
                );
              })}
            </div>
            <div class="row-inline">
              <Field label={uiCopy.audit.filterActionLabel} tip={uiCopy.tooltips.sysLogLevel}>
                <input
                  class="input search-input"
                  placeholder={uiCopy.audit.searchPlaceholder}
                  value={props.sysQuery}
                  onInput={(e) =>
                    props.onChangeSysFilter(props.sysLevel, (e.target as HTMLInputElement).value)
                  }
                />
              </Field>
              <button
                type="button"
                class="btn btn-primary"
                disabled={props.busyKey !== null}
                onClick={() => void props.onReloadSystem()}
              >
                {props.busyKey === 'sys-logs' ? uiCopy.statusFeedback.loading : uiCopy.audit.refreshLogs}
              </button>
            </div>
          </div>

          <div class="table-wrap">
            <table class="table">
              <thead>
                <tr>
                  <th class="nowrap-col">{uiCopy.audit.time}</th>
                  <th class="nowrap-col">{uiCopy.audit.levelLabel}</th>
                  <th class="nowrap-col">{uiCopy.audit.eventLabel}</th>
                  <th>{uiCopy.monitoring.colMessage}</th>
                  <th>{uiCopy.audit.metaLabel}</th>
                </tr>
              </thead>
              <tbody>
                {sysSlice.map((log) => (
                  <tr key={log.id}>
                    <td class="num nowrap-col">{fmtTime(log.createdAt, loc)}</td>
                    <td class="nowrap-col">
                      <span
                        class={`badge ${
                          log.level === 'error'
                            ? 'badge-err'
                            : log.level === 'warn'
                              ? 'badge-warn'
                              : 'badge-ok'
                        }`}
                      >
                        {log.level}
                      </span>
                    </td>
                    <td class="ltr-code nowrap-col">{log.module}</td>
                    <td>{log.message}</td>
                    <td>
                      <CompactJsonCell raw={log.metaJson} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {props.systemLogs.length > 30 && (
            <div class="row-inline">
              <button
                type="button"
                class="btn btn-sm"
                onClick={() => setShowAllSys((prev) => !prev)}
              >
                {showAllSys ? uiCopy.audit.showLess : `${uiCopy.audit.showMore} (${fmtNum(props.systemLogs.length, loc)})`}
              </button>
            </div>
          )}
        </>
      )}

      {subtab === 'audit' && (
        <>
          <div class="row-between">
            <Field label={uiCopy.audit.filterActionLabel} tip={uiCopy.tooltips.auditActionFilter}>
              <input
                class="input search-input"
                placeholder={uiCopy.audit.actionFilterPlaceholder}
                value={props.auditActionFilter}
                onInput={(e) => props.onChangeAuditFilter((e.target as HTMLInputElement).value)}
              />
            </Field>
            <button
              type="button"
              class="btn btn-primary"
              disabled={props.busyKey !== null}
              onClick={() => void props.onReloadAudit()}
            >
              {uiCopy.audit.filterBtn}
            </button>
          </div>
          <div class="table-wrap">
            <table class="table">
              <thead>
                <tr>
                  <th class="nowrap-col">{uiCopy.audit.id}</th>
                  <th class="nowrap-col">{uiCopy.audit.time}</th>
                  <th class="nowrap-col">{uiCopy.audit.action}</th>
                  <th class="nowrap-col">{uiCopy.audit.target}</th>
                  <th class="nowrap-col">{uiCopy.audit.ip}</th>
                  <th>{uiCopy.audit.payload}</th>
                </tr>
              </thead>
              <tbody>
                {auditSlice.map((log) => (
                  <tr key={log.id}>
                    <td class="num nowrap-col">#{log.id}</td>
                    <td class="num nowrap-col">{fmtTime(log.createdAt, loc)}</td>
                    <td class="ltr-code nowrap-col">{log.action}</td>
                    <td class="ltr-code nowrap-col">
                      {log.targetType ?? ''}:{log.targetId ?? ''}
                    </td>
                    <td class="ltr-code nowrap-col">{log.ipAddress ?? '—'}</td>
                    <td>
                      <CompactJsonCell raw={log.payloadJson} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {props.auditLogs.length > 30 && (
            <div class="row-inline">
              <button
                type="button"
                class="btn btn-sm"
                onClick={() => setShowAllAudit((prev) => !prev)}
              >
                {showAllAudit ? uiCopy.audit.showLess : `${uiCopy.audit.showMore} (${fmtNum(props.auditLogs.length, loc)})`}
              </button>
            </div>
          )}
        </>
      )}
      {subtab === 'database' && (
        <div class="stack-md">
          <div class="row-between">
            <span class="row-inline">
              <strong>{uiCopy.metrics.databaseAnalyticsTitle}</strong>
              <HelpTip text={uiCopy.tooltips.databaseHelp} />
            </span>
            <button
              type="button"
              class="btn btn-sm"
              disabled={backupBusy || props.busyKey !== null}
              onClick={() => void props.onReloadDatabase()}
            >
              {uiCopy.common.refresh}
            </button>
          </div>
          <p class="muted">{uiCopy.audit.databaseSummaryTip}</p>

          <div class="grid grid-2">
            {props.database && (
              <div class="card stack-sm">
                <span class="row-inline">
                  <strong>{uiCopy.metrics.databaseAnalyticsTitle}</strong>
                  <HelpTip text={uiCopy.tooltips.databaseHelp} />
                </span>
                <div class="kpi-strip">
                  <div class="kpi">
                    <span class="muted">{uiCopy.metrics.dbSizeLabel}</span>
                    <strong>{formatBytes(props.database.dbFileBytes, loc)}</strong>
                  </div>
                  <div class="kpi">
                    <span class="muted">{uiCopy.metrics.walSizeLabel}</span>
                    <strong>{formatBytes(props.database.walFileBytes, loc)}</strong>
                  </div>
                  <div class="kpi">
                    <span class="muted">{uiCopy.metrics.dbPagesLabel}</span>
                    <strong>{`${fmtNum(props.database.pageCount, loc)} × ${props.database.pageSize}`}</strong>
                  </div>
                  <div class="kpi">
                    <span class="muted">{uiCopy.metrics.dbTablesCountLabel}</span>
                    <strong>{fmtNum(props.database.totalTables, loc)}</strong>
                  </div>
                  <div class="kpi">
                    <span class="muted">{uiCopy.metrics.dbTotalRowsLabel}</span>
                    <strong>{fmtNum(props.database.totalRows, loc)}</strong>
                  </div>
                </div>
                <div class="table-scroll">
                  <table class="table">
                    <thead>
                      <tr>
                        <th>{uiCopy.metrics.colTableName}</th>
                        <th>{uiCopy.metrics.colRowCount}</th>
                        <th>{uiCopy.metrics.colIndexes}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {props.database.tables.map((t) => (
                        <tr key={t.name}>
                          <td>
                            <bdi dir="ltr" class="mono">
                              {t.name}
                            </bdi>
                          </td>
                          <td class="num">{fmtNum(t.rowCount, loc)}</td>
                          <td class="num">{fmtNum(t.indexCount, loc)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {props.backups && (
              <div class="card stack-sm">
                <div class="stack-xs">
                  <span class="row-inline">
                    <strong>{uiCopy.metrics.backupInspectorTitle}</strong>
                    <HelpTip text={uiCopy.tooltips.backupHelp} />
                  </span>
                  <div class="row-wrap">
                    <button
                      type="button"
                      class="btn btn-sm"
                      disabled={backupBusy}
                      onClick={() => void handleRunBackup('verify')}
                    >
                      {uiCopy.metrics.backupBtn}
                    </button>
                    <button
                      type="button"
                      class="btn btn-sm"
                      disabled={backupBusy}
                      onClick={() => void handleRunBackup('archive')}
                    >
                      {uiCopy.metrics.backupArchiveBtn}
                    </button>
                    <a
                      class="btn btn-sm btn-primary"
                      href="/api/admin/system/backup/download"
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {uiCopy.metrics.backupDownloadBtn}
                    </a>
                  </div>
                </div>

                <div class="kpi-strip">
                  <div class="kpi">
                    <span class="muted">{uiCopy.metrics.backupFilesCountLabel}</span>
                    <strong>{fmtNum(props.backups.totalFiles, loc)}</strong>
                  </div>
                  <div class="kpi">
                    <span class="muted">{uiCopy.metrics.backupTotalSizeLabel}</span>
                    <strong>{formatBytes(props.backups.totalBackupBytes, loc)}</strong>
                  </div>
                </div>

                {props.backups.backupDir && (
                  <div class="muted">
                    <span>{`${uiCopy.metrics.backupDirLabel}: `}</span>
                    <bdi dir="ltr" class="mono">
                      {(props.backups.scannedDirs?.length
                        ? props.backups.scannedDirs
                        : [props.backups.backupDir]
                      ).join(' , ')}
                    </bdi>
                  </div>
                )}

                <div class="card stack-xs">
                  <strong>{uiCopy.metrics.backupHowBuiltTitle}</strong>
                  <span class="muted">{uiCopy.metrics.backupHowScheduled}</span>
                  <span class="muted">{uiCopy.metrics.backupHowPreDeploy}</span>
                  <span class="muted">{uiCopy.metrics.backupHowManual}</span>
                </div>

                {props.backups.permissionWarnings && props.backups.permissionWarnings.length > 0 && (
                  <div class="alert-banner">
                    <span>{`${uiCopy.metrics.permissionWarningLabel}: `}</span>
                    <bdi dir="ltr" class="mono">{props.backups.permissionWarnings.join(', ')}</bdi>
                  </div>
                )}

                <div class="card stack-sm">
                  <strong>{uiCopy.metrics.backupRestoreTitle}</strong>
                  <p class="muted">{uiCopy.metrics.backupRestoreDesc}</p>
                  <div class="row-wrap">
                    <button
                      type="button"
                      class="btn btn-sm btn-danger"
                      disabled={backupBusy || !props.backups.latestRestorable}
                      onClick={() => void handleRestoreLatest()}
                    >
                      {uiCopy.metrics.backupRestoreLatestBtn}
                    </button>
                    {props.backups.latestRestorable && (
                      <span class="badge">
                        {`${uiCopy.metrics.backupRestoreLatestLabel}: `}
                        <bdi dir="ltr" class="mono">
                          {props.backups.latestRestorable}
                        </bdi>
                      </span>
                    )}
                  </div>
                  <div class="row-wrap">
                    <label class="stack-xs">
                      <span class="muted">{uiCopy.metrics.backupRestoreUploadLabel}</span>
                      <input
                        key={uploadInputKey}
                        type="file"
                        accept=".db,.sqlite,.sqlite3,.gz"
                        disabled={backupBusy}
                        onChange={(e) => setRestoreFile(e.currentTarget.files?.[0] ?? null)}
                      />
                    </label>
                    <button
                      type="button"
                      class="btn btn-sm btn-primary"
                      disabled={backupBusy || !restoreFile}
                      onClick={() => void handleUploadRestore()}
                    >
                      {uiCopy.metrics.backupRestoreUploadBtn}
                    </button>
                  </div>
                </div>

                {props.backups.files.length > 0 ? (
                  <div class="table-scroll">
                    <table class="table">
                      <thead>
                        <tr>
                          <th>{uiCopy.metrics.colFileName}</th>
                          <th>{uiCopy.metrics.colCategory}</th>
                          <th>{uiCopy.metrics.dbSizeLabel}</th>
                          <th>{uiCopy.audit.time}</th>
                          <th>{uiCopy.metrics.backupRestoreColAction}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {props.backups.files.map((f) => {
                          const canRestore = f.restorable !== false && !/\.enc$/i.test(f.name);
                          return (
                            <tr key={f.name}>
                              <td>
                                <bdi dir="ltr" class="mono">
                                  {f.name}
                                </bdi>
                              </td>
                              <td>
                                <span class="badge">{f.category}</span>
                              </td>
                              <td class="num">{formatBytes(f.sizeBytes, loc)}</td>
                              <td>{fmtTime(f.modifiedAtMs, loc)}</td>
                              <td>
                                {canRestore ? (
                                  <button
                                    type="button"
                                    class="btn btn-sm"
                                    disabled={backupBusy}
                                    onClick={() => void handleRestoreNamedFile(f.name)}
                                  >
                                    {uiCopy.metrics.backupRestoreRowBtn}
                                  </button>
                                ) : (
                                  <span class="badge muted">{uiCopy.metrics.backupRestoreNotSupported}</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div class="empty-box">{uiCopy.metrics.emptyBackups}</div>
                )}
              </div>
            )}

            <div class="card stack-sm">
              <div class="row-between">
                <div>
                  <h3>{uiCopy.metrics.cfBridgeTitle}</h3>
                  <p class="muted">{uiCopy.metrics.cfBridgeDesc}</p>
                </div>
                {migStatus && (
                  <div class="row-wrap">
                    <span class="badge ok">
                      {migStatus.runtime === 'cloudflare' ? 'Cloudflare Workers + D1' : 'VPS (SQLite WAL)'}
                    </span>
                    <span class="badge">
                      {`${uiCopy.metrics.cfBridgeRowsLabel}: ${fmtNum(migStatus.totalRows, loc)}`}
                    </span>
                    <span class="badge">
                      {`${uiCopy.metrics.cfBridgeReceiptsLabel}: ${fmtNum(migStatus.receiptBlobsCount, loc)}`}
                    </span>
                  </div>
                )}
              </div>

              <div class="row-wrap">
                <a
                  class="btn btn-sm btn-primary"
                  href={adminApi.getMigrationExportUrl(migIncludeReceipts)}
                  download
                >
                  {uiCopy.metrics.cfBridgeExportBtn}
                </a>
                <label class="row-wrap">
                  <input
                    type="checkbox"
                    checked={migIncludeReceipts}
                    onChange={(e) => setMigIncludeReceipts(e.currentTarget.checked)}
                  />
                  <span class="muted">{uiCopy.metrics.cfBridgeIncludeReceipts}</span>
                </label>
              </div>

              <div class="row-wrap">
                <label class="stack-xs">
                  <span class="muted">{uiCopy.metrics.cfBridgeImportLabel}</span>
                  <input
                    key={migSqlKey}
                    type="file"
                    accept=".sql,.gz"
                    disabled={migBusy}
                    onChange={(e) => setMigSqlFile(e.currentTarget.files?.[0] ?? null)}
                  />
                </label>
                <button
                  type="button"
                  class="btn btn-sm btn-danger"
                  disabled={migBusy || !migSqlFile}
                  onClick={() => void handleImportD1Sql()}
                >
                  {uiCopy.metrics.cfBridgeImportBtn}
                </button>
              </div>

              {migStatus?.supportsDirectCloudflareSync && (
                <div class="card stack-xs">
                  <strong>{uiCopy.metrics.cfBridgeDirectTitle}</strong>
                  <div class="grid-3">
                    <Field label="Cloudflare Account ID">
                      <input
                        class="input ltr-code"
                        value={cfAccountId}
                        onInput={(e) => setCfAccountId(e.currentTarget.value)}
                        placeholder="1e3a225d..."
                      />
                    </Field>
                    <Field label="D1 Database ID">
                      <input
                        class="input ltr-code"
                        value={cfDatabaseId}
                        onInput={(e) => setCfDatabaseId(e.currentTarget.value)}
                        placeholder="7c93fece-..."
                      />
                    </Field>
                    <Field label="API Token">
                      <input
                        type="password"
                        class="input ltr-code"
                        value={cfApiToken}
                        onInput={(e) => setCfApiToken(e.currentTarget.value)}
                        placeholder="CLOUDFLARE_API_TOKEN"
                      />
                    </Field>
                  </div>
                  <div class="row-wrap">
                    <button
                      type="button"
                      class="btn btn-sm btn-primary"
                      disabled={migBusy}
                      onClick={() => void handlePushToCloudflare()}
                    >
                      {uiCopy.metrics.cfBridgePushBtn}
                    </button>
                    <button
                      type="button"
                      class="btn btn-sm"
                      disabled={migBusy}
                      onClick={() => void handlePullFromCloudflare()}
                    >
                      {uiCopy.metrics.cfBridgePullBtn}
                    </button>
                  </div>
                </div>
              )}

              <div class="stack-xs">
                <span class="muted">{uiCopy.metrics.cfBridgeCliHint}</span>
                <bdi dir="ltr" class="mono">npm run cf:install</bdi>
                <bdi dir="ltr" class="mono">npm run cf:switch -- --to cloudflare</bdi>
                <bdi dir="ltr" class="mono">npm run cf:switch -- --to vps</bdi>
              </div>
            </div>
          </div>
        </div>
      )}
      </section>
    </div>
  );
}
