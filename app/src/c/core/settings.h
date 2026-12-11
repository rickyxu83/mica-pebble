#pragma once

#include <stdbool.h>
#include <stdint.h>

typedef enum {
  MicaLangEn = 0,
  MicaLangZh = 1,
} MicaLang;

typedef enum {
  MicaThemeLavender = 1,
  MicaThemeSky = 2,
  MicaThemeMint = 3,
  MicaThemeMelon = 4,
} MicaTheme;

typedef enum {
  MicaBacklightAlwaysOn = 1,
  MicaBacklightSystem = 2,
  MicaBacklightOff = 3,
} MicaBacklightMode;

typedef enum {
  MicaBacklightRed = 1,
  MicaBacklightGreen = 2,
  MicaBacklightAmber = 3,
  MicaBacklightWhite = 4,
  MicaBacklightCyan = 5,
  MicaBacklightBlue = 6,
  MicaBacklightPurple = 7,
} MicaBacklightColor;

typedef enum {
  MicaQuickLaunchConverseTimeout = 1,
  MicaQuickLaunchConverse = 2,
  MicaQuickLaunchHome = 3,
} MicaQuickLaunch;

typedef enum {
  MicaVibeReveille = 1,
  MicaVibeMario = 2,
  MicaVibeNudge = 3,
  MicaVibeJackhammer = 4,
  MicaVibeStandard = 5,
} MicaVibePattern;

typedef struct {
  uint8_t ui_lang;
  uint8_t theme;
  uint8_t backlight_mode;
  uint8_t backlight_color;
  uint16_t idle_exit_sec;
  uint8_t quick_launch;
  uint8_t alarm_vibe;
  uint8_t timer_vibe;
  uint16_t flags;
  uint8_t ring_sound;
  uint8_t reminder_vibe;
} MicaSettings;

typedef struct {
  uint8_t ui_lang;
  uint8_t theme;
  uint8_t backlight_mode;
  uint8_t backlight_color;
  uint16_t idle_exit_sec;
  uint8_t quick_launch;
  uint8_t alarm_vibe;
  uint8_t timer_vibe;
  uint16_t flags;
  uint8_t ring_sound;
} MicaSettingsV2;

typedef struct {
  uint8_t ui_lang;
  uint8_t theme;
  uint8_t backlight_mode;
  uint8_t backlight_color;
  uint16_t idle_exit_sec;
  uint8_t quick_launch;
  uint8_t alarm_vibe;
  uint8_t timer_vibe;
  uint16_t flags;
} MicaSettingsV1;

typedef struct {
  uint32_t magic;
  uint16_t version;
  uint16_t reserved;
  MicaSettings data;
  uint32_t checksum;
} MicaSettingsRecord;

typedef struct {
  uint32_t magic;
  uint16_t version;
  uint16_t reserved;
  MicaSettingsV1 data;
  uint32_t checksum;
} MicaSettingsRecordV1;

typedef struct {
  uint32_t magic;
  uint16_t version;
  uint16_t reserved;
  MicaSettingsV2 data;
  uint32_t checksum;
} MicaSettingsRecordV2;

// Pure host-testable functions
void settings_defaults(MicaSettings *out);
void settings_sanitize(MicaSettings *s);
void settings_pack_record(const MicaSettings *src, MicaSettingsRecord *rec);
bool settings_unpack_record(const MicaSettingsRecord *rec, MicaSettings *out);
bool settings_unpack_v1_record(const MicaSettingsRecordV1 *rec, MicaSettings *out);
bool settings_unpack_v2_record(const MicaSettingsRecordV2 *rec, MicaSettings *out);
uint32_t settings_rgb_for_color(MicaBacklightColor color, uint8_t intensity);
uint32_t settings_idle_exit_delay_ms(uint16_t idle_exit_sec,
                                     bool is_home_top,
                                     bool voice_idle,
                                     bool config_open);

#ifndef MICA_HOST_TEST
typedef void (*MicaSettingsChangedCb)(void *ctx);

void settings_init(void);
void settings_deinit(void);

const MicaSettings *settings_get(void);
bool settings_is_zh(void);
bool settings_is_stt_ready(void);
bool settings_is_quiet_listen(void);
bool settings_use_ulaw_codec(void);
bool settings_is_config_open(void);
void settings_clear_config_open(void);
void settings_set_change_cb(MicaSettingsChangedCb cb, void *ctx);

void settings_apply_backlight(bool preview_interaction);
void settings_apply_recording_backlight(uint8_t intensity, bool enable_now);
void settings_release_backlight(bool reset_system_color);
#endif
