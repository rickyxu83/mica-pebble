#include "settings.h"
#include "log.h"
#include "persist.h"
#include "protocol.h"

#include <string.h>

#define CFG_TAG "CFG"

void settings_defaults(MicaSettings *out) {
  if (!out) {
    return;
  }
  memset(out, 0, sizeof(*out));
  out->ui_lang = MicaLangZh;
  out->theme = MicaThemeLavender;
  out->backlight_mode = MicaBacklightAlwaysOn;
  out->backlight_color = MicaBacklightAmber;
  out->idle_exit_sec = 30;
  out->quick_launch = MicaQuickLaunchConverseTimeout;
  out->alarm_vibe = MicaVibeStandard;
  out->timer_vibe = MicaVibeStandard;
  out->ring_sound = 1;
  out->reminder_vibe = MicaVibeStandard;
  out->flags = MICA_CFG_FLAG_QUIET_LISTEN | MICA_CFG_FLAG_LOCATION_ENABLED;
}

void settings_sanitize(MicaSettings *s) {
  if (!s) {
    return;
  }
  if (s->ui_lang != MicaLangEn && s->ui_lang != MicaLangZh) {
    s->ui_lang = MicaLangZh;
  }
  if (s->theme < MicaThemeLavender || s->theme > MicaThemeMelon) {
    s->theme = MicaThemeLavender;
  }
  if (s->backlight_mode < MicaBacklightAlwaysOn || s->backlight_mode > MicaBacklightOff) {
    s->backlight_mode = MicaBacklightAlwaysOn;
  }
  if (s->backlight_color < MicaBacklightRed || s->backlight_color > MicaBacklightPurple) {
    s->backlight_color = MicaBacklightAmber;
  }
  switch (s->idle_exit_sec) {
    case 0:
    case 30:
    case 60:
    case 90:
    case 120:
    case 180:
      break;
    default:
      s->idle_exit_sec = 30;
      break;
  }
  if (s->quick_launch < MicaQuickLaunchConverseTimeout || s->quick_launch > MicaQuickLaunchHome) {
    s->quick_launch = MicaQuickLaunchConverseTimeout;
  }
  if (s->alarm_vibe < MicaVibeReveille || s->alarm_vibe > MicaVibeStandard) {
    s->alarm_vibe = MicaVibeStandard;
  }
  if (s->timer_vibe < MicaVibeReveille || s->timer_vibe > MicaVibeStandard) {
    s->timer_vibe = MicaVibeStandard;
  }
  s->ring_sound = s->ring_sound ? 1 : 0;
  if (s->reminder_vibe < MicaVibeReveille || s->reminder_vibe > MicaVibeStandard) {
    s->reminder_vibe = MicaVibeStandard;
  }
  s->flags &= (MICA_CFG_FLAG_STT_READY |
               MICA_CFG_FLAG_QUIET_LISTEN |
               MICA_CFG_FLAG_CONFIRM_TRANSCRIPTS |
               MICA_CFG_FLAG_LOCATION_ENABLED |
               MICA_CFG_FLAG_CODEC_ULAW);
}

void settings_pack_record(const MicaSettings *src, MicaSettingsRecord *rec) {
  if (!src || !rec) {
    return;
  }
  memset(rec, 0, sizeof(*rec));
  rec->magic = MICA_PERSIST_MAGIC;
  rec->version = MICA_SETTINGS_VER;
  rec->data = *src;
  settings_sanitize(&rec->data);
  rec->checksum = mica_fnv1a_32(&rec->data, (uint32_t)sizeof(rec->data));
}

bool settings_unpack_record(const MicaSettingsRecord *rec, MicaSettings *out) {
  if (!rec || !out) {
    return false;
  }
  if (rec->magic != MICA_PERSIST_MAGIC || rec->version != MICA_SETTINGS_VER) {
    return false;
  }
  uint32_t expected = mica_fnv1a_32(&rec->data, (uint32_t)sizeof(rec->data));
  if (rec->checksum != expected) {
    return false;
  }
  *out = rec->data;
  settings_sanitize(out);
  return true;
}

bool settings_unpack_v1_record(const MicaSettingsRecordV1 *rec, MicaSettings *out) {
  if (!rec || !out || rec->magic != MICA_PERSIST_MAGIC ||
      rec->version != MICA_SETTINGS_V1_VER) {
    return false;
  }
  uint32_t expected = mica_fnv1a_32(&rec->data, (uint32_t)sizeof(rec->data));
  if (rec->checksum != expected) return false;
  settings_defaults(out);
  out->ui_lang = rec->data.ui_lang;
  out->theme = rec->data.theme;
  out->backlight_mode = rec->data.backlight_mode;
  out->backlight_color = rec->data.backlight_color;
  out->idle_exit_sec = rec->data.idle_exit_sec;
  out->quick_launch = rec->data.quick_launch;
  out->alarm_vibe = rec->data.alarm_vibe;
  out->timer_vibe = rec->data.timer_vibe;
  out->flags = rec->data.flags;
  // v1 has no ring_sound/reminder_vibe fields: preserve old values, default sound
  // on, and use the existing alarm vibration for the merged reminder setting.
  out->reminder_vibe = out->alarm_vibe;
  settings_sanitize(out);
  return true;
}

bool settings_unpack_v2_record(const MicaSettingsRecordV2 *rec, MicaSettings *out) {
  if (!rec || !out || rec->magic != MICA_PERSIST_MAGIC ||
      rec->version != MICA_SETTINGS_V2_VER) {
    return false;
  }
  uint32_t expected = mica_fnv1a_32(&rec->data, (uint32_t)sizeof(rec->data));
  if (rec->checksum != expected) return false;
  settings_defaults(out);
  out->ui_lang = rec->data.ui_lang;
  out->theme = rec->data.theme;
  out->backlight_mode = rec->data.backlight_mode;
  out->backlight_color = rec->data.backlight_color;
  out->idle_exit_sec = rec->data.idle_exit_sec;
  out->quick_launch = rec->data.quick_launch;
  out->alarm_vibe = rec->data.alarm_vibe;
  out->timer_vibe = rec->data.timer_vibe;
  out->flags = rec->data.flags;
  out->ring_sound = rec->data.ring_sound;
  out->reminder_vibe = rec->data.alarm_vibe;
  settings_sanitize(out);
  return true;
}

uint32_t settings_rgb_for_color(MicaBacklightColor color, uint8_t intensity) {
  switch (color) {
    case MicaBacklightRed:
      return ((uint32_t)intensity) << 16;
    case MicaBacklightGreen:
      return ((uint32_t)intensity) << 8;
    case MicaBacklightWhite:
      return (((uint32_t)intensity) << 16) | (((uint32_t)intensity) << 8) | (uint32_t)intensity;
    case MicaBacklightCyan:
      return (((uint32_t)intensity) << 8) | (uint32_t)intensity;
    case MicaBacklightBlue: {
      uint32_t g = ((uint32_t)intensity * 96U) / 255U;
      return (g << 8) | (uint32_t)intensity;
    }
    case MicaBacklightPurple: {
      uint32_t r = ((uint32_t)intensity * 180U) / 255U;
      return (r << 16) | (uint32_t)intensity;
    }
    case MicaBacklightAmber:
    default: {
      uint32_t g = ((uint32_t)intensity * 110U) / 255U;
      return (((uint32_t)intensity) << 16) | (g << 8);
    }
  }
}

uint32_t settings_idle_exit_delay_ms(uint16_t idle_exit_sec,
                                     bool is_home_top,
                                     bool voice_idle,
                                     bool config_open) {
  if (!is_home_top || !voice_idle || config_open || idle_exit_sec == 0) {
    return 0;
  }
  return (uint32_t)idle_exit_sec * 1000U;
}

#ifndef MICA_HOST_TEST
#include "bus.h"

static MicaSettings s_cfg;
static MicaBusHandle s_bus_handle = MICA_BUS_INVALID_HANDLE;
static bool s_bl_applied = false;
static uint8_t s_bl_last_mode = 0;
static uint8_t s_bl_last_color = 0;
static bool s_config_open = false;
static MicaSettingsChangedCb s_change_cb = NULL;
static void *s_change_ctx = NULL;

static void prv_notify_changed(void) {
  if (s_change_cb) {
    s_change_cb(s_change_ctx);
  }
}

static void prv_save(void) {
  MicaSettingsRecord rec;
  settings_pack_record(&s_cfg, &rec);
  int written = persist_write_data(MICA_PERSIST_KEY_SETTINGS, &rec, sizeof(rec));
  if (written != (int)sizeof(rec)) {
    MICA_LOG_W(CFG_TAG, "persist_write_data failed: %d", written);
  }
}

static void prv_purge_legacy_if_needed(void) {
  if (persist_exists(MICA_PERSIST_KEY_SCHEMA) &&
      persist_read_int(MICA_PERSIST_KEY_SCHEMA) == (int)MICA_SCHEMA_VERSION) {
    return;
  }
  int removed = 0;
  for (uint32_t k = MICA_LEGACY_KEY_MIN; k <= MICA_LEGACY_KEY_MAX; ++k) {
    if (persist_exists(k)) {
      persist_delete(k);
      removed++;
    }
  }
  wakeup_cancel_all();
  persist_write_int(MICA_PERSIST_KEY_SCHEMA, (int)MICA_SCHEMA_VERSION);
  MICA_LOG_I(CFG_TAG, "v0.4 first-launch cleanup: removed=%d legacy keys", removed);
}

static void prv_on_will_focus(bool in_focus) {
  if (!in_focus) {
    settings_release_backlight(false);
  }
}

static void prv_on_did_focus(bool in_focus) {
  if (in_focus) {
    settings_apply_backlight(false);
  }
}

static void prv_on_inbox(DictionaryIterator *iter, void *context) {
  (void)context;
  bool cfg_state_changed = false;
  bool cfg_open = false;
  if (bus_read_bool(iter, MESSAGE_KEY_SYS_CONFIG_STATE, &cfg_open)) {
    if (s_config_open != cfg_open) {
      s_config_open = cfg_open;
      cfg_state_changed = true;
    }
    MICA_LOG_I(CFG_TAG, "config_open=%d", (int)s_config_open);
  }

  MicaSettings next = s_cfg;
  bool any_cfg = false;
  uint32_t u = 0;

  if (bus_read_u32(iter, MESSAGE_KEY_CFG_UI_LANG, &u)) { next.ui_lang = (uint8_t)u; any_cfg = true; }
  if (bus_read_u32(iter, MESSAGE_KEY_CFG_THEME, &u)) { next.theme = (uint8_t)u; any_cfg = true; }
  if (bus_read_u32(iter, MESSAGE_KEY_CFG_BACKLIGHT_MODE, &u)) { next.backlight_mode = (uint8_t)u; any_cfg = true; }
  if (bus_read_u32(iter, MESSAGE_KEY_CFG_BACKLIGHT_COLOR, &u)) { next.backlight_color = (uint8_t)u; any_cfg = true; }
  if (bus_read_u32(iter, MESSAGE_KEY_CFG_IDLE_EXIT_SEC, &u)) { next.idle_exit_sec = (uint16_t)u; any_cfg = true; }
  if (bus_read_u32(iter, MESSAGE_KEY_CFG_QUICK_LAUNCH, &u)) { next.quick_launch = (uint8_t)u; any_cfg = true; }
  if (bus_read_u32(iter, MESSAGE_KEY_CFG_ALARM_VIBE, &u)) {
    next.alarm_vibe = (uint8_t)u;
    next.reminder_vibe = (uint8_t)u; // Legacy phone sync migrates alarm value.
    any_cfg = true;
  }
  if (bus_read_u32(iter, MESSAGE_KEY_CFG_TIMER_VIBE, &u)) { next.timer_vibe = (uint8_t)u; any_cfg = true; }
  if (bus_read_u32(iter, MESSAGE_KEY_CFG_REMINDER_VIBE, &u)) {
    next.reminder_vibe = (uint8_t)u;
    any_cfg = true;
  }
  if (bus_read_u32(iter, MESSAGE_KEY_CFG_RING_SOUND, &u)) { next.ring_sound = (uint8_t)u; any_cfg = true; }
  if (bus_read_u32(iter, MESSAGE_KEY_CFG_FLAGS, &u)) { next.flags = (uint16_t)u; any_cfg = true; }

  if (!any_cfg) {
    if (cfg_state_changed) {
      prv_notify_changed();
    }
    return;
  }
  settings_sanitize(&next);
  bool bl_changed = (next.backlight_mode != s_cfg.backlight_mode) ||
                    (next.backlight_color != s_cfg.backlight_color);
  bool changed = (memcmp(&next, &s_cfg, sizeof(s_cfg)) != 0);
  s_cfg = next;
  if (changed) {
    prv_save();
    MICA_LOG_I(CFG_TAG, "synced lang=%u bl=%u/%u idle=%u flags=0x%x",
        (unsigned)s_cfg.ui_lang, (unsigned)s_cfg.backlight_mode,
        (unsigned)s_cfg.backlight_color, (unsigned)s_cfg.idle_exit_sec, (unsigned)s_cfg.flags);
  }
  bool preview = false;
  bus_read_bool(iter, MESSAGE_KEY_CFG_APPLY_PREVIEW, &preview);
  if (bl_changed || preview) {
    if (preview) {
      s_bl_applied = false;
    }
    settings_apply_backlight(preview);
  }
  if (changed || cfg_state_changed) {
    prv_notify_changed();
  }
}

void settings_init(void) {
  prv_purge_legacy_if_needed();
  settings_defaults(&s_cfg);

  MicaSettingsRecord rec;
  bool loaded = false;
  bool loaded_old = false;
  if (persist_exists(MICA_PERSIST_KEY_SETTINGS)) {
    if (persist_read_data(MICA_PERSIST_KEY_SETTINGS, &rec, sizeof(rec)) == (int)sizeof(rec)) {
      loaded = settings_unpack_record(&rec, &s_cfg);
    }
    if (!loaded) {
      MicaSettingsRecordV2 old_v2;
      if (persist_read_data(MICA_PERSIST_KEY_SETTINGS, &old_v2, sizeof(old_v2)) == (int)sizeof(old_v2)) {
        loaded = settings_unpack_v2_record(&old_v2, &s_cfg);
        loaded_old = loaded;
      }
    }
    if (!loaded) {
      MicaSettingsRecordV1 old_rec;
      if (persist_read_data(MICA_PERSIST_KEY_SETTINGS, &old_rec, sizeof(old_rec)) == (int)sizeof(old_rec)) {
        loaded = settings_unpack_v1_record(&old_rec, &s_cfg);
        loaded_old = loaded;
      }
    }
    if (!loaded) {
      MICA_LOG_W(CFG_TAG, "settings record corrupt; restoring defaults");
      settings_defaults(&s_cfg);
      prv_save();
    } else if (loaded_old) {
      MICA_LOG_I(CFG_TAG, "migrated legacy settings -> v3; reminder_vibe=alarm");
      prv_save();
    }
  } else {
    prv_save();
  }

  s_bus_handle = bus_register_inbox(prv_on_inbox, NULL);
  app_focus_service_subscribe_handlers((AppFocusHandlers) {
    .will_focus = prv_on_will_focus,
    .did_focus = prv_on_did_focus,
  });
  settings_apply_backlight(false);
}

void settings_deinit(void) {
  app_focus_service_unsubscribe();
  settings_release_backlight(true);
  bus_unregister_inbox(s_bus_handle);
  s_bus_handle = MICA_BUS_INVALID_HANDLE;
}

const MicaSettings *settings_get(void) {
  return &s_cfg;
}

bool settings_is_zh(void) {
  return s_cfg.ui_lang == MicaLangZh;
}

bool settings_is_stt_ready(void) {
  return (s_cfg.flags & MICA_CFG_FLAG_STT_READY) != 0;
}

bool settings_is_quiet_listen(void) {
  return (s_cfg.flags & MICA_CFG_FLAG_QUIET_LISTEN) != 0;
}

bool settings_use_ulaw_codec(void) {
  return (s_cfg.flags & MICA_CFG_FLAG_CODEC_ULAW) != 0;
}

bool settings_is_config_open(void) {
  return s_config_open;
}

void settings_clear_config_open(void) {
  if (s_config_open) {
    s_config_open = false;
    prv_notify_changed();
  }
}

void settings_set_change_cb(MicaSettingsChangedCb cb, void *ctx) {
  s_change_cb = cb;
  s_change_ctx = ctx;
}

void settings_apply_backlight(bool preview_interaction) {
  uint8_t mode = s_cfg.backlight_mode;
  uint8_t color = s_cfg.backlight_color;
  uint32_t rgb = settings_rgb_for_color((MicaBacklightColor)color, 255);
  bool log_change = (!s_bl_applied || mode != s_bl_last_mode || color != s_bl_last_color);
  s_bl_applied = true;
  s_bl_last_mode = mode;
  s_bl_last_color = color;

  light_set_color_rgb888(rgb);
  if (mode == MicaBacklightAlwaysOn) {
    light_enable(true);
  } else if (mode == MicaBacklightSystem) {
    light_enable(false);
    if (preview_interaction) {
      light_enable_interaction();
    }
  } else {
    light_enable(false);
  }
  if (log_change) {
    MICA_LOG_D(CFG_TAG, "backlight mode=%u color=%u rgb=0x%06lx",
        (unsigned)mode, (unsigned)color, (unsigned long)rgb);
  }
}

void settings_apply_recording_backlight(uint8_t intensity, bool enable_now) {
  if (s_cfg.backlight_mode == MicaBacklightOff) {
    return;
  }
  uint32_t rgb = settings_rgb_for_color((MicaBacklightColor)s_cfg.backlight_color, intensity);
  light_set_color_rgb888(rgb);
  if (enable_now) {
    light_enable(true);
  }
}

void settings_release_backlight(bool reset_system_color) {
  s_bl_applied = false;
  light_enable(false);
  if (reset_system_color) {
    light_set_system_color();
  }
}
#endif
