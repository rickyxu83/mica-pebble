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

#include <pebble.h>
#include <pebble-events/pebble-events.h>
#include <stdio.h>
#include <string.h>

#include "root_window.h"
#include "settings/settings.h"
#include "converse/session_window.h"
#include "menus/root_menu.h"
#include "menus/alarm_menu.h"
#include "menus/reminders_menu.h"
#include "util/logging.h"
#include "util/mic_adpcm.h"
#include "util/style.h"
#include "util/transition.h"
#include "util/time.h"
#include "util/i18n.h"
#include "util/fonts.h"
#include "util/memory/malloc.h"
#include "util/memory/sdk.h"
#include "vibes/haptic_feedback.h"

#define ROOT_TOUCH_TAP_MAX_MS 300
#define ROOT_TOUCH_TAP_MAX_DISTANCE_PX 12
#define ROOT_LONG_PRESS_PTT_MS 350
#define ROOT_STT_CHECK_TIMEOUT_MS 1200
#define ROOT_WATCH_READY_RETRY_MS 1000
#define ROOT_MIC_MAX_DURATION_SEC 15
#define ROOT_STT_TIMEOUT_MS 30000
#define ROOT_LEVEL_TICK_MS 85
#define ROOT_LEVEL_STALE_MS 950
#define ROOT_STANDBY_ANIM_MS 600
#define ROOT_STT_SCAN_MS 180
#define ROOT_NOTICE_MS 2500
#define ROOT_BACKLIGHT_MIN 96
#define ROOT_BACKLIGHT_MAX 255
#define ROOT_BACKLIGHT_INIT 96
#define ROOT_BACKLIGHT_MAX_STEP 20

typedef enum {
  RadioChannelAlarms = 0,    // CH-01: Alarms
  RadioChannelTimers,        // CH-02: Timers
  RadioChannelReminders,     // CH-03: Reminders
  RadioChannelBrief,         // CH-04: Daily Brief
  RadioChannelMenu,          // CH-05: Full Menu
  RADIO_CHANNEL_COUNT
} RadioChannel;

typedef enum {
  VoiceIdle = 0,
  VoiceRecording,
  VoiceTranscribing,
} RootVoiceState;

struct RootWindow {
  Window *window;
  Layer *panel_layer;
  AppTimer *idle_exit_timer;
  AppTimer *standby_anim_timer;
  AppTimer *notice_timer;
  EventHandle tick_handle;
  EventHandle app_message_handle;
  EventHandle conn_handle;
  bool unobstructed_subscribed;
  bool touch_subscribed;
  bool touch_tracking;
  bool touch_moved_too_far;
  uint64_t touch_down_time_ms;
  int16_t touch_down_x;
  int16_t touch_down_y;
  bool bt_connected;
  bool cobble_warning;
  uint8_t selected_channel;
  uint8_t standby_phase;
  uint8_t stt_scan_pos;
  int8_t stt_scan_dir;
  char time_string[8];
  char next_alarm_time[12];
  bool has_next_alarm;
  char notice_text[40];

  // In-place Walkie-Talkie PTT state (no window switch while recording/STT)
  RootVoiceState voice_state;
  bool ptt_checking_stt;
  bool ptt_preroll_active;
  uint32_t ptt_preroll_round;
  bool pending_dictation_push;
  bool stt_synced_this_appear;
  bool mic_using_adpcm;
  bool mic_cancelled;
  uint32_t mic_round;
  uint8_t mic_elapsed_sec;
  uint8_t mic_level_target;
  uint16_t mic_level_env_q8;
  uint8_t mic_peak_hold;
  uint8_t mic_peak_hold_ticks;
  uint8_t mic_backlight_level;
  uint8_t mic_ui_shade;
  uint64_t mic_level_last_rx_ms;
  AppTimer *ptt_check_timer;
  AppTimer *watch_ready_timer;
  AppTimer *mic_sec_timer;
  AppTimer *mic_level_timer;
  AppTimer *stt_timeout_timer;
  AppTimer *push_session_timer;
  char *pending_prompt;
};

static void prv_window_load(Window *window);
static void prv_window_appear(Window *window);
static void prv_window_disappear(Window *window);
static void prv_click_config_provider(void *context);
static void prv_up_clicked(ClickRecognizerRef recognizer, void *context);
static void prv_down_clicked(ClickRecognizerRef recognizer, void *context);
static void prv_select_clicked(ClickRecognizerRef recognizer, void *context);
static void prv_select_long_clicked(ClickRecognizerRef recognizer, void *context);
static void prv_back_clicked(ClickRecognizerRef recognizer, void *context);
static void prv_time_changed(struct tm *tick_time, TimeUnits time_changed, void *context);
static void prv_connection_changed(bool connected, void *context);
static void prv_app_message_handler(DictionaryIterator *iter, void *context);
static void prv_send_watch_ready(void);
static void prv_touch_event_handler(const TouchEvent *event, void *context);
static void prv_update_next_alarm(RootWindow *rw);
static void prv_panel_update_proc(Layer *layer, GContext *ctx);
static void prv_idle_exit_arm(RootWindow *rw);
static void prv_idle_exit_cancel(RootWindow *rw);
static void prv_standby_anim_start(RootWindow *rw);
static void prv_standby_anim_stop(RootWindow *rw);
static void prv_activate_channel(RootWindow *rw, uint8_t ch);
static void prv_step_channel(RootWindow *rw, int delta);
static void prv_start_inplace_ptt(RootWindow *rw);
static void prv_start_inplace_ptt_resolved(RootWindow *rw, bool defer_session_push);
static void prv_cancel_ptt_check(RootWindow *rw, bool discard_preroll);
static void prv_finish_inplace_ptt(RootWindow *rw);
static void prv_cancel_inplace_ptt(RootWindow *rw, bool notify_phone);

RootWindow *root_window_create(void) {
  RootWindow *rw = bmalloc(sizeof(RootWindow));
  memset(rw, 0, sizeof(RootWindow));
  rw->window = bwindow_create();
  window_set_window_handlers(rw->window, (WindowHandlers) {
    .load = prv_window_load,
    .appear = prv_window_appear,
    .disappear = prv_window_disappear,
  });
  window_set_user_data(rw->window, rw);
  return rw;
}

void root_window_push(RootWindow *window) {
  mica_animate_window_push(window->window);
}

void root_window_destroy(RootWindow *window) {
  settings_release_backlight(true);
  window_destroy(window->window);
  free(window);
}

Window *root_window_get_window(RootWindow *window) {
  return window->window;
}

static uint64_t prv_now_ms(void) {
  time_t seconds;
  uint16_t milliseconds;
  time_ms(&seconds, &milliseconds);
  return ((uint64_t)(uint32_t)seconds * 1000) + milliseconds;
}

static void prv_set_rec_backlight(uint8_t intensity, bool enable_now) {
  if (intensity < ROOT_BACKLIGHT_MIN) {
    intensity = ROOT_BACKLIGHT_MIN;
  }
  settings_apply_recording_backlight(intensity, enable_now);
}

static void prv_restore_backlight(bool keep_lit) {
  settings_apply_backlight_state(keep_lit);
}

static GColor prv_surface_color(const RootWindow *rw) {
  if (rw->cobble_warning) {
    return COLOR_FALLBACK(GColorRed, GColorDarkGray);
  }
  if (rw->voice_state == VoiceRecording && rw->mic_ui_shade >= 1) {
    return GColorWhite;
  }
  return COLOR_FALLBACK(GColorLightGray, GColorWhite);
}

static bool prv_touch_is_tap_distance(int16_t dx, int16_t dy) {
  const int32_t distance_sq = (int32_t)dx * dx + (int32_t)dy * dy;
  return distance_sq < ROOT_TOUCH_TAP_MAX_DISTANCE_PX *
      ROOT_TOUCH_TAP_MAX_DISTANCE_PX;
}

static void prv_radio_detent_click(void) {
  static const uint32_t s_detent_seg[] = {15};
  const VibePattern pat = { .durations = s_detent_seg, .num_segments = 1 };
  vibes_enqueue_custom_pattern(pat);
}

static void prv_notice_timer_cb(void *context) {
  RootWindow *rw = context;
  rw->notice_timer = NULL;
  rw->notice_text[0] = '\0';
  if (rw->panel_layer) {
    layer_mark_dirty(rw->panel_layer);
  }
}

static void prv_show_notice(RootWindow *rw, const char *msg) {
  if (!rw) {
    return;
  }
  if (rw->notice_timer) {
    app_timer_cancel(rw->notice_timer);
    rw->notice_timer = NULL;
  }
  if (msg && msg[0]) {
    snprintf(rw->notice_text, sizeof(rw->notice_text), "%s", msg);
    rw->notice_timer = app_timer_register(ROOT_NOTICE_MS, prv_notice_timer_cb, rw);
  } else {
    rw->notice_text[0] = '\0';
  }
  if (rw->panel_layer) {
    layer_mark_dirty(rw->panel_layer);
  }
}

static void prv_send_stt_cancel(void) {
  DictionaryIterator *iter;
  if (app_message_outbox_begin(&iter) == APP_MSG_OK && iter) {
    dict_write_uint8(iter, MESSAGE_KEY_STT_CANCEL, 1);
    app_message_outbox_send();
  }
}

static void prv_cancel_mic_timers(RootWindow *rw) {
  if (rw->mic_sec_timer) {
    app_timer_cancel(rw->mic_sec_timer);
    rw->mic_sec_timer = NULL;
  }
  if (rw->mic_level_timer) {
    app_timer_cancel(rw->mic_level_timer);
    rw->mic_level_timer = NULL;
  }
  if (rw->stt_timeout_timer) {
    app_timer_cancel(rw->stt_timeout_timer);
    rw->stt_timeout_timer = NULL;
  }
}

static void prv_unobstructed_change(AnimationProgress progress, void *context) {
  (void)progress;
  RootWindow *rw = context;
  if (rw && rw->panel_layer) {
    layer_mark_dirty(rw->panel_layer);
  }
}

static void prv_unobstructed_did_change(void *context) {
  RootWindow *rw = context;
  if (rw && rw->panel_layer) {
    layer_mark_dirty(rw->panel_layer);
  }
}

static void prv_touch_event_handler(const TouchEvent *event, void *context) {
  RootWindow *rw = context;
  if (!event || !rw || !rw->touch_subscribed) {
    return;
  }
  if (event->non_navigational || window_stack_get_top_window() != rw->window) {
    rw->touch_tracking = false;
    return;
  }
  // Ignore touch during active recording/transcribing/probe wait (match test42 guard).
  if (rw->voice_state != VoiceIdle || rw->ptt_checking_stt) {
    rw->touch_tracking = false;
    return;
  }

  switch (event->type) {
    case TouchEvent_Touchdown:
      rw->touch_tracking = true;
      rw->touch_moved_too_far = false;
      rw->touch_down_time_ms = prv_now_ms();
      rw->touch_down_x = event->x;
      rw->touch_down_y = event->y;
      break;
    case TouchEvent_PositionUpdate:
      if (rw->touch_tracking &&
          !prv_touch_is_tap_distance(event->x - rw->touch_down_x,
              event->y - rw->touch_down_y)) {
        rw->touch_moved_too_far = true;
      }
      break;
    case TouchEvent_Liftoff: {
      const bool is_tap = rw->touch_tracking && !rw->touch_moved_too_far &&
          prv_now_ms() - rw->touch_down_time_ms <= ROOT_TOUCH_TAP_MAX_MS &&
          prv_touch_is_tap_distance(event->x - rw->touch_down_x,
              event->y - rw->touch_down_y);
      rw->touch_tracking = false;
      if (is_tap) {
        const GRect bounds = layer_get_bounds(window_get_root_layer(rw->window));
        if (rw->touch_down_y >= 60 && rw->touch_down_y < bounds.size.h - 46 &&
            rw->touch_down_x < 46) {
          prv_step_channel(rw, -1);
        } else if (rw->touch_down_y >= 60 && rw->touch_down_y < bounds.size.h - 46 &&
            rw->touch_down_x > bounds.size.w - 46) {
          prv_step_channel(rw, 1);
        } else {
          prv_activate_channel(rw, rw->selected_channel);
        }
      }
      break;
    }
  }
}

static void prv_window_load(Window *window) {
  (void)window;
}

static void prv_idle_exit_fired(void *context) {
  RootWindow *rw = context;
  rw->idle_exit_timer = NULL;
  if (rw->voice_state == VoiceIdle) {
    window_stack_pop_all(false);
  }
}

static void prv_idle_exit_cancel(RootWindow *rw) {
  if (rw->idle_exit_timer) {
    app_timer_cancel(rw->idle_exit_timer);
    rw->idle_exit_timer = NULL;
  }
}

static void prv_idle_exit_arm(RootWindow *rw) {
  prv_idle_exit_cancel(rw);
  if (rw->voice_state != VoiceIdle) {
    return;
  }
  const int seconds = settings_get_idle_exit_timeout();
  if (seconds > 0) {
    rw->idle_exit_timer = app_timer_register(seconds * 1000,
        prv_idle_exit_fired, rw);
  }
}

static void prv_standby_anim_tick(void *context) {
  RootWindow *rw = context;
  rw->standby_anim_timer = NULL;
  if (!rw || !rw->panel_layer) {
    return;
  }
  if (rw->voice_state == VoiceIdle) {
    rw->standby_phase = (uint8_t)((rw->standby_phase + 1) % 12);
    layer_mark_dirty(rw->panel_layer);
    rw->standby_anim_timer = app_timer_register(ROOT_STANDBY_ANIM_MS, prv_standby_anim_tick, rw);
  } else if (rw->voice_state == VoiceTranscribing) {
    int next = (int)rw->stt_scan_pos + (int)rw->stt_scan_dir;
    if (next >= 12) {
      next = 12;
      rw->stt_scan_dir = -1;
    } else if (next <= 0) {
      next = 0;
      rw->stt_scan_dir = 1;
    }
    rw->stt_scan_pos = (uint8_t)next;
    layer_mark_dirty(rw->panel_layer);
    rw->standby_anim_timer = app_timer_register(ROOT_STT_SCAN_MS, prv_standby_anim_tick, rw);
  }
}

static void prv_standby_anim_stop(RootWindow *rw) {
  if (rw->standby_anim_timer) {
    app_timer_cancel(rw->standby_anim_timer);
    rw->standby_anim_timer = NULL;
  }
}

static void prv_standby_anim_start(RootWindow *rw) {
  prv_standby_anim_stop(rw);
  if (rw->voice_state == VoiceIdle) {
    rw->standby_anim_timer = app_timer_register(ROOT_STANDBY_ANIM_MS, prv_standby_anim_tick, rw);
  } else if (rw->voice_state == VoiceTranscribing) {
    rw->stt_scan_pos = 0;
    rw->stt_scan_dir = 1;
    rw->standby_anim_timer = app_timer_register(ROOT_STT_SCAN_MS, prv_standby_anim_tick, rw);
  }
}

static void prv_watch_ready_retry_cb(void *context) {
  RootWindow *rw = context;
  rw->watch_ready_timer = NULL;
  if (!rw || rw->stt_synced_this_appear || rw->voice_state != VoiceIdle) {
    return;
  }
  prv_send_watch_ready();
}

static void prv_window_appear(Window *window) {
  RootWindow *rw = window_get_user_data(window);
  Layer *root_layer = window_get_root_layer(rw->window);
  GRect bounds = layer_get_bounds(root_layer);

  rw->voice_state = VoiceIdle;
  rw->ptt_checking_stt = false;
  rw->ptt_preroll_active = false;
  rw->ptt_preroll_round = 0;
  rw->pending_dictation_push = false;
  rw->stt_synced_this_appear = false;
  rw->mic_using_adpcm = false;
  rw->mic_cancelled = false;
  rw->mic_ui_shade = 0;
  rw->notice_text[0] = '\0';

  window_set_background_color(rw->window, prv_surface_color(rw));
  settings_apply_backlight_state(false);

  rw->bt_connected = connection_service_peek_pebble_app_connection();
  rw->panel_layer = blayer_create(bounds);
  layer_set_update_proc(rw->panel_layer, prv_panel_update_proc);
  layer_add_child(root_layer, rw->panel_layer);

  window_set_click_config_provider_with_context(rw->window, prv_click_config_provider, rw);

  if (!rw->unobstructed_subscribed) {
    UnobstructedAreaHandlers u_handlers = {
      .change = prv_unobstructed_change,
      .did_change = prv_unobstructed_did_change,
    };
    unobstructed_area_service_subscribe(u_handlers, rw);
    rw->unobstructed_subscribed = true;
  }
  if (!rw->tick_handle) {
    rw->tick_handle = events_tick_timer_service_subscribe_context(MINUTE_UNIT, prv_time_changed, rw);
    time_t now = time(NULL);
    prv_time_changed(localtime(&now), MINUTE_UNIT, rw);
  }
  if (!rw->conn_handle) {
    rw->conn_handle = events_connection_service_subscribe_context(
        (EventConnectionHandlers) {
          .pebble_app_connection_handler = prv_connection_changed,
          .pebblekit_connection_handler = NULL,
        }, rw);
  }
  if (!rw->app_message_handle) {
    rw->app_message_handle = events_app_message_register_inbox_received(prv_app_message_handler, rw);
  }
  prv_send_watch_ready();
  if (rw->watch_ready_timer) {
    app_timer_cancel(rw->watch_ready_timer);
  }
  rw->watch_ready_timer = app_timer_register(ROOT_WATCH_READY_RETRY_MS, prv_watch_ready_retry_cb, rw);
  if (!rw->touch_subscribed) {
    touch_service_subscribe(prv_touch_event_handler, rw);
    rw->touch_subscribed = true;
  }
  prv_idle_exit_arm(rw);
  prv_standby_anim_start(rw);
  layer_mark_dirty(rw->panel_layer);
}

static void prv_deferred_push_session_cb(void *context) {
  RootWindow *rw = context;
  rw->push_session_timer = NULL;
  if (!rw) {
    return;
  }
  if (rw->pending_prompt) {
    char *prompt = rw->pending_prompt;
    rw->pending_prompt = NULL;
    rw->pending_dictation_push = false;
    session_window_push(0, prompt);
    free(prompt);
    return;
  }
  if (rw->pending_dictation_push) {
    rw->pending_dictation_push = false;
    session_window_push(0, NULL);
  }
}

static void prv_window_disappear(Window *window) {
  RootWindow *rw = window_get_user_data(window);
  prv_cancel_ptt_check(rw, true);
  if (rw->watch_ready_timer) {
    app_timer_cancel(rw->watch_ready_timer);
    rw->watch_ready_timer = NULL;
  }
  rw->pending_dictation_push = false;
  if (rw->push_session_timer) {
    app_timer_cancel(rw->push_session_timer);
    rw->push_session_timer = NULL;
  }
  if (rw->pending_prompt) {
    free(rw->pending_prompt);
    rw->pending_prompt = NULL;
  }
  if (rw->voice_state != VoiceIdle) {
    prv_cancel_inplace_ptt(rw, true);
  } else {
    prv_restore_backlight(false);
  }
  prv_standby_anim_stop(rw);
  if (rw->notice_timer) {
    app_timer_cancel(rw->notice_timer);
    rw->notice_timer = NULL;
  }
  if (rw->unobstructed_subscribed) {
    unobstructed_area_service_unsubscribe();
    rw->unobstructed_subscribed = false;
  }
  if (rw->touch_subscribed) {
    touch_service_unsubscribe();
    rw->touch_subscribed = false;
  }
  rw->touch_tracking = false;
  prv_idle_exit_cancel(rw);
  if (rw->tick_handle) {
    events_tick_timer_service_unsubscribe(rw->tick_handle);
    rw->tick_handle = NULL;
  }
  if (rw->conn_handle) {
    events_connection_service_unsubscribe(rw->conn_handle);
    rw->conn_handle = NULL;
  }
  if (rw->app_message_handle) {
    events_app_message_unsubscribe(rw->app_message_handle);
    rw->app_message_handle = NULL;
  }
  mica_transition_cancel_for_window(rw->window);
  if (rw->panel_layer) {
    layer_destroy(rw->panel_layer);
    rw->panel_layer = NULL;
  }
}

// --- In-place Walkie-Talkie PTT Engine (on RootWindow, zero page switch) ---

static void prv_mic_level_tick_cb(void *context) {
  RootWindow *rw = context;
  rw->mic_level_timer = NULL;
  if (!rw || rw->voice_state != VoiceRecording) {
    return;
  }
  uint64_t now = prv_now_ms();
  if (rw->mic_level_last_rx_ms > 0 && now >= rw->mic_level_last_rx_ms &&
      (now - rw->mic_level_last_rx_ms) > ROOT_LEVEL_STALE_MS) {
    if (rw->mic_level_target > 40) {
      rw->mic_level_target -= 40;
    } else {
      rw->mic_level_target = 0;
    }
  }

  int32_t target_q8 = ((int32_t)rw->mic_level_target) << 8;
  int32_t cur_q8 = (int32_t)rw->mic_level_env_q8;
  int32_t diff_q8 = target_q8 - cur_q8;
  int32_t step_q8;
  if (diff_q8 > 0) {
    step_q8 = (diff_q8 * 192) >> 8;
    if (step_q8 > (80 << 8)) {
      step_q8 = 80 << 8;
    } else if (step_q8 == 0) {
      step_q8 = diff_q8;
    }
  } else if (diff_q8 < 0) {
    step_q8 = (diff_q8 * 115) >> 8;
    if (step_q8 < -(46 << 8)) {
      step_q8 = -(46 << 8);
    } else if (step_q8 == 0) {
      step_q8 = diff_q8;
    }
  } else {
    step_q8 = 0;
  }
  int32_t next_q8 = cur_q8 + step_q8;
  if (next_q8 < 0) next_q8 = 0;
  else if (next_q8 > (255 << 8)) next_q8 = 255 << 8;
  uint8_t prev_env = (uint8_t)(cur_q8 >> 8);
  rw->mic_level_env_q8 = (uint16_t)next_q8;
  uint8_t env = (uint8_t)(next_q8 >> 8);

  uint8_t prev_peak = rw->mic_peak_hold;
  if (env >= rw->mic_peak_hold) {
    rw->mic_peak_hold = env;
    rw->mic_peak_hold_ticks = 3;
  } else if (rw->mic_peak_hold_ticks > 0) {
    rw->mic_peak_hold_ticks--;
  } else if (rw->mic_peak_hold > 14) {
    rw->mic_peak_hold -= 14;
  } else {
    rw->mic_peak_hold = 0;
  }
  bool meter_changed = (env != prev_env) || (rw->mic_peak_hold != prev_peak);

  uint8_t desired_level = (uint8_t)(ROOT_BACKLIGHT_MIN +
      (((uint32_t)(ROOT_BACKLIGHT_MAX - ROOT_BACKLIGHT_MIN) * env) / 255));
  int16_t level_delta = (int16_t)desired_level - (int16_t)rw->mic_backlight_level;
  if (level_delta >= 4 || level_delta <= -4) {
    int16_t step = level_delta;
    if (step > ROOT_BACKLIGHT_MAX_STEP) step = ROOT_BACKLIGHT_MAX_STEP;
    else if (step < -ROOT_BACKLIGHT_MAX_STEP) step = -ROOT_BACKLIGHT_MAX_STEP;
    rw->mic_backlight_level = (uint8_t)((int16_t)rw->mic_backlight_level + step);
    prv_set_rec_backlight(rw->mic_backlight_level, false);
  }

  uint8_t new_shade = rw->mic_ui_shade;
  if (new_shade == 0 && env >= 68) {
    new_shade = 1;
  } else if (new_shade != 0 && env <= 28) {
    new_shade = 0;
  }
  bool shade_changed = (new_shade != rw->mic_ui_shade);
  if (shade_changed) {
    rw->mic_ui_shade = new_shade;
    window_set_background_color(rw->window, prv_surface_color(rw));
  }
  if ((meter_changed || shade_changed) && rw->panel_layer) {
    layer_mark_dirty(rw->panel_layer);
  }
  rw->mic_level_timer = app_timer_register(ROOT_LEVEL_TICK_MS, prv_mic_level_tick_cb, rw);
}

static void prv_mic_sec_tick_cb(void *context) {
  RootWindow *rw = context;
  rw->mic_sec_timer = NULL;
  if (!rw || rw->voice_state != VoiceRecording) {
    return;
  }
  rw->mic_elapsed_sec++;
  if (rw->mic_elapsed_sec >= ROOT_MIC_MAX_DURATION_SEC) {
    prv_finish_inplace_ptt(rw);
    return;
  }
  if (rw->panel_layer) {
    layer_mark_dirty(rw->panel_layer);
  }
  rw->mic_sec_timer = app_timer_register(1000, prv_mic_sec_tick_cb, rw);
}

static void prv_stt_timeout_cb(void *context) {
  RootWindow *rw = context;
  rw->stt_timeout_timer = NULL;
  if (!rw || rw->voice_state != VoiceTranscribing) {
    return;
  }
  prv_cancel_inplace_ptt(rw, true);
  prv_restore_backlight(true);
  prv_show_notice(rw, i18n_is_chinese() ? "识别超时 · 长按重试" : "STT TIMEOUT · HOLD PTT");
  vibes_short_pulse();
}

static void prv_root_adpcm_level_cb(uint8_t level, void *context) {
  RootWindow *rw = context;
  if (!rw || rw->voice_state != VoiceRecording || !rw->mic_using_adpcm) {
    return;
  }
  rw->mic_level_target = level;
  rw->mic_level_last_rx_ms = prv_now_ms();
}

static void prv_root_adpcm_stopped_cb(MicCaptureStopReason reason, void *context) {
  RootWindow *rw = context;
  if (!rw) {
    return;
  }
  BOBBY_LOG(APP_LOG_LEVEL_WARNING, "Root mic_adpcm stopped: reason=%d", (int)reason);
  if (rw->ptt_preroll_active && rw->voice_state == VoiceIdle) {
    // Hardware mic stopped while still probing phone; clear pre-roll so
    // prv_start_inplace_ptt_resolved() falls back cleanly when probe finishes.
    rw->ptt_preroll_active = false;
    rw->mic_using_adpcm = false;
    return;
  }
  prv_cancel_mic_timers(rw);
  rw->mic_using_adpcm = false;
  rw->voice_state = VoiceIdle;
  rw->mic_ui_shade = 0;
  prv_restore_backlight(!rw->mic_cancelled);
  window_set_background_color(rw->window, prv_surface_color(rw));
  prv_standby_anim_start(rw);
  prv_idle_exit_arm(rw);
  if (!rw->mic_cancelled) {
    prv_show_notice(rw, i18n_is_chinese() ? "录音中断 · 长按重试" : "MIC INTERRUPTED");
  }
  if (rw->panel_layer) {
    layer_mark_dirty(rw->panel_layer);
  }
}

static void prv_root_adpcm_flushed_cb(bool ok, void *context) {
  RootWindow *rw = context;
  if (!rw) {
    return;
  }
  rw->mic_using_adpcm = false;
  if (!ok && rw->voice_state == VoiceTranscribing && !rw->mic_cancelled) {
    prv_cancel_inplace_ptt(rw, true);
    prv_restore_backlight(true);
    prv_show_notice(rw, i18n_is_chinese() ? "蓝牙发送失败 · 重试" : "TX FAILED · RETRY");
    vibes_short_pulse();
  }
}

static void prv_root_stream_started_cb(void *context) {
  RootWindow *rw = context;
  if (rw && rw->panel_layer) {
    layer_mark_dirty(rw->panel_layer);
  }
}

static void prv_root_stream_stopped_cb(MicStreamStopReason reason, void *context) {
  (void)reason;
  RootWindow *rw = context;
  if (!rw) {
    return;
  }
  prv_cancel_mic_timers(rw);
  rw->voice_state = VoiceIdle;
  rw->mic_ui_shade = 0;
  prv_restore_backlight(!rw->mic_cancelled);
  window_set_background_color(rw->window, prv_surface_color(rw));
  prv_standby_anim_start(rw);
  prv_idle_exit_arm(rw);
  if (rw->panel_layer) {
    layer_mark_dirty(rw->panel_layer);
  }
}

static void prv_cancel_ptt_check(RootWindow *rw, bool discard_preroll) {
  if (!rw) {
    return;
  }
  bool was_checking = rw->ptt_checking_stt;
  if (rw->ptt_check_timer) {
    app_timer_cancel(rw->ptt_check_timer);
    rw->ptt_check_timer = NULL;
  }
  rw->ptt_checking_stt = false;
  if (discard_preroll && rw->ptt_preroll_active) {
    rw->ptt_preroll_active = false;
    mic_adpcm_cancel();
  }
  if (discard_preroll && was_checking) {
    prv_idle_exit_arm(rw);
    if (rw->panel_layer) {
      layer_mark_dirty(rw->panel_layer);
    }
  }
}

static void prv_ptt_check_timeout_cb(void *context) {
  RootWindow *rw = context;
  rw->ptt_check_timer = NULL;
  if (!rw || !rw->ptt_checking_stt) {
    return;
  }
  rw->ptt_checking_stt = false;
  BOBBY_LOG(APP_LOG_LEVEL_INFO, "Root STT check timed out; using cached stt_enabled=%d.",
      (int)settings_get_stt_enabled());
  prv_start_inplace_ptt_resolved(rw, false);
}

static bool prv_send_stt_probe(void) {
  DictionaryIterator *iter;
  if (app_message_outbox_begin(&iter) != APP_MSG_OK || !iter) {
    return false;
  }
  dict_write_uint8(iter, MESSAGE_KEY_QUIET_START, 0);
  return app_message_outbox_send() == APP_MSG_OK;
}

static void prv_start_inplace_ptt(RootWindow *rw) {
  if (!rw || rw->voice_state != VoiceIdle || rw->ptt_checking_stt) {
    return;
  }
  // Always query the phone for the live STT_ENABLED state at trigger time so
  // clearing the STT API key in phone settings takes effect immediately even
  // if the settings save happened while the watchapp was closed.
  if (connection_service_peek_pebble_app_connection() && prv_send_stt_probe()) {
    rw->ptt_checking_stt = true;
    rw->ptt_preroll_active = false;
    prv_idle_exit_cancel(rw);
    // When third-party STT is currently enabled, start local ADPCM pre-roll
    // capture immediately (zero BLE traffic until probe resolves) so the
    // 160 ms MEMS warm-up and first syllables are captured during the probe.
    if (settings_get_stt_enabled()) {
      uint32_t round_id = mic_adpcm_next_round();
      MicAdpcmHandlers adpcm_handlers = {
        .on_level = prv_root_adpcm_level_cb,
        .on_stopped = prv_root_adpcm_stopped_cb,
        .on_flushed = prv_root_adpcm_flushed_cb,
      };
      if (mic_adpcm_start_preroll(round_id, adpcm_handlers, rw) == MicCaptureStartOk) {
        rw->ptt_preroll_active = true;
        rw->ptt_preroll_round = round_id;
      }
    }
    APP_LOG(APP_LOG_LEVEL_INFO, "[PTT] probe_start cached_stt=%d preroll=%d",
        (int)settings_get_stt_enabled(), (int)rw->ptt_preroll_active);
    if (rw->ptt_check_timer) {
      app_timer_cancel(rw->ptt_check_timer);
    }
    rw->ptt_check_timer = app_timer_register(ROOT_STT_CHECK_TIMEOUT_MS, prv_ptt_check_timeout_cb, rw);
    if (rw->panel_layer) {
      layer_mark_dirty(rw->panel_layer);
    }
    return;
  }
  prv_start_inplace_ptt_resolved(rw, false);
}

static void prv_start_inplace_ptt_resolved(RootWindow *rw, bool defer_session_push) {
  if (!rw || rw->voice_state != VoiceIdle) {
    return;
  }
  APP_LOG(APP_LOG_LEVEL_INFO, "[PTT] probe_resolved stt=%d preroll=%d",
      (int)settings_get_stt_enabled(), (int)rw->ptt_preroll_active);
  if (!settings_get_stt_enabled()) {
    // Discard any pre-roll locally with zero BLE audio sent, then fall back
    // directly to the system dictation window.
    if (rw->ptt_preroll_active) {
      rw->ptt_preroll_active = false;
      mic_adpcm_cancel();
    }
    if (rw->panel_layer) {
      layer_mark_dirty(rw->panel_layer);
    }
    if (defer_session_push) {
      rw->pending_dictation_push = true;
      if (rw->push_session_timer) {
        app_timer_cancel(rw->push_session_timer);
      }
      rw->push_session_timer = app_timer_register(1, prv_deferred_push_session_cb, rw);
    } else {
      session_window_push(0, NULL);
    }
    return;
  }

  static const uint32_t s_ptt_seg[] = {35};
  const VibePattern pat = { .durations = s_ptt_seg, .num_segments = 1 };
  vibes_enqueue_custom_pattern(pat);

  uint32_t round_id = 0;
  bool using_adpcm = false;
  if (rw->ptt_preroll_active && mic_adpcm_is_capturing()) {
    round_id = rw->ptt_preroll_round;
    rw->ptt_preroll_active = false;
    mic_adpcm_enable_tx();
    using_adpcm = true;
  } else {
    rw->ptt_preroll_active = false;
    round_id = mic_adpcm_next_round();
    MicAdpcmHandlers adpcm_handlers = {
      .on_level = prv_root_adpcm_level_cb,
      .on_stopped = prv_root_adpcm_stopped_cb,
      .on_flushed = prv_root_adpcm_flushed_cb,
    };
    MicCaptureStartResult cap_res = mic_adpcm_start(round_id, adpcm_handlers, rw);
    if (cap_res == MicCaptureStartOk) {
      using_adpcm = true;
    } else {
      DictionaryIterator *iter;
      if (app_message_outbox_begin(&iter) == APP_MSG_OK && iter) {
        dict_write_int32(iter, MESSAGE_KEY_STT_STOP_REASON, 200 + (int32_t)cap_res);
        dict_write_uint32(iter, MESSAGE_KEY_STT_ROUND, round_id);
        app_message_outbox_send();
      }
      MicStreamHandlers stream_handlers = {
        .started = prv_root_stream_started_cb,
        .stopped = prv_root_stream_stopped_cb,
      };
      if (mic_stream_to_phone_start(stream_handlers, rw) != MicStreamStartOk) {
        session_window_push(0, NULL);
        return;
      }
    }
  }

  prv_idle_exit_cancel(rw);
  prv_standby_anim_stop(rw);
  if (rw->notice_timer) {
    app_timer_cancel(rw->notice_timer);
    rw->notice_timer = NULL;
  }
  rw->notice_text[0] = '\0';

  rw->voice_state = VoiceRecording;
  rw->mic_using_adpcm = using_adpcm;
  rw->mic_cancelled = false;
  rw->mic_round = round_id;
  rw->mic_elapsed_sec = 0;
  rw->mic_level_target = 0;
  rw->mic_level_env_q8 = 0;
  rw->mic_peak_hold = 0;
  rw->mic_peak_hold_ticks = 0;
  rw->mic_backlight_level = ROOT_BACKLIGHT_INIT;
  rw->mic_ui_shade = 0;
  rw->mic_level_last_rx_ms = prv_now_ms();

  prv_set_rec_backlight(rw->mic_backlight_level, true);
  window_set_background_color(rw->window, prv_surface_color(rw));
  rw->mic_sec_timer = app_timer_register(1000, prv_mic_sec_tick_cb, rw);
  rw->mic_level_timer = app_timer_register(ROOT_LEVEL_TICK_MS, prv_mic_level_tick_cb, rw);
  if (rw->panel_layer) {
    layer_mark_dirty(rw->panel_layer);
  }
}

static void prv_finish_inplace_ptt(RootWindow *rw) {
  if (!rw || rw->voice_state != VoiceRecording) {
    return;
  }
  if (rw->mic_sec_timer) {
    app_timer_cancel(rw->mic_sec_timer);
    rw->mic_sec_timer = NULL;
  }
  if (rw->mic_level_timer) {
    app_timer_cancel(rw->mic_level_timer);
    rw->mic_level_timer = NULL;
  }
  rw->voice_state = VoiceTranscribing;
  rw->mic_level_target = 0;
  rw->mic_level_env_q8 = 0;
  rw->mic_peak_hold = 0;
  rw->mic_peak_hold_ticks = 0;
  rw->mic_ui_shade = 0;

  if (rw->mic_using_adpcm) {
    mic_adpcm_finish();
  } else {
    mic_stream_to_phone_stop();
  }
  prv_restore_backlight(true);
  window_set_background_color(rw->window, prv_surface_color(rw));

  if (rw->stt_timeout_timer) {
    app_timer_cancel(rw->stt_timeout_timer);
  }
  rw->stt_timeout_timer = app_timer_register(ROOT_STT_TIMEOUT_MS, prv_stt_timeout_cb, rw);
  prv_standby_anim_start(rw);
  if (rw->panel_layer) {
    layer_mark_dirty(rw->panel_layer);
  }
}

static void prv_cancel_inplace_ptt(RootWindow *rw, bool notify_phone) {
  if (!rw) {
    return;
  }
  prv_cancel_mic_timers(rw);
  rw->mic_cancelled = true;
  if (rw->mic_using_adpcm || mic_adpcm_is_busy()) {
    rw->mic_using_adpcm = false;
    mic_adpcm_cancel();
  } else if (mic_stream_to_phone_is_active()) {
    mic_stream_to_phone_stop();
  }
  rw->voice_state = VoiceIdle;
  rw->mic_level_target = 0;
  rw->mic_level_env_q8 = 0;
  rw->mic_peak_hold = 0;
  rw->mic_ui_shade = 0;
  prv_restore_backlight(false);
  window_set_background_color(rw->window, prv_surface_color(rw));
  if (notify_phone) {
    prv_send_stt_cancel();
  }
  if (rw->panel_layer) {
    prv_standby_anim_start(rw);
    prv_idle_exit_arm(rw);
    layer_mark_dirty(rw->panel_layer);
  }
}

// --- Unified Radio LCD Panel Renderer (Standby / In-Place TX / In-Place STT) ---

static GFont prv_radio_title_font(bool zh) {
  if (!zh) {
    return fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD);
  }
  // Cap system CJK font at 24px so Large/ExtraLarge system settings never
  // crowd or collide inside the 200x228 Radio LCD layout.
  if (settings_get_use_system_cjk_font()) {
    return fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD);
  }
  return fonts_get_config()->title_font;
}

static GFont prv_radio_hint_font(bool zh) {
  if (!zh) {
    return fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD);
  }
  if (settings_get_use_system_cjk_font()) {
    return fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD);
  }
  return fonts_get_config()->small_font;
}

static void prv_draw_triangle_arrow(GContext *ctx, int16_t tip_x, int16_t mid_y, bool point_left) {
  graphics_context_set_fill_color(ctx, GColorBlack);
  const int16_t half_h = 4;
  for (int16_t dy = -half_h; dy <= half_h; ++dy) {
    int16_t ady = (dy < 0) ? -dy : dy;
    int16_t span = (half_h + 1) - ady;
    int16_t x0 = point_left ? (tip_x + ady) : (tip_x - half_h);
    graphics_fill_rect(ctx, GRect(x0, mid_y + dy, span, 1), 0, GCornerNone);
  }
}

static void prv_panel_update_proc(Layer *layer, GContext *ctx) {
  Window *win = layer_get_window(layer);
  RootWindow *rw = win ? (RootWindow *)window_get_user_data(win) : NULL;
  if (!rw) {
    return;
  }
  const GRect bounds = layer_get_bounds(layer);
  const int16_t w = bounds.size.w;
  const int16_t h = bounds.size.h;
  const bool zh = i18n_is_chinese();
  const GColor surface = prv_surface_color(rw);

  // Keep the main Radio LCD layout (header, status strip, CH hero, S-Meter)
  // at 100% FIXED coordinates across Standby / Recording / Transcribing so the
  // screen NEVER jumps or shrinks when Pebble OS shows its mandatory bottom
  // mic privacy banner (bottom ~36px, exact same slot as our bottom bar!).
  GRect mic_acc = GRectZero;
  bool has_mic_acc = false;
#if PBL_API_EXISTS(layer_get_mic_accessory_bounds)
  has_mic_acc = layer_get_mic_accessory_bounds(layer, &mic_acc) &&
      mic_acc.size.w >= 40 && mic_acc.size.h >= 16;
#endif

  graphics_context_set_fill_color(ctx, surface);
  graphics_fill_rect(ctx, bounds, 0, GCornerNone);

  // --- 1. Top clock header (fixed y=0..21) ---
  const int16_t header_h = 21;
  graphics_context_set_text_color(ctx, GColorBlack);
  graphics_draw_text(ctx, rw->time_string[0] ? rw->time_string : "12:00",
      fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD),
      GRect(0, -1, w, header_h),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  graphics_context_set_fill_color(ctx, GColorBlack);
  graphics_fill_rect(ctx, GRect(0, header_h, w, 1), 0, GCornerNone);

  const int16_t pad = 8;
  const int16_t box_w = w - pad * 2;

  // --- 2. Instrument status strip (fixed y=27..55) ---
  const int16_t top_y = header_h + 6;
  const int16_t top_h = 28;
  const GRect top_box = GRect(pad, top_y, box_w, top_h);
  graphics_context_set_stroke_color(ctx, GColorBlack);
  graphics_context_set_stroke_width(ctx, 2);
  graphics_draw_round_rect(ctx, top_box, 5);

  const int16_t badge_h = 20;
  const int16_t badge_y = top_y + (top_h - badge_h) / 2;
  const GRect tx_badge = GRect(pad + 6, badge_y, 50, badge_h);
  graphics_context_set_fill_color(ctx, GColorBlack);
  graphics_fill_rect(ctx, tx_badge, 4, GCornersAll);
  graphics_context_set_text_color(ctx, surface);
  const char *left_badge;
  if (rw->voice_state == VoiceRecording) {
    left_badge = "TX ON";
  } else if (rw->voice_state == VoiceTranscribing) {
    left_badge = "RX";
  } else if (rw->ptt_checking_stt) {
    left_badge = "PREP";
  } else {
    left_badge = (rw->standby_phase % 2 == 0) ? "TX/RX" : "RX ·";
  }
  graphics_draw_text(ctx, left_badge, fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD),
      GRect(tx_badge.origin.x, tx_badge.origin.y + 1, tx_badge.size.w, 16),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);

  const GRect mid_badge = GRect(pad + 62, badge_y, 52, badge_h);
  char mid_buf[16];
  bool mid_inverted = false;
  if (rw->voice_state == VoiceRecording) {
    snprintf(mid_buf, sizeof(mid_buf), "REC %ds", (int)rw->mic_elapsed_sec);
  } else if (rw->voice_state == VoiceTranscribing) {
    snprintf(mid_buf, sizeof(mid_buf), "STT");
  } else if (rw->ptt_checking_stt) {
    snprintf(mid_buf, sizeof(mid_buf), "INIT");
  } else if (rw->bt_connected) {
    snprintf(mid_buf, sizeof(mid_buf), "SQL");
  } else {
    snprintf(mid_buf, sizeof(mid_buf), "NO BT");
    mid_inverted = true;
  }
  if (mid_inverted) {
    graphics_context_set_fill_color(ctx, GColorBlack);
    graphics_fill_rect(ctx, mid_badge, 4, GCornersAll);
    graphics_context_set_text_color(ctx, GColorWhite);
  } else {
    graphics_context_set_stroke_color(ctx, GColorBlack);
    graphics_context_set_stroke_width(ctx, 2);
    graphics_draw_round_rect(ctx, mid_badge, 4);
    graphics_context_set_text_color(ctx, GColorBlack);
  }
  graphics_draw_text(ctx, mid_buf, fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD),
      GRect(mid_badge.origin.x, mid_badge.origin.y + 1, mid_badge.size.w, 16),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);

  // 5 stepped RF signal bars (subtle 1-bar shimmer while idle; full 5 bars on TX)
  const BatteryChargeState bat = battery_state_service_peek();
  int lit_bars = 0;
  if (rw->voice_state == VoiceRecording) {
    lit_bars = 5;
  } else if (rw->voice_state == VoiceTranscribing) {
    lit_bars = 3 + (rw->stt_scan_pos % 2);
  } else if (rw->ptt_checking_stt) {
    lit_bars = 3 + (rw->standby_phase % 2);
  } else if (rw->bt_connected) {
    lit_bars = (bat.charge_percent >= 80) ? 5 :
               (bat.charge_percent >= 60) ? 4 :
               (bat.charge_percent >= 40) ? 3 :
               (bat.charge_percent >= 20) ? 2 : 1;
    if (lit_bars >= 3 && (rw->standby_phase == 3 || rw->standby_phase == 9)) {
      lit_bars--;
    }
  }
  const int16_t bars_right = pad + box_w - 8;
  const int16_t bar_w = 5;
  const int16_t bar_gap = 3;
  const int16_t bar_base_y = top_y + top_h - 5;
  for (int i = 0; i < 5; ++i) {
    int16_t bh = 5 + i * 3;
    int16_t bx = bars_right - (5 - i) * (bar_w + bar_gap) + bar_gap;
    GRect br = GRect(bx, bar_base_y - bh, bar_w, bh);
    if (i < lit_bars) {
      graphics_context_set_fill_color(ctx, GColorBlack);
      graphics_fill_rect(ctx, br, 0, GCornerNone);
    } else {
      graphics_context_set_stroke_color(ctx, GColorBlack);
      graphics_context_set_stroke_width(ctx, 1);
      graphics_draw_rect(ctx, br);
    }
  }

  // --- 3. Fixed Bottom Slot (y=190..222) & Uniform S-Meter Geometry (y=140..182) ---
  // Note: S-Meter ends at y=182, safely 10px above the OS 36px mic indicator
  // (y=192..228), so nothing above the bottom bar ever moves or clips!
  const int16_t ptt_h = 32;
  const int16_t ptt_y = h - ptt_h - 6;
  const int16_t meter_h = 42;
  const int16_t meter_y = ptt_y - meter_h - 8;

  // --- 4. Current Channel Readout (spaciously centered between top_box & meter_box) ---
  char ch_buf[12];
  snprintf(ch_buf, sizeof(ch_buf), "CH-0%u", (unsigned)(rw->selected_channel + 1));

  const char *main_line = "";
  char sub_buf[44] = "";
  switch (rw->selected_channel) {
    case RadioChannelAlarms:
      main_line = zh ? "闹钟管理" : "ALARMS";
      if (rw->has_next_alarm) {
        snprintf(sub_buf, sizeof(sub_buf), "ALM · %s", rw->next_alarm_time);
      }
      break;
    case RadioChannelTimers:
      main_line = zh ? "计时器" : "TIMERS";
      break;
    case RadioChannelReminders:
      main_line = zh ? "日程提醒" : "REMINDERS";
      break;
    case RadioChannelBrief:
      main_line = zh ? "今日简报" : "DAILY BRIEF";
      break;
    case RadioChannelMenu:
    default:
      main_line = zh ? "更多菜单" : "MORE MENU";
      break;
  }
  if (rw->ptt_checking_stt) {
    snprintf(sub_buf, sizeof(sub_buf), "%s", zh ? "正在准备频道…" : "Starting mic...");
  } else if (rw->notice_text[0]) {
    snprintf(sub_buf, sizeof(sub_buf), "%s", rw->notice_text);
  } else if (rw->cobble_warning) {
    snprintf(sub_buf, sizeof(sub_buf), "COBBLE WARNING");
  }

  const bool show_sub = (sub_buf[0] != '\0');
  const int16_t zone_top = top_y + top_h;
  const int16_t zone_h = meter_y - zone_top;
  const int16_t block_h = show_sub ? 70 : 54;
  const int16_t hero_y = zone_top + (zone_h - block_h) / 2 - 2;

  graphics_context_set_text_color(ctx, GColorBlack);
  graphics_draw_text(ctx, ch_buf,
      fonts_get_system_font(FONT_KEY_BITHAM_30_BLACK),
      GRect(24, hero_y, w - 48, 34),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);

  if (rw->voice_state == VoiceIdle && !rw->ptt_checking_stt) {
    const int16_t arrow_mid_y = hero_y + 19;
    prv_draw_triangle_arrow(ctx, 13, arrow_mid_y, true);
    prv_draw_triangle_arrow(ctx, w - 14, arrow_mid_y, false);
  }

  GFont main_font = prv_radio_title_font(zh);
  const int16_t main_y = hero_y + (show_sub ? 33 : 35);
  graphics_draw_text(ctx, main_line, main_font,
      GRect(8, main_y, w - 16, 28),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);

  if (show_sub) {
    GFont sub_font = ((rw->ptt_checking_stt || rw->notice_text[0]) && zh)
        ? prv_radio_hint_font(true)
        : fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD);
    graphics_draw_text(ctx, sub_buf, sub_font,
        GRect(8, main_y + 24, w - 16, 18),
        GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  }

  // --- 5. Uniform-Height 14-Segment Horizontal S-Meter Box (-20 .. 0 .. +3) ---
  if (meter_y >= zone_top + 48) {
    const GRect meter_box = GRect(pad, meter_y, box_w, meter_h);
    graphics_context_set_stroke_color(ctx, GColorBlack);
    graphics_context_set_stroke_width(ctx, 2);
    graphics_draw_round_rect(ctx, meter_box, 5);

    const int seg_count = 14;
    const int16_t seg_w = 9;
    const int16_t seg_gap = 3;
    const int16_t total_seg_w = seg_count * seg_w + (seg_count - 1) * seg_gap;
    const int16_t seg_x0 = (w - total_seg_w) / 2;
    const int16_t seg_h = 13;
    const int16_t seg_top_y = meter_y + 8;
    const int16_t seg_base_y = seg_top_y + seg_h;

    int lit_segs = 0;
    int peak_seg = -1;
    int scan_a = -1;
    int scan_b = -1;

    if (rw->voice_state == VoiceRecording) {
      uint8_t env = (uint8_t)(rw->mic_level_env_q8 >> 8);
      lit_segs = (env * seg_count + 127) / 255;
      if (env >= 14 && lit_segs < 1) lit_segs = 1;
      if (lit_segs > seg_count) lit_segs = seg_count;
      if (rw->mic_peak_hold >= 18) {
        peak_seg = ((int)rw->mic_peak_hold * (seg_count - 1) + 127) / 255;
        if (peak_seg >= seg_count) peak_seg = seg_count - 1;
      }
    } else if (rw->voice_state == VoiceTranscribing) {
      scan_a = rw->stt_scan_pos;
      scan_b = rw->stt_scan_pos + 1;
    } else {
      // Subtle standby ambient RF floor pulse on the leftmost 1..2 segments
      static const uint8_t s_idle_rf[12] = {1, 2, 1, 1, 2, 2, 1, 1, 2, 1, 1, 0};
      lit_segs = rw->bt_connected ? s_idle_rf[rw->standby_phase % 12] : 0;
    }

    for (int i = 0; i < seg_count; ++i) {
      int16_t sx = seg_x0 + i * (seg_w + seg_gap);
      GRect sr = GRect(sx, seg_top_y, seg_w, seg_h);
      bool filled = (i < lit_segs) || (i == peak_seg) || (i == scan_a) || (i == scan_b);
      if (filled) {
        graphics_context_set_fill_color(ctx, GColorBlack);
        graphics_fill_rect(ctx, sr, 0, GCornerNone);
      } else {
        graphics_context_set_stroke_color(ctx, GColorBlack);
        graphics_context_set_stroke_width(ctx, 1);
        graphics_draw_rect(ctx, sr);
      }
    }

    // Crisp 1px instrument baseline directly under the uniform S-Meter blocks
    graphics_context_set_fill_color(ctx, GColorBlack);
    graphics_fill_rect(ctx, GRect(seg_x0, seg_base_y + 1, total_seg_w, 1), 0, GCornerNone);

    graphics_context_set_text_color(ctx, GColorBlack);
    GFont scale_font = fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD);
    const int16_t scale_y = seg_base_y + 2;
    graphics_draw_text(ctx, "-20", scale_font,
        GRect(seg_x0 - 2, scale_y, 30, 16),
        GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
    graphics_draw_text(ctx, "0", scale_font,
        GRect(w / 2 - 10, scale_y, 20, 16),
        GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
    graphics_draw_text(ctx, "+3", scale_font,
        GRect(seg_x0 + total_seg_w - 26, scale_y, 28, 16),
        GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);
  }

  // --- 6. Bottom Solid Black Control Bar ---
  // While recording, Pebble OS draws its mandatory mic privacy indicator in the
  // bottom 36px strip and then shrinks it into a bottom-left square; we render
  // our matching action pill right inside the accessory space beside it so the
  // bottom bar stays 100% integrated with zero layout jump!
  GFont ptt_font = prv_radio_hint_font(zh);
  if ((rw->voice_state == VoiceRecording || rw->ptt_checking_stt) && has_mic_acc) {
    const GRect acc_pill = GRect(mic_acc.origin.x + 4, mic_acc.origin.y + 3,
                                 mic_acc.size.w - 10, mic_acc.size.h - 6);
    graphics_context_set_fill_color(ctx, GColorBlack);
    graphics_fill_rect(ctx, acc_pill, 5, GCornersAll);
    graphics_context_set_text_color(ctx, GColorWhite);
    const char *acc_label = rw->ptt_checking_stt
        ? (zh ? "准备录音·取消" : "STARTING·BK")
        : (zh ? "短按发送·取消" : "SEL:SEND·BK");
    const int16_t acc_ty = acc_pill.origin.y +
        (zh && settings_get_use_system_cjk_font() ? 3 : 5);
    graphics_draw_text(ctx, acc_label, ptt_font,
        GRect(acc_pill.origin.x + 2, acc_ty, acc_pill.size.w - 4, acc_pill.size.h - 4),
        GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  } else {
    const GRect ptt_box = GRect(pad, ptt_y, box_w, ptt_h);
    graphics_context_set_fill_color(ctx, GColorBlack);
    graphics_fill_rect(ctx, ptt_box, 5, GCornersAll);
    graphics_context_set_text_color(ctx, GColorWhite);
    const char *ptt_label;
    if (rw->voice_state == VoiceRecording) {
      ptt_label = zh ? "短按发送 · 返回取消" : "SELECT: SEND · BACK: CANCEL";
    } else if (rw->voice_state == VoiceTranscribing) {
      ptt_label = zh ? "正在识别 · 返回取消" : "TRANSCRIBING · BACK: CANCEL";
    } else if (rw->ptt_checking_stt) {
      ptt_label = zh ? "准备录音 · 返回取消" : "STARTING · BACK: CANCEL";
    } else {
      ptt_label = zh ? "短按打开 · 长按说话" : "CLICK: OPEN · HOLD: TALK";
    }
    const int16_t ptt_text_y = ptt_box.origin.y +
        (zh && settings_get_use_system_cjk_font() ? 4 : 6);
    graphics_draw_text(ctx, ptt_label, ptt_font,
        GRect(ptt_box.origin.x + 6, ptt_text_y,
              ptt_box.size.w - 12, ptt_box.size.h - 4),
        GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  }
}

static void prv_app_message_handler(DictionaryIterator *iter, void *context) {
  RootWindow *rw = context;
  if (!rw) {
    return;
  }
  Tuple *cobble = dict_find(iter, MESSAGE_KEY_COBBLE_WARNING);
  if (cobble && cobble->value->int32 == 1) {
    rw->cobble_warning = true;
    window_set_background_color(rw->window, prv_surface_color(rw));
    if (rw->panel_layer) {
      layer_mark_dirty(rw->panel_layer);
    }
    vibe_haptic_feedback();
    return;
  }

  if (settings_sync_stt_enabled_from_iter(iter)) {
    rw->stt_synced_this_appear = true;
    if (rw->watch_ready_timer) {
      app_timer_cancel(rw->watch_ready_timer);
      rw->watch_ready_timer = NULL;
    }
  }

  Tuple *quiet_ready = dict_find(iter, MESSAGE_KEY_QUIET_READY);
  if (quiet_ready && rw->ptt_checking_stt) {
    prv_cancel_ptt_check(rw, false);
    prv_start_inplace_ptt_resolved(rw, true);
    return;
  }

  if (rw->voice_state == VoiceIdle) {
    return;
  }

  Tuple *stt_round = dict_find(iter, MESSAGE_KEY_STT_ROUND);
  bool round_ok = !stt_round || stt_round->type != TUPLE_INT ||
      stt_round->value->int32 == (int32_t)rw->mic_round;

  Tuple *stt_level = dict_find(iter, MESSAGE_KEY_STT_LEVEL);
  if (stt_level && round_ok && rw->voice_state == VoiceRecording && !rw->mic_using_adpcm) {
    int32_t lv = (stt_level->type == TUPLE_UINT)
        ? (int32_t)stt_level->value->uint32
        : stt_level->value->int32;
    if (lv < 0) lv = 0;
    else if (lv > 255) lv = 255;
    rw->mic_level_target = (uint8_t)lv;
    rw->mic_level_last_rx_ms = prv_now_ms();
    return;
  }

  Tuple *stt_end = dict_find(iter, MESSAGE_KEY_STT_END);
  if (stt_end && round_ok && rw->voice_state == VoiceRecording) {
    prv_finish_inplace_ptt(rw);
    return;
  }

  Tuple *stt_result = dict_find(iter, MESSAGE_KEY_STT_RESULT);
  if (stt_result && stt_result->type == TUPLE_CSTRING && round_ok &&
      rw->voice_state == VoiceTranscribing) {
    const char *text = stt_result->value->cstring;
    prv_cancel_mic_timers(rw);
    prv_standby_anim_stop(rw);
    rw->voice_state = VoiceIdle;
    rw->mic_ui_shade = 0;
    prv_restore_backlight(true);
    if (text && text[0] != '\0') {
      // Defer pushing SessionWindow out of pebble-events' inbox_received loop
      // so RootWindow's disappear handler never unsubscribes mid-iteration.
      if (rw->pending_prompt) {
        free(rw->pending_prompt);
      }
      rw->pending_prompt = bmalloc(strlen(text) + 1);
      strcpy(rw->pending_prompt, text);
      if (rw->push_session_timer) {
        app_timer_cancel(rw->push_session_timer);
      }
      rw->push_session_timer = app_timer_register(1, prv_deferred_push_session_cb, rw);
    } else {
      prv_standby_anim_start(rw);
      prv_idle_exit_arm(rw);
      prv_show_notice(rw, i18n_is_chinese() ? "未识别到语音 · 重试" : "NO SPEECH · RETRY");
    }
    return;
  }

  Tuple *stt_fallback = dict_find(iter, MESSAGE_KEY_STT_FALLBACK);
  if (stt_fallback && round_ok) {
    prv_cancel_inplace_ptt(rw, false);
    prv_restore_backlight(true);
    if (!settings_get_stt_enabled()) {
      // Phone reported STT is unconfigured: hand off directly to system dictation.
      rw->pending_dictation_push = true;
      if (rw->push_session_timer) {
        app_timer_cancel(rw->push_session_timer);
      }
      rw->push_session_timer = app_timer_register(1, prv_deferred_push_session_cb, rw);
    } else {
      prv_show_notice(rw, i18n_is_chinese() ? "未识别到语音 · 重试" : "NO SPEECH · RETRY");
      vibes_short_pulse();
    }
    return;
  }
}

static void prv_send_watch_ready(void) {
  DictionaryIterator *iter;
  AppMessageResult result = app_message_outbox_begin(&iter);
  if (result != APP_MSG_OK || !iter) {
    return;
  }
  dict_write_uint8(iter, MESSAGE_KEY_WATCH_READY, 1);
  app_message_outbox_send();
}

static void prv_update_next_alarm(RootWindow *rw) {
  if (!rw) {
    return;
  }
  time_t alarm_ts = 0;
  if (alarm_service_peek_next(&alarm_ts)) {
    struct tm *alarm_tm = localtime(&alarm_ts);
    format_time_ampm(rw->next_alarm_time, sizeof(rw->next_alarm_time), alarm_tm);
    rw->has_next_alarm = true;
  } else {
    rw->next_alarm_time[0] = '\0';
    rw->has_next_alarm = false;
  }
}

static void prv_time_changed(struct tm *tick_time, TimeUnits time_changed, void *context) {
  (void)time_changed;
  RootWindow *rw = context;
  format_time(rw->time_string, sizeof(rw->time_string), tick_time);
  prv_update_next_alarm(rw);
  if (rw->panel_layer) {
    layer_mark_dirty(rw->panel_layer);
  }
}

static void prv_connection_changed(bool connected, void *context) {
  RootWindow *rw = context;
  if (!rw) {
    return;
  }
  rw->bt_connected = connected;
  if (rw->panel_layer) {
    layer_mark_dirty(rw->panel_layer);
  }
}

static void prv_step_channel(RootWindow *rw, int delta) {
  if (!rw || rw->voice_state != VoiceIdle || rw->ptt_checking_stt) {
    return;
  }
  int next = (int)rw->selected_channel + delta;
  if (next < 0) {
    next = RADIO_CHANNEL_COUNT - 1;
  } else if (next >= RADIO_CHANNEL_COUNT) {
    next = 0;
  }
  rw->selected_channel = (uint8_t)next;
  prv_radio_detent_click();
  prv_idle_exit_arm(rw);
  if (rw->panel_layer) {
    layer_mark_dirty(rw->panel_layer);
  }
}

static void prv_activate_channel(RootWindow *rw, uint8_t ch) {
  (void)rw;
  switch (ch) {
    case RadioChannelAlarms:
      alarm_menu_window_push(false);
      break;
    case RadioChannelTimers:
      alarm_menu_window_push(true);
      break;
    case RadioChannelReminders:
      reminders_menu_push();
      break;
    case RadioChannelBrief:
      session_window_push(0, i18n_is_chinese() ? "今日简报" : "Daily brief");
      break;
    case RadioChannelMenu:
    default:
      root_menu_window_push();
      break;
  }
}

static void prv_click_config_provider(void *context) {
  window_single_click_subscribe(BUTTON_ID_UP, prv_up_clicked);
  window_single_click_subscribe(BUTTON_ID_DOWN, prv_down_clicked);
  window_single_click_subscribe(BUTTON_ID_SELECT, prv_select_clicked);
  window_long_click_subscribe(BUTTON_ID_SELECT, ROOT_LONG_PRESS_PTT_MS, prv_select_long_clicked, NULL);
  window_single_click_subscribe(BUTTON_ID_BACK, prv_back_clicked);
  (void)context;
}

static void prv_up_clicked(ClickRecognizerRef recognizer, void *context) {
  (void)recognizer;
  prv_step_channel((RootWindow *)context, -1);
}

static void prv_down_clicked(ClickRecognizerRef recognizer, void *context) {
  (void)recognizer;
  prv_step_channel((RootWindow *)context, 1);
}

static void prv_select_clicked(ClickRecognizerRef recognizer, void *context) {
  (void)recognizer;
  RootWindow *rw = (RootWindow *)context;
  if (rw->voice_state == VoiceRecording) {
    prv_finish_inplace_ptt(rw);
    return;
  }
  if (rw->voice_state == VoiceTranscribing || rw->ptt_checking_stt) {
    return;
  }
  prv_activate_channel(rw, rw->selected_channel);
}

static void prv_select_long_clicked(ClickRecognizerRef recognizer, void *context) {
  (void)recognizer;
  RootWindow *rw = (RootWindow *)context;
  if (rw->voice_state == VoiceIdle && !rw->ptt_checking_stt) {
    prv_start_inplace_ptt(rw);
  }
}

static void prv_back_clicked(ClickRecognizerRef recognizer, void *context) {
  (void)recognizer;
  RootWindow *rw = (RootWindow *)context;
  if (rw->ptt_checking_stt) {
    prv_cancel_ptt_check(rw, true);
    return;
  }
  if (rw->voice_state != VoiceIdle) {
    prv_cancel_inplace_ptt(rw, true);
    return;
  }
  window_stack_pop(true);
}
