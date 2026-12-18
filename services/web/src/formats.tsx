import { useEffect, useRef, useState } from 'react';
import type { ChangeKind } from '../../../packages/schema/compare.js';
import type { Alert } from '../../../packages/storage/alerts.js';
import type { Baseline, BaselineSummary, Observation, ObservationSummary } from '../../../packages/storage/baselines.js';
import { api } from './api.js';
import { observationChanges, pathLabel, sampleText } from './format.js';

interface Resource<T> { key: string; data?: T; error?: string }

function useResource<T>(path: string, token: string, revision: number) {
  const key = path + ':' + revision;
  const [resource, setResource] = useState<Resource<T>>();
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    api<T>(path, token, controller.signal).then((data) => {
      if (!controller.signal.aborted) setResource({ key, data });
    }).catch((error: Error) => {
      if (!controller.signal.aborted) setResource({ key, error: error.message });
    });
    return () => controller.abort();
  }, [path, token, key]);
  return resource?.key === key ? resource : undefined;
}

const changeLabels: Record<ChangeKind, string> = {
  types: 'Type changed', added: 'Field added', removed: 'Field removed',
  optional: 'Became optional', required: 'Became required',
};

function date(value: Date) {
  return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function DifferenceTable({ observation }: { observation: Observation }) {
  if (!observation.before || !observation.shape) return <p className="muted">No comparison was available for this observation.</p>;
  const changes = observationChanges(observation);
  if (!changes.length) return <p className="muted">No structural differences detected.</p>;
  return <div className="table-scroll" tabIndex={0} aria-label="Structural differences">
    <table><thead><tr><th scope="col">Field</th><th scope="col">Before</th><th scope="col">After</th><th scope="col">Change</th></tr></thead>
      <tbody>{changes.slice(0, 200).map((change, index) => <tr key={index}>
        <th scope="row"><code>{pathLabel(change.path)}</code></th>
        <td>{change.before?.variants.map((variant) => variant.kind).join(' | ') ?? 'Missing'}</td>
        <td>{change.after?.variants.map((variant) => variant.kind).join(' | ') ?? 'Missing'}</td>
        <td><span className={'status ' + (change.severity === 'breaking' ? 'dead' : 'delivered')}>{change.severity}</span><small>{changeLabels[change.kind]}</small></td>
      </tr>)}</tbody>
    </table>{changes.length > 200 && <p className="muted">Showing the first 200 of {changes.length} differences.</p>}
  </div>;
}

function RecentAlerts({ alerts }: { alerts: Resource<Alert[]> | undefined }) {
  return <section className="panel format-alerts" aria-label="Recent format alerts">
    <div className="panel-title"><h2>Recent format alerts</h2><span className="muted">{alerts?.data?.length ?? 0} shown</span></div>
    {alerts?.error ? <p role="alert" className="empty">{alerts.error}</p>
      : !alerts?.data ? <p role="status" className="empty">Loading alerts...</p>
        : !alerts.data.length ? <p className="empty">No format changes recorded yet.</p>
          : alerts.data.map((alert) => <details key={alert._id} className="alert-item">
            <summary><strong>{alert.first.source} / {alert.first.eventType}</strong>
              <span className={'status ' + (alert.first.breaking ? 'dead' : 'delivered')}>{alert.first.breaking ? 'Breaking' : 'Compatible'}</span>
              <small>{alert.count} occurrence{alert.count === 1 ? '' : 's'} · {date(alert.lastSeen)}</small></summary>
            <div className="table-scroll" tabIndex={0} aria-label="Alert sample comparison">
              <table><thead><tr><th scope="col">Field</th><th scope="col">Before sample</th><th scope="col">After sample</th></tr></thead>
                <tbody>{alert.first.changes.map((change, index) => <tr key={index}>
                  <th scope="row"><code>{pathLabel(change.path)}</code><small>{changeLabels[change.kind]}</small></th>
                  <td><code>{sampleText(change.beforeSample)}</code></td><td><code>{sampleText(change.afterSample)}</code></td>
                </tr>)}</tbody></table>
              {alert.first.changeCount > alert.first.changes.length && <p className="muted">Showing {alert.first.changes.length} of {alert.first.changeCount} changes.</p>}
            </div></details>)}
  </section>;
}

export function FormatHistory({ token, canOperate = true, csrfToken }: { token: string; canOperate?: boolean; csrfToken?: string }) {
  const [revision, setRevision] = useState(0);
  const [baselineChoice, setBaselineChoice] = useState('');
  const [observationChoice, setObservationChoice] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const refresh = () => setRevision((value) => value + 1);
  const list = useResource<BaselineSummary[]>('baselines?limit=100', token, revision);
  const baselineId = baselineChoice || list?.data?.[0]?._id || '';
  const baseline = useResource<Baseline>(baselineId ? 'baselines/' + baselineId : '', token, revision);
  const history = useResource<ObservationSummary[]>(baselineId ? 'baselines/' + baselineId + '/observations?limit=100' : '', token, revision);
  const observationId = observationChoice || history?.data?.[0]?._id || '';
  const observation = useResource<Observation>(baselineId && observationId ? 'baselines/' + baselineId + '/observations/' + observationId : '', token, revision);
  const alerts = useResource<Alert[]>('alerts?limit=20', token, revision);

  async function update(action: 'approve' | 'reset') {
    if (!baseline?.data || inFlight.current) return;
    if (action === 'reset' && !window.confirm('Reset this baseline? The next event will establish a new reference.')) return;
    if (action === 'approve' && (!observation?.data?.shape || baseline.data.eventId === observationId)) return;
    inFlight.current = true;
    setBusy(true);
    setMessage('');
    try {
      const suffix = action === 'approve' ? 'approve/' + observationId : 'reset';
      await api('baselines/' + baselineId + '/' + suffix, token, undefined, { version: baseline.data.version, ...(csrfToken ? { csrfToken } : {}) });
      setMessage(action === 'approve' ? 'Baseline approved.' : 'Baseline reset.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not update baseline.');
    } finally {
      inFlight.current = false;
      setBusy(false);
      refresh();
    }
  }

  return <main className="console">
    <header className="topbar"><nav aria-label="Breadcrumb">Workspace <span aria-hidden="true"> / </span> Format history</nav>
      <button className="quiet" onClick={refresh}>Refresh</button></header>
    <div className="page-title"><div><h1>Format history</h1><p className="muted">Review the payload changes observed against each source and event type.</p></div></div>
    {list?.error ? <p role="alert" className="empty">{list.error}</p>
      : !list?.data ? <p role="status" className="empty">Loading baselines...</p>
        : !list.data.length ? <p className="empty">No baselines yet. Send a JSON webhook to establish its shape.</p>
          : <section className="panel format-panel" aria-label="Baseline observations">
            <div className="format-selects">
              <label>Source and event type<select value={baselineId} disabled={busy} onChange={(event) => {
                setBaselineChoice(event.target.value); setObservationChoice(''); setMessage('');
              }}>{list.data.map((item) => <option value={item._id} key={item._id}>{item.source} / {item.eventType}</option>)}</select></label>
              <label>Observation<select value={observationId} disabled={busy || !history?.data?.length} onChange={(event) => setObservationChoice(event.target.value)}>
                {history?.data?.length ? history.data.map((item) => <option key={item._id} value={item._id}>{date(item.receivedAt)} · {item._id.slice(0, 8)}</option>)
                  : <option value="">No observations</option>}</select></label>
            </div>
            {baseline?.error || history?.error || observation?.error ? <p role="alert">{baseline?.error || history?.error || observation?.error}</p>
              : <><div className="detail-heading"><div><h2>Observed differences</h2>
                <p className="muted">Current baseline version: {baseline?.data?.version ?? 'Loading...'}</p>
                {observation?.data?.baselineVersion !== undefined && <p className="muted">Compared against version {observation.data.baselineVersion}</p>}</div>
                {canOperate && <div className="format-actions">
                  <button className="primary" disabled={busy || !baseline?.data || !observation?.data?.shape || baseline.data.eventId === observationId} onClick={() => void update('approve')}>{baseline?.data?.eventId === observationId ? 'Current baseline' : 'Approve shape'}</button>
                  <button disabled={busy || !baseline?.data?.shape} onClick={() => void update('reset')}>Reset baseline</button>
                </div>}</div>
              <p role="status" className="muted">{message}</p>
              {observation?.data ? <DifferenceTable observation={observation.data}/> : <p className="muted">Select an observation to compare its shape.</p>}</>}
          </section>}
    <RecentAlerts alerts={alerts}/>
  </main>;
}
