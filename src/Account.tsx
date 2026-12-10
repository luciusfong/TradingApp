import { useEffect, useState } from 'react';
import { applyBackup, describeBackup, readBackup, type Backup } from './lib/backup';
import { googleAvailable } from './lib/google';
import { deviceId, hasLocalChanges, listReplaced, loadSyncState, readReplaced, signOut, SYNC_EVENT, type SyncOptions, type Outcome } from './lib/sync';

function ago(t: number): string {
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 1440) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} days ago`;
}
const when = (iso: string) => {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? 'an unknown time' : d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
};

// Profile > Account: Google sign-in and sync of the paper portfolio (src/lib/sync.ts).
export function Account({ runSync, onReset }: { runSync: (o?: SyncOptions) => Promise<Outcome>; onReset: () => void }) {
  const [s, setS] = useState(loadSyncState);
  const [busy, setBusy] = useState('');
  const [leaving, setLeaving] = useState(false);
  const [replaced, setReplaced] = useState<{ id: string; name: string; modifiedTime?: string }[] | null>(null);
  const [found, setFound] = useState<Backup | null>(null);
  const [msg, setMsg] = useState('');
  useEffect(() => {
    const on = () => setS(loadSyncState());
    window.addEventListener(SYNC_EVENT, on);
    return () => window.removeEventListener(SYNC_EVENT, on);
  }, []);
  const go = async (what: string, o?: SyncOptions) => {
    setBusy(what); setMsg('');
    try {
      const r = await runSync(o);
      if (r === 'downloaded') setMsg('Updated this phone from Google Drive.');
      else if (r === 'uploaded') setMsg('Saved to Google Drive.');
      else if (r === 'none') setMsg('Up to date.');
      else if (r === 'retry') setMsg('The portfolio changed during sync. It will sync again shortly.');
    } catch { /* the error is kept in the sync state and shown below */ }
    setBusy('');
  };
  const leave = async (clear: boolean) => {
    setBusy('out');
    await signOut(clear).catch(() => undefined);
    setBusy(''); setLeaving(false); setReplaced(null); setFound(null);
    if (clear) onReset();
  };
  const showReplaced = async () => {
    setBusy('list');
    try { setReplaced(await listReplaced()); } catch (e) { setMsg(e instanceof Error ? e.message : String(e)); }
    setBusy('');
  };
  const pick = async (id: string) => {
    setBusy(id);
    try {
      const r = readBackup(await readReplaced(id));
      if ('error' in r) setMsg(r.error); else setFound(r.backup);
    } catch (e) { setMsg(e instanceof Error ? e.message : String(e)); }
    setBusy('');
  };
  const restore = () => {
    if (!found) return;
    applyBackup(found, (k) => localStorage.getItem(k), (k, v) => localStorage.setItem(k, v));
    location.reload(); // the restored copy then syncs as this phone's change
  };

  if (!googleAvailable()) {
    return (
      <>
        <div className="section-h"><h2>Account</h2><span className="hint">Android app only</span></div>
        <div className="signin"><p className="help">Google sign-in and portfolio sync work in the Android app. Use Backup below to move data from here.</p></div>
      </>
    );
  }

  const signedIn = !!s.sub;
  const runner = signedIn && s.owner === s.sub && s.runner;
  const here = !runner || runner === deviceId();
  return (
    <>
      <div className="section-h"><h2>Account</h2><span className="hint">{signedIn ? 'Google' : 'Not signed in'}</span></div>
      <div className="signin">
        {!signedIn && (
          <>
            <button className="btn" disabled={busy === 'in'} onClick={() => go('in', { interactive: true })}>{busy === 'in' ? 'Signing in' : 'Continue with Google'}</button>
            <p className="help">
              Saves your paper portfolio, trades, strategies, watchlist, Screener filters and settings to a hidden Midas folder in your own Google Drive,
              and keeps every phone you sign in on in step. Midas can see only that folder. Keys, tokens and the Wise connection stay on this phone.
            </p>
          </>
        )}
        {signedIn && (
          <>
            <p className="help">
              Signed in as <b>{s.email || 'your Google account'}</b>.{' '}
              {s.ask ? 'Waiting for your choice below.' : s.owner === s.sub && s.at ? `Synced ${ago(s.at)}${hasLocalChanges(s) ? ', with changes still to upload' : ''}.` : 'Not synced yet.'}
            </p>
            {s.ask && (
              <div className="card flush">
                <span>
                  {s.ask.why === 'first'
                    ? 'This Google account already has a Midas portfolio, and this phone has its own. Choose which one to keep using.'
                    : 'The portfolio changed on this phone and on another phone since they last synced. Choose which one to keep.'}
                </span>
                <span><b>Google Drive</b> (saved {when(s.ask.cloudAt)}): {s.ask.cloud}.</span>
                <span><b>This phone</b>: {s.ask.local}.</span>
                <div className="row2">
                  <button className="btn" disabled={!!busy} onClick={() => go('cloud', { resolve: 'cloud' })}>Use Google Drive's</button>
                  <button className="btn sell" disabled={!!busy} onClick={() => go('local', { resolve: 'local' })}>Use this phone's</button>
                </div>
                <span>The one you do not choose is saved in Google Drive as a replaced copy, which you can restore below.</span>
              </div>
            )}
            {!s.ask && (
              <div className="row2">
                <button className="btn" disabled={!!busy} onClick={() => go('sync')}>{busy === 'sync' ? 'Syncing' : 'Sync now'}</button>
                <button className="btn sell" disabled={!!busy} onClick={() => setLeaving(!leaving)}>Sign out</button>
              </div>
            )}
            {s.error && <div className="err flush">{s.error}</div>}
            {msg && <p className="help ok">{msg}</p>}
            {s.owner === s.sub && !s.ask && (
              here ? (
                <p className="help">This phone runs your automatic strategies, futures rolls, dividends and interest. Other phones on this account show the results.</p>
              ) : (
                <>
                  <p className="help">Automatic strategies, futures rolls, dividends and interest run on another phone signed in to this account, so nothing fills twice. Orders you place here still work.</p>
                  <button className="test" disabled={!!busy} onClick={() => go('claim', { claim: true })}>{busy === 'claim' ? 'Switching' : 'Run them on this phone instead'}</button>
                </>
              )
            )}
            {leaving && (
              <div className="card flush">
                <span>Your portfolio stays in Google Drive. What should this phone keep?</span>
                {hasLocalChanges(s) && <span className="help warn">This phone has changes that are not in Google Drive yet. Keep them here, or sync first.</span>}
                <div className="row2">
                  <button className="btn" disabled={!!busy} onClick={() => leave(false)}>Keep it on this phone</button>
                  <button className="btn sell" disabled={!!busy || hasLocalChanges(s)} onClick={() => leave(true)}>Remove it from this phone</button>
                </div>
              </div>
            )}
            {s.owner === s.sub && (replaced === null
              ? <button className="test" disabled={!!busy} onClick={showReplaced}>{busy === 'list' ? 'Loading' : 'Replaced copies'}</button>
              : (
                <div className="card flush">
                  {!replaced.length && <span>No replaced copies. One is saved whenever you choose between two versions of the portfolio.</span>}
                  {replaced.map((f) => (
                    <button key={f.id} className="test" disabled={!!busy} onClick={() => pick(f.id)}>{busy === f.id ? 'Opening' : `Replaced ${f.modifiedTime ? when(f.modifiedTime) : f.name}`}</button>
                  ))}
                  {found && (
                    <>
                      <span>{describeBackup(found)} Restoring replaces what is on this phone, then syncs it to your other phones.</span>
                      <div className="row2">
                        <button className="btn" onClick={restore}>Replace and restore</button>
                        <button className="btn quiet" onClick={() => setFound(null)}>Cancel</button>
                      </div>
                    </>
                  )}
                </div>
              ))}
          </>
        )}
        <p className="help">Microsoft and Apple sign-in are not set up. Each needs the app registered with that company first.</p>
      </div>
    </>
  );
}
