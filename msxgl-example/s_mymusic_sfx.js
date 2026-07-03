//*****************************************************************************
// PROJECT CONFIG OVERWRITE — music (FM lVGM) + sound effects (PSG ayFX) in one ROM
//*****************************************************************************

//-- Target MSX machine version (string)
Machine = "1";

//-- Target program format (string). ROM_32K fits a short FM track + a small bank.
Target = "ROM_32K";

//-- Library modules: PSG driver (for ayFX + PSG_Apply), the MSX-Music chip for
//-- the FM track, the lVGM player, and the ayFX replayer.
//-- NOTE: also set  AYFX_BUFFER = AYFX_BUFFER_DEFAULT  in
//-- projects/samples/msxgl_config_msx1.h (default is AYFX_BUFFER_PT3). See README.
LibModules = [ "psg", "msx-music", "vgm/lvgm_player", "ayfx/ayfx_player", ...LibModules ];

//-- Application ID
AppID = "MS";
