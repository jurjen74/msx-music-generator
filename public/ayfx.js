// SFX descriptor -> ayFX (.afx / .afb) export + in-browser preview.
//
// ayFX is the standard MSX sound-effect format (by SapphiRe / Shiru); MSXgl
// ships a native replayer (engine/src/ayfx/ayfx_player.c) that plays these
// bytes on the PSG and mixes them over background music via channel priority.
// We generate the byte stream ourselves so the whole SFX pipeline is Mac-native
// — no ayFX Editor (Windows) needed — exactly like we do for VGM music.
//
// Stream format (one variable-length frame per 1/60 s), reverse-engineered from
// the MSXgl decoder:
//   control byte:
//     bits 0-3 : volume 0-15   (0 = silent frame, no register write)
//     bit  4   : tone  OFF  (1 = this channel's tone is muted this frame)
//     bit  5   : new tone follows  -> 2 bytes, little-endian 12-bit AY period
//     bit  6   : new noise follows -> 1 byte, 5-bit AY noise period (0-31)
//     bit  7   : noise OFF (1 = this channel's noise is muted this frame)
//   end marker: control byte with bit 6 set + noise byte == 0x20 -> [0xD0,0x20]
//
// A bank (.afb) is: [count], count x 2-byte LE offset table, then the streams.
// offset[i] is relative such that: stream_i = bankBase + 2 + i*2 + offset[i].

const PSG_CLOCK = 1789772; // MSX PSG: 3.579545 MHz / 2
export const RATE = 60; // NTSC frames per second

export function hzToPeriod(hz) {
  if (!hz || hz <= 0) return 1;
  const p = Math.round(PSG_CLOCK / (16 * hz));
  return Math.max(1, Math.min(4095, p));
}
export function periodToHz(period) {
  return period > 0 ? PSG_CLOCK / (16 * period) : 0;
}

const clampVol = (v) => Math.max(0, Math.min(15, Math.round(v)));
const clampNoise = (n) => Math.max(0, Math.min(31, Math.round(n)));

// Interpolate a segment field that may be null (off), a constant, or [from,to].
function interp(spec, t, curve) {
  if (spec == null) return null;
  if (!Array.isArray(spec)) return spec;
  const [a, b] = spec;
  if (curve === "exp" && a > 0 && b > 0) return a * Math.pow(b / a, t);
  return a + (b - a) * t;
}

// Expand a descriptor { segments:[{ frames, tone, toneCurve, noise, vol, volCurve }] }
// into a flat per-frame list: { toneHz|null, noise|null (0-31), vol (0-15) }.
export function descriptorToFrames(desc) {
  const frames = [];
  const segs = Array.isArray(desc?.segments) ? desc.segments : [];
  for (const seg of segs) {
    const n = Math.max(1, Math.min(120, Math.round(seg.frames || 1)));
    for (let i = 0; i < n; i++) {
      const t = n > 1 ? i / (n - 1) : 0;
      const tone = interp(seg.tone, t, seg.toneCurve);
      const noise = interp(seg.noise, t, seg.noiseCurve);
      frames.push({
        toneHz: tone == null ? null : tone,
        noise: noise == null ? null : clampNoise(noise),
        vol: clampVol(interp(seg.vol ?? 15, t, seg.volCurve) ?? 15),
      });
    }
  }
  // Safety cap: ayFX effects are short (a bank of long streams wastes ROM).
  return frames.slice(0, 240);
}

// Encode a flat frame list into a single .afx byte stream (Uint8Array).
export function buildAFX(frames) {
  const out = [];
  let lastTone = null; // last tone period actually emitted
  let lastNoise = null; // last noise period actually emitted
  for (const fr of frames) {
    const toneOn = fr.toneHz != null;
    const noiseOn = fr.noise != null;
    let ctrl = clampVol(fr.vol) & 0x0f;
    if (!toneOn) ctrl |= 0x10; // tone off
    if (!noiseOn) ctrl |= 0x80; // noise off

    const extra = [];
    if (toneOn) {
      const period = hzToPeriod(fr.toneHz);
      if (period !== lastTone) {
        ctrl |= 0x20; // new tone follows
        extra.push(period & 0xff, (period >> 8) & 0x0f);
        lastTone = period;
      }
    }
    if (noiseOn) {
      const nv = clampNoise(fr.noise);
      if (nv !== lastNoise) {
        ctrl |= 0x40; // new noise follows (0x20 is reserved as the end marker)
        extra.push(nv);
        lastNoise = nv;
      }
    }
    out.push(ctrl & 0xff, ...extra);
  }
  out.push(0xd0, 0x20); // end of stream
  return new Uint8Array(out);
}

// Build a .afx directly from a descriptor.
export function buildAFXfromDescriptor(desc) {
  return buildAFX(descriptorToFrames(desc));
}

// Assemble several .afx streams into one ayFX bank (.afb) for MSXgl.
// streams: array of Uint8Array (each a complete .afx). Returns Uint8Array.
export function buildAFB(streams) {
  const count = streams.length;
  if (count === 0) throw new Error("Bank needs at least one sound.");
  if (count > 255) throw new Error("A bank holds at most 255 sounds.");
  const tableSize = 1 + count * 2; // count byte + 16-bit offset per sound
  let pos = tableSize; // running absolute offset of the next stream
  const header = [count & 0xff];
  const body = [];
  for (let i = 0; i < count; i++) {
    // stream_i = base + 2 + i*2 + offset  =>  offset = pos - (2 + i*2)
    const off = pos - (2 + i * 2);
    header.push(off & 0xff, (off >> 8) & 0xff);
    body.push(...streams[i]);
    pos += streams[i].length;
  }
  return new Uint8Array([...header, ...body]);
}

// Decode a single .afx stream back into a per-frame list. Mirrors the MSXgl
// replayer, so it double-checks our encoder and drives the preview from the
// *actual bytes* (like the VGM path decodes the real .vgm).
export function decodeAFX(bytes) {
  const frames = [];
  let i = 0;
  let tone = 0;
  let noise = 0;
  while (i < bytes.length) {
    const ctrl = bytes[i++];
    if (ctrl & 0x20) {
      tone = bytes[i] | (bytes[i + 1] << 8);
      i += 2;
    }
    if (ctrl & 0x40) {
      const nv = bytes[i++];
      if (nv === 0x20) break; // end marker
      noise = nv;
    }
    frames.push({
      vol: ctrl & 0x0f,
      toneOn: (ctrl & 0x10) === 0,
      noiseOn: (ctrl & 0x80) === 0,
      period: tone,
      noise,
    });
  }
  return frames;
}

// Web Audio preview of an .afx stream: one square oscillator (tone) plus a
// filtered white-noise source (noise), stepped on the 60 Hz frame grid.
export class AYFXPlayer {
  constructor() {
    this.ctx = null;
    this.timer = null;
    this.nodes = null;
    this.onEnd = null;
  }

  play(afxBytes) {
    this.stop();
    const frames = decodeAFX(afxBytes);
    if (!frames.length) return 0;

    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    this.ctx = ctx;
    const master = ctx.createGain();
    master.gain.value = 0.9;
    master.connect(ctx.destination);

    const t0 = ctx.currentTime + 0.03;
    const dt = 1 / RATE;

    // Tone voice.
    const osc = ctx.createOscillator();
    osc.type = "square";
    const toneGain = ctx.createGain();
    toneGain.gain.value = 0;
    osc.connect(toneGain).connect(master);
    osc.start(t0);

    // Noise voice: looping white-noise buffer through a lowpass whose cutoff
    // tracks the AY noise period (higher period = coarser/lower noise).
    const buf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let k = 0; k < d.length; k++) d[k] = Math.random() * 2 - 1;
    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = buf;
    noiseSrc.loop = true;
    const noiseFilt = ctx.createBiquadFilter();
    noiseFilt.type = "lowpass";
    const noiseGain = ctx.createGain();
    noiseGain.gain.value = 0;
    noiseSrc.connect(noiseFilt).connect(noiseGain).connect(master);
    noiseSrc.start(t0);

    this.nodes = { osc, noiseSrc, ctx, master };

    frames.forEach((fr, f) => {
      const when = t0 + f * dt;
      const g = fr.vol / 15;
      const tHz = periodToHz(fr.period);
      if (fr.toneOn && tHz > 0) {
        osc.frequency.setValueAtTime(Math.min(tHz, ctx.sampleRate / 2), when);
        toneGain.gain.setValueAtTime(fr.toneOn ? g * 0.18 : 0, when);
      } else {
        toneGain.gain.setValueAtTime(0, when);
      }
      if (fr.noiseOn) {
        // AY noise clock: clock / (16 * period). Map to a lowpass cutoff.
        const nHz = fr.noise > 0 ? PSG_CLOCK / (16 * fr.noise) : PSG_CLOCK / 16;
        noiseFilt.frequency.setValueAtTime(Math.max(200, Math.min(nHz, 12000)), when);
        noiseGain.gain.setValueAtTime(g * 0.22, when);
      } else {
        noiseGain.gain.setValueAtTime(0, when);
      }
    });

    const durMs = frames.length * dt * 1000 + 80;
    this.timer = setTimeout(() => {
      if (this.onEnd) this.onEnd();
      this.stop();
    }, durMs);
    return frames.length * dt;
  }

  stop() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.nodes) {
      const { osc, noiseSrc } = this.nodes;
      for (const n of [osc, noiseSrc]) {
        try { n.stop(); } catch { /* already stopped */ }
      }
      this.nodes = null;
    }
    if (this.ctx) {
      const ctx = this.ctx;
      this.ctx = null;
      ctx.close().catch(() => {});
    }
  }
}
