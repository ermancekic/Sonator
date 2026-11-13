// AudioWorklet that plays PCM chunks from a queue. Plain JavaScript without imports, so it loads as is.
// The render worker feeds it over a MessagePort; no timer of the page is involved, so playback keeps running
// when the tab is in the background.
class PcmPlayer extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = [];
    this.offset = 0;
    this.buffered = 0;
    this.generation = -1;
    this.played = 0;
    this.requested = false;
    this.last = false;
    this.underruns = 0;
    this.sinceReport = 0;
    this.fade = 0;
    this.source = null;
    this.target = Math.round(sampleRate * 0.25);
    this.low = Math.round(sampleRate * 0.12);
    this.fadeFrames = Math.round(sampleRate * 0.008);
    this.port.onmessage = event => {
      const message = event.data;
      if (message.type === 'attach') {
        this.source = message.port;
        this.source.onmessage = chunk => this.receive(chunk.data);
      } else if (message.type === 'start') {
        // A new generation replaces whatever is queued: chunks of older generations are dropped on arrival.
        this.generation = message.generation;
        this.queue = []; this.offset = 0; this.buffered = 0; this.played = 0;
        this.last = false; this.requested = false; this.underruns = 0; this.fade = this.fadeFrames;
        this.request();
      } else if (message.type === 'stop') {
        this.generation = -1;
        this.queue = []; this.offset = 0; this.buffered = 0; this.last = false; this.requested = false;
      }
    };
  }

  receive(chunk) {
    if (chunk.generation !== this.generation) return;
    this.requested = false;
    if (chunk.frames > 0) { this.queue.push(chunk); this.buffered += chunk.frames; }
    if (chunk.last) this.last = true;
  }

  request() {
    if (!this.source || this.requested || this.last || this.generation < 0) return;
    this.requested = true;
    this.source.postMessage({ type: 'need', generation: this.generation, frames: Math.max(128, this.target - this.buffered) });
  }

  process(_inputs, outputs) {
    const left = outputs[0][0], right = outputs[0][1] || left;
    const frames = left.length;
    let written = 0;
    while (written < frames && this.queue.length) {
      const chunk = this.queue[0];
      const count = Math.min(frames - written, chunk.frames - this.offset);
      left.set(chunk.left.subarray(this.offset, this.offset + count), written);
      if (right !== left) right.set(chunk.right.subarray(this.offset, this.offset + count), written);
      written += count; this.offset += count;
      if (this.offset >= chunk.frames) { this.queue.shift(); this.offset = 0; }
    }
    if (this.fade > 0 && written > 0) {
      // A short fade-in hides the cut when playback starts or restarts in the middle of a sound.
      for (let i = 0; i < written && this.fade > 0; i++, this.fade--) {
        const gain = 1 - this.fade / this.fadeFrames;
        left[i] *= gain; if (right !== left) right[i] *= gain;
      }
    }
    this.buffered -= written;
    if (this.generation >= 0) {
      if (written < frames && !this.last && this.played > 0) this.underruns++;
      this.played += written;
      if (this.buffered < this.low) this.request();
      this.sinceReport += frames;
      const ended = this.last && this.buffered === 0;
      if (this.sinceReport >= 1024 || ended) {
        this.sinceReport = 0;
        this.port.postMessage({ type: 'position', generation: this.generation, played: this.played, time: currentTime, underruns: this.underruns, ended });
        if (ended) this.generation = -1;
      }
    }
    return true;
  }
}
registerProcessor('pcm-player', PcmPlayer);
