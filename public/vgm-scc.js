// Konami SCC (K051649) VGM support.
//
// The SCC is a wavetable chip: 5 channels, each looping a 32-sample signed 8-bit
// waveform at a 12-bit period, with a 4-bit linear volume. It has no noise and no
// envelopes, so (like the classic Konami cartridges) we pair it with the PSG:
//   SCC ch 1/2/3 = melody / harmony / bass (MML channels A/B/C)
//   SCC ch 4     = optional soft echo of the melody
//   PSG noise    = drums (MML channel D) — the bass is on the SCC, so no ducking
//
// VGM drives the SCC with `0xD2 PP RR VV` (port PP, register RR, value VV):
//   port 0 : waveform, RR = channel*32 + sample   (ch 4 and 5 share a waveform)
//   port 1 : period,   RR = channel*2 (low byte), channel*2+1 (high nibble)
//   port 2 : volume,   RR = channel
//   port 3 : channel enable bits, RR = 0
// The K051649 clock lives at header offset 0x9C, which needs VGM version 1.61.
//
// SCC frequency:  freq = 3579545 / (32 * (period + 1))  — the same pitch as PSG
// period + 1. (The VGM header clock field holds the usual MSX value, 1789772.)

import { loopPointSeconds } from "./player.js";
import { mmlToFrames } from "./vgm-opll.js";
import { drumOverlay } from "./vgm.js";

const SCC_CLOCK = 1789772; // VGM header value for an MSX SCC (3.579545 MHz / 2)
const SCC_MASTER = 3579545; // the chip steps one wave sample every (period + 1) master clocks
const PSG_CLOCK = 1789772;
const HEADER_SIZE = 0x100;
const rateInfo = (hz) => (hz === 50
  ? { RATE: 50, SAMPLES_PER_FRAME: 882, WAIT: 0x63 }
  : { RATE: 60, SAMPLES_PER_FRAME: 735, WAIT: 0x62 });

const N = 32; // samples per waveform

// Scale a float waveform to signed 8-bit with a full-scale peak.
function normalize(samples) {
  const mean = samples.reduce((s, v) => s + v, 0) / N;
  const centred = samples.map((v) => v - mean);
  const peak = Math.max(...centred.map(Math.abs)) || 1;
  return Int8Array.from(centred, (v) => Math.round((v / peak) * 127));
}
// Additive synthesis: amps[k] is the level of harmonic k+1.
const harmonics = (amps) => normalize(Array.from({ length: N }, (_, i) =>
  amps.reduce((s, a, k) => s + a * Math.sin((2 * Math.PI * (k + 1) * (i + 0.5)) / N), 0)));
const shape = (fn) => normalize(Array.from({ length: N }, (_, i) => fn(i)));

// Waveform presets, indexed 1..12 (0 is unused so "@n" matches the list).
// `decay` (frames) and `sustain` (fraction of the note volume) give each voice a
// simple software envelope, since the chip has none.
export const SCC_WAVES = [
  null,
  { name: "Square", wave: shape((i) => (i < 16 ? 1 : -1)), decay: 8, sustain: 0.6 },
  { name: "Pulse 25%", wave: shape((i) => (i < 8 ? 1 : -1)), decay: 8, sustain: 0.6 },
  { name: "Pulse 12.5% (pluck)", wave: shape((i) => (i < 4 ? 1 : -1)), decay: 10, sustain: 0.4 },
  { name: "Sawtooth", wave: shape((i) => i - 15.5), decay: 8, sustain: 0.65 },
  { name: "Triangle", wave: shape((i) => (i < 16 ? i - 7.5 : 23.5 - i)), decay: 6, sustain: 0.8 },
  { name: "Sine", wave: harmonics([1]), decay: 6, sustain: 0.85 },
  { name: "Organ", wave: harmonics([1, 0.6, 0, 0.35, 0, 0, 0, 0.2]), decay: 4, sustain: 0.85 },
  { name: "Strings", wave: harmonics([1, 0.5, 0.33, 0.25, 0.2, 0.12, 0.08, 0.05]), decay: 10, sustain: 0.75 },
  { name: "Brass", wave: harmonics([1, 0.75, 0.6, 0.35, 0.2, 0.1]), decay: 8, sustain: 0.7 },
  { name: "Bell", wave: harmonics([1, 0, 0.5, 0, 0, 0.4, 0, 0.25]), decay: 22, sustain: 0.25 },
  { name: "Synth lead", wave: harmonics([1, 0.3, 0.5, 0.15, 0.3, 0, 0.2]), decay: 8, sustain: 0.65 },
  { name: "Fat bass", wave: harmonics([1, 0.7, 0.25, 0.1]), decay: 10, sustain: 0.6 },
];
export const SCC_WAVE_NAMES = SCC_WAVES.map((w) => (w ? w.name : "—"));
export const DEFAULT_SCC_WAVES = [11, 7, 12]; // melody = Synth lead, harmony = Organ, bass = Fat bass

const clampWave = (n) => Math.max(1, Math.min(SCC_WAVES.length - 1, n | 0));

// Web Audio timbre for the in-browser preview: the same 32-sample table as a
// PeriodicWave (its DFT), so Preview sounds like the selected SCC waveform.
export function sccPeriodicWave(ctx, inst) {
  const { wave } = SCC_WAVES[clampWave(inst)];
  const real = new Float32Array(N / 2);
  const imag = new Float32Array(N / 2);
  for (let k = 1; k < N / 2; k++) {
    for (let n = 0; n < N; n++) {
      real[k] += (2 / N) * (wave[n] / 127) * Math.cos((2 * Math.PI * k * n) / N);
      imag[k] += (2 / N) * (wave[n] / 127) * Math.sin((2 * Math.PI * k * n) / N);
    }
  }
  return ctx.createPeriodicWave(real, imag);
}

// Echo delay for the melody double on SCC ch 4: one 16th note, kept short.
export const echoSeconds = (bpm) => Math.max(0.07, Math.min(0.2, 60 / bpm / 4));
export const ECHO_LEVEL = 0.45;

function freqToPeriod(freq) {
  return Math.max(0, Math.min(4095, Math.round(SCC_MASTER / (32 * freq)) - 1));
}

// Per-frame { freq, vol, first, inst } -> per-frame { period, vol, inst } with
// the preset's envelope applied. vol 0 = silent.
function renderVoice(frames, defaultWave) {
  let age = 0;
  return frames.map((cell) => {
    if (!(cell.vol > 0 && cell.freq > 0)) return { period: 0, vol: 0, inst: 0 };
    age = cell.first ? 0 : age + 1;
    const inst = clampWave(cell.inst ?? defaultWave);
    const { decay, sustain } = SCC_WAVES[inst];
    const level = cell.vol * (1 - (1 - sustain) * Math.min(1, age / decay));
    return { period: freqToPeriod(cell.freq), vol: Math.max(1, Math.min(15, Math.round(level))), inst };
  });
}

// Build an SCC (+ PSG noise drums) VGM directly from MML channels.
// channels: { A, B, C, D? } raw MML; waves: preset index per channel A/B/C;
// hz 60|50; echo: double the melody on SCC ch 4.
export function buildSCCfromMML(channels, bpm, loop = true, waves = DEFAULT_SCC_WAVES, hz = 60, echo = true) {
  const { RATE, SAMPLES_PER_FRAME, WAIT } = rateInfo(hz);
  const voices = mmlToFrames(channels, bpm, RATE).map((f, c) => renderVoice(f, waves[c]));
  const frameCount = voices[0].length;
  if (echo) {
    const delay = Math.max(1, Math.round(echoSeconds(bpm) * RATE));
    voices.push(voices[0].map((_, f) => {
      const src = f >= delay ? voices[0][f - delay] : null;
      if (!src || !src.vol) return { period: 0, vol: 0, inst: 0 };
      return { ...src, vol: Math.max(1, Math.round(src.vol * ECHO_LEVEL)) };
    }));
  }
  const drums = channels.D ? drumOverlay(channels.D, bpm, frameCount, RATE) : null;
  const useDrums = !!drums && drums.some(Boolean);
  const loopFrame = Math.min(frameCount, Math.round(loopPointSeconds(channels, bpm) * RATE));

  const cmds = [];
  // Only emit writes that change a register (keeps the file small).
  const sccReg = new Map();
  const scc = (port, r, v) => {
    const key = (port << 8) | r;
    v &= 0xff;
    if (sccReg.get(key) !== v) { sccReg.set(key, v); cmds.push(0xd2, port, r, v); }
  };
  const psgReg = new Array(16).fill(-1);
  const psg = (r, v) => {
    v &= 0xff;
    if (psgReg[r] !== v) { psgReg[r] = v; cmds.push(0xa0, r, v); }
  };
  const curWave = voices.map(() => 0);

  let totalSamples = 0;
  let loopBytePos = 0;
  for (let f = 0; f < frameCount; f++) {
    // At the loop point, force a full re-write so the seam is clean.
    if (loopFrame > 0 && f === loopFrame) {
      loopBytePos = cmds.length;
      sccReg.clear();
      psgReg.fill(-1);
      curWave.fill(0);
    }
    scc(3, 0, (1 << voices.length) - 1); // enable the channels we use
    voices.forEach((voice, c) => {
      const { period, vol, inst } = voice[f];
      if (vol > 0) {
        if (curWave[c] !== inst) {
          curWave[c] = inst;
          const { wave } = SCC_WAVES[inst];
          for (let i = 0; i < N; i++) scc(0, c * N + i, wave[i]);
        }
        scc(1, c * 2, period & 0xff);
        scc(1, c * 2 + 1, (period >> 8) & 0x0f);
      }
      scc(2, c, vol);
    });
    if (useDrums) {
      psg(7, 0x1f); // all tones off, noise on channel C only
      const hit = drums[f];
      if (hit) psg(6, hit.np & 0x1f);
      psg(10, hit ? hit.vol & 0x0f : 0);
    }
    cmds.push(WAIT);
    totalSamples += SAMPLES_PER_FRAME;
  }
  cmds.push(0x66); // end of data

  const total = HEADER_SIZE + cmds.length;
  const buf = new ArrayBuffer(total);
  const dv = new DataView(buf);
  const out = new Uint8Array(buf);
  out.set([0x56, 0x67, 0x6d, 0x20], 0x00); // "Vgm "
  dv.setUint32(0x04, total - 4, true);
  dv.setUint32(0x08, 0x00000161, true); // version 1.61 (K051649 support)
  dv.setUint32(0x18, totalSamples, true);
  if (loop) {
    dv.setUint32(0x1c, HEADER_SIZE + loopBytePos - 0x1c, true);
    dv.setUint32(0x20, totalSamples - loopFrame * SAMPLES_PER_FRAME, true);
  }
  dv.setUint32(0x24, RATE, true);
  dv.setUint32(0x34, HEADER_SIZE - 0x34, true);
  if (useDrums) dv.setUint32(0x74, PSG_CLOCK, true); // AY8910 clock (drums)
  dv.setUint32(0x9c, SCC_CLOCK, true); // K051649 clock (bit 31 clear = plain SCC)
  out.set(cmds, HEADER_SIZE);
  return out;
}
