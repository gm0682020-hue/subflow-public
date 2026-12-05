import { useEffect, useState } from 'preact/hooks';
import {
  adminApi,
  type AdminUiCopy,
  type MonitoringDashboard,
  type ProviderCapabilityItem,
  type ProviderExtendedTelemetry,
} from '../api/client.js';
import { fmtNum, fmtTime } from '../components/Field.js';
import { HelpTip } from '../components/HelpTip.js';
import { PanelApiWorkspace } from '../components/PanelApiWorkspace.js';

export function PanelsTab(props: {
  uiCopy: AdminUiCopy;
  providers: ProviderCapabilityItem[];
  health: Record<string, { ok: boolean; latencyMs: number; detail?: string; recentErrors?: Array<{ ts: number; code: string; message: string }> }>;
  resellerStats: Record<
    string,
    {
      username: string;
      role?: string | null;
      status?: string | null;
      activeCount?: number | null;
      limitCount?: number | null;
      usedBytes?: number | null;
      limitBytes?: number | null;
    } | null
  >;
  extendedTelemetry: Record<string, ProviderExtendedTelemetry | null>;
  controls: Record<string, { killSwitch: boolean; timeoutMs: number; maxRetries: number }>;
  onRefreshProviders: () => Promise<void>;
  onQuickCreateService?: (providerKey: string) => void;
  setFeedback: (msg: string, isErr?: boolean) => void;
}) {
  const { uiCopy } = props;
  const loc = uiCopy.locale;
  const [monitoring, setMonitoring] = useState<MonitoringDashboard | null>(null);
  const [busy, setBusy] = useState(false);

  const loadMonitoring = async () => {
    try {
      const mRes = await adminApi.getMonitoring();
      setMonitoring(mRes);
    } catch (err) {
      props.setFeedback(err instanceof Error ? err.message : 'Error', true);
    }
  };

  useEffect(() => {
    void loadMonitoring();
  }, []);

  const handleRunMonitoring = async () => {
    setBusy(true);
    try {
      const res = await adminApi.runMonitoring();
      setMonitoring(res);
      props.setFeedback(uiCopy.statusFeedback.actionOk);
    } catch (err) {
      props.setFeedback(err instanceof Error ? err.message : 'Error', true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="stack-md">
      <PanelApiWorkspace
        uiCopy={uiCopy}
        providers={props.providers}
        health={props.health}
        resellerStats={props.resellerStats}
        extendedTelemetry={props.extendedTelemetry}
        controls={props.controls}
        onRefreshProviders={async () => {
          await Promise.all([props.onRefreshProviders(), loadMonitoring()]);
        }}
        onQuickCreateService={props.onQuickCreateService}
        setFeedback={props.setFeedback}
      />

      {monitoring && (() => {
        const subs = monitoring.subsystems ?? monitoring.latestSnapshots[0]?.subsystems ?? [];
        const overallHealthy =
          monitoring.overallOk ?? monitoring.latestSnapshots[0]?.overallOk ?? true;
        return (
          <div class="card stack-sm">
            <div class="row-between">
              <div class="row-wrap">
                <strong>{`${uiCopy.monitoring.sectionTitle} (${fmtNum(subs.length, loc)})`}</strong>
                <HelpTip text={uiCopy.tooltips.monitoringHelp} />
                <span class={`badge ${overallHealthy ? 'badge-ok' : 'badge-err'}`}>
                  {overallHealthy ? uiCopy.monitoring.allHealthyMsg : uiCopy.monitoring.hasErrorsMsg}
                </span>
              </div>
              <button
                type="button"
                class="btn btn-sm btn-primary"
                disabled={busy}
                onClick={() => void handleRunMonitoring()}
              >
                {uiCopy.monitoring.runNowBtn}
              </button>
            </div>

            <div class="kpi-strip">
              {subs.map((sub) => (
                <div key={sub.key} class="kpi">
                  <div class="row-between">
                    <strong>{sub.label}</strong>
                    <span class={`badge ${sub.ok ? 'badge-ok' : 'badge-err'}`}>
                      {sub.ok ? uiCopy.monitoring.healthyBadge : uiCopy.monitoring.errorBadge}
                    </span>
                  </div>
                  <span class="muted">{`${sub.detail} (${fmtNum(sub.latencyMs, loc)} ms)`}</span>
                </div>
              ))}
            </div>

            {monitoring.incidents.length > 0 && (
              <div class="table-scroll">
                <table class="table">
                  <thead>
                    <tr>
                      <th>{uiCopy.monitoring.colSubsystem}</th>
                      <th>{uiCopy.monitoring.colSeverity}</th>
                      <th>{uiCopy.monitoring.colMessage}</th>
                      <th>{uiCopy.monitoring.colStatus}</th>
                      <th>{uiCopy.audit.time}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {monitoring.incidents.map((inc) => (
                      <tr key={inc.id}>
                        <td>{inc.subsystem}</td>
                        <td>
                          <span class={`badge ${inc.severity === 'critical' ? 'badge-err' : 'badge-warn'}`}>
                            {inc.severity}
                          </span>
                        </td>
                        <td>{inc.message}</td>
                        <td>
                          <span class={`badge ${inc.resolvedAt ? 'badge-ok' : 'badge-err'}`}>
                            {inc.resolvedAt ? uiCopy.monitoring.resolvedStatus : uiCopy.monitoring.openStatus}
                          </span>
                        </td>
                        <td>{fmtTime(inc.createdAt, loc)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        );
      })()}
    </div>
  );
}
