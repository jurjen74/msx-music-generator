import { MMLPlayer, parseChannel, loopPointSeconds } from "./player.js";
import { buildVGM } from "./vgm.js";
import { VGMPlayer } from "./vgmplay.js";
import { buildOPLLfromMML, OPLL_INSTRUMENTS, DEFAULT_INSTRUMENTS } from "./vgm-opll.js";
import { buildSCCfromMML, sccPeriodicWave, echoSeconds, ECHO_LEVEL, SCC_WAVE_NAMES, DEFAULT_SCC_WAVES } from "./vgm-scc.js";
import { buildAFXfromDescriptor, buildAFB, AYFXPlayer } from "./ayfx.js";

const STYLES = [
  "Action / battle", "Adventure / exploration", "Mysterious / cave",
  "Cheerful / overworld", "Boss fight", "Title screen", "Game over", "Fanfare / victory",
];
const KEYS = ["C major", "A minor", "G major", "D minor", "F major", "E minor"];

// Seed sentences for the example-prompt chips (chip label -> starter prompt).
const EXAMPLE_SEEDS = {
  "Boss fight": "Intense boss battle theme, driving and relentless, loops.",
  "Mysterious / cave": "Mysterious underground cave, slow, eerie and atmospheric.",
  "Cheerful / overworld": "Bright, cheerful overworld theme, bouncy and looping.",
  "Title screen": "Grand title-screen theme with a memorable main motif.",
  "Fanfare / victory": "Short, triumphant victory fanfare.",
};

const $ = (id) => document.getElementById(id);
const player = new MMLPlayer();
const vgmPlayer = new VGMPlayer();
let current = null; // { channels, tempo, note, mml }

// Populate selects
$("style").innerHTML = STYLES.map((s) => `<option>${s}</option>`).join("");
$("key").innerHTML = KEYS.map((k) => `<option>${k}</option>`).join("");

// Voice pickers, shared by the two chips that have selectable timbres:
// MSX-Music (OPLL built-in voices 1..15) and SCC (waveform presets).
const INST_IDS = ["instA", "instB", "instC"];
const VOICES = {
  "MSX-Music": { label: "FM voice", names: OPLL_INSTRUMENTS, picked: [...DEFAULT_INSTRUMENTS] },
  SCC: { label: "SCC wave", names: SCC_WAVE_NAMES, picked: [...DEFAULT_SCC_WAVES] },
};
let voiceChip = null; // which chip the pickers currently show
function fillVoicePickers(chip) {
  if (voiceChip) VOICES[voiceChip].picked = getInstruments(); // remember per chip
  voiceChip = VOICES[chip] ? chip : null;
  if (!voiceChip) return;
  const { label, names, picked } = VOICES[chip];
  const options = names.map((n, i) => (i === 0 ? "" : `<option value="${i}">${n}</option>`)).join("");
  INST_IDS.forEach((id, c) => {
    $(id).innerHTML = options;
    $(id).value = String(picked[c]);
    $(id + "Lbl").textContent = `${label} — ${["melody (A)", "harmony (B)", "bass (C)"][c]}`;
  });
}

// ── Theme ──────────────────────────────────────────────────────────────────
function applyTheme(t) {
  document.documentElement.setAttribute("data-theme", t);
  $("themeToggle").textContent = t === "light" ? "☀️" : "🌙";
}
let theme = localStorage.getItem("msx-theme") || "dark";
applyTheme(theme);
$("themeToggle").addEventListener("click", () => {
  theme = theme === "light" ? "dark" : "light";
  localStorage.setItem("msx-theme", theme);
  applyTheme(theme);
});

// ── Toasts ─────────────────────────────────────────────────────────────────
function toast(msg) {
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = msg;
  $("toasts").appendChild(el);
  setTimeout(() => {
    el.classList.add("out");
    setTimeout(() => el.remove(), 300);
  }, 2200);
}

// Animated "…Ns" elapsed counter on a busy button. Returns a stop function.
function startBtnTimer(btn, label) {
  const t0 = Date.now();
  btn.textContent = `${label} 0s`;
  const id = setInterval(() => {
    btn.textContent = `${label} ${Math.round((Date.now() - t0) / 1000)}s`;
  }, 1000);
  return () => clearInterval(id);
}

function isMSXMusic() {
  return $("chip").value === "MSX-Music";
}
function isSCC() {
  return $("chip").value === "SCC";
}
// Export frame rate: 60 (NTSC) or 50 (PAL). Affects .vgm / .lvgm timing only;
// the in-browser preview is tempo-based and sounds the same either way.
function hz() {
  return $("hz").value === "50" ? 50 : 60;
}
function getInstruments() {
  return [Number($("instA").value), Number($("instB").value), Number($("instC").value)];
}
function updateChipUI() {
  const chip = $("chip").value;
  fillVoicePickers(chip);
  $("instRow").classList.toggle("hidden", !VOICES[chip]);
  $("echoRow").classList.toggle("hidden", !isSCC());
  // The in-browser .vgm player only emulates the PSG — disable that button
  // (with a hint) for FM / SCC rather than letting it error on click.
  const pv = $("playVgm");
  pv.disabled = chip !== "PSG";
  pv.title = chip === "PSG" ? "" : `${chip} can't play the .vgm in-browser — use ▶ Preview (MML), then export and play in MSXgl / openMSX.`;
}
$("chip").addEventListener("change", updateChipUI);
updateChipUI();

// Build the right VGM bytes for the currently selected chip.
function vgmBytes() {
  if (isSCC()) return buildSCCfromMML(current.channels, current.tempo, true, getInstruments(), hz(), $("sccEcho").checked);
  return isMSXMusic()
    ? buildOPLLfromMML(current.channels, current.tempo, true, getInstruments(), hz())
    : buildVGM(current.channels, current.tempo, true, hz());
}

function setError(msg) {
  const el = $("error");
  if (!msg) return el.classList.add("hidden");
  el.textContent = msg;
  el.classList.remove("hidden");
}

// ── Transport (playhead + VU meter) ─────────────────────────────────────────
let activePlayer = null, activeAnalyser = null, activeBuf = null;
let playStart = 0, playCycle = 0, rafId = 0, transportOn = false, accentColor = "#6ea8fe";

function fmtTime(s) {
  s = Math.max(0, s);
  const m = Math.floor(s / 60);
  const r = Math.floor(s % 60);
  return `${m}:${String(r).padStart(2, "0")}`;
}

function drawVU() {
  const cv = $("vu");
  const ctx = cv.getContext("2d");
  const W = cv.width, H = cv.height;
  ctx.clearRect(0, 0, W, H);
  let level = 0;
  if (activeAnalyser) {
    try {
      activeAnalyser.getByteTimeDomainData(activeBuf);
      let sum = 0;
      for (let i = 0; i < activeBuf.length; i++) { const v = (activeBuf[i] - 128) / 128; sum += v * v; }
      level = Math.sqrt(sum / activeBuf.length);
    } catch { activeAnalyser = null; }
  }
  const bars = 7, gap = 2;
  const bw = (W - (bars - 1) * gap) / bars;
  const lit = Math.round(Math.min(1, level * 3.4) * bars);
  for (let i = 0; i < bars; i++) {
    const h = 3 + (i / (bars - 1)) * (H - 4);
    ctx.fillStyle = i < lit ? accentColor : "rgba(128,128,128,0.18)";
    ctx.fillRect(i * (bw + gap), H - h, bw, h);
  }
}

function tickTransport() {
  rafId = 0;
  if (!transportOn) return;
  const elapsed = (performance.now() - playStart) / 1000;
  const pos = playCycle > 0 ? elapsed % playCycle : 0;
  const pct = playCycle > 0 ? (pos / playCycle) * 100 : 0;
  $("trackFill").style.width = pct + "%";
  $("playhead").style.left = pct + "%";
  $("time").textContent = `${fmtTime(pos)} / ${fmtTime(playCycle)}`;
  drawVU();
  rafId = requestAnimationFrame(tickTransport);
}

function startTransport(pl, cycle, label, loopChannels) {
  activePlayer = pl;
  playStart = performance.now();
  playCycle = cycle;
  accentColor = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#6ea8fe";

  // Loop-point marker (intro plays once, body loops) — only for the MML preview.
  const lp = loopChannels ? loopPointSeconds(loopChannels, current.tempo) : 0;
  const mark = $("trackLoop");
  if (lp > 0.01 && cycle > 0) { mark.style.left = (lp / cycle) * 100 + "%"; mark.classList.remove("hidden"); }
  else mark.classList.add("hidden");

  // VU: tap the player's master bus with an analyser (analysis-only, no audio path change).
  activeAnalyser = null; activeBuf = null;
  try {
    if (pl.ctx && pl.master) {
      const an = pl.ctx.createAnalyser();
      an.fftSize = 256;
      pl.master.connect(an);
      activeAnalyser = an;
      activeBuf = new Uint8Array(an.fftSize);
    }
  } catch { /* analyser optional */ }

  $("transport").classList.remove("hidden");
  transportOn = true;
  setPlaying(true, label);
  if (!rafId) rafId = requestAnimationFrame(tickTransport);
}

function setPlaying(on, label) {
  $("play").disabled = on;
  $("playVgm").disabled = on || $("chip").value !== "PSG";
  const chip = $("loopState");
  if (on && label) { chip.textContent = `▶ ${label}`; chip.classList.remove("hidden"); }
  else chip.classList.add("hidden");
}

function stopAll() {
  player.stop();
  vgmPlayer.stop();
  transportOn = false;
  activePlayer = null;
  activeAnalyser = null;
  if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
  $("transport").classList.add("hidden");
  setPlaying(false);
}

function currentParams() {
  return {
    prompt: $("prompt").value.trim(),
    chip: $("chip").value,
    tempo: $("tempo").value,
    style: $("style").value,
    key: $("key").value,
    bars: $("bars").value,
  };
}

// ── MML syntax coloring (matches the channel chips) ─────────────────────────
function escapeHtml(s) {
  return s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
}
function colorizeMML(text) {
  return text.split("\n").map((line) => {
    if (/^\s*;/.test(line)) return `<span class="cmt">${escapeHtml(line)}</span>`;
    const m = line.match(/^([ABCD]):(.*)$/);
    if (m) {
      const cls = { A: "ca", B: "cb", C: "cc", D: "cd" }[m[1]];
      return `<span class="${cls}"><span class="k">${m[1]}:</span>${escapeHtml(m[2])}</span>`;
    }
    if (/^t\d/.test(line)) return `<span class="dim">${escapeHtml(line)}</span>`;
    return escapeHtml(line);
  }).join("\n");
}

async function improve() {
  setError("");
  const btn = $("improve");
  const old = btn.textContent;
  btn.disabled = true;
  const stopTimer = startBtnTimer(btn, "✨ Improving…");
  try {
    const res = await fetch("/api/improve-prompt", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(currentParams()),
    });
    const data = await res.json();
    if (!res.ok || data.error) throw new Error(data.error || `Error ${res.status}`);
    if (data.prompt) {
      $("prompt").value = data.prompt;
      $("prompt").focus();
    }
  } catch (e) {
    setError("Couldn't improve the prompt: " + e.message);
  } finally {
    stopTimer();
    btn.disabled = false;
    btn.textContent = old;
  }
}

async function generate() {
  setError("");
  stopAll();
  const btn = $("generate");
  btn.disabled = true;
  const stopTimer = startBtnTimer(btn, "Composing…");

  // Reveal the result card in a loading state (skeleton + hidden content).
  const hadResult = !!current;
  $("result").classList.remove("hidden");
  $("skeleton").classList.remove("hidden");
  ["mml", "note", "syncInfo"].forEach((id) => $(id).classList.add("hidden"));
  $("drumChip").classList.add("hidden");
  $("loopState").classList.add("hidden");

  try {
    const res = await fetch("/api/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(currentParams()),
    });
    const data = await res.json();
    if (!res.ok || data.error) throw new Error(data.error || `Error ${res.status}`);

    current = data;
    $("mml").innerHTML = colorizeMML(data.mml);
    $("note").textContent = data.note || "";
    $("drumChip").classList.toggle("hidden", !data.channels.D);
    showSyncInfo();
    ["mml", "note", "syncInfo"].forEach((id) => $(id).classList.remove("hidden"));
    toast("Music generated ♪");
  } catch (e) {
    setError(e.message);
    if (!hadResult) $("result").classList.add("hidden");
    else ["mml", "note", "syncInfo"].forEach((id) => $(id).classList.remove("hidden"));
  } finally {
    $("skeleton").classList.add("hidden");
    stopTimer();
    btn.disabled = false;
    btn.textContent = "Generate MML music";
  }
}

// Show each channel's playback length and warn if they're unequal (which makes
// long pieces loop with silent gaps). Helps spot desynced long generations.
function showSyncInfo() {
  if (!current) return;
  const dur = (k) => parseChannel(current.channels[k], current.tempo).reduce((s, n) => s + n.dur, 0);
  const a = dur("A"), b = dur("B"), c = dur("C");
  const lengths = [a, b, c].filter((t) => t > 0.01);
  const max = Math.max(...lengths), min = Math.min(...lengths);
  const fmt = `A ${a.toFixed(1)}s · B ${b.toFixed(1)}s · C ${c.toFixed(1)}s`;
  const el = $("syncInfo");
  if (max - min < 0.1) {
    el.textContent = `Channels in sync ✓  (${fmt} · loop ${max.toFixed(1)}s)`;
  } else {
    // Preview and exports auto-align to the shortest channel for a clean loop.
    el.textContent = `Channels were uneven (${fmt}); auto-aligned the loop to ${min.toFixed(1)}s so it repeats cleanly (longer channels trimmed). Regenerate or pick fewer bars for more even material.`;
  }
}

function play() {
  if (!current) return;
  stopAll();
  player.onEnd = () => stopAll();
  // SCC: preview with the selected waveforms (and echo) instead of PSG squares.
  let opts = {};
  if (isSCC()) {
    const waves = getInstruments();
    opts = {
      timbre: (ctx, ch, inst) => sccPeriodicWave(ctx, inst ?? waves[ch]),
      echo: $("sccEcho").checked ? { delay: echoSeconds(current.tempo), level: ECHO_LEVEL } : null,
    };
  }
  const cycle = player.play(current.channels, current.tempo, true, opts);
  if (cycle > 0) startTransport(player, cycle, "MML preview", current.channels);
  else setError("Nothing playable was parsed from this MML.");
}

function playVgm() {
  if (!current || $("chip").value !== "PSG") return; // FM / SCC: button is disabled (see updateChipUI)
  stopAll();
  try {
    const bytes = buildVGM(current.channels, current.tempo, true, hz());
    vgmPlayer.onEnd = () => stopAll();
    const cycle = vgmPlayer.play(bytes, true);
    if (cycle > 0) startTransport(vgmPlayer, cycle, "exported .vgm", null);
    else setError("The exported VGM had no playable data.");
  } catch (e) {
    setError("VGM playback failed: " + e.message);
  }
}

function copy() {
  if (!current) return;
  navigator.clipboard.writeText(current.mml).then(() => {
    const b = $("copy");
    const old = b.textContent;
    b.textContent = "Copied!";
    setTimeout(() => (b.textContent = old), 1500);
  });
}

function baseName() {
  const chip = isSCC() ? "scc" : isMSXMusic() ? "fm" : "psg";
  const stem = `${$("style").value} ${$("key").value}`.replace(/[^a-z0-9]+/gi, "_").toLowerCase() || "msx_music";
  return `${stem}_${chip}${hz() === 50 ? "_50hz" : ""}`;
}

function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
  toast(`Saved ${filename}`);
}

function download() {
  if (!current) return;
  saveBlob(new Blob([current.mml], { type: "text/plain" }), `${baseName()}.mml`);
}

function downloadVgm() {
  if (!current) return;
  try {
    saveBlob(new Blob([vgmBytes()], { type: "application/octet-stream" }), `${baseName()}.vgm`);
  } catch (e) {
    setError("VGM export failed: " + e.message);
  }
}

// Optional: compact lVGM, converted server-side via MSXgl's MSXzip.
async function downloadLvgm() {
  if (!current) return;
  try {
    const res = await fetch(`/api/lvgm?freq=${hz()}`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: vgmBytes(),
    });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      throw new Error(j.error || `Error ${res.status}`);
    }
    const buf = new Uint8Array(await res.arrayBuffer());
    saveBlob(new Blob([buf], { type: "application/octet-stream" }), `${baseName()}.lvgm`);
  } catch (e) {
    setError("lVGM export failed: " + e.message);
  }
}

// Reveal the lVGM menu item only if the server has MSXzip configured.
fetch("/api/config")
  .then((r) => r.json())
  .then((c) => { if (c.lvgm) $("downloadLvgm").classList.remove("hidden"); })
  .catch(() => {});

// ── Export dropdown menu ────────────────────────────────────────────────────
$("exportBtn").addEventListener("click", (e) => {
  e.stopPropagation();
  const m = $("exportMenu");
  const willOpen = m.classList.contains("hidden");
  m.classList.toggle("hidden", !willOpen);
  $("exportBtn").setAttribute("aria-expanded", String(willOpen));
});
document.addEventListener("click", () => {
  $("exportMenu").classList.add("hidden");
  $("exportBtn").setAttribute("aria-expanded", "false");
});

// ── Example-prompt chips ────────────────────────────────────────────────────
$("examples").addEventListener("click", (e) => {
  const b = e.target.closest(".ex");
  if (!b) return;
  const st = b.dataset.style;
  const sel = $("style");
  if ([...sel.options].some((o) => o.value === st)) sel.value = st;
  if (EXAMPLE_SEEDS[st]) $("prompt").value = EXAMPLE_SEEDS[st];
  $("prompt").focus();
});

// ── Sound effects (ayFX) ──────────────────────────────────────────────────
const sfxPlayer = new AYFXPlayer();
const sfx = []; // { name, descriptor, bytes: Uint8Array }

function setSfxError(msg) {
  const el = $("sfxError");
  if (!msg) return el.classList.add("hidden");
  el.textContent = msg;
  el.classList.remove("hidden");
}

function safeName(s, fallback) {
  return (s || fallback).replace(/[^a-z0-9]+/gi, "_").replace(/^_+|_+$/g, "").toLowerCase() || fallback;
}

function renderSfxList() {
  const ul = $("sfxList");
  ul.innerHTML = "";
  sfx.forEach((s, i) => {
    const li = document.createElement("li");
    li.innerHTML = `
      <span class="sfx-name">${s.name}</span>
      <span class="sfx-meta">${s.bytes.length} B</span>
      <span class="sfx-actions">
        <button class="ghost mini" data-act="play" data-i="${i}">▶ Preview</button>
        <button class="ghost mini" data-act="afx" data-i="${i}">.afx</button>
        <button class="ghost mini danger" data-act="del" data-i="${i}">✕</button>
      </span>`;
    ul.appendChild(li);
  });
  $("downloadBank").disabled = sfx.length === 0;
  $("downloadBank").textContent = sfx.length ? `Download bank .afb (${sfx.length})` : "Download bank .afb";
}

async function generateSfx() {
  setSfxError("");
  const btn = $("genSfx");
  btn.disabled = true;
  const old = btn.textContent;
  const stopTimer = startBtnTimer(btn, "Designing…");
  try {
    const res = await fetch("/api/generate-sfx", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: $("sfxPrompt").value.trim() }),
    });
    const data = await res.json();
    if (!res.ok || data.error) throw new Error(data.error || `Error ${res.status}`);
    const descriptor = data.descriptor;
    const bytes = buildAFXfromDescriptor(descriptor);
    if (bytes.length <= 2) throw new Error("The generated effect was empty.");
    const base = safeName(descriptor.name, "sfx");
    // Keep names unique within the session so bank filenames don't collide.
    let name = base, n = 2;
    while (sfx.some((s) => s.name === name)) name = `${base}_${n++}`;
    sfx.push({ name, descriptor, bytes });
    renderSfxList();
    sfxPlayer.play(bytes); // audition immediately
    toast(`Effect “${name}” added`);
  } catch (e) {
    setSfxError("Couldn't generate the effect: " + e.message);
  } finally {
    stopTimer();
    btn.disabled = false;
    btn.textContent = old;
  }
}

$("sfxList").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  const i = Number(b.dataset.i);
  const s = sfx[i];
  if (!s) return;
  if (b.dataset.act === "play") sfxPlayer.play(s.bytes);
  else if (b.dataset.act === "afx") saveBlob(new Blob([s.bytes], { type: "application/octet-stream" }), `${s.name}.afx`);
  else if (b.dataset.act === "del") { sfx.splice(i, 1); renderSfxList(); }
});

// Human-readable value for a descriptor field (null | number | [from,to]).
function fmtVal(v, unit = "") {
  if (v == null) return "off";
  if (Array.isArray(v)) return `${v[0]}→${v[1]}${unit}`;
  return `${v}${unit}`;
}
function totalFrames(desc) {
  return (desc.segments || []).reduce((n, s) => n + (Number(s.frames) || 0), 0);
}
// One-line "shape" summary of an effect from its segments.
function effectShape(desc) {
  const segs = desc.segments || [];
  const parts = [];
  if (segs.some((s) => s.tone != null)) parts.push(segs.some((s) => Array.isArray(s.tone)) ? "tone sweep" : "tone");
  if (segs.some((s) => s.noise != null)) parts.push("noise");
  const lastVol = segs.length ? segs[segs.length - 1].vol : null;
  const endsSilent = Array.isArray(lastVol) ? lastVol[1] === 0 : lastVol === 0;
  if (endsSilent) parts.push("decay");
  return parts.join(" + ") || "—";
}
// A describing note that ships alongside the .afb bank: the id/name order (needed
// for ayFX_PlayBank(id)), a ready-to-paste g_Names[] array, and the source JSON.
function describeBank(list, afbLen) {
  const pad = (s, w) => String(s).padEnd(w);
  const nameW = Math.max(4, ...list.map((s) => s.name.length));
  const L = [];
  L.push("; MSX ayFX sound-effect bank");
  L.push(`; sfx_bank.afb — ${list.length} effect${list.length === 1 ? "" : "s"}, ${afbLen} bytes total`);
  L.push("; Generated by the MSX Music Generator — https://github.com/jurjen74/msx-music-generator");
  L.push("; Play on MSXgl with:  ayFX_PlayBank(id, priority);");
  L.push("");
  L.push(`  ${pad("id", 4)}${pad("name", nameW + 2)}${pad("bytes", 7)}${pad("frames", 8)}${pad("~time", 8)}shape`);
  list.forEach((s, i) => {
    const f = totalFrames(s.descriptor);
    L.push(`  ${pad(i, 4)}${pad(s.name, nameW + 2)}${pad(s.bytes.length, 7)}${pad(f, 8)}${pad((f / 60).toFixed(2) + "s", 8)}${effectShape(s.descriptor)}`);
  });
  L.push("");
  L.push("; C names array for msxgl-example/s_mysfx.c (order matches the bank):");
  L.push(`const char* g_Names[] = { ${list.map((s) => `"${s.name}"`).join(", ")} };`);
  L.push(`#define SFX_COUNT ${list.length}`);
  L.push("");
  L.push("; Source descriptors (reproducible JSON, one per effect):");
  list.forEach((s, i) => L.push(`[${i}] ${s.name}: ${JSON.stringify(s.descriptor)}`));
  L.push("");
  return L.join("\n");
}

function downloadBank() {
  if (!sfx.length) return;
  try {
    const afb = buildAFB(sfx.map((s) => s.bytes));
    saveBlob(new Blob([afb], { type: "application/octet-stream" }), "sfx_bank.afb");
    saveBlob(new Blob([describeBank(sfx, afb.length)], { type: "text/plain" }), "sfx_bank.txt");
  } catch (e) {
    setSfxError("Bank export failed: " + e.message);
  }
}

$("genSfx").addEventListener("click", generateSfx);
$("sfxPrompt").addEventListener("keydown", (e) => { if (e.key === "Enter") generateSfx(); });
$("downloadBank").addEventListener("click", downloadBank);

$("improve").addEventListener("click", improve);
$("generate").addEventListener("click", generate);
$("play").addEventListener("click", play);
$("playVgm").addEventListener("click", playVgm);
$("stop").addEventListener("click", stopAll);
$("copy").addEventListener("click", copy);
$("download").addEventListener("click", download);
$("downloadVgm").addEventListener("click", downloadVgm);
$("downloadLvgm").addEventListener("click", downloadLvgm);
