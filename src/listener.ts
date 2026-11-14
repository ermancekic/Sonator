// Node-only. An optional second opinion on a render from an audio-capable model. Nothing leaves the machine unless the
// user configured a listener through environment variables.
import { Buffer } from 'node:buffer';

/** url: the base of the OpenAI-compatible API; for gemini an optional replacement of Google's API base (e.g. a proxy). */
export interface ListenerConfig { provider: 'gemini' | 'openai'; model: string; apiKey?: string; url?: string }

/** The current stable Gemini Flash model with audio input (checked November 2026). */
const GEMINI_MODEL = 'gemini-3.8-flash';
const GEMINI_API = 'https://generativelanguage.googleapis.com/v1beta';
const SETUP = 'SONATOR_LISTENER=gemini with SONATOR_LISTENER_KEY or GEMINI_API_KEY, or SONATOR_LISTENER=openai with SONATOR_LISTENER_URL, SONATOR_LISTENER_MODEL and optionally SONATOR_LISTENER_KEY';

/**
 * null unless SONATOR_LISTENER is gemini or openai. gemini: key from SONATOR_LISTENER_KEY or GEMINI_API_KEY. openai: an
 * OpenAI-compatible chat endpoint SONATOR_LISTENER_URL (e.g. a local vLLM serving Qwen-Omni) with optional
 * SONATOR_LISTENER_KEY. SONATOR_LISTENER_MODEL overrides the model. Missing pieces surface as LISTENER_DISABLED in listen.
 */
export function listenerConfig(env: Record<string, string | undefined> = process.env): ListenerConfig | null {
  const value = (name: string) => env[name]?.trim() || undefined;
  const provider = value('SONATOR_LISTENER')?.toLowerCase();
  if (provider === 'gemini') return { provider, model: value('SONATOR_LISTENER_MODEL') ?? GEMINI_MODEL, apiKey: value('SONATOR_LISTENER_KEY') ?? value('GEMINI_API_KEY') };
  if (provider === 'openai') return { provider, model: value('SONATOR_LISTENER_MODEL') ?? '', apiKey: value('SONATOR_LISTENER_KEY'), url: value('SONATOR_LISTENER_URL') };
  return null;
}

function check(config: ListenerConfig | null): asserts config is ListenerConfig {
  if (!config) throw new Error(`LISTENER_DISABLED: No listener is configured. Set ${SETUP}.`);
  if (config.provider === 'gemini') {
    if (!config.apiKey) throw new Error('LISTENER_DISABLED: The Gemini listener needs an API key in SONATOR_LISTENER_KEY or GEMINI_API_KEY.');
  } else if (config.provider === 'openai') {
    if (!config.url) throw new Error('LISTENER_DISABLED: The OpenAI-compatible listener needs SONATOR_LISTENER_URL, the base URL of its API (e.g. http://localhost:8000/v1).');
  } else {
    throw new Error(`LISTENER_DISABLED: Unknown listener provider. Set ${SETUP}.`);
  }
  if (!config.model) throw new Error('LISTENER_DISABLED: The listener needs a model name in SONATOR_LISTENER_MODEL.');
}

function instructions(question: string, context?: string) {
  return [
    'You are a second pair of ears for a game-audio designer who cannot hear the attached recording.',
    'Listen to it and answer the question with a perceptual judgement: the balance between the elements, harshness or fatigue, clarity and masking, the mood, and what stands out.',
    'Be concise: at most six short bullet points, concrete where you can be (frequency ranges, instruments, moments in time).',
    'End with one line starting with "Uncertainty:" that says how sure you are and what you could not judge from this recording.',
    context?.trim() ? `Context: ${context.trim()}` : '',
    `Question: ${question.trim() || 'How does this sound?'}`,
  ].filter(Boolean).join('\n');
}

/** Gemini takes the key in a header and the audio as inline data; OpenAI-compatible servers take an input_audio part. */
function request(config: ListenerConfig, audio: string, prompt: string) {
  if (config.provider === 'gemini') {
    const model = encodeURIComponent(config.model.replace(/^models\//, ''));
    return {
      url: `${(config.url ?? GEMINI_API).replace(/\/+$/, '')}/models/${model}:generateContent`,
      headers: { 'content-type': 'application/json', 'x-goog-api-key': config.apiKey! } as Record<string, string>,
      body: { contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'audio/wav', data: audio } }, { text: prompt }] }] },
    };
  }
  const base = config.url!.replace(/\/+$/, '');
  return {
    url: base.endsWith('/chat/completions') ? base : `${base}/chat/completions`,
    headers: { 'content-type': 'application/json', ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}) } as Record<string, string>,
    body: { model: config.model, messages: [{ role: 'user', content: [{ type: 'text', text: prompt }, { type: 'input_audio', input_audio: { data: audio, format: 'wav' } }] }] },
  };
}

/** Walks parsed JSON; undefined as soon as a step is missing. */
const at = (value: unknown, ...path: (string | number)[]): unknown =>
  path.reduce<unknown>((node, step) => node !== null && typeof node === 'object' ? (node as Record<string | number, unknown>)[step] : undefined, value);
const text = (value: unknown) => typeof value === 'string' ? value : '';

/** Text of the answer and, when there is none, the reason the provider gives. */
function answerOf(provider: ListenerConfig['provider'], data: unknown): { answer: string; reason?: string } {
  if (provider === 'gemini') {
    const parts = at(data, 'candidates', 0, 'content', 'parts');
    // Thought summaries, when a model sends them, are not part of the answer.
    const answer = Array.isArray(parts) ? parts.filter(part => !at(part, 'thought')).map(part => text(at(part, 'text'))).join('').trim() : '';
    return { answer, reason: text(at(data, 'promptFeedback', 'blockReason')) || text(at(data, 'candidates', 0, 'finishReason')) };
  }
  const content = at(data, 'choices', 0, 'message', 'content');
  const answer = (Array.isArray(content) ? content.map(part => text(at(part, 'text'))).join('') : text(content)).trim();
  return { answer, reason: text(at(data, 'choices', 0, 'finish_reason')) };
}

/** One line of at most 300 characters, with the key blanked out. */
function excerpt(body: string, secret?: string) {
  let short = body.replace(/\s+/g, ' ').trim();
  if (secret) short = short.split(secret).join('[key]');
  return !short ? '(empty body)' : short.length > 300 ? `${short.slice(0, 300)}…` : short;
}

/** Sends a WAV render with a question to the configured listener and returns its answer. */
export async function listen(config: ListenerConfig | null, wav: Uint8Array, question: string, options: { context?: string; fetch?: typeof fetch; timeoutMs?: number } = {}): Promise<{ provider: string; model: string; answer: string }> {
  check(config);
  const { provider, model, apiKey } = config;
  if (!wav.length) throw new Error('LISTENER_FAILED: There is no audio to send.');
  const audio = Buffer.from(wav.buffer, wav.byteOffset, wav.byteLength).toString('base64');
  const { url, headers, body } = request(config, audio, instructions(question, options.context));
  const timeoutMs = options.timeoutMs ?? 120_000, send = options.fetch ?? fetch;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Raced as well as passed as a signal, so a fetch that ignores the signal still cannot hang the caller.
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(new Error(`LISTENER_FAILED: ${provider} did not answer within ${timeoutMs} ms.`)); }, timeoutMs);
  });
  let response: Response, raw: string;
  try {
    response = await Promise.race([send(url, { method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal }), expired]);
    raw = await Promise.race([response.text(), expired]);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('LISTENER_FAILED')) throw error;
    throw new Error(`LISTENER_FAILED: The ${provider} request failed: ${excerpt(error instanceof Error ? error.message : String(error), apiKey)}`, { cause: error });
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) throw new Error(`LISTENER_FAILED: ${provider} answered HTTP ${response.status}: ${excerpt(raw, apiKey)}`);
  let data: unknown;
  try { data = JSON.parse(raw); } catch { throw new Error(`LISTENER_FAILED: ${provider} did not answer with JSON: ${excerpt(raw, apiKey)}`); }
  const { answer, reason } = answerOf(provider, data);
  if (!answer) throw new Error(`LISTENER_FAILED: ${provider} returned no answer${reason ? ` (${reason})` : ''}.`);
  return { provider, model, answer };
}
