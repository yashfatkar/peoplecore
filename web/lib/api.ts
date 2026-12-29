export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details: { field: string; message: string }[] = [], public requestId = '') {
    super(message);
  }
}
let refreshing: Promise<boolean> | null = null;
const send = (path: string, method: string, body?: unknown, signal?: AbortSignal) =>
  fetch(`/api/v1${path}`, { method, signal, headers: { 'X-PeopleCore': '1', ...(body !== undefined && { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });

export async function api<T = any>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  let res = await send(path, method, body, signal);
  if (res.status === 401 && !path.startsWith('/auth/')) {
    // The 15-minute session ended: renew it once, shared by all waiting calls, then repeat this call.
    refreshing ??= send('/auth/refresh', 'POST').then((r) => r.ok).finally(() => { refreshing = null; });
    if (await refreshing) res = await send(path, method, body, signal);
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const e = data?.error;
    throw new ApiError(res.status, e?.code ?? 'OFFLINE', e?.message ?? 'The server did not answer. Check your connection and try again.', Array.isArray(e?.details) ? e.details : [], e?.requestId);
  }
  return data;
}

export const rupees = (n: number | string | null | undefined) => (n === null || n === undefined ? 'Not set' : new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(Number(n)));
export const showMonth = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
export const clockTime = (d: string | null, timeZone?: string) => (d ? new Date(d).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone }) : '');
export const hours = (minutes: number) => (minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`);
/** Saves a file from the API. It goes through the same sign-in renewal as every other call. */
export async function download(path: string, name: string) {
  await api('/me');
  const res = await send(path, 'GET');
  if (!res.ok) throw new ApiError(res.status, 'DOWNLOAD', (await res.json().catch(() => null))?.error?.message ?? 'The file could not be downloaded.');
  const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(await res.blob()), download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}
export const showDate = (d?: string | null) => (d ? new Date(d.length === 10 ? `${d}T00:00:00` : d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : 'No date');
export const showTime = (d: string) => new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
export const words = (s: string) => { const t = s.replace(/[._-]/g, ' '); return t.charAt(0).toUpperCase() + t.slice(1); };
