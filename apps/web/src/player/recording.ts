/** Recording the master: the WAV format and the file name, free of Web Audio so they can be tested. */

export const RECORDING_CHANNELS = 2;
export const RECORDING_BITS = 16;
/** A WAV file cannot be larger than 4 GiB: recording stops a little before. */
export const MAX_WAV_DATA_BYTES = 0xffffffff - 44 - 1024 * 1024;

/** Canonical 44-byte header of a PCM WAV file holding `dataBytes` of samples. */
export function wavHeader(
  sampleRate: number,
  dataBytes: number,
  channels = RECORDING_CHANNELS,
  bits = RECORDING_BITS,
): ArrayBuffer {
  const buffer = new ArrayBuffer(44);
  const view = new DataView(buffer);
  const text = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  };
  const blockAlign = (channels * bits) / 8;
  text(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bits, true);
  text(36, 'data');
  view.setUint32(40, dataBytes, true);
  return buffer;
}

/** Interleaves two channels as 16-bit samples, clipping anything beyond full scale. */
export function toInt16Stereo(left: Float32Array, right: Float32Array): Int16Array {
  const out = new Int16Array(left.length * 2);
  for (let i = 0; i < left.length; i++) {
    const l = Math.max(-1, Math.min(1, left[i] as number));
    const r = Math.max(-1, Math.min(1, right[i] as number));
    out[2 * i] = l < 0 ? l * 0x8000 : l * 0x7fff;
    out[2 * i + 1] = r < 0 ? r * 0x8000 : r * 0x7fff;
  }
  return out;
}

/** A WAV file made of the header and the recorded chunks, without copying them. */
export function wavBlob(sampleRate: number, chunks: readonly Int16Array[]): Blob {
  const dataBytes = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const parts: BlobPart[] = [wavHeader(sampleRate, dataBytes)];
  for (const c of chunks)
    parts.push(new Uint8Array(c.buffer as ArrayBuffer, c.byteOffset, c.byteLength));
  return new Blob(parts, { type: 'audio/wav' });
}

/** "AlbumWall-DJ 2026-11-22 21-05 deep house, tech house.wav", safe on every system. */
export function recordingFileName(startedAt: Date, styles: readonly string[] = []): string {
  const two = (n: number) => String(n).padStart(2, '0');
  const stamp =
    `${startedAt.getFullYear()}-${two(startedAt.getMonth() + 1)}-${two(startedAt.getDate())} ` +
    `${two(startedAt.getHours())}-${two(startedAt.getMinutes())}`;
  const label = styles
    .slice(0, 3)
    .join(', ')
    // Plain ASCII: some browsers drop a download name with accents ("download").
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[^\x20-\x7e]+/g, ' ')
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  return `AlbumWall-DJ ${stamp}${label ? ` ${label}` : ''}.wav`;
}
