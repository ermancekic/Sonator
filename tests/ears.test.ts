import { Buffer } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type AudioEmbedder, cosine, rankByText, resample } from '../src/clap.js';
import { fft } from '../src/dsp/fft.js';
import { createRng } from '../src/dsp/math.js';
import { BARK_EDGES, audibility, bandMatrix, sharpness, sumMatrices } from '../src/dsp/perceptual.js';
import { type ListenerConfig, listen, listenerConfig } from '../src/listener.js';

const RATE = 44100;
const sine = (hz: number, seconds: number, amplitude = 1, rate = RATE) => Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => amplitude * Math.sin(2 * Math.PI * hz * i / rate));
function whiteNoise(seconds: number, amplitude: number, seed = 1) {
  const rng = createRng(seed);
  return Float32Array.from({ length: Math.round(seconds * RATE) }, () => amplitude * (rng() * 2 - 1));
}
/** Noise with energy only between lo and hi Hz at the given RMS: white noise brick-wall filtered in one long FFT. */
function bandNoise(lo: number, hi: number, seconds: number, rms: number, seed = 1) {
  const size = 2 ** Math.ceil(Math.log2(seconds * RATE));
  const re = new Float64Array(size), im = new Float64Array(size), rng = createRng(seed);
  for (let i = 0; i < size; i++) re[i] = rng() * 2 - 1;
  fft(re, im);
  for (let k = 0; k < size; k++) {
    const hz = Math.min(k, size - k) * RATE / size;
    if (hz < lo || hz > hi) { re[k] = 0; im[k] = 0; }
  }
  // Inverse FFT by conjugation; the 1/size factor goes away in the RMS scaling.
  for (let k = 0; k < size; k++) im[k] = -im[k];
  fft(re, im);
  const out = Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => re[i]);
  const scale = rms / Math.sqrt(out.reduce((sum, v) => sum + v * v, 0) / out.length);
  return out.map(v => v * scale);
}
const matrix = (signal: Float32Array) => bandMatrix(signal, signal, RATE);
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

// No test may reach the network: the listener gets mocked fetches and CLAP a mocked transformers.js.
beforeEach(() => { vi.stubGlobal('fetch', () => { throw new Error('Tests must not send real requests.'); }); });
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.doUnmock('@huggingface/transformers'); vi.resetModules(); });

describe('band matrices', () => {
  it('stores band power per frame on the powerSpectrum scale', () => {
    expect(BARK_EDGES).toHaveLength(24);
    expect(BARK_EDGES[23]).toBe(15500);
    const tone = sine(1000, 1);
    const m = matrix(tone);
    expect(m).toMatchObject({ sampleRate: RATE, hop: 1024, bands: 24, frames: Math.floor(tone.length / 1024) + 1 });
    expect(m.energy).toHaveLength(m.frames * 24);
    const row = Math.floor(m.frames / 2) * 24;
    // 1 kHz lies in the ninth band (920–1080 Hz); a full-scale sine reads 1.0 there.
    expect(m.energy[row + 8]).toBeCloseTo(1, 2);
    for (let b = 0; b < 24; b++) if (b !== 8) expect(m.energy[row + b]).toBeLessThan(1e-3);
    // Mono is (L + R) / 2: one silent channel halves the amplitude.
    expect(bandMatrix(tone, new Float32Array(tone.length), RATE).energy[row + 8]).toBeCloseTo(0.25, 2);
    expect(bandMatrix(tone, tone, RATE, { fftSize: 4096, hop: 512 })).toMatchObject({ hop: 512, frames: Math.floor(tone.length / 512) + 1 });
  });

  it('adds stems of different lengths, the shorter counting as silent', () => {
    const long = matrix(sine(300, 2, 0.5)), short = matrix(whiteNoise(0.5, 0.1));
    const sum = sumMatrices([long, short]);
    expect(sum.frames).toBe(long.frames);
    expect(sum.energy[5 * 24 + 2]).toBeCloseTo(long.energy[5 * 24 + 2] + short.energy[5 * 24 + 2], 5);
    const late = (long.frames - 3) * 24;
    expect(Array.from(sum.energy.subarray(late, late + 24))).toEqual(Array.from(long.energy.subarray(late, late + 24)));
  });

  it('rejects matrices that do not fit together', () => {
    expect(() => sumMatrices([])).toThrow(/BAND_MATRIX_EMPTY/);
    const tone = sine(440, 0.2);
    expect(() => sumMatrices([matrix(tone), bandMatrix(tone, tone, 48000)])).toThrow(/BAND_MATRIX_MISMATCH/);
    expect(() => audibility([{ id: 'a', matrix: matrix(tone) }, { id: 'b', matrix: bandMatrix(tone, tone, RATE, { hop: 512 }) }])).toThrow(/BAND_MATRIX_MISMATCH/);
    expect(() => bandMatrix(tone, tone, RATE, { fftSize: 1000 })).toThrow(/FFT_SIZE/);
    expect(() => bandMatrix(tone, tone, RATE, { hop: 0 })).toThrow(/BAND_MATRIX_HOP/);
    expect(() => sharpness({ ...matrix(tone), bands: 12 })).toThrow(/BAND_MATRIX_BANDS/);
  });
});

describe('sharpness', () => {
  it('hears white noise as much sharper than a 1 kHz tone', () => {
    const tone = sharpness(matrix(sine(1000, 1, 0.5)))!, noise = sharpness(matrix(whiteNoise(1, 0.5)))!;
    expect(tone).toBeGreaterThan(0.8);
    expect(tone).toBeLessThan(1.1);
    expect(noise).toBeGreaterThan(2.5);
    expect(noise / tone).toBeGreaterThan(2.5);
    expect(sharpness(matrix(sine(6000, 1, 0.5)))!).toBeGreaterThan(tone);
    expect(Math.round(noise * 100) / 100).toBe(noise);
  });

  it('ignores a noise floor far below the signal', () => {
    const tone = sine(1000, 1, 0.5), floor = whiteNoise(1, 0.5 * 10 ** (-80 / 20));
    expect(sharpness(matrix(tone.map((v, i) => v + floor[i])))).toBeCloseTo(sharpness(matrix(tone))!, 1);
  });

  it('returns null for silence', () => {
    expect(sharpness(matrix(new Float32Array(RATE)))).toBeNull();
    expect(sharpness(matrix(new Float32Array(0)))).toBeNull();
    expect(sharpness(matrix(sine(1000, 1, 1e-4)))).toBeNull(); // -80 dBFS stays under the -60 dBFS gate
  });
});

describe('audibility', () => {
  it('finds a quiet tone masked by loud noise in its critical band', () => {
    const result = audibility([
      { id: 'tone', matrix: matrix(sine(1000, 2, 0.02)) },
      { id: 'noise', matrix: matrix(bandNoise(900, 1100, 2, 0.2)) },
      { id: 'hiss', matrix: matrix(bandNoise(5000, 9000, 2, 0.3, 2)) },
    ]);
    const [tone, noise, hiss] = result;
    expect(tone.audibilityPct).toBeLessThan(10);
    expect(tone.maskedBy).toBe('noise');
    expect(tone.activeFrames).toBeGreaterThan(80);
    expect(noise).toMatchObject({ maskedBy: null });
    expect(noise.audibilityPct).toBeGreaterThanOrEqual(90);
    expect(hiss).toMatchObject({ audibilityPct: 100, maskedBy: null });
  });

  it('keeps a low tone audible under high-passed noise', () => {
    const [tone] = audibility([
      { id: 'tone', matrix: matrix(sine(200, 2, 0.02)) },
      { id: 'noise', matrix: matrix(bandNoise(4000, 20000, 2, 0.3)) },
    ]);
    expect(tone.audibilityPct).toBeGreaterThanOrEqual(95);
    expect(tone.maskedBy).toBeNull();
  });

  it('honours the margin and the activity gate', () => {
    // A steady masker 10 dB above the tone in the same band: masked with the default 6 dB margin, audible with 12 dB.
    const tone = matrix(sine(1000, 1, 0.1)), masker = matrix(sine(1040, 1, 0.1 * 10 ** (10 / 20)));
    const stems = [{ id: 'tone', matrix: tone }, { id: 'masker', matrix: masker }];
    expect(audibility(stems)[0]).toMatchObject({ audibilityPct: 0, maskedBy: 'masker' });
    expect(audibility(stems, { marginDb: 12 })[0]).toMatchObject({ audibilityPct: 100, maskedBy: null });
    // The tone is at -20 dBFS: inactive under a -10 dBFS gate.
    expect(audibility(stems, { activeDb: -10 })[0]).toEqual({ id: 'tone', activeFrames: 0, audibilityPct: 0, maskedBy: null });
    expect(audibility(stems, { activeDb: -10 })[1].activeFrames).toBeGreaterThan(0);
  });

  it('gives a stem alone 100 and silence 0, without NaN', () => {
    const tone = matrix(sine(500, 1, 0.3)), silent = matrix(new Float32Array(RATE));
    expect(audibility([{ id: 'solo', matrix: tone }])).toEqual([{ id: 'solo', audibilityPct: 100, maskedBy: null, activeFrames: tone.frames }]);
    expect(audibility([{ id: 'a', matrix: silent }, { id: 'b', matrix: silent }])).toEqual([
      { id: 'a', audibilityPct: 0, maskedBy: null, activeFrames: 0 },
      { id: 'b', audibilityPct: 0, maskedBy: null, activeFrames: 0 },
    ]);
    expect(audibility([{ id: 'tone', matrix: tone }, { id: 'empty', matrix: matrix(new Float32Array(0)) }]).map(item => item.audibilityPct)).toEqual([100, 0]);
    expect(audibility([])).toEqual([]);
    expect(Array.from(sumMatrices([silent, silent]).energy).every(v => v === 0)).toBe(true);
  });

  it('works with stems of different lengths', () => {
    // The noise covers only the first of the tone's three seconds.
    const [tone, noise] = audibility([
      { id: 'tone', matrix: matrix(sine(1000, 3, 0.02)) },
      { id: 'noise', matrix: matrix(bandNoise(900, 1100, 1, 0.2)) },
    ]);
    expect(tone.audibilityPct).toBeGreaterThan(55);
    expect(tone.audibilityPct).toBeLessThan(75);
    expect(tone.maskedBy).toBe('noise');
    expect(noise.audibilityPct).toBeGreaterThanOrEqual(90);
    expect(Number.isNaN(tone.audibilityPct) || Number.isNaN(noise.audibilityPct)).toBe(false);
  });
});

describe('CLAP helpers', () => {
  it('resamples by linear interpolation', () => {
    const source = sine(1000, 0.5), up = resample(source, RATE, 48000), exact = sine(1000, 0.5, 1, 48000);
    expect(up).toHaveLength(Math.round(source.length * 48000 / RATE));
    let error = 0;
    for (let i = 0; i < up.length - 2; i++) error = Math.max(error, Math.abs(up[i] - exact[i]));
    expect(error).toBeLessThan(0.01);
    const down = resample(source, RATE, RATE / 2);
    expect(down).toHaveLength(source.length / 2);
    expect(down[100]).toBe(source[200]);
    const same = resample(source, RATE, RATE);
    expect(same).not.toBe(source);
    expect(same).toEqual(source);
    expect(resample(new Float32Array(0), RATE, 48000)).toHaveLength(0);
    expect(() => resample(source, 0, 48000)).toThrow(/RESAMPLE_RATE/);
  });

  it('measures cosine similarity', () => {
    const a = Float32Array.of(1, 2, 3);
    expect(cosine(a, a)).toBeCloseTo(1, 6);
    expect(cosine(a, Float32Array.of(2, 4, 6))).toBeCloseTo(1, 6);
    expect(cosine(a, Float32Array.of(-1, -2, -3))).toBeCloseTo(-1, 6);
    expect(cosine(Float32Array.of(1, 0), Float32Array.of(0, 1))).toBe(0);
    expect(cosine(a, new Float32Array(3))).toBe(0);
    expect(() => cosine(a, Float32Array.of(1, 2))).toThrow(/COSINE_LENGTH/);
  });

  it('ranks candidates by their similarity to the prompt', async () => {
    const prompts: string[][] = [], clips: Float32Array[] = [];
    // The fake maps louder clips closer to the text vector, so the expected order is known.
    const embedder: AudioEmbedder = {
      embedText: async texts => { prompts.push(texts); return texts.map(() => Float32Array.of(1, 0)); },
      embedAudio: async batch => {
        clips.push(...batch);
        return batch.map(clip => Float32Array.of(Math.sqrt(clip.reduce((sum, v) => sum + v * v, 0) / clip.length), 0.3));
      },
    };
    const ranked = await rankByText(embedder, 'a laser shot', [
      { id: 'quiet', mono: sine(440, 1, 0.1), sampleRate: RATE },
      { id: 'loud', mono: sine(440, 1, 0.9, 96000), sampleRate: 96000 },
      { id: 'long', mono: sine(440, 12, 0.4, 22050), sampleRate: 22050 },
    ]);
    expect(prompts).toEqual([['a laser shot']]);
    expect(ranked.map(item => item.id)).toEqual(['loud', 'long', 'quiet']);
    for (const { score } of ranked) expect(Math.round(score * 1000) / 1000).toBe(score);
    expect(ranked[0].score).toBeGreaterThan(ranked[2].score);
    // Every clip arrives at 48 kHz, cut to 10 s.
    expect(clips.map(clip => clip.length)).toEqual([48000, 48000, 480000]);
    expect(await rankByText(embedder, 'anything', [])).toEqual([]);
    expect(prompts).toHaveLength(1);
  });
});

describe('CLAP loading', () => {
  /** A stand-in for transformers.js that records how it is used. */
  function fakeTransformers(options: { fail?: boolean } = {}) {
    const calls: { model: string; options?: Record<string, unknown> }[] = [], processed: number[] = [];
    const pretrained = <T>(make: () => T) => ({
      from_pretrained: async (model: string, settings?: Record<string, unknown>) => {
        calls.push({ model, options: settings });
        if (options.fail) throw new Error('Could not locate file: onnx/text_model_quantized.onnx');
        return make();
      },
    });
    const module = {
      env: { cacheDir: null as string | null },
      AutoTokenizer: pretrained(() => (texts: string[]) => ({ texts })),
      AutoProcessor: pretrained(() => async (audio: Float32Array) => { processed.push(audio.length); return { audio }; }),
      ClapTextModelWithProjection: pretrained(() => async ({ texts }: { texts: string[] }) => ({ text_embeds: { dims: [texts.length, 2], data: Float32Array.from(texts.flatMap((_, i) => [3, 4 * (i + 1)])) } })),
      ClapAudioModelWithProjection: pretrained(() => async () => ({ audio_embeds: { dims: [1, 2], data: Float32Array.of(0, 5) } })),
    };
    return { module, calls, processed };
  }

  it('loads the models once, with the cache directory and 8-bit weights, and returns unit vectors', async () => {
    const fake = fakeTransformers();
    vi.doMock('@huggingface/transformers', () => fake.module);
    const { loadClap } = await import('../src/clap.js');
    const embedder = await loadClap({ cacheDir: 'C:/models' });
    expect(await loadClap({ cacheDir: 'C:/models' })).toBe(embedder);
    expect(fake.module.env.cacheDir).toBe('C:/models');
    expect(fake.calls).toHaveLength(4);
    expect(fake.calls.every(call => call.model === 'Xenova/clap-htsat-unfused')).toBe(true);
    expect(fake.calls.filter(call => call.options?.dtype === 'q8')).toHaveLength(2);
    const [first, second] = await embedder.embedText(['a laser shot', 'a door']);
    expect(Array.from(first)).toEqual([expect.closeTo(0.6, 6), expect.closeTo(0.8, 6)]);
    expect(Math.hypot(...second)).toBeCloseTo(1, 6);
    expect(await embedder.embedText([])).toEqual([]);
    const audio = await embedder.embedAudio([new Float32Array(600000), new Float32Array(0), new Float32Array(1000)]);
    expect(audio.map(vector => Array.from(vector))).toEqual([[0, 1], [0, 1], [0, 1]]);
    // Past 10 s is cut; an empty clip becomes a short silence.
    expect(fake.processed).toEqual([480000, 4800, 1000]);
    await loadClap({ model: 'someone/other-clap' });
    expect(fake.calls).toHaveLength(8);
  });

  it('reports a missing package with an install hint', async () => {
    vi.doMock('@huggingface/transformers', () => { throw new Error('Cannot find package'); });
    const { loadClap } = await import('../src/clap.js');
    await expect(loadClap()).rejects.toThrow(/CLAP_UNAVAILABLE: .*npm install @huggingface\/transformers/);
  });

  it('reports a model that cannot load and lets a later call retry', async () => {
    const broken = fakeTransformers({ fail: true });
    vi.doMock('@huggingface/transformers', () => broken.module);
    const { loadClap } = await import('../src/clap.js');
    await expect(loadClap()).rejects.toThrow(/CLAP_UNAVAILABLE: The CLAP model "Xenova\/clap-htsat-unfused" could not be loaded \(Could not locate file/);
    await expect(loadClap()).rejects.toThrow(/CLAP_UNAVAILABLE/);
    expect(broken.calls.length).toBe(8); // the failure was not cached
  });
});

describe('listener', () => {
  const wav = new Uint8Array(16).map((_, i) => i * 17).subarray(2, 14); // a view, to check the byte offset is honoured
  const gemini: ListenerConfig = { provider: 'gemini', model: 'gemini-3.8-flash', apiKey: 'g-key' };
  const openai: ListenerConfig = { provider: 'openai', model: 'Qwen/Qwen2.5-Omni-7B', url: 'http://localhost:8000/v1/', apiKey: 'local' };
  const reply = (body: unknown, status = 200) => vi.fn<typeof fetch>(async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }));
  const sent = (mock: ReturnType<typeof reply>) => {
    const [url, init] = mock.mock.calls[0];
    return { url: String(url), method: init?.method, headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) };
  };

  it('reads the configuration from the environment', () => {
    expect(listenerConfig({})).toBeNull();
    expect(listenerConfig({ SONATOR_LISTENER: 'claude', GEMINI_API_KEY: 'x' })).toBeNull();
    expect(listenerConfig({ SONATOR_LISTENER: '' })).toBeNull();
    expect(listenerConfig({ SONATOR_LISTENER: 'gemini', GEMINI_API_KEY: 'g' })).toEqual({ provider: 'gemini', model: 'gemini-3.8-flash', apiKey: 'g' });
    expect(listenerConfig({ SONATOR_LISTENER: ' Gemini ', GEMINI_API_KEY: 'g', SONATOR_LISTENER_KEY: 's', SONATOR_LISTENER_MODEL: 'gemini-3.6-flash' }))
      .toEqual({ provider: 'gemini', model: 'gemini-3.6-flash', apiKey: 's' });
    expect(listenerConfig({ SONATOR_LISTENER: 'gemini' })).toEqual({ provider: 'gemini', model: 'gemini-3.8-flash' });
    expect(listenerConfig({ SONATOR_LISTENER: 'openai', SONATOR_LISTENER_URL: 'http://localhost:8000/v1', SONATOR_LISTENER_MODEL: 'qwen-omni', SONATOR_LISTENER_KEY: 'k' }))
      .toEqual({ provider: 'openai', model: 'qwen-omni', url: 'http://localhost:8000/v1', apiKey: 'k' });
    expect(listenerConfig({ SONATOR_LISTENER: 'openai', SONATOR_LISTENER_URL: 'http://localhost:8000/v1', GEMINI_API_KEY: 'g' }))
      .toEqual({ provider: 'openai', model: '', url: 'http://localhost:8000/v1' });
    vi.stubEnv('SONATOR_LISTENER', 'gemini');
    vi.stubEnv('SONATOR_LISTENER_KEY', '');
    vi.stubEnv('SONATOR_LISTENER_MODEL', '');
    vi.stubEnv('GEMINI_API_KEY', 'from-process');
    expect(listenerConfig()).toEqual({ provider: 'gemini', model: 'gemini-3.8-flash', apiKey: 'from-process' });
  });

  it('asks Gemini with inline WAV data and the key in a header', async () => {
    const fetch = reply({ candidates: [{ content: { parts: [{ text: 'Weighing the low end', thought: true }, { text: ' - Bright and punchy.\n' }, { text: 'Uncertainty: low' }] }, finishReason: 'STOP' }] });
    const result = await listen(gemini, wav, 'Is the laser too harsh?', { context: 'Sci-fi shooter, mixed at -16 LUFS.', fetch });
    expect(result).toEqual({ provider: 'gemini', model: 'gemini-3.8-flash', answer: '- Bright and punchy.\nUncertainty: low' });
    const request = sent(fetch);
    expect(request.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent');
    expect(request.method).toBe('POST');
    expect(request.headers).toMatchObject({ 'x-goog-api-key': 'g-key', 'content-type': 'application/json' });
    expect(request.url).not.toContain('g-key');
    const parts = request.body.contents[0].parts;
    expect(request.body.contents[0].role).toBe('user');
    expect(parts[0]).toEqual({ inlineData: { mimeType: 'audio/wav', data: base64(wav) } });
    expect(Buffer.from(parts[0].inlineData.data, 'base64')).toEqual(Buffer.from(wav));
    for (const phrase of ['Is the laser too harsh?', 'Sci-fi shooter', 'balance', 'harshness', 'clarity', 'mood', 'stands out', 'concise', 'Uncertainty']) expect(parts[1].text).toContain(phrase);
  });

  it('asks an OpenAI-compatible server with an input_audio part', async () => {
    const fetch = reply({ choices: [{ message: { role: 'assistant', content: ' Warm pad, muddy below 200 Hz. ' }, finish_reason: 'stop' }] });
    const result = await listen(openai, wav, 'How is the balance?', { fetch });
    expect(result).toEqual({ provider: 'openai', model: 'Qwen/Qwen2.5-Omni-7B', answer: 'Warm pad, muddy below 200 Hz.' });
    const request = sent(fetch);
    expect(request.url).toBe('http://localhost:8000/v1/chat/completions');
    expect(request.headers).toMatchObject({ authorization: 'Bearer local', 'content-type': 'application/json' });
    expect(request.body.model).toBe('Qwen/Qwen2.5-Omni-7B');
    expect(request.body.messages).toHaveLength(1);
    const [text, audio] = request.body.messages[0].content;
    expect(request.body.messages[0].role).toBe('user');
    expect(text.type).toBe('text');
    expect(text.text).toContain('How is the balance?');
    expect(audio).toEqual({ type: 'input_audio', input_audio: { data: base64(wav), format: 'wav' } });
    // The key is optional, and content may come back as parts.
    const keyless = reply({ choices: [{ message: { content: [{ type: 'text', text: 'Clear.' }] } }] });
    expect((await listen({ ...openai, apiKey: undefined, url: 'http://gpu:8000/v1/chat/completions' }, wav, '', { fetch: keyless })).answer).toBe('Clear.');
    expect(sent(keyless).url).toBe('http://gpu:8000/v1/chat/completions');
    expect(sent(keyless).headers.authorization).toBeUndefined();
    expect(sent(keyless).body.messages[0].content[0].text).toContain('Question: How does this sound?');
  });

  it('reports HTTP errors with the status and a short body excerpt, without the key', async () => {
    const fetch = reply(`{"error":{"code":429,"message":"Resource exhausted for g-key. ${'x'.repeat(500)}"}}`, 429);
    const error = await listen(gemini, wav, 'Too loud?', { fetch }).then(() => new Error('no error'), (e: Error) => e);
    expect(error.message).toMatch(/^LISTENER_FAILED: gemini answered HTTP 429: \{"error".*Resource exhausted for \[key\]/);
    expect(error.message).not.toContain('g-key');
    expect(error.message.length).toBeLessThan(400);
    await expect(listen(openai, wav, 'q', { fetch: reply('Internal Server Error', 500) })).rejects.toThrow(/LISTENER_FAILED: openai answered HTTP 500: Internal Server Error/);
  });

  it('reports failed, slow, empty and malformed answers', async () => {
    const offline = vi.fn<typeof fetch>(async () => { throw new TypeError('fetch failed'); });
    await expect(listen(gemini, wav, 'q', { fetch: offline })).rejects.toThrow(/LISTENER_FAILED: The gemini request failed: fetch failed/);
    let signal: AbortSignal | undefined;
    const hanging = vi.fn<typeof fetch>((_url, init) => { signal = init?.signal ?? undefined; return new Promise<Response>(() => undefined); });
    await expect(listen(openai, wav, 'q', { fetch: hanging, timeoutMs: 20 })).rejects.toThrow(/LISTENER_FAILED: openai did not answer within 20 ms/);
    expect(signal?.aborted).toBe(true);
    await expect(listen(gemini, wav, 'q', { fetch: reply({ promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } }) })).rejects.toThrow(/LISTENER_FAILED: gemini returned no answer \(PROHIBITED_CONTENT\)/);
    await expect(listen(openai, wav, 'q', { fetch: reply({ choices: [] }) })).rejects.toThrow(/LISTENER_FAILED: openai returned no answer\./);
    await expect(listen(gemini, wav, 'q', { fetch: reply('<html>proxy</html>') })).rejects.toThrow(/LISTENER_FAILED: gemini did not answer with JSON: <html>proxy<\/html>/);
    await expect(listen(gemini, new Uint8Array(0), 'q', { fetch: offline })).rejects.toThrow(/LISTENER_FAILED: There is no audio/);
    expect(offline).toHaveBeenCalledTimes(1);
  });

  it('refuses to run without a complete configuration, naming the variables', async () => {
    const fetch = reply({});
    await expect(listen(null, wav, 'q', { fetch })).rejects.toThrow(/LISTENER_DISABLED: .*SONATOR_LISTENER=gemini.*GEMINI_API_KEY.*SONATOR_LISTENER_URL/);
    await expect(listen(listenerConfig({ SONATOR_LISTENER: 'gemini' }), wav, 'q', { fetch })).rejects.toThrow(/LISTENER_DISABLED: .*SONATOR_LISTENER_KEY or GEMINI_API_KEY/);
    await expect(listen({ ...openai, url: undefined }, wav, 'q', { fetch })).rejects.toThrow(/LISTENER_DISABLED: .*SONATOR_LISTENER_URL/);
    await expect(listen(listenerConfig({ SONATOR_LISTENER: 'openai', SONATOR_LISTENER_URL: 'http://localhost:8000/v1' }), wav, 'q', { fetch })).rejects.toThrow(/LISTENER_DISABLED: .*SONATOR_LISTENER_MODEL/);
    expect(fetch).not.toHaveBeenCalled();
  });
});
