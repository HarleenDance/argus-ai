/**
 * Pure Web Audio 16kHz 16-bit mono PCM WAV recorder.
 * Produces crisp, noise-suppressed WAV audio compatible with Zhipu glm-asr-2512,
 * OpenAI Whisper, SiliconFlow SenseVoiceSmall, and Groq Whisper with zero native binaries.
 */

export interface RecordedWav {
  base64: string;
  durationMs: number;
  sizeBytes: number;
  peakLevel: number;
}

export interface WavRecorderHandle {
  stop: () => Promise<RecordedWav>;
  cancel: () => void;
}

const TARGET_SAMPLE_RATE = 16000;

function mergeFloatBuffers(chunks: Float32Array[], totalLength: number): Float32Array {
  const result = new Float32Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

function downsampleTo16k(input: Float32Array, inputRate: number): Float32Array {
  if (inputRate === TARGET_SAMPLE_RATE || input.length === 0) return input;
  const ratio = inputRate / TARGET_SAMPLE_RATE;
  const outLength = Math.max(1, Math.round(input.length / ratio));
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i += 1) {
    const srcIdx = i * ratio;
    const idx0 = Math.floor(srcIdx);
    const idx1 = Math.min(idx0 + 1, input.length - 1);
    const frac = srcIdx - idx0;
    out[i] = input[idx0] * (1 - frac) + input[idx1] * frac;
  }
  return out;
}

function encodePcm16Wav(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const byteRate = sampleRate * 2;
  const dataSize = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM header length
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }
  return buffer;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

export async function startWavRecording(opts?: {
  onLevel?: (level: number) => void;
  onTick?: (elapsedSec: number) => void;
}): Promise<WavRecorderHandle> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('当前环境不支持麦克风录音接口');
  }

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) {
    stream.getTracks().forEach((t) => t.stop());
    throw new Error('当前浏览器不支持 Web AudioContext');
  }

  const ctx = new AudioCtx();
  if (ctx.state === 'suspended') {
    await ctx.resume();
  }
  const source = ctx.createMediaStreamSource(stream);
  const processor = ctx.createScriptProcessor(4096, 1, 1);
  // Silent gain node keeps ScriptProcessor pumping without echoing mic to speakers
  const silentGain = ctx.createGain();
  silentGain.gain.value = 0;

  const chunks: Float32Array[] = [];
  let totalSamples = 0;
  let peakLevel = 0;
  let stopped = false;
  const startedAt = Date.now();

  const timerId = window.setInterval(() => {
    if (!stopped && opts?.onTick) {
      opts.onTick(Math.floor((Date.now() - startedAt) / 1000));
    }
  }, 250);

  processor.onaudioprocess = (ev) => {
    if (stopped) return;
    const input = ev.inputBuffer.getChannelData(0);
    const copy = new Float32Array(input.length);
    let sumSq = 0;
    for (let i = 0; i < input.length; i += 1) {
      const s = input[i];
      copy[i] = s;
      sumSq += s * s;
      const abs = Math.abs(s);
      if (abs > peakLevel) peakLevel = abs;
    }
    chunks.push(copy);
    totalSamples += copy.length;
    if (opts?.onLevel) {
      const rms = Math.sqrt(sumSq / Math.max(1, input.length));
      opts.onLevel(Math.min(1, rms * 6));
    }
  };

  source.connect(processor);
  processor.connect(silentGain);
  silentGain.connect(ctx.destination);

  const cleanup = () => {
    stopped = true;
    window.clearInterval(timerId);
    try {
      processor.disconnect();
      source.disconnect();
      silentGain.disconnect();
    } catch {
      // ignore
    }
    stream.getTracks().forEach((t) => t.stop());
    void ctx.close().catch(() => {});
  };

  return {
    cancel: () => {
      cleanup();
    },
    stop: async (): Promise<RecordedWav> => {
      const sampleRate = ctx.sampleRate || 48000;
      const durationMs = Math.max(0, Date.now() - startedAt);
      cleanup();
      const merged = mergeFloatBuffers(chunks, totalSamples);
      const resampled = downsampleTo16k(merged, sampleRate);
      const wavBuffer = encodePcm16Wav(resampled, TARGET_SAMPLE_RATE);
      return {
        base64: arrayBufferToBase64(wavBuffer),
        durationMs,
        sizeBytes: wavBuffer.byteLength,
        peakLevel,
      };
    },
  };
}
