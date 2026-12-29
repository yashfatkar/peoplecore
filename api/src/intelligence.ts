import { config } from './config.js';
import { AppError } from './http.js';

/** Calls the Python service: 8 second limit, one retry, and one clear error when it is down. */
export async function askPython<T = any>(path: string, body: unknown, requestId = '-'): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(config.intelligenceUrl + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-internal-token': config.internalToken, 'x-request-id': requestId },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(path.startsWith('/ai/') ? 30_000 : 8_000),
      });
      if (res.ok) return (await res.json()) as T;
      if (res.status === 422 || res.status === 400) {
        const problem: any = await res.json().catch(() => ({}));
        throw new AppError(400, 'INVALID_INPUT', typeof problem.detail === 'string' ? problem.detail : 'The data could not be read.');
      }
      throw new Error(`status ${res.status}`);
    } catch (e: any) {
      if (e instanceof AppError) throw e;
      if (attempt < 2) { await new Promise((r) => setTimeout(r, 200)); continue; }
      console.error(JSON.stringify({ level: 'error', requestId, msg: 'python service failed', path, error: e.message }));
      throw new AppError(503, 'INTELLIGENCE_DOWN', 'The analysis service is not available right now. Everything else still works.');
    }
  }
}
