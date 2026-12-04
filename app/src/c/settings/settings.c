/*
 * Copyright 2025 Google LLC
 * Modified in 2026 for Mica.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

#include "settings.h"
#include <pebble.h>
#include <pebble-events/pebble-events.h>
#include <string.h>

#include "../util/logging.h"
#include "../util/persist_keys.h"

static EventHandle s_event_handle;
static char s_assistant_runtime[16];

static void prv_app_message_handler(DictionaryIterator *iter, void *context);

void settings_init() {
  s_event_handle = events_app_message_register_inbox_received(prv_app_message_handler, NULL);
}

void settings_deinit() {
  events_app_message_unsubscribe(s_event_handle);
}

QuickLaunchBehaviour settings_get_quick_launch_behaviour() {
  int result = persist_read_int(PERSIST_KEY_QUICK_LAUNCH_BEHAVIOUR);
  if (result == 0) {
    return QuickLaunchBehaviourConverseWithTimeout;
  }
  return result;
}

VibePatternSetting settings_get_alarm_vibe_pattern() {
  int result = persist_read_int(PERSIST_KEY_ALARM_VIBE_PATTERN);
  if (result == 0) {
    return VibePatternSettingStandard;
  }
  return result;
}

VibePatternSetting settings_get_timer_vibe_pattern() {
  int result = persist_read_int(PERSIST_KEY_TIMER_VIBE_PATTERN);
  if (result == 0) {
    return VibePatternSettingStandard;
  }
  return result;
}

ThemeColour settings_get_theme_colour() {
  int result = persist_read_int(PERSIST_KEY_THEME_COLOUR);
  if (result < ThemeColourLavender || result > ThemeColourMelon) {
    return ThemeColourLavender;
  }
  return result;
}

RecBacklightColor settings_get_rec_backlight_color() {
  int result = persist_read_int(PERSIST_KEY_REC_BACKLIGHT_COLOR);
  if (result < RecBacklightColorRed || result > RecBacklightColorAmber) {
    return RecBacklightColorRed;
  }
  return result;
}

void settings_apply_backlight_color(uint8_t intensity) {
#ifdef PBL_RGB_BACKLIGHT
  uint32_t rgb = 0;
  switch (settings_get_rec_backlight_color()) {
    case RecBacklightColorGreen:
      rgb = ((uint32_t)intensity) << 8;
      break;
    case RecBacklightColorAmber: {
      uint32_t green = ((uint32_t)intensity * 110U) / 255U;
      rgb = (((uint32_t)intensity) << 16) | (green << 8);
      break;
    }
    case RecBacklightColorRed:
    default:
      rgb = ((uint32_t)intensity) << 16;
      break;
  }
  light_set_color_rgb888(rgb);
#else
  (void)intensity;
#endif
}

int settings_get_idle_exit_timeout() {
  // Default ON at 30 s: the firmware's own app idle timeout does not
  // fire while Mica is in the foreground on the owner's watch (it does
  // fire in system apps such as Timeline), so the app implements the
  // return-to-watchface itself.
  if (!persist_exists(PERSIST_KEY_IDLE_EXIT_TIMEOUT)) {
    return 30;
  }
  const int result = persist_read_int(PERSIST_KEY_IDLE_EXIT_TIMEOUT);
  switch (result) {
    case 0:
    case 15:
    case 20:
    case 30:
    case 60:
      return result;
    default:
      return 30;
  }
}

bool settings_get_should_confirm_transcripts() {
  // the default is false, so we don't have to check whether it exists.
  return persist_read_bool(PERSIST_KEY_CONFIRM_TRANSCRIPTS);
}

bool settings_get_use_system_cjk_font() {
  return persist_read_bool(PERSIST_KEY_USE_SYSTEM_CJK_FONT);
}

bool settings_get_quiet_listen() {
  // Default ON: dictation is Mica's main input and a single notification
  // popup aborts it, so hold notifications back while dictating unless
  // the user turned this off in settings.
  if (!persist_exists(PERSIST_KEY_QUIET_LISTEN)) {
    return true;
  }
  return persist_read_bool(PERSIST_KEY_QUIET_LISTEN);
}

bool settings_get_stt_enabled() {
  // Default OFF: raw mic streaming is used only when the phone confirms
  // a Whisper-compatible STT endpoint is configured.
  return persist_read_bool(PERSIST_KEY_STT_ENABLED);
}

int settings_get_ui_language() {
  if (!persist_exists(PERSIST_KEY_UI_LANGUAGE)) {
    return 1;
  }
  return persist_read_int(PERSIST_KEY_UI_LANGUAGE) == 0 ? 0 : 1;
}

const char* settings_get_assistant_runtime() {
  if (persist_exists(PERSIST_KEY_ASSISTANT_RUNTIME)) {
    persist_read_string(PERSIST_KEY_ASSISTANT_RUNTIME, s_assistant_runtime, sizeof(s_assistant_runtime));
    s_assistant_runtime[sizeof(s_assistant_runtime) - 1] = '\0';
    return s_assistant_runtime;
  }
  return "companionless";
}

static bool prv_tuple_as_bool(const Tuple *tuple) {
  if (!tuple) {
    return false;
  }
  if (tuple->type == TUPLE_CSTRING) {
    const char *s = tuple->value->cstring;
    return s[0] != '\0' && strcmp(s, "0") != 0;
  }
  if (tuple->length == 1) {
    return tuple->value->uint8 != 0;
  }
  if (tuple->length == 2) {
    return tuple->value->uint16 != 0;
  }
  return tuple->value->uint32 != 0;
}

bool settings_sync_stt_enabled_from_iter(DictionaryIterator *iter) {
  if (!iter) {
    return false;
  }
  Tuple *tuple = dict_find(iter, MESSAGE_KEY_STT_ENABLED);
  if (!tuple) {
    return false;
  }
  bool enabled = prv_tuple_as_bool(tuple);
  persist_write_bool(PERSIST_KEY_STT_ENABLED, enabled);
  BOBBY_LOG(APP_LOG_LEVEL_INFO, "Settings synced: STT_ENABLED=%d", (int)enabled);
  return true;
}

static void prv_app_message_handler(DictionaryIterator *iter, void *context) {
  for (Tuple *tuple = dict_read_first(iter); tuple; tuple = dict_read_next(iter)) {
    if (tuple->key == MESSAGE_KEY_QUICK_LAUNCH_BEHAVIOUR && tuple->type == TUPLE_CSTRING) {
      int value = atoi(tuple->value->cstring);
      persist_write_int(PERSIST_KEY_QUICK_LAUNCH_BEHAVIOUR, value);
    } else if (tuple->key == MESSAGE_KEY_ALARM_VIBE_PATTERN && tuple->type == TUPLE_CSTRING) {
      persist_write_int(PERSIST_KEY_ALARM_VIBE_PATTERN, atoi(tuple->value->cstring));
    } else if (tuple->key == MESSAGE_KEY_TIMER_VIBE_PATTERN && tuple->type == TUPLE_CSTRING) {
      persist_write_int(PERSIST_KEY_TIMER_VIBE_PATTERN, atoi(tuple->value->cstring));
    } else if (tuple->key == MESSAGE_KEY_CONFIRM_TRANSCRIPTS) {
      persist_write_bool(PERSIST_KEY_CONFIRM_TRANSCRIPTS, tuple->value->int8);
    } else if (tuple->key == MESSAGE_KEY_USE_SYSTEM_CJK_FONT) {
      // Applied on next launch so custom fonts reload consistently.
      persist_write_bool(PERSIST_KEY_USE_SYSTEM_CJK_FONT, tuple->value->int8);
    } else if (tuple->key == MESSAGE_KEY_THEME_COLOUR && tuple->type == TUPLE_CSTRING) {
      persist_write_int(PERSIST_KEY_THEME_COLOUR, atoi(tuple->value->cstring));
    } else if (tuple->key == MESSAGE_KEY_REC_BACKLIGHT_COLOR) {
      int value = tuple->type == TUPLE_CSTRING ? atoi(tuple->value->cstring) : (int)tuple->value->int32;
      persist_write_int(PERSIST_KEY_REC_BACKLIGHT_COLOR, value);
      settings_apply_backlight_color(255);
      light_enable_interaction();
    } else if (tuple->key == MESSAGE_KEY_IDLE_EXIT_TIMEOUT && tuple->type == TUPLE_CSTRING) {
      persist_write_int(PERSIST_KEY_IDLE_EXIT_TIMEOUT, atoi(tuple->value->cstring));
    } else if (tuple->key == MESSAGE_KEY_QUIET_LISTEN) {
      persist_write_bool(PERSIST_KEY_QUIET_LISTEN, tuple->value->int8);
    } else if (tuple->key == MESSAGE_KEY_STT_ENABLED) {
      bool enabled = prv_tuple_as_bool(tuple);
      persist_write_bool(PERSIST_KEY_STT_ENABLED, enabled);
      BOBBY_LOG(APP_LOG_LEVEL_INFO, "Settings updated: STT_ENABLED=%d", (int)enabled);
    } else if (tuple->key == MESSAGE_KEY_UI_LANGUAGE && tuple->type == TUPLE_CSTRING) {
      // Applied on the next app launch so custom fonts reload consistently.
      persist_write_int(PERSIST_KEY_UI_LANGUAGE, atoi(tuple->value->cstring));
    } else if (tuple->key == MESSAGE_KEY_ASSISTANT_RUNTIME && tuple->type == TUPLE_CSTRING) {
      persist_write_string(PERSIST_KEY_ASSISTANT_RUNTIME, tuple->value->cstring);
    }
  }
}
