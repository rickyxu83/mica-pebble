#include <assert.h>
#include <stdio.h>
#include <string.h>

#include "core/persist.h"
#include "core/protocol.h"
#include "core/settings.h"

static void test_defaults_and_sanitize(void) {
  MicaSettings s;
  settings_defaults(&s);
  assert(s.ui_lang == MicaLangZh);
  assert(s.theme == MicaThemeLavender);
  assert(s.backlight_mode == MicaBacklightAlwaysOn);
  assert(s.backlight_color == MicaBacklightAmber);
  assert(s.idle_exit_sec == 30);
  assert(s.quick_launch == MicaQuickLaunchConverseTimeout);
  assert(s.alarm_vibe == MicaVibeStandard);
  assert(s.timer_vibe == MicaVibeStandard);
  assert(s.ring_sound == 1);
  assert(s.reminder_vibe == MicaVibeStandard);
  assert((s.flags & MICA_CFG_FLAG_QUIET_LISTEN) != 0);
  assert((s.flags & MICA_CFG_FLAG_LOCATION_ENABLED) != 0);
  assert((s.flags & MICA_CFG_FLAG_STT_READY) == 0);

  // Corrupt every field out of bounds and verify sanitize clamps safely
  s.ui_lang = 99;
  s.theme = 0;
  s.backlight_mode = 42;
  s.backlight_color = 99;
  s.idle_exit_sec = 77;
  s.quick_launch = 9;
  s.alarm_vibe = 0;
  s.timer_vibe = 12;
  s.ring_sound = 7;
  s.reminder_vibe = 0;
  s.flags = 0xFFFF;
  settings_sanitize(&s);
  assert(s.ui_lang == MicaLangZh);
  assert(s.theme == MicaThemeLavender);
  assert(s.backlight_mode == MicaBacklightAlwaysOn);
  assert(s.backlight_color == MicaBacklightAmber);
  assert(s.idle_exit_sec == 30);
  assert(s.quick_launch == MicaQuickLaunchConverseTimeout);
  assert(s.alarm_vibe == MicaVibeStandard);
  assert(s.timer_vibe == MicaVibeStandard);
  assert(s.ring_sound == 1);
  assert(s.reminder_vibe == MicaVibeStandard);
  assert((s.flags & ~0x1FU) == 0);
}

static void test_record_pack_unpack(void) {
  MicaSettings src, dst;
  settings_defaults(&src);
  src.ui_lang = MicaLangEn;
  src.backlight_mode = MicaBacklightSystem;
  src.backlight_color = MicaBacklightCyan;
  src.idle_exit_sec = 60;
  src.ring_sound = 0;
  src.reminder_vibe = MicaVibeMario;
  src.flags = MICA_CFG_FLAG_STT_READY | MICA_CFG_FLAG_CODEC_ULAW;

  MicaSettingsRecord rec;
  settings_pack_record(&src, &rec);
  assert(rec.magic == MICA_PERSIST_MAGIC);
  assert(rec.version == MICA_SETTINGS_VER);

  memset(&dst, 0, sizeof(dst));
  assert(settings_unpack_record(&rec, &dst));
  assert(memcmp(&src, &dst, sizeof(src)) == 0);

  // Tamper 1 byte -> checksum must reject
  MicaSettingsRecord bad = rec;
  bad.data.idle_exit_sec = 15;
  assert(!settings_unpack_record(&bad, &dst));

  // Wrong magic -> reject
  bad = rec;
  bad.magic = 0x12345678U;
  assert(!settings_unpack_record(&bad, &dst));

  // Wrong version -> reject
  bad = rec;
  bad.version = 99;
  assert(!settings_unpack_record(&bad, &dst));
}

static void test_v1_record_migration_preserves_settings(void) {
  MicaSettingsRecordV1 old;
  memset(&old, 0, sizeof(old));
  old.magic = MICA_PERSIST_MAGIC;
  old.version = MICA_SETTINGS_V1_VER;
  old.data.ui_lang = MicaLangEn;
  old.data.theme = MicaThemeMint;
  old.data.backlight_mode = MicaBacklightSystem;
  old.data.backlight_color = MicaBacklightCyan;
  old.data.idle_exit_sec = 60;
  old.data.quick_launch = MicaQuickLaunchHome;
  old.data.alarm_vibe = MicaVibeMario;
  old.data.timer_vibe = MicaVibeNudge;
  old.data.flags = MICA_CFG_FLAG_STT_READY | MICA_CFG_FLAG_CODEC_ULAW;
  old.checksum = mica_fnv1a_32(&old.data, (uint32_t)sizeof(old.data));

  MicaSettings out;
  assert(settings_unpack_v1_record(&old, &out));
  assert(out.ui_lang == MicaLangEn && out.theme == MicaThemeMint);
  assert(out.backlight_mode == MicaBacklightSystem);
  assert(out.backlight_color == MicaBacklightCyan && out.idle_exit_sec == 60);
  assert(out.quick_launch == MicaQuickLaunchHome);
  assert(out.alarm_vibe == MicaVibeMario && out.timer_vibe == MicaVibeNudge);
  assert(out.reminder_vibe == MicaVibeMario);
  assert(out.flags == old.data.flags);
  assert(out.ring_sound == 1); // Missing v1 field defaults on, without resetting others.
  old.data.idle_exit_sec = 15;
  assert(!settings_unpack_v1_record(&old, &out));
}

static void test_v2_record_merges_vibration_from_alarm(void) {
  MicaSettingsRecordV2 old;
  memset(&old, 0, sizeof(old));
  old.magic = MICA_PERSIST_MAGIC;
  old.version = MICA_SETTINGS_V2_VER;
  old.data.ui_lang = MicaLangEn;
  old.data.theme = MicaThemeSky;
  old.data.idle_exit_sec = 90;
  old.data.alarm_vibe = MicaVibeJackhammer;
  old.data.timer_vibe = MicaVibeNudge;
  old.data.ring_sound = 0;
  old.checksum = mica_fnv1a_32(&old.data, (uint32_t)sizeof(old.data));
  MicaSettings out;
  assert(settings_unpack_v2_record(&old, &out));
  assert(out.reminder_vibe == MicaVibeJackhammer);
  assert(out.alarm_vibe == MicaVibeJackhammer && out.timer_vibe == MicaVibeNudge);
  assert(out.ring_sound == 0 && out.idle_exit_sec == 90);
  assert(out.ui_lang == MicaLangEn && out.theme == MicaThemeSky);
}

static void test_rgb_colors(void) {
  assert(settings_rgb_for_color(MicaBacklightRed, 255) == 0xFF0000U);
  assert(settings_rgb_for_color(MicaBacklightGreen, 255) == 0x00FF00U);
  assert(settings_rgb_for_color(MicaBacklightWhite, 128) == 0x808080U);
  assert(settings_rgb_for_color(MicaBacklightCyan, 255) == 0x00FFFFU);
  assert(settings_rgb_for_color(MicaBacklightAmber, 255) == 0xFF6E00U);
  assert(settings_rgb_for_color(MicaBacklightRed, 0) == 0x000000U);
}

static void test_idle_exit_policy(void) {
  // Standby home top + voice idle + Clay closed -> honors exact configured seconds
  assert(settings_idle_exit_delay_ms(30, true, true, false) == 30000U);
  assert(settings_idle_exit_delay_ms(15, true, true, false) == 15000U);
  assert(settings_idle_exit_delay_ms(60, true, true, false) == 60000U);
  // Setting = 0 (off) -> never arms
  assert(settings_idle_exit_delay_ms(0, true, true, false) == 0U);
  // Any sub-window (list, menu, chat, brief) -> never arms
  assert(settings_idle_exit_delay_ms(30, false, true, false) == 0U);
  // Voice active (recording/probing/transcribing) -> never arms
  assert(settings_idle_exit_delay_ms(30, true, false, false) == 0U);
  // Clay config page open on phone -> never arms
  assert(settings_idle_exit_delay_ms(30, true, true, true) == 0U);
}

int main(void) {
  test_defaults_and_sanitize();
  test_record_pack_unpack();
  test_v1_record_migration_preserves_settings();
  test_v2_record_merges_vibration_from_alarm();
  test_rgb_colors();
  test_idle_exit_policy();
  printf("C host tests passed (settings + persist checksum + rgb + idle-exit policy)\n");
  return 0;
}
