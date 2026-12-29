// Zero-dependency Node server for the MSX MML generator.
// - Serves the static UI from ./public
// - Proxies music generation to the Claude API (keeps the API key server-side)
//
// Run:  ANTHROPIC_API_KEY=sk-... node server.js
//   or: put the key in a .env file (see .env.example) and run: node server.js

const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

// Load .env if present (Node 20.12+). Harmless if the file is missing.
try {
  process.loadEnvFile(path.join(__dirname, ".env"));
} catch {
  /* no .env — rely on the environment */
}

const PORT = process.env.PORT || 5173;
const API_KEY = process.env.ANTHROPIC_API_KEY;
const MODEL = process.env.MSX_MODEL || "claude-opus-4-8";
// Lighter/faster model for the "Improve prompt" helper.
const IMPROVE_MODEL = process.env.MSX_IMPROVE_MODEL || "claude-sonnet-4-6";
// Optional: path to MSXgl's MSXzip binary. When set, enables /api/lvgm
// (VGM -> compact lVGM conversion) and the "Download .lvgm" button in the UI.
const MSXZIP = process.env.MSXZIP;
const LVGM_ENABLED = Boolean(MSXZIP && fs.existsSync(MSXZIP));

const PUBLIC_DIR = path.join(__dirname, "public");
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

function buildSystemPrompt(p) {
  const fm = p.chip === "MSX-Music";
  const scc = p.chip === "SCC";
  const chipDesc = fm
    ? "OPLL / FM-PAC, 9 FM channels"
    : scc
      ? "Konami K051649 wavetable sound, as in Nemesis 2 / Salamander / F1 Spirit; melody, harmony and bass each play a selectable waveform, drums use the PSG noise channel"
      : "AY-3-8910, 3 square-wave channels A/B/C";
  // Drums (Channel D): YM2413 rhythm section on MSX-Music; PSG noise generator
  // otherwise. Only on plain PSG do drums share (and duck) the bass channel.
  const drumStep = `\n6. DRUMS (Channel D). Lay down a groove: kick on beats 1 & 3, snare on 2 & 4, hi-hats on the off-beats/8ths.${fm || scc ? "" : " On PSG each hit briefly ducks the bass, so keep the pattern fairly sparse (mostly kick/snare/hi-hat)."} Keep it tasteful and the same length as the other channels.`;
  const drumLine = `\nCHANNEL_D: <drum mml>`;
  const drumRule = `\n- Channel D = drums: k=kick, s=snare, h=hi-hat, t=tom, c=cymbal; r=rest; use lengths and [pattern]N loops like the other channels; group letters for simultaneous hits (e.g. "kh8" = kick+hi-hat). Example groove: [k8 h8 s8 h8]4`;
  const instRule = fm
    ? `\n- "@n" = FM instrument (n=1-15), changes the voice for following notes on that channel — use it for section contrast (e.g. a brighter lead in the B section). 1 Violin, 2 Guitar, 3 Piano, 4 Flute, 5 Clarinet, 6 Oboe, 7 Trumpet, 8 Organ, 9 Horn, 10 Synth, 11 Harpsichord, 12 Vibraphone, 13 Synth Bass, 14 Acoustic Bass, 15 Electric Guitar.`
    : scc
      ? `\n- "@n" = SCC waveform (n=1-12), changes the timbre for following notes on that channel — use it for section contrast (e.g. a brighter lead in the B section). 1 Square, 2 Pulse 25%, 3 Thin pulse (pluck), 4 Sawtooth, 5 Triangle, 6 Sine, 7 Organ, 8 Strings, 9 Brass, 10 Bell, 11 Synth lead, 12 Fat bass.`
      : "";
  return `You are an expert MSX chiptune composer in the tradition of classic Konami and Falcom MSX soundtracks, writing MML (Music Macro Language) for the ${p.chip} chip (${chipDesc}).

Compose ${p.bars} of looping game music in ${p.key} at a ${p.tempo} tempo. Style/mood: "${p.prompt || p.style}".

Follow this process IN YOUR HEAD — do NOT write any of it down (no chord charts, no bar counting, no commentary):
1. CHORDS first. Choose a strong progression in ${p.key} that fits the mood (e.g. i–VI–III–VII or i–iv–V for minor drama; I–V–vi–IV or I–IV–V for bright/heroic). Develop it over the piece; it's the backbone of all three channels.
2. BASS (Channel C). Drive the harmony: play roots and fifths of each chord with a rhythmic, pulsing or walking pattern (mix 8th/16th notes, the occasional run or octave jump). Avoid plain whole notes.
3. HARMONY (Channel B). Reinforce the chords with chord tones. Prefer ARPEGGIOS — fast 16th-note chord tones like "o4 c16 e16 g16 e16" — for that classic shimmering chiptune texture, or held thirds/sixths for softer moods.
4. MELODY (Channel A). Write a MEMORABLE, singable tune built on a short recurring MOTIF. Give it shape: clear rise-and-fall contour, phrasing (use rests to breathe), call-and-response, and rhythmic variety (mix 4/8/16 lengths, dotted notes, ties, syncopation). Avoid aimless up-and-down scale runs.
5. STRUCTURE. Develop across sections (e.g. an A theme, a contrasting B, then back to A) while keeping a recurring hook so it feels cohesive and loops seamlessly.${drumStep}

Aim for tension and release and a hook a player would remember. Make the parts complement each other (consonant on strong beats, no muddy clashes).

Your ENTIRE response must be ONLY the lines below, starting immediately with "CHANNEL_A:". No preamble, no planning, no explanations, no markdown — nothing before or after:

CHANNEL_A: <mml>
CHANNEL_B: <mml>
CHANNEL_C: <mml>${drumLine}
TEMPO: <bpm number>
NOTE: <one sentence describing the piece>

MML syntax rules:
- Notes: c d e f g a b (lowercase), # for sharp, - for flat
- Octave: o1-o8 prefix (e.g. o5c). Use o4-o6 for melody, o3-o5 for harmony, o2-o3 for bass.
- Length after note: 1=whole 2=half 4=quarter 8=eighth 16=sixteenth (e.g. c4 c8). Dotted with a trailing dot (c4.)
- Rest: r (e.g. r4) — use rests for phrasing, don't fill every beat
- Octave shift: > (up) < (down)
- Tie: & (c4&c8) for held/longer notes
- Volume: v1-v15 — use it for dynamics and accents (e.g. louder on downbeats, softer harmony than melody)
- "~" = vibrato: notes after "~" get an expressive pitch wobble; "~0" turns it off. Use it tastefully on sustained/lead melody notes (Channel A), not on fast runs, arpeggios, or bass.
- Loop: [pattern]N to repeat a figure compactly
- "/" = OPTIONAL loop point: everything before it plays once as an intro, then playback repeats from "/" to the end. If you use it, place "/" at the SAME musical position in EVERY channel. Omit it entirely for a simple whole-track loop (most pieces).
- Channel A = melody, Channel B = harmony/arpeggios, Channel C = bass${drumRule}${instRule}
- CRITICAL: all channels MUST have exactly the same total duration (sum of note+rest lengths) so they stay in sync and loop seamlessly. Count carefully and double-check before answering.

Here is the LEVEL of craft to aim for — a short A-minor fragment. Study its melodic motif and dotted rhythm, the 16th-note arpeggios, the root-fifth bass, and the drum groove. Then compose something ORIGINAL for the requested key and mood — do NOT copy these notes:
CHANNEL_A: o5 a4. g8 e4 d8 e8 c4 a8 >c8 <a2
CHANNEL_B: o4 [a16 c16 e16 c16]4 [e16 g16 b16 g16]4
CHANNEL_C: o2 [a8 e8]4 [e8 b8]4
CHANNEL_D: [k8 h8 s8 h8]4`;
}

function parseModelText(text) {
  const parsed = {};
  text.split("\n").forEach((line) => {
    const m = line.match(/^(CHANNEL_[ABCD]|TEMPO|NOTE):\s*(.+)/);
    if (m) parsed[m[1]] = m[2].trim();
  });
  return parsed;
}

async function generate(params) {
  // Scale the output budget with the requested length so long, through-composed
  // pieces aren't truncated. ~120 tokens per bar of 3-channel MML, clamped.
  const barsNum = parseInt(params.bars, 10) || 16;
  const maxTokens = Math.min(8000, Math.max(2500, barsNum * 150));
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": API_KEY,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: maxTokens,
      system: buildSystemPrompt(params),
      messages: [{ role: "user", content: "Generate the MML now." }],
    }),
  });

  const data = await res.json();
  if (!res.ok || data.error) {
    throw new Error(data.error?.message || `API error ${res.status}`);
  }

  const text = data.content?.find((b) => b.type === "text")?.text || "";
  const parsed = parseModelText(text);
  if (!parsed.CHANNEL_A) {
    throw new Error("Could not parse model output. Raw:\n" + text.slice(0, 400));
  }

  const bpm = parsed.TEMPO || "120";
  const channels = {
    A: parsed.CHANNEL_A,
    B: parsed.CHANNEL_B || "",
    C: parsed.CHANNEL_C || "",
  };
  if (parsed.CHANNEL_D) channels.D = parsed.CHANNEL_D;
  const drumLine = channels.D ? `\n\n; Channel D — Drums (${params.chip === "MSX-Music" ? "MSX-Music rhythm" : "PSG noise"})\nD: ${channels.D}` : "";
  const mml = `; MSX MML — ${params.chip} | ${params.style} | ${params.key} | ${bpm} BPM | ${params.bars}
; Loops seamlessly. Generated by Claude (${MODEL}).

t${bpm}

; Channel A — Melody
A: ${channels.A}

; Channel B — Harmony
B: ${channels.B}

; Channel C — Bass / rhythm
C: ${channels.C}${drumLine}`;

  return { channels, tempo: Number(bpm), note: parsed.NOTE || "", mml, raw: text };
}

// Turn the user's rough idea + selections into one vivid, composer-ready sentence.
async function improvePrompt(p) {
  const system = `You help a musician describe video-game chiptune to generate for the MSX (${p.chip} chip). Rewrite their idea into ONE vivid, specific sentence (about 20-35 words) that a composer can act on: evoke the mood and energy, a game scene or setting, the melodic character, and the rhythmic feel. Be concrete and evocative, not generic. Respect their picks — ${p.tempo} tempo, "${p.style}" style, key of ${p.key}. Output ONLY the improved description: no quotes, no preamble, no markdown.`;
  const idea = (p.prompt || "").trim();
  const user = idea
    ? `My rough idea: "${idea}". Improve it.`
    : `I haven't written anything yet — suggest a fresh idea for a "${p.style}" track.`;

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": API_KEY, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model: IMPROVE_MODEL, max_tokens: 200, system, messages: [{ role: "user", content: user }] }),
  });
  const data = await res.json();
  if (!res.ok || data.error) throw new Error(data.error?.message || `API error ${res.status}`);
  const text = (data.content?.find((b) => b.type === "text")?.text || "").trim().replace(/^["']|["']$/g, "");
  if (!text) throw new Error("Empty suggestion from the model.");
  return { prompt: text };
}

// Ask Claude for an ayFX sound-effect descriptor (a compact JSON of frequency/
// noise/volume sweeps) from a short text prompt. SFX aren't notes, so this is a
// separate, non-musical prompt from generate(); the browser renders the
// descriptor to ayFX bytes (public/ayfx.js).
const SFX_SYSTEM = `You design retro video-game sound effects for the MSX PSG (AY-3-8910), in the ayFX tradition. You output a compact JSON "descriptor" that a renderer turns into a single-channel PSG effect: a tone oscillator (12-bit) and/or a noise generator, with a per-frame volume, stepped at 60 frames/second.

Think in terms of pitch sweeps, noise bursts and volume decays — NOT musical notes. Give the effect a punchy attack and (usually) a decay to silence so it doesn't click.

Output ONLY this JSON, nothing else (no markdown, no prose):
{
  "name": "<=12-char lowercase name",
  "segments": [ { "frames": <int 1-40>, "tone": <null | Hz | [fromHz,toHz]>, "toneCurve": "lin"|"exp", "noise": <null | 0-31 | [from,to]>, "noiseCurve": "lin"|"exp", "vol": <0-15 | [from,to]>, "volCurve": "lin"|"exp" } ]
}

Rules:
- Total frames across all segments = 4-45 (about 0.07-0.75 s). Most effects are 8-25 frames. Keep effects SHORT.
- "tone": null = tone off (pure noise). A number = steady pitch in Hz (roughly 100-4000). [a,b] = glide from a to b Hz. Use "exp" curve for natural pitch glides, "lin" otherwise.
- "noise": null = no noise. 0-31 = AY noise period (LOWER = brighter/hissier, HIGHER = coarser/rumblier). [a,b] = sweep it.
- "vol": 0-15. Use [15,0] for a decaying hit; a steady number for a sustained buzz.
- A segment can use tone AND noise together (e.g. a "hit" = low tone + noise burst).
- Use multiple segments for shape: e.g. a bright click then a falling body. Use AT MOST 8 segments — keep the JSON short.

Reference ideas (compose your own, don't copy blindly):
- Laser: one segment, tone [1800,3600] exp, noise null, vol [15,0].
- Coin: seg1 tone 1050 6 frames vol 14; seg2 tone 1560 12 frames vol [14,0].
- Jump: tone [400,1400] exp, noise null, vol [13,3], ~10 frames.
- Explosion: seg1 noise 24 tone null vol 15 (3 frames); seg2 noise [18,31] vol [15,0] (22 frames).
- Powerup: tone [500,2000] exp over ~16 frames, vol [12,10] then a short [10,0] tail.
- Hit/hurt: seg1 tone 200 + noise 10 vol 15 (2f); seg2 noise [8,20] vol [15,0] (10f).`;

async function generateSFX(p) {
  const idea = (p.prompt || "").trim() || "a generic arcade blip";
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": API_KEY, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({
      model: IMPROVE_MODEL, // a light model is plenty for a small JSON descriptor
      max_tokens: 1500, // headroom so a verbose descriptor isn't truncated mid-array
      system: SFX_SYSTEM,
      messages: [{ role: "user", content: `Design this sound effect: "${idea}". Output only the JSON descriptor.` }],
    }),
  });
  const data = await res.json();
  if (!res.ok || data.error) throw new Error(data.error?.message || `API error ${res.status}`);
  let text = (data.content?.find((b) => b.type === "text")?.text || "").trim();
  // Tolerate a fenced code block if the model adds one.
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) text = fence[1].trim();
  const start = text.indexOf("{"), end = text.lastIndexOf("}");
  if (start === -1) throw new Error("Model did not return a JSON descriptor. Raw:\n" + text.slice(0, 300));

  let desc;
  try {
    // Normal path: the model closed the object properly.
    if (end === -1) throw new Error("no closing brace");
    desc = JSON.parse(text.slice(start, end + 1));
  } catch {
    // Salvage path: the response was likely truncated (hit max_tokens) mid-array,
    // so the outer object/array never closed. Rebuild valid JSON from the complete
    // segment objects we did receive. See salvageDescriptor.
    const salvaged = salvageDescriptor(text.slice(start));
    if (!salvaged) throw new Error("Could not parse SFX descriptor JSON (response may have been truncated). Try a simpler effect or generate again.");
    desc = JSON.parse(salvaged);
  }

  if (!Array.isArray(desc.segments) || desc.segments.length === 0) {
    throw new Error("SFX descriptor has no segments.");
  }
  if (!desc.name) desc.name = "sfx";
  return { descriptor: desc };
}

// Rebuild a valid descriptor from a possibly-truncated JSON string by scanning the
// "segments" array and keeping only the complete (brace-balanced) segment objects,
// dropping any half-written trailing one. Returns valid JSON text, or null if there
// isn't even one complete segment. String-aware so braces inside strings don't fool it.
function salvageDescriptor(raw) {
  const segKey = raw.indexOf('"segments"');
  if (segKey === -1) return null;
  const arrStart = raw.indexOf("[", segKey);
  if (arrStart === -1) return null;

  const objs = [];
  let depth = 0, objStart = -1, inStr = false, esc = false;
  for (let i = arrStart + 1; i < raw.length; i++) {
    const ch = raw[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{") { if (depth === 0) objStart = i; depth++; }
    else if (ch === "}") { depth--; if (depth === 0 && objStart !== -1) { objs.push(raw.slice(objStart, i + 1)); objStart = -1; } }
    else if (ch === "]" && depth === 0) break; // array closed normally
  }
  if (objs.length === 0) return null;

  const nameMatch = raw.match(/"name"\s*:\s*"([^"]*)"/);
  const name = nameMatch ? nameMatch[1] : "sfx";
  return `{"name":${JSON.stringify(name)},"segments":[${objs.join(",")}]}`;
}

function serveStatic(req, res) {
  let urlPath = req.url.split("?")[0];
  if (urlPath === "/") urlPath = "/index.html";
  const filePath = path.join(PUBLIC_DIR, path.normalize(urlPath));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403).end("Forbidden");
    return;
  }
  fs.readFile(filePath, (err, buf) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
      return;
    }
    res.writeHead(200, { "Content-Type": MIME[path.extname(filePath)] || "application/octet-stream" });
    res.end(buf);
  });
}

// Convert VGM bytes to lVGM by shelling out to MSXgl's MSXzip. Returns a Buffer.
function vgmToLVGM(vgmBuf, freq) {
  const stamp = `msxmml-${process.pid}-${Date.now()}`;
  const inPath = path.join(os.tmpdir(), `${stamp}.vgm`);
  const outPath = path.join(os.tmpdir(), `${stamp}.lvgm`);
  try {
    fs.writeFileSync(inPath, vgmBuf);
    const r = spawnSync(
      MSXZIP,
      [inPath, "-lVGM", "--freq", freq === "50" ? "50" : "60", "-bin", "-o", outPath],
      { encoding: "buffer" }
    );
    if (r.status !== 0 || !fs.existsSync(outPath)) {
      const msg = (r.stderr && r.stderr.toString()) || `MSXzip exited with code ${r.status}`;
      throw new Error(msg.trim());
    }
    return fs.readFileSync(outPath);
  } finally {
    for (const p of [inPath, outPath]) {
      try { fs.unlinkSync(p); } catch { /* ignore */ }
    }
  }
}

const server = http.createServer((req, res) => {
  // Lets the UI know which optional features are available.
  if (req.method === "GET" && req.url === "/api/config") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ lvgm: LVGM_ENABLED }));
    return;
  }

  // Optional: convert posted VGM bytes to compact lVGM (needs MSXZIP configured).
  if (req.method === "POST" && req.url.split("?")[0] === "/api/lvgm") {
    if (!LVGM_ENABLED) {
      res.writeHead(501, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "lVGM is not enabled on the server. Set MSXZIP to your MSXgl MSXzip binary. See .env.example." }));
      return;
    }
    const freq = new URL(req.url, "http://x").searchParams.get("freq") || "60";
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      try {
        const lvgm = vgmToLVGM(Buffer.concat(chunks), freq);
        res.writeHead(200, { "Content-Type": "application/octet-stream" });
        res.end(lvgm);
      } catch (e) {
        res.writeHead(502, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "lVGM conversion failed: " + e.message }));
      }
    });
    return;
  }

  if (req.method === "POST" && (req.url === "/api/generate" || req.url === "/api/improve-prompt" || req.url === "/api/generate-sfx")) {
    if (!API_KEY) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "ANTHROPIC_API_KEY is not set on the server. See .env.example." }));
      return;
    }
    const handler = req.url === "/api/improve-prompt" ? improvePrompt
      : req.url === "/api/generate-sfx" ? generateSFX
      : generate;
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", async () => {
      try {
        const params = JSON.parse(body || "{}");
        const result = await handler(params);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(result));
      } catch (e) {
        res.writeHead(502, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }
  serveStatic(req, res);
});

server.listen(PORT, () => {
  console.log(`MSX MML generator running at http://localhost:${PORT}`);
  if (!API_KEY) {
    console.log("WARNING: ANTHROPIC_API_KEY is not set — generation will fail until you set it.");
  }
  console.log(LVGM_ENABLED
    ? `lVGM export enabled (MSXzip: ${MSXZIP})`
    : "lVGM export disabled (set MSXZIP to enable the Download .lvgm button).");
});
