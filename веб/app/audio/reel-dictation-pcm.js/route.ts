export const dynamic = "force-static";

// A same-origin worklet bundled with the Studio release.
const processor = `// Keep the recorder's full recording independent of the early WAV snapshots used for live text.
class ReelDictationPcm extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(2048);
    this.used = 0;
  }
  process(inputs) {
    const channel = inputs[0]?.[0];
    if (channel) {
      for (const sample of channel) {
        this.buffer[this.used++] = sample;
        if (this.used === this.buffer.length) {
          this.port.postMessage(this.buffer, [this.buffer.buffer]);
          this.buffer = new Float32Array(2048);
          this.used = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor("reel-dictation-pcm", ReelDictationPcm);
`;

export function GET() {
  return new Response(processor,{headers:{"Content-Type":"application/javascript; charset=utf-8"}});
}
