import { describe, expect, it } from 'vitest';
import { recordingFileName, toInt16Stereo, wavBlob, wavHeader } from '../src/player/recording';

describe('master recording', () => {
  it('writes a canonical 16-bit stereo PCM WAV header', () => {
    const view = new DataView(wavHeader(48000, 1000));
    const text = (o: number) => String.fromCharCode(...new Uint8Array(view.buffer, o, 4));
    expect([text(0), text(8), text(12), text(36)]).toEqual(['RIFF', 'WAVE', 'fmt ', 'data']);
    expect(view.getUint32(4, true)).toBe(1036);
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(2);
    expect(view.getUint32(24, true)).toBe(48000);
    expect(view.getUint32(28, true)).toBe(48000 * 4);
    expect(view.getUint16(32, true)).toBe(4);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(1000);
  });

  it('interleaves both channels as 16-bit samples, clipping beyond full scale', () => {
    const out = toInt16Stereo(
      Float32Array.from([0, 1, -1, 2]),
      Float32Array.from([0.5, -0.5, 0, -3]),
    );
    expect([...out]).toEqual([0, 16383, 32767, -16384, -32768, 0, 32767, -32768]);
  });

  it('joins the header and the recorded blocks into one file', async () => {
    const blocks = [Int16Array.from([1, 2, 3, 4]), Int16Array.from([5, 6])];
    const blob = wavBlob(44100, blocks);
    expect(blob.type).toBe('audio/wav');
    expect(blob.size).toBe(44 + 12);
    const bytes = new DataView(await blob.arrayBuffer());
    expect(bytes.getUint32(40, true)).toBe(12);
    expect([0, 1, 2, 3, 4, 5].map((i) => bytes.getInt16(44 + 2 * i, true))).toEqual([
      1, 2, 3, 4, 5, 6,
    ]);
  });

  it('names the file after the date and the styles, safe on every system', () => {
    const at = new Date(2026, 10, 22, 21, 5);
    expect(recordingFileName(at, ['deep house', 'tech house'])).toBe(
      'AlbumWall-DJ 2026-11-22 21-05 deep house, tech house.wav',
    );
    expect(recordingFileName(at)).toBe('AlbumWall-DJ 2026-11-22 21-05.wav');
    expect(recordingFileName(at, ['reggaetón'])).toBe(
      'AlbumWall-DJ 2026-11-22 21-05 reggaeton.wav',
    );
    expect(recordingFileName(at, ['r&b/soul', 'a:b'])).toBe(
      'AlbumWall-DJ 2026-11-22 21-05 r&b soul, a b.wav',
    );
  });
});
