//*****************************************************************************
// PROJECT CONFIG OVERWRITE — standalone ayFX sound-effect player ROM
//*****************************************************************************

//-- Target MSX machine version (string)
Machine = "1";

//-- Target program format (string). ROM_32K is plenty for a small SFX bank.
Target = "ROM_32K";

//-- Library modules: the PSG driver + the ayFX replayer. No music player is
//-- needed — this ROM plays sound effects on their own.
//-- NOTE: also set  AYFX_BUFFER = AYFX_BUFFER_DEFAULT  in
//-- projects/samples/msxgl_config_msx1.h (default is AYFX_BUFFER_PT3). See README.
LibModules = [ "psg", "ayfx/ayfx_player", ...LibModules ];

//-- Application ID
AppID = "FX";
