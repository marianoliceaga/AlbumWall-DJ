/** A mono 16-bit WAV of four-to-the-floor kicks, with a little background noise like a real recording. */
export function kickWav(bpm: number, seconds: number, rate = 22050): Buffer {
  const samples = new Float32Array(Math.round(seconds * rate));
  let s = 12345;
  for (let i = 0; i < samples.length; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    samples[i] = 0.003 * ((s / 0x7fffffff) * 2 - 1);
  }
  const length = Math.round(0.15 * rate);
  for (let t = 0; t < seconds; t += 60 / bpm) {
    let phase = 0;
    for (let i = 0; i < length; i++) {
      const j = Math.round(t * rate) + i;
      if (j >= samples.length) break;
      const tail =
        i < length * 0.7
          ? 1
          : 0.5 + 0.5 * Math.cos((Math.PI * (i - length * 0.7)) / (length * 0.3));
      phase += (2 * Math.PI * (50 + 70 * Math.exp((-i / rate) * 30))) / rate;
      samples[j] =
        (samples[j] as number) + 0.8 * Math.sin(phase) * Math.exp((-i / rate) * 20) * tail;
    }
  }
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((v, i) =>
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), i * 2),
  );
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8, 'latin1');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}
