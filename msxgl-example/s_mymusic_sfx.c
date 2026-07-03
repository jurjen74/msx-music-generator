// ────────────────────────────────────────────────────────────────────────────
// MSXgl example: MUSIC + SOUND EFFECTS in one ROM, with a PSG / MSX-Music switch.
//
// Plays a looping music track while PSG ayFX effects layer over it. Two music
// tracks are embedded — a PSG one (g_Music1) and an MSX-Music/FM one (g_Music2),
// the same pair as s_mymusic_multi — and SPACE switches between them live. Keys
// 1-5 fire the five bank effects over whichever track is playing.
//
// This shows the two ayFX mixing cases side by side:
//   - Over the FM track: zero contention — the PSG is entirely free for effects.
//   - Over the PSG track: ayFX steals the least-busy PSG channel by priority, so
//     an effect briefly borrows a music channel (the classic MSX technique).
//
// Like the standalone s_mysfx player this drives the PSG directly, so it needs:
//     #define AYFX_BUFFER   AYFX_BUFFER_DEFAULT
// in projects/samples/msxgl_config_msx1.h (the default AYFX_BUFFER_PT3 routes SFX
// through the PT3 music player, which this ROM does not link). See the README.
//
// Build (from MSXgl/projects/samples/, after copying these files there):
//     bash build.sh s_mymusic_sfx
// Run (needs FM for the MSX-Music track):
//     openmsx -machine C-BIOS_MSX2+ -ext fmpac -cart out/s_mymusic_sfx.rom
// ────────────────────────────────────────────────────────────────────────────
#include "msxgl.h"
#include "psg.h"
#include "msx-music.h"
#include "vgm/lvgm_player.h"
#include "ayfx/ayfx_player.h"

// Two renditions of the same title-screen theme as compressed lVGM C arrays,
// so SPACE plays it on either chip:
#include "music1_lvgm.h"  // g_Music1 — title screen, PSG (shared with s_mymusic_multi)
#include "musicfm_lvgm.h" // g_MusicFM — title screen, MSX-Music (FM)
// The ayFX sound-effect bank (g_SFXBank[]).
#include "sfx_bank.h"

#define MSX_GL "\x02\x03\x04\x05"
#include "font/font_mgl_sample8.h"

const u8* const g_Songs[2] = { g_Music1, g_MusicFM };
const c8* const g_SongNames[2] = { "1 PSG        ", "2 MSX-Music  " };
u8 g_Cur = 0;

// SFX names, in bank order. The on-screen number is the KEY you press (1-5),
// i.e. bank id + 1, so what you read matches what you type.
const char* g_Names[] = { "laser", "coin", "explosion", "jump", "powerup" };
#define SFX_COUNT 5

// Fire a bank sound (over the music) and print which key/effect is playing.
void Trigger(u8 id)
{
	ayFX_PlayBank(id, 0); // priority 0 = highest, so keypresses always cut in
	Print_SetPosition(0, 18);
	Print_DrawFormat("Last SFX: %i %s        ", (u16)(id + 1), g_Names[id]);
}

// Start a music track (0 = PSG, 1 = FM) and refresh the on-screen status.
void PlayMusic(u8 idx)
{
	g_Cur = idx;
	LVGM_Stop();
	// Clear the PSG so a switched-away track leaves no stuck tone; the incoming
	// track (and ayFX) re-drive it from here.
	PSG_SetMixer(0);
	for (u8 c = 0; c < 3; c++) PSG_SetVolume(c, 0);
	PSG_Apply();

	LVGM_Play(g_Songs[idx], TRUE);
	Print_SetPosition(0, 3);
	Print_DrawFormat("Now playing: %s\n", g_SongNames[idx]);
	Print_DrawFormat("PSG:%c  MSX-Music:%c   \n",
		(LVGM_GetDevices() & LVGM_CHIP_PSG) ? '\x0C' : '\x0B',
		(LVGM_GetDevices() & LVGM_CHIP_OPLL) ? '\x0C' : '\x0B');
}

//-----------------------------------------------------------------------------
// Program entry point
void main()
{
	// Screen
	VDP_SetMode(VDP_MODE_SCREEN1);
	VDP_SetColor2(COLOR_BLACK, COLOR_WHITE);
	VDP_ClearVRAM();
	VDP_EnableVBlank(TRUE);

	// FM chip for the MSX-Music track.
	MSXMusic_Initialize();

	// Title
	Print_SetTextFont(g_Font_MGL_Sample8, 1);
	Print_DrawText(MSX_GL " MY MSX MUSIC + SFX");
	Print_DrawLineH(0, 1, 32);

	// Load the ayFX bank onto PSG channel A (fixed channel).
	ayFX_InitBank((void*)g_SFXBank);
	ayFX_SetChannel(PSG_CHANNEL_A);
	ayFX_SetMode(AYFX_MODE_FIXED);

	// Start on the PSG track and draw the status block.
	PlayMusic(0);

	Print_SetPosition(0, 6);
	Print_DrawText("SPACE = switch PSG / MSX-Music");
	Print_SetPosition(0, 8);
	Print_DrawText("Press 1-5 for a sound effect:");
	Print_SetPosition(0, 10);
	for (u8 i = 0; i < SFX_COUNT; i++)
		Print_DrawFormat("  %i  %s\n", (u16)(i + 1), g_Names[i]);

	// Main loop, once per frame (60 Hz):
	//   LVGM_Decode -> music (PSG or FM)
	//   ayFX_Update -> PSG effect (writes g_PSG_Regs)
	//   PSG_Apply   -> flush the PSG register buffer
	u8 prevRow0 = 0xFF, prevRow8 = 0xFF, anim = 0;
	while (1)
	{
		Halt();          // wait for VBlank
		LVGM_Decode();   // advance the music one frame
		ayFX_Update();   // advance the current PSG effect one frame
		PSG_Apply();     // flush g_PSG_Regs to the PSG

		// SPACE (keyboard row 8) switches the music track.
		u8 row8 = Keyboard_Read(8);
		if (IS_KEY_PUSHED(row8, prevRow8, KEY_SPACE)) PlayMusic(g_Cur ^ 1);
		prevRow8 = row8;

		// Keys 1-5 (keyboard row 0) trigger the bank effects, edge-detected.
		u8 row0 = Keyboard_Read(0);
		if (IS_KEY_PUSHED(row0, prevRow0, KEY_1)) Trigger(0);
		else if (IS_KEY_PUSHED(row0, prevRow0, KEY_2)) Trigger(1);
		else if (IS_KEY_PUSHED(row0, prevRow0, KEY_3)) Trigger(2);
		else if (IS_KEY_PUSHED(row0, prevRow0, KEY_4)) Trigger(3);
		else if (IS_KEY_PUSHED(row0, prevRow0, KEY_5)) Trigger(4);
		prevRow0 = row0;

		Print_SetPosition(31, 0);
		Print_DrawChar("|/-\\"[(anim++ >> 3) & 3]);
	}
}
