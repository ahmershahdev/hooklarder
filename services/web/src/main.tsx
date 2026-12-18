import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import type { EventDetail, EventPage } from '../../../packages/storage/search.js';
import { FormatHistory } from './formats.js';
import { accessRole, api } from './api.js';
import './style.css';

const statuses = ['queued', 'delivering', 'retrying', 'delivered', 'dead'];

function Brand() {
  return <div className="brand"><img src="/favicon.svg" width="36" height="36" alt=""/>HookLarder</div>;
}

function Status({ value }: { value: string }) {
  return <span className={'status ' + value}><span aria-hidden="true"/> {value}</span>;
}

function timestamp(value: Date) {
  return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function Credentials({ connect }: { connect: (token: string, canOperate: boolean) => void }) {
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const token = new FormData(event.currentTarget).get('token');
    if (typeof token !== 'string' || checking) return;
    setChecking(true);
    setError('');
    try {
      const role = await accessRole(token.trim());
      connect(token.trim(), role === 'operator');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Connection failed.');
    } finally {
      setChecking(false);
    }
  }
  return <main className="connect">
    <Brand/>
    <div className="connect-panel">
      <p className="eyebrow">Webhook operations</p>
      <h1>Every event.<br/>Within reach.</h1>
      <p className="muted">Inspect retained webhooks, trace delivery attempts and replay events against your handler.</p>
      <form onSubmit={(event) => void signIn(event)}>
        <label htmlFor="token">API access token</label>
        <input id="token" name="token" type="password" placeholder="Paste your HookLarder API token" autoComplete="off"
          required minLength={32} maxLength={256}/>
        <button type="submit" className="primary" disabled={checking}>{checking ? 'Connecting...' : 'Open workspace'} <span aria-hidden="true">→</span></button>
        {error && <p role="alert" className="muted">{error}</p>}
      </form>
    </div>
  </main>;
}

function EventDetails({ detail, token, refresh, canOperate, csrfToken }: { detail: EventDetail; token: string; refresh: () => void; canOperate: boolean; csrfToken?: string }) {
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const replayKey = useRef<string | undefined>(undefined);
  const [message, setMessage] = useState('');
  async function replay() {
    if (inFlight.current) return;
    inFlight.current = true;
    replayKey.current ??= crypto.randomUUID();
    setPending(true);
    setMessage('');
    try {
      await api('events/' + detail.id + '/replay', token, undefined, { idempotencyKey: replayKey.current, ...(csrfToken ? { csrfToken } : {}) });
      replayKey.current = undefined;
      setMessage('Replay queued.');
      refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Replay failed.');
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }
  return <>
    <div className="detail-heading"><div><p className="eyebrow">{detail.source}</p><h2>{detail.eventType}</h2></div>
      <Status value={detail.status}/></div>
    <p className="event-id">{detail.id}</p>
    <dl className="meta"><div><dt>Received</dt><dd>{timestamp(detail.receivedAt)}</dd></div>
      <div><dt>Payload size</dt><dd>{detail.bodyBytes.toLocaleString()} bytes</dd></div></dl>
    {canOperate && <button className="primary" onClick={() => void replay()} disabled={pending}>{pending ? 'Queueing…' : 'Replay event'}</button>}
    <p role="status" className="muted">{message}</p>
    <h3>Payload</h3>
    {detail.payload.kind === 'json' ? <pre tabIndex={0}>{JSON.stringify(detail.payload.value, null, 2)}</pre>
      : <p className="muted">A JSON preview is unavailable for this event.</p>}
    <h3>Delivery timeline</h3>
    {detail.deliveries.length ? <ol className="timeline">{detail.deliveries.map((delivery) =>
      <li key={delivery.id}><div className="detail-heading"><strong>{delivery.id === detail.id ? 'Original delivery' : 'Replay'}</strong>
        <Status value={delivery.status}/></div><small>{timestamp(delivery.createdAt)}</small>
        {delivery.history.map((attempt) => <p key={attempt.number} className="attempt">Attempt {attempt.number}
          {' · '}{attempt.statusCode ? 'HTTP ' + attempt.statusCode : attempt.error ?? 'Completed'}
          <small>{timestamp(attempt.completedAt)}</small></p>)}</li>)}</ol>
      : <p className="muted">Waiting for the courier to schedule this event.</p>}
  </>;
}

function EventsView({ token, canOperate, csrfToken }: { token: string; canOperate: boolean; csrfToken?: string }) {
  const [query, setQuery] = useState('');
  const [cursors, setCursors] = useState<string[]>([]);
  const [page, setPage] = useState<EventPage | null>(null);
  const [selected, setSelected] = useState('');
  const [detail, setDetail] = useState<EventDetail | null>(null);
  const [error, setError] = useState('');
  const [detailError, setDetailError] = useState('');
  const [revision, setRevision] = useState(0);
  const listRef = useRef<HTMLElement>(null);
  const detailRef = useRef<HTMLElement>(null);
  const refresh = () => setRevision((current) => current + 1);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams(query);
    const cursor = cursors.at(-1);
    if (cursor) params.set('cursor', cursor);
    setPage(null);
    setError('');
    api<EventPage>('events?' + params, token, controller.signal)
      .then((result) => { if (!controller.signal.aborted) setPage(result); })
      .catch((failure: Error) => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, [query, cursors, token, revision]);

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    setDetailError('');
    api<EventDetail>('events/' + selected, token, controller.signal)
      .then((result) => { if (!controller.signal.aborted) setDetail(result); })
      .catch((failure: Error) => { if (!controller.signal.aborted) setDetailError(failure.message); });
    return () => controller.abort();
  }, [selected, token, revision]);

  function focusPanel(panel: HTMLElement | null) {
    if (!panel || !window.matchMedia('(max-width: 1000px)').matches) return;
    panel.focus({ preventScroll: true });
    panel.scrollIntoView({ block: 'start' });
  }

  function openEvent(id: string) {
    if (selected === id) return;
    setDetail(null);
    setSelected(id);
    focusPanel(detailRef.current);
  }

  function backToEvents() {
    setSelected('');
    focusPanel(listRef.current);
  }

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const params = new URLSearchParams();
    for (const [key, value] of new FormData(event.currentTarget)) {
      if (typeof value === 'string' && value.trim()) params.set(key,
        key === 'from' || key === 'to' ? new Date(value).toISOString() : value.trim());
    }
    setCursors([]);
    setSelected('');
    setQuery(params.toString());
  }

  return <main className="console">
      <header className="topbar"><nav aria-label="Breadcrumb"><span>Workspace</span>
        <span aria-hidden="true"> / </span><span>Events</span></nav>
        <button className="quiet" onClick={refresh}>Refresh</button></header>
      <div className="page-title"><div><h1>Events</h1>
        <p className="muted">Find and inspect the webhooks stored by your instance.</p></div></div>
      <form className="filters" onSubmit={search}>
        <label>Source<input name="source" placeholder="e.g. checkout"/></label>
        <label>Event type<input name="type" placeholder="e.g. payment.succeeded"/></label>
        <label>Status<select name="status"><option value="">All statuses</option>
          {statuses.map((status) => <option key={status}>{status}</option>)}</select></label>
        <button type="submit" className="primary">Apply filters</button>
        <details className="advanced"><summary>Advanced filters</summary><div>
          <label>From<input name="from" type="datetime-local"/></label><label>To<input name="to" type="datetime-local"/></label>
          <label>Payload field<input name="field" placeholder="/data/amount"/></label><label>Value<input name="value" placeholder="e.g. 42"/></label>
        </div></details>
      </form>
      <div className="content-grid">
        <section className="panel" aria-label="Stored events" ref={listRef} tabIndex={-1}>
          <div className="panel-title"><h2>Stored events</h2><span className="muted">{page?.events.length ?? 0} shown</span></div>
          {error ? <p role="alert" className="empty">{error}</p> : !page ? <p role="status" className="empty">Loading events…</p>
            : !page.events.length ? <p className="empty">No matching events. Try adjusting your filters.</p>
              : <ul className="event-list">{page.events.map((event) => <li key={event.id}>
                <button aria-pressed={selected === event.id} className="event-row" onClick={() => openEvent(event.id)}>
                  <span><strong>{event.eventType}</strong><small>{event.source} · {event.id.slice(0, 8)}</small></span>
                  <span><Status value={event.status}/><small>{timestamp(event.receivedAt)}</small></span>
                </button></li>)}</ul>}
          <div className="pagination"><button disabled={!cursors.length} onClick={() => setCursors((items) => items.slice(0, -1))}>Previous</button>
            <button disabled={!page?.nextCursor} onClick={() => page?.nextCursor && setCursors((items) => [...items, page.nextCursor!])}>Next</button></div>
        </section>
        <section className="panel detail" aria-label="Event details" ref={detailRef} tabIndex={-1}>
          {selected && <button className="quiet back-to-events" onClick={backToEvents}>Back to events</button>}
          {!selected ? <div className="empty detail-empty"><img src="/favicon.svg" alt="" width="48" height="48"/>
            <h2>Inspect an event</h2><p>Select a stored event to view its payload and delivery history.</p></div>
            : detailError ? <p role="alert" className="empty">{detailError}</p>
              : detail ? <EventDetails key={selected} detail={detail} token={token} refresh={refresh} canOperate={canOperate} {...(csrfToken ? { csrfToken } : {})}/>
                : <p role="status" className="empty">Loading details…</p>}
        </section>
      </div>
    </main>;
}

function Console({ token, disconnect, canOperate, csrfToken }: {
  token: string; disconnect: () => void | Promise<void>; canOperate: boolean; csrfToken?: string;
}) {
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState('');
  async function endSession() {
    setSigningOut(true);
    setSignOutError('');
    try { await disconnect(); } catch (error) {
      setSignOutError(error instanceof Error ? error.message : 'Could not sign out.');
    } finally { setSigningOut(false); }
  }
  const [screen, setScreen] = useState(location.hash === '#formats' ? 'formats' : 'events');
  useEffect(() => {
    const read = () => setScreen(location.hash === '#formats' ? 'formats' : 'events');
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);
  return <div className="workspace">
    <aside className="rail"><Brand/><nav aria-label="Workspace">
      <a href="#events" aria-current={screen === 'events' ? 'page' : undefined}>Events</a>
      <a href="#formats" aria-current={screen === 'formats' ? 'page' : undefined}>Format history</a>
    </nav>
      <small>{canOperate ? 'Operator access' : 'Viewer access'}</small>
      <button className="quiet" disabled={signingOut} onClick={() => void endSession()}>{csrfToken ? 'Sign out' : 'Disconnect'}</button>
      {signOutError && <p role="alert" className="muted">{signOutError}</p>}
    </aside>
    {screen === 'formats' ? <FormatHistory token={token} canOperate={canOperate} {...(csrfToken ? { csrfToken } : {})}/>
      : <EventsView token={token} canOperate={canOperate} {...(csrfToken ? { csrfToken } : {})}/>}
  </div>;
}

type AuthSession = { mode: 'token' } | { mode: 'oidc'; authenticated: false } |
  { mode: 'oidc'; authenticated: true; role: 'viewer' | 'operator'; csrfToken: string };

function App() {
  const [credentials, setCredentials] = useState<{ token: string; canOperate: boolean }>();
  const [session, setSession] = useState<AuthSession>();
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    fetch('/auth/session', { cache: 'no-store', credentials: 'same-origin', signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('Could not connect to the workspace.');
        const result = await response.json() as AuthSession;
        if (!controller.signal.aborted) setSession(result);
      }).catch((failure: Error) => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, []);
  if (!session) return <main className="connect"><Brand/><div className="connect-panel">
    {error ? <><p role="alert">{error}</p><button onClick={() => location.reload()}>Retry</button></>
      : <p role="status">Connecting to workspace...</p>}</div></main>;
  if (session.mode === 'token') return credentials
    ? <Console {...credentials} disconnect={() => setCredentials(undefined)}/>
    : <Credentials connect={(token, canOperate) => setCredentials({ token, canOperate })}/>;
  if (!session.authenticated) return <main className="connect"><Brand/><div className="connect-panel">
    <h1>Sign in to HookLarder.</h1><p className="muted">Use your configured identity provider to access the workspace.</p>
    {new URLSearchParams(location.search).get('auth') === 'failed' && <p role="alert">Sign-in failed. Try again.</p>}
    <a href="/auth/login" className="primary oidc-link">Sign in</a>
  </div></main>;
  const signOut = async () => {
    const response = await fetch('/auth/logout', {
      method: 'POST', headers: { 'X-CSRF-Token': session.csrfToken }, credentials: 'same-origin', cache: 'no-store',
    });
    if (!response.ok) throw new Error('Could not sign out.');
    setSession({ mode: 'oidc', authenticated: false });
  };
  return <Console token="" csrfToken={session.csrfToken} canOperate={session.role === 'operator'} disconnect={signOut}/>;
}

createRoot(document.getElementById('root')!).render(<App/>);
