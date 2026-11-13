import { serverMessage, t } from './i18n';

/** What `api` throws: the server's message in the interface language, with the HTTP status and the server's error code. */
export interface ApiError extends Error { status: number; code?: string }

/** JSON request to the local server. A body makes it a POST unless a method is given. */
export async function api<T>(path: string, body?: unknown, method = body ? 'POST' : 'GET'): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  if (!response.ok) {
    const message = data.error?.message
      ? serverMessage(data.error.message)
      : t('Anfrage fehlgeschlagen ({status})', { status: response.status });
    throw Object.assign(new Error(message), { status: response.status, code: data.error?.code as string | undefined });
  }
  return data as T;
}

export const requestId = () => crypto.randomUUID();

type QueryParams = Record<string, string | number | boolean | undefined>;
const query = (params: QueryParams) => {
  const entries = Object.entries(params)
    .filter(([, value]) => value !== undefined && value !== '')
    .map(([key, value]) => [key, String(value)]);
  return entries.length ? `?${new URLSearchParams(entries)}` : '';
};

/** Waveform image of an asset; the revision makes the URL change with the content, so the browser may cache it. */
export const thumbnailUrl = (assetId: string, revisionId: string) => `/api/assets/${assetId}/thumbnail${query({ revisionId })}`;
/** Rendered WAV of the head revision, or of a given one. */
export const audioUrl = (assetId: string, revisionId?: string) => `/api/assets/${assetId}/audio${query({ revisionId })}`;
/** File download, e.g. `exportUrl(id, { format: 'wav' })`. */
export const exportUrl = (assetId: string, params: QueryParams) => `/api/assets/${assetId}/export${query(params)}`;
export const projectExportUrl = (projectId: string) => `/api/projects/${projectId}/export`;
