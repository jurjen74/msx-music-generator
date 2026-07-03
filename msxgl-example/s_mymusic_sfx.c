// ────────────────────────────────────────────────────────────────────────────
// MSXgl example: MUSIC + SOUND EFFECTS in one ROM.
//
// This is the "best pairing" the SFX pipeline is built for: the music plays on
// MSX-Music (YM2413 FM) while the sound effects play on the PSG via ayFX. Because
// the FM music never touches the PSG, the ayFX effects mix in with ZERO channel
// contention — nothing in the track is stolen or ducked. (When the music is on
// the PSG instead, ayFX still layers by stealing the least-busy PSG channel; here
// it doesn't have to.)
//
// Music comes from music_lvgm.h (an FM lVGM track, g_Music) and the effects from
// sfx_bank.h (an ayFX bank, g_SFXBank) — both exported by the web app. Press
// keys 1-5 to fire the five effects over the looping music.
//
// Like the standalone s_mysfx player this drives the PSG directly, so it needs:
//     #define AYFX_BUFFER   AYFX_BUFFER_DEFAULT
// in projects/samples/msxgl_config_msx1.h (the default AYFX_BUFFER_PT3 routes SFX
// through the PT3 music player, which this ROM does not link). See the README.
//
// Build (from MSXgl/projects/samples/, after copying these files there):
//     bash build.sh s_mymusic_sfx
// Run (needs FM for the music):
//     openmsx -machine C-BIOS_MSX2+ -ext fmpac -cart out/s_mymusic_sfx.rom
// ────────────────────────────────────────────────────────────────────────────
#include "msxgl.h"
#include "psg.h"
#include "msx-music.h"
#include "vgm/lvgm_player.h"
#include "ayfx/ayfx_player.h"

// The FM music track as a compressed lVGM C array (g_Music[]).
#include "music_lvgm.h"
// The ayFX sound-effect bank (g_SFXBank[]).
#include "sfx_bank.h"

#define MSX_GL "\x02\x03\x04\x05"
#include "font/font_mgl_sample8.h"

// Names shown on screen (must match the bank's sound order).
const char* g_Names[] = { "laser", "coin", "explosion", "jump", "powerup" };
#define SFX_COUNT 5

// Fire a bank sound (over the music) and print which one is playing.
void Trigger(u8 id)
{
	ayFX_PlayBank(id, 0); // priority 0 = highest, so keypresses always cut in
	Print_SetPosition(0, 16);
	Print_DrawFormat("SFX: %i %s        ", (u16)id, g_Names[id]);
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

	// FM chip for the music
	MSXMusic_Initialize();

	// PSG: silence everything up front; ayFX drives its own channel as it plays.
	PSG_SetMixer(0); // all tone + noise channels off
	for (u8 c = 0; c < 3; c++)
		PSG_SetVolume(c, 0);
	PSG_Apply();

	// Title
	Print_SetTextFont(g_Font_MGL_Sample8, 1);
	Print_DrawText(MSX_GL " MY MSX MUSIC + SFX");
	Print_DrawLineH(0, 1, 32);

	// Start the FM music looping and report what the lVGM header decoded to.
	bool ok = LVGM_Play(g_Music, TRUE);
	Print_SetPosition(0, 3);
	Print_DrawFormat("Music:   %s (FM lVGM)\n", ok ? "OK" : "INVALID");
	Print_DrawFormat("MSX-Mus: %c\n", (LVGM_GetDevices() & LVGM_CHIP_OPLL) ? '\x0C' : '\x0B');

	// Load the ayFX bank onto PSG channel A (fixed channel).
	ayFX_InitBank((void*)g_SFXBank);
	ayFX_SetChannel(PSG_CHANNEL_A);
	ayFX_SetMode(AYFX_MODE_FIXED);
	Print_DrawFormat("SFX bank: %i sounds\n", (u16)ayFX_GetBankNumber());

	Print_SetPosition(0, 8);
	for (u8 i = 0; i < SFX_COUNT; i++)
		Print_DrawFormat("  %i  %s\n", (u16)i, g_Names[i]);

	Print_SetPosition(0, 14);
	Print_DrawText("Music loops; press 1-5 for SFX.");

	// Main loop, once per frame (60 Hz):
	//   LVGM_Decode -> FM music     (does not touch the PSG)
	//   ayFX_Update -> PSG effect   (writes g_PSG_Regs)
	//   PSG_Apply   -> flush the PSG register buffer
	u8 prevRow0 = 0xFF;
	u8 anim = 0;
	while (1)
	{
		Halt();          // wait for VBlank
		LVGM_Decode();   // advance the FM music one frame
		ayFX_Update();   // advance the current PSG effect one frame
		PSG_Apply();     // flush g_PSG_Regs to the PSG

		// Keys 1-5 share keyboard row 0; edge-detect so a held key fires once.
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
