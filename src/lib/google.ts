// Google sign-in and the Drive app-data folder, used by portfolio sync (sync.ts).
//
// Sign-in is native (native/java/GoogleAuthPlugin.java): Google Identity Services gives a
// short-lived access token for two things only, the user's id and email (openid, email) and
// the hidden app-data folder in the user's own Google Drive (drive.appdata). That folder is
// private to this app's Google Cloud project and to the signed-in account, so each Google
// account sees only its own portfolio and the app can see nothing else in the Drive.
import { Capacitor, registerPlugin } from '@capacitor/core';

interface GoogleAuthNative {
  authorize(o: { interactive: boolean; email?: string }): Promise<{ accessToken: string }>;
  clearToken(o: { token: string }): Promise<void>;
  revoke(o: { email: string }): Promise<void>;
}
const Native = registerPlugin<GoogleAuthNative>('GoogleAuth');
export const googleAvailable = () => Capacitor.getPlatform() === 'android';

export class GoogleError extends Error {
  constructor(public code: string, message: string) { super(message); }
}

// Status codes from Google Play services (CommonStatusCodes).
function nativeError(e: any): GoogleError {
  const code = String(e?.code ?? '');
  if (code === 'needs_consent' || code === '4') return new GoogleError('signin', 'Sign in to Google again to keep syncing.');
  if (code === 'canceled' || code === '16' || code === '12501') return new GoogleError('canceled', 'Sign-in was cancelled.');
  if (code === '10') return new GoogleError('setup', 'Google does not recognise this app yet. Its package name and signing fingerprint need an Android OAuth client in Google Cloud.');
  if (code === '7' || code === '8') return new GoogleError('offline', 'No connection. Sync will retry.');
  return new GoogleError('failed', e?.message || 'Google sign-in failed.');
}

export interface Auth {
  /** An access token. fresh: the last one was refused, get another. */
  token(o: { interactive: boolean; email?: string; fresh?: boolean }): Promise<string>;
  revoke(email: string): Promise<void>;
}

let cached: { token: string; email?: string; at: number } | null = null;
const TOKEN_LIFE = 45 * 60_000; // Google's tokens last an hour

export const nativeAuth: Auth = {
  async token({ interactive, email, fresh }) {
    if (cached && !fresh && !interactive && cached.email === email && Date.now() - cached.at < TOKEN_LIFE) return cached.token;
    if (cached && fresh) await Native.clearToken({ token: cached.token }).catch(() => undefined);
    cached = null;
    try {
      const { accessToken } = await Native.authorize({ interactive, email });
      cached = { token: accessToken, email, at: Date.now() };
      return accessToken;
    } catch (e) {
      throw nativeError(e);
    }
  },
  async revoke(email) {
    cached = null;
    await Native.revoke({ email });
  },
};
/** Forget the cached token, so the next request asks Google for one for the given account. */
export const forgetToken = () => { cached = null; };

type Fetch = typeof fetch;
const DRIVE = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';

export interface DriveFile { id: string; name: string; modifiedTime?: string }
export interface Drive {
  whoAmI(): Promise<{ sub: string; email: string }>;
  list(prefix: string): Promise<DriveFile[]>;
  read(id: string): Promise<string>;
  create(name: string, text: string): Promise<string>;
  update(id: string, text: string): Promise<void>;
}

async function driveError(res: Response): Promise<GoogleError> {
  let reason = '';
  try { const j = await res.json(); reason = j?.error?.errors?.[0]?.reason ?? j?.error?.status ?? ''; } catch { /* not JSON */ }
  if (res.status === 403 && /accessNotConfigured|SERVICE_DISABLED/i.test(reason)) return new GoogleError('setup', 'The Google Drive API is turned off in the Google Cloud project. Enable it there.');
  if (res.status === 403 && /insufficient/i.test(reason)) return new GoogleError('signin', 'Midas needs permission for its Drive folder. Sign in to Google again.');
  if (res.status === 429 || res.status >= 500) return new GoogleError('offline', 'Google Drive is busy. Sync will retry.');
  return new GoogleError('failed', `Google Drive returned ${res.status}${reason ? ` (${reason})` : ''}.`);
}

/** Drive calls with the signed-in account's token; a refused token is replaced once. */
export function driveApi(token: (fresh: boolean) => Promise<string>, f: Fetch = (...a) => fetch(...a)): Drive {
  const call = async (url: string, init: RequestInit = {}): Promise<Response> => {
    let res: Response | undefined;
    for (const fresh of [false, true]) {
      const t = await token(fresh);
      try {
        res = await f(url, { ...init, headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${t}` } });
      } catch {
        throw new GoogleError('offline', 'No connection. Sync will retry.');
      }
      if (res.status !== 401) break;
    }
    if (!res!.ok) throw await driveError(res!);
    return res!;
  };
  return {
    async whoAmI() {
      const j = await (await call('https://openidconnect.googleapis.com/v1/userinfo')).json();
      if (typeof j?.sub !== 'string' || !j.sub) throw new GoogleError('failed', 'Google did not return an account id.');
      if (j.email_verified === false) throw new GoogleError('failed', 'This Google account\'s email is not verified.');
      return { sub: j.sub, email: String(j.email ?? '') };
    },
    async list(prefix) {
      const q = encodeURIComponent(`name contains '${prefix.replace(/'/g, '')}' and trashed = false`);
      const j = await (await call(`${DRIVE}?spaces=appDataFolder&q=${q}&fields=files(id,name,modifiedTime)&orderBy=modifiedTime%20desc&pageSize=100`)).json();
      return Array.isArray(j?.files) ? j.files : [];
    },
    async read(id) {
      return (await call(`${DRIVE}/${encodeURIComponent(id)}?alt=media`)).text();
    },
    async create(name, text) {
      const boundary = `midas${Math.random().toString(36).slice(2)}`;
      const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents: ['appDataFolder'] })}\r\n`
        + `--${boundary}\r\nContent-Type: application/json\r\n\r\n${text}\r\n--${boundary}--`;
      const j = await (await call(`${UPLOAD}?uploadType=multipart&fields=id`, { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body })).json();
      return j.id;
    },
    async update(id, text) {
      await call(`${UPLOAD}/${encodeURIComponent(id)}?uploadType=media&fields=id`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: text });
    },
  };
}
