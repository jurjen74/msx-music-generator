// ────────────────────────────────────────────────────────────────────────────
// MSXgl example: play an ayFX sound-effect bank produced by the MSX Music
// Generator's "Sound effects" panel (Claude → descriptor → ayFX .afb).
//
// This is a STANDALONE ayFX player (no music replayer): it drives the PSG
// directly through MSXgl's g_PSG_Regs buffer, so it needs:
//     #define AYFX_BUFFER   AYFX_BUFFER_DEFAULT
// in projects/samples/msxgl_config_msx1.h (the default is AYFX_BUFFER_PT3,
// which routes SFX through the PT3 music player instead). See the README.
//
// Press keys 1-5 to trigger the five effects in the bank. Sound 0 plays once
// on boot so you hear it immediately.
//
// Build (from MSXgl/projects/samples/, after copying these files there):
//     bash build.sh s_mysfx
// Run:  openmsx -machine C-BIOS_MSX2+ -cart out/s_mysfx.rom
// ────────────────────────────────────────────────────────────────────────────
#include "msxgl.h"
#include "psg.h"
#include "ayfx/ayfx_player.h"

// Your ayFX bank, generated with the web app then:
//     node tools/bin2c.mjs sfx_bank.afb sfx_bank.h g_SFXBank
#include "sfx_bank.h"

#define MSX_GL "\x02\x03\x04\x05"
#include "font/font_mgl_sample8.h"

// Names shown on screen (must match the bank's sound order).
const char* g_Names[] = { "laser", "coin", "explosion", "jump", "powerup" };
#define SFX_COUNT 5

// Trigger a bank sound and print which one is playing.
void Trigger(u8 id)
{
	ayFX_PlayBank(id, 0); // priority 0 = highest, so keypresses always cut in
	Print_SetPosition(0, 14);
	Print_DrawFormat("Playing: %i %s        ", (u16)id, g_Names[id]);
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

	// PSG: silence everything; ayFX enables/drives its own channel as it plays.
	PSG_SetMixer(0); // all tone + noise channels off
	for (u8 c = 0; c < 3; c++)
		PSG_SetVolume(c, 0);
	PSG_Apply();

	// Title
	Print_SetTextFont(g_Font_MGL_Sample8, 1);
	Print_DrawText(MSX_GL " MY MSX SFX (ayFX)");
	Print_DrawLineH(0, 1, 32);

	// ayFX: load the bank and play it on PSG channel A, fixed channel.
	ayFX_InitBank((void*)g_SFXBank);
	ayFX_SetChannel(PSG_CHANNEL_A);
	ayFX_SetMode(AYFX_MODE_FIXED);

	Print_SetPosition(0, 3);
	Print_DrawFormat("Bank sounds: %i\n\n", (u16)ayFX_GetBankNumber());
	for (u8 i = 0; i < SFX_COUNT; i++)
		Print_DrawFormat("  %i  %s\n", (u16)i, g_Names[i]);

	Print_SetPosition(0, 12);
	Print_DrawText("Press 1-5 to play a sound.");

	Trigger(0); // audition sound 0 on boot

	// Main loop: advance ayFX once per frame (60 Hz) and flush to the PSG.
	u8 prevRow0 = 0xFF;
	while (1)
	{
		Halt();          // wait for VBlank
		ayFX_Update();   // play one frame of the current effect
		PSG_Apply();     // flush g_PSG_Regs to the PSG

		// Keys 1-7 share keyboard row 0; edge-detect so a held key fires once.
		u8 row0 = Keyboard_Read(0);
		if (IS_KEY_PUSHED(row0, prevRow0, KEY_1)) Trigger(0);
		else if (IS_KEY_PUSHED(row0, prevRow0, KEY_2)) Trigger(1);
		else if (IS_KEY_PUSHED(row0, prevRow0, KEY_3)) Trigger(2);
		else if (IS_KEY_PUSHED(row0, prevRow0, KEY_4)) Trigger(3);
		else if (IS_KEY_PUSHED(row0, prevRow0, KEY_5)) Trigger(4);
		prevRow0 = row0;
	}
}
