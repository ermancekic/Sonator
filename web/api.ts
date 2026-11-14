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

/** The bytes of a file as base64, for uploads inside JSON (samples, MIDI files). */
export const readFileBase64 = (file: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => { const url = String(reader.result); resolve(url.slice(url.indexOf(',') + 1)); };
  reader.onerror = () => reject(new Error(t('Die Datei konnte nicht gelesen werden.')));
  reader.readAsDataURL(file);
});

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
