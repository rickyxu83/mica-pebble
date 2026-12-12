#include "home_window.h"

#include <pebble-events/pebble-events.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "../core/bus.h"
#include "../core/fonts.h"
#include "../core/log.h"
#include "../core/protocol.h"
#include "../core/settings.h"
#include "../service/app_lifecycle.h"
#include "../service/voice_engine.h"
#include "radio_hud.h"

#define HOME_TAG "HOME"

#define HOME_TOUCH_TAP_MAX_MS         300U
#define HOME_TOUCH_TAP_MAX_DIST_PX    12
#define HOME_LONG_PRESS_PTT_MS        350U
#define HOME_STANDBY_ANIM_MS          600U
#define HOME_STT_SCAN_MS              180U
#define HOME_NOTICE_MS                2500U

struct HomeWindow {
  Window *window;
  Layer *panel_layer;
  MicaHomeDelegates delegates;

  AppTimer *idle_exit_timer;
  AppTimer *anim_timer;
  AppTimer *notice_timer;
  AppTimer *deferred_prompt_timer;

  EventHandle tick_handle;
  EventHandle conn_handle;
  bool touch_subscribed;
  bool touch_tracking;
  bool touch_moved_far;
  uint64_t touch_down_ms;
  int16_t touch_down_x;
  int16_t touch_down_y;

  bool bt_connected;
  uint8_t selected_channel;
  uint8_t standby_phase;
  uint8_t scan_pos;
  int8_t scan_dir;

  char time_str[8];
  char next_alarm_str[12];
  bool has_next_alarm;
  char notice_text[48];
  char *pending_prompt;
  DictationSession *dictation;
  bool dictation_busy;
  bool auto_start_voice;
  uint32_t next_chat_timeout_ms;
};

static uint64_t prv_now_ms(void) {
  time_t s;
  uint16_t ms;
  time_ms(&s, &ms);
  return ((uint64_t)(uint32_t)s * 1000ULL) + ms;
}

static void prv_detent_click(void) {
  static const uint32_t s_seg[] = {15};
  const VibePattern pat = { .durations = s_seg, .num_segments = 1 };
  vibes_enqueue_custom_pattern(pat);
}

static void prv_format_hm(char *dst, size_t cap, const struct tm *tm_val) {
  if (!tm_val) {
    snprintf(dst, cap, "12:00");
    return;
  }
  if (clock_is_24h_style()) {
    strftime(dst, cap, "%H:%M", tm_val);
  } else {
    strftime(dst, cap, "%I:%M", tm_val);
    if (dst[0] == '0') {
      memmove(dst, dst + 1, strlen(dst));
    }
  }
}

static void prv_refresh_next_alarm(HomeWindow *hw) {
  time_t best = 0;
  bool have_local = false;
  if (hw->delegates.peek_next_alarm && hw->delegates.peek_next_alarm(&best) && best > 0) {
    have_local = true;
  }
  time_t sys_ts = 0;
  if (alarm_service_peek_next(&sys_ts) && sys_ts > 0) {
    if (!have_local || sys_ts < best) {
      best = sys_ts;
      have_local = true;
    }
  }
  if (have_local) {
    struct tm *t = localtime(&best);
    if (clock_is_24h_style()) {
      strftime(hw->next_alarm_str, sizeof(hw->next_alarm_str), "%H:%M", t);
    } else {
      strftime(hw->next_alarm_str, sizeof(hw->next_alarm_str), "%I:%M %p", t);
    }
    hw->has_next_alarm = true;
  } else {
    hw->next_alarm_str[0] = '\0';
    hw->has_next_alarm = false;
  }
}

static void prv_idle_cancel(HomeWindow *hw) {
  if (hw->idle_exit_timer) {
    app_timer_cancel(hw->idle_exit_timer);
    hw->idle_exit_timer = NULL;
  }
}

static void prv_idle_fired(void *ctx) {
  HomeWindow *hw = (HomeWindow *)ctx;
  if (!hw) return;
  hw->idle_exit_timer = NULL;
  bool is_top = hw->window && (window_stack_get_top_window() == hw->window);
  if (settings_idle_exit_delay_ms(settings_get()->idle_exit_sec, is_top,
          voice_engine_state() == VoiceStateIdle, settings_is_config_open()) > 0) {
    app_lifecycle_exit();
  }
}

static void prv_idle_arm(HomeWindow *hw) {
  prv_idle_cancel(hw);
  if (!hw || !hw->window) return;
  bool is_top = (window_stack_get_top_window() == hw->window);
  uint32_t delay_ms = settings_idle_exit_delay_ms(settings_get()->idle_exit_sec, is_top,
      voice_engine_state() == VoiceStateIdle, settings_is_config_open());
  if (delay_ms > 0) {
    hw->idle_exit_timer = app_timer_register(delay_ms, prv_idle_fired, hw);
  }
}

static void prv_on_settings_changed(void *ctx) {
  HomeWindow *hw = (HomeWindow *)ctx;
  if (!hw) return;
  prv_idle_arm(hw);
  if (hw->panel_layer) {
    layer_mark_dirty(hw->panel_layer);
  }
}

static void prv_anim_stop(HomeWindow *hw) {
  if (hw->anim_timer) {
    app_timer_cancel(hw->anim_timer);
    hw->anim_timer = NULL;
  }
}

static void prv_anim_tick(void *ctx) {
  HomeWindow *hw = (HomeWindow *)ctx;
  if (!hw) return;
  hw->anim_timer = NULL;
  MicaVoiceState st = voice_engine_state();
  if (st == VoiceStateIdle || st == VoiceStateProbing) {
    hw->standby_phase = (uint8_t)((hw->standby_phase + 1U) % 12U);
    if (hw->panel_layer) layer_mark_dirty(hw->panel_layer);
    hw->anim_timer = app_timer_register(HOME_STANDBY_ANIM_MS, prv_anim_tick, hw);
  } else if (st == VoiceStateTranscribing) {
    int next = (int)hw->scan_pos + (int)hw->scan_dir;
    if (next >= 12) { next = 12; hw->scan_dir = -1; }
    else if (next <= 0) { next = 0; hw->scan_dir = 1; }
    hw->scan_pos = (uint8_t)next;
    if (hw->panel_layer) layer_mark_dirty(hw->panel_layer);
    hw->anim_timer = app_timer_register(HOME_STT_SCAN_MS, prv_anim_tick, hw);
  }
}

static void prv_anim_start(HomeWindow *hw) {
  prv_anim_stop(hw);
  MicaVoiceState st = voice_engine_state();
  if (st == VoiceStateIdle || st == VoiceStateProbing) {
    hw->anim_timer = app_timer_register(HOME_STANDBY_ANIM_MS, prv_anim_tick, hw);
  } else if (st == VoiceStateTranscribing) {
    hw->scan_pos = 0;
    hw->scan_dir = 1;
    hw->anim_timer = app_timer_register(HOME_STT_SCAN_MS, prv_anim_tick, hw);
  }
}

static void prv_notice_expired(void *ctx) {
  HomeWindow *hw = (HomeWindow *)ctx;
  if (!hw) return;
  hw->notice_timer = NULL;
  hw->notice_text[0] = '\0';
  if (hw->panel_layer) layer_mark_dirty(hw->panel_layer);
}

void home_window_show_notice(HomeWindow *hw, const char *text) {
  if (!hw) return;
  if (hw->notice_timer) {
    app_timer_cancel(hw->notice_timer);
    hw->notice_timer = NULL;
  }
  if (text && text[0]) {
    snprintf(hw->notice_text, sizeof(hw->notice_text), "%s", text);
    hw->notice_timer = app_timer_register(HOME_NOTICE_MS, prv_notice_expired, hw);
  } else {
    hw->notice_text[0] = '\0';
  }
  if (hw->panel_layer) layer_mark_dirty(hw->panel_layer);
}

static void prv_deferred_prompt_cb(void *ctx) {
  HomeWindow *hw = (HomeWindow *)ctx;
  if (!hw) return;
  hw->deferred_prompt_timer = NULL;
  app_lifecycle_activity();
  if (hw->pending_prompt) {
    char *p = hw->pending_prompt;
    hw->pending_prompt = NULL;
    uint32_t tmo = hw->next_chat_timeout_ms;
    hw->next_chat_timeout_ms = 0;
    if (hw->delegates.on_submit_prompt) {
      hw->delegates.on_submit_prompt(p, tmo);
    }
    free(p);
  }
}

static void prv_submit_prompt_deferred(HomeWindow *hw, const char *text) {
  if (!hw || !text || !text[0]) return;
  if (hw->pending_prompt) {
    free(hw->pending_prompt);
  }
  size_t len = strlen(text);
  hw->pending_prompt = (char *)malloc(len + 1);
  if (!hw->pending_prompt) return;
  memcpy(hw->pending_prompt, text, len + 1);
  if (hw->deferred_prompt_timer) {
    app_timer_cancel(hw->deferred_prompt_timer);
  }
  hw->deferred_prompt_timer = app_timer_register(1, prv_deferred_prompt_cb, hw);
}

static void prv_dictation_cb(DictationSession *session, DictationSessionStatus status,
                             char *transcription, void *context) {
  (void)session;
  HomeWindow *hw = (HomeWindow *)context;
  if (!hw) return;
  if (hw->dictation_busy) {
    hw->dictation_busy = false;
    app_lifecycle_busy_dec();
  }
  if (status == DictationSessionStatusSuccess && transcription && transcription[0]) {
    prv_submit_prompt_deferred(hw, transcription);
  } else if (status != DictationSessionStatusFailureTranscriptionRejected) {
    home_window_show_notice(hw, settings_is_zh() ? "系统听写失败 · 重试" : "DICTATION FAILED");
  }
  prv_idle_arm(hw);
}

static void prv_start_system_dictation(HomeWindow *hw) {
  if (!hw->dictation) {
    hw->dictation = dictation_session_create(256, prv_dictation_cb, hw);
  }
  if (!hw->dictation) {
    home_window_show_notice(hw, settings_is_zh() ? "听写不可用" : "NO DICTATION");
    return;
  }
  dictation_session_enable_confirmation(hw->dictation,
      (settings_get()->flags & MICA_CFG_FLAG_CONFIRM_TRANSCRIPTS) != 0);
  prv_idle_cancel(hw);
  MICA_LOG_I(HOME_TAG, "start system DictationSession");
  if (!hw->dictation_busy) {
    hw->dictation_busy = true;
    app_lifecycle_busy_inc();
  }
  dictation_session_start(hw->dictation);
}

// VoiceEngine observer callbacks
static void prv_voice_state_cb(MicaVoiceState state, void *ctx) {
  HomeWindow *hw = (HomeWindow *)ctx;
  if (!hw) return;
  window_set_background_color(hw->window, radio_hud_surface_color(state, voice_engine_ui_shade()));
  if (state == VoiceStateIdle) {
    prv_anim_start(hw);
    prv_idle_arm(hw);
  } else if (state == VoiceStatePreparing || state == VoiceStateRecording) {
    prv_idle_cancel(hw);
    prv_anim_stop(hw);
  } else if (state == VoiceStateTranscribing) {
    prv_idle_cancel(hw);
    prv_anim_start(hw);
  } else {
    prv_idle_cancel(hw);
  }
  if (hw->panel_layer) layer_mark_dirty(hw->panel_layer);
}

static void prv_voice_meter_cb(uint8_t env, uint8_t peak_hold, uint8_t ui_shade,
                               uint8_t elapsed_sec, void *ctx) {
  (void)env;
  (void)peak_hold;
  (void)elapsed_sec;
  HomeWindow *hw = (HomeWindow *)ctx;
  if (!hw) return;
  window_set_background_color(hw->window, radio_hud_surface_color(voice_engine_state(), ui_shade));
  if (hw->panel_layer) layer_mark_dirty(hw->panel_layer);
}

static void prv_voice_transcript_cb(const char *text, void *ctx) {
  HomeWindow *hw = (HomeWindow *)ctx;
  if (!hw) return;
  prv_submit_prompt_deferred(hw, text);
}

static void prv_voice_notice_cb(const char *msg, void *ctx) {
  HomeWindow *hw = (HomeWindow *)ctx;
  home_window_show_notice(hw, msg);
}

static void prv_voice_fallback_cb(void *ctx) {
  HomeWindow *hw = (HomeWindow *)ctx;
  prv_start_system_dictation(hw);
}

static void prv_step_channel(HomeWindow *hw, int delta) {
  if (!hw || voice_engine_state() != VoiceStateIdle) {
    return;
  }
  int next = (int)hw->selected_channel + delta;
  if (next < 0) next = MICA_CHANNEL_COUNT - 1;
  else if (next >= MICA_CHANNEL_COUNT) next = 0;
  hw->selected_channel = (uint8_t)next;
  prv_detent_click();
  prv_idle_arm(hw);
  if (hw->panel_layer) layer_mark_dirty(hw->panel_layer);
}

static void prv_activate_channel(HomeWindow *hw) {
  if (!hw || voice_engine_state() != VoiceStateIdle) {
    return;
  }
  if (hw->delegates.on_open_channel) {
    hw->delegates.on_open_channel((MicaChannel)hw->selected_channel);
  }
}

static void prv_panel_draw(Layer *layer, GContext *ctx) {
  Window *win = layer_get_window(layer);
  HomeWindow *hw = win ? (HomeWindow *)window_get_user_data(win) : NULL;
  if (!hw) return;

  const GRect bounds = layer_get_bounds(layer);
  const int16_t w = bounds.size.w;
  const int16_t h = bounds.size.h;
  const bool zh = settings_is_zh();
  const MicaVoiceState st = voice_engine_state();
  const GColor surface = radio_hud_surface_color(st, voice_engine_ui_shade());

  graphics_context_set_fill_color(ctx, surface);
  graphics_fill_rect(ctx, bounds, 0, GCornerNone);

  // 1. Top clock header (y=0..21)
  radio_hud_draw_top_clock(ctx, w, hw->time_str);

  // 2. Instrument status strip (y=27..55)
  radio_hud_draw_status_strip(ctx, w, surface, st, voice_engine_elapsed_sec(),
      hw->bt_connected, hw->standby_phase, hw->scan_pos);

  // 3. Fixed bottom slot & S-Meter geometry
  const int16_t ptt_y = h - RADIO_HUD_PTT_H - 6;
  const int16_t meter_y = ptt_y - RADIO_HUD_METER_H - 8;

  // 4. Center channel readout (CH-01 .. CH-05)
  char ch_buf[12];
  snprintf(ch_buf, sizeof(ch_buf), "CH-0%u", (unsigned)(hw->selected_channel + 1));

  const char *main_line = "";
  char sub_buf[52] = "";
  switch ((MicaChannel)hw->selected_channel) {
    case MicaChannelAlarms:
      main_line = zh ? "闹钟管理" : "ALARMS";
      if (hw->has_next_alarm) {
        snprintf(sub_buf, sizeof(sub_buf), "ALM · %s", hw->next_alarm_str);
      }
      break;
    case MicaChannelTimers:
      main_line = zh ? "计时器" : "TIMERS";
      break;
    case MicaChannelReminders:
      main_line = zh ? "日程提醒" : "REMINDERS";
      break;
    case MicaChannelBrief:
      main_line = zh ? "今日简报" : "DAILY BRIEF";
      break;
    case MicaChannelMenu:
    default:
      main_line = zh ? "更多菜单" : "MORE MENU";
      break;
  }
  if (st == VoiceStateProbing || st == VoiceStatePreparing) {
    snprintf(sub_buf, sizeof(sub_buf), "%s", zh ? "正在准备录音…" : "Preparing...");
  } else if (st == VoiceStateRecording) {
    snprintf(sub_buf, sizeof(sub_buf), "%s", zh ? "正在录音…" : "Listening...");
  } else if (hw->notice_text[0]) {
    snprintf(sub_buf, sizeof(sub_buf), "%s", hw->notice_text);
  }

  const bool show_sub = (sub_buf[0] != '\0');
  const int16_t zone_top = RADIO_HUD_TOP_Y + RADIO_HUD_TOP_H;
  const int16_t zone_h = meter_y - zone_top;
  const int16_t block_h = show_sub ? 70 : 54;
  const int16_t hero_y = zone_top + (zone_h - block_h) / 2 - 2;

  graphics_context_set_text_color(ctx, GColorBlack);
  graphics_draw_text(ctx, ch_buf, fonts_get()->channel_hero,
      GRect(24, hero_y, w - 48, 34),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);

  if (st == VoiceStateIdle) {
    const int16_t arrow_mid_y = hero_y + 19;
    radio_hud_draw_triangle_arrow(ctx, 13, arrow_mid_y, true);
    radio_hud_draw_triangle_arrow(ctx, w - 14, arrow_mid_y, false);
  }

  GFont main_font = zh ? fonts_get()->zh_18 : fonts_get()->title_en;
  const int16_t main_y = hero_y + (show_sub ? 33 : 35);
  graphics_draw_text(ctx, main_line, main_font,
      GRect(8, main_y, w - 16, 28),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);

  if (show_sub) {
    GFont sub_font = ((st == VoiceStateProbing || st == VoiceStatePreparing ||
                       st == VoiceStateRecording || hw->notice_text[0]) && zh)
        ? fonts_get()->zh_18 : fonts_get()->small_en;
    graphics_draw_text(ctx, sub_buf, sub_font,
        GRect(8, main_y + 24, w - 16, 20),
        GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  }

  // 5. 14-segment uniform S-Meter
  radio_hud_draw_smeter(ctx, w, meter_y, st, voice_engine_env(), voice_engine_peak_hold(),
      hw->bt_connected, hw->standby_phase, hw->scan_pos);

  // 6. Bottom solid black control bar (integrated with OS mic privacy banner)
  radio_hud_draw_bottom_bar(ctx, layer, w, h, st, zh);
}

static bool prv_is_tap_dist(int16_t dx, int16_t dy) {
  return ((int32_t)dx * dx + (int32_t)dy * dy) <
      (HOME_TOUCH_TAP_MAX_DIST_PX * HOME_TOUCH_TAP_MAX_DIST_PX);
}

static void prv_touch_cb(const TouchEvent *ev, void *ctx) {
  HomeWindow *hw = (HomeWindow *)ctx;
  if (!ev || !hw || !hw->touch_subscribed) return;
  if (ev->non_navigational || window_stack_get_top_window() != hw->window ||
      voice_engine_state() != VoiceStateIdle) {
    hw->touch_tracking = false;
    return;
  }
  switch (ev->type) {
    case TouchEvent_Touchdown:
      prv_idle_arm(hw);
      hw->touch_tracking = true;
      hw->touch_moved_far = false;
      hw->touch_down_ms = prv_now_ms();
      hw->touch_down_x = ev->x;
      hw->touch_down_y = ev->y;
      break;
    case TouchEvent_PositionUpdate:
      if (hw->touch_tracking && !prv_is_tap_dist(ev->x - hw->touch_down_x, ev->y - hw->touch_down_y)) {
        hw->touch_moved_far = true;
      }
      break;
    case TouchEvent_Liftoff: {
      bool is_tap = hw->touch_tracking && !hw->touch_moved_far &&
          (prv_now_ms() - hw->touch_down_ms <= HOME_TOUCH_TAP_MAX_MS) &&
          prv_is_tap_dist(ev->x - hw->touch_down_x, ev->y - hw->touch_down_y);
      hw->touch_tracking = false;
      if (is_tap) {
        GRect b = layer_get_bounds(window_get_root_layer(hw->window));
        if (hw->touch_down_y >= 60 && hw->touch_down_y < b.size.h - 46 && hw->touch_down_x < 46) {
          prv_step_channel(hw, -1);
        } else if (hw->touch_down_y >= 60 && hw->touch_down_y < b.size.h - 46 && hw->touch_down_x > b.size.w - 46) {
          prv_step_channel(hw, 1);
        } else {
          prv_activate_channel(hw);
        }
      }
      break;
    }
  }
}

static void prv_time_cb(struct tm *tick_time, TimeUnits units, void *ctx) {
  (void)units;
  HomeWindow *hw = (HomeWindow *)ctx;
  if (!hw) return;
  prv_format_hm(hw->time_str, sizeof(hw->time_str), tick_time);
  prv_refresh_next_alarm(hw);
  if (hw->panel_layer) layer_mark_dirty(hw->panel_layer);
}

static void prv_conn_cb(bool connected, void *ctx) {
  HomeWindow *hw = (HomeWindow *)ctx;
  if (!hw) return;
  hw->bt_connected = connected;
  if (!connected) {
    settings_clear_config_open();
    prv_idle_arm(hw);
  }
  if (hw->panel_layer) layer_mark_dirty(hw->panel_layer);
}

static void prv_up_click(ClickRecognizerRef rec, void *ctx) {
  (void)rec;
  prv_step_channel((HomeWindow *)ctx, -1);
}

static void prv_down_click(ClickRecognizerRef rec, void *ctx) {
  (void)rec;
  prv_step_channel((HomeWindow *)ctx, 1);
}

static void prv_select_click(ClickRecognizerRef rec, void *ctx) {
  (void)rec;
  HomeWindow *hw = (HomeWindow *)ctx;
  MicaVoiceState st = voice_engine_state();
  if (st == VoiceStatePreparing || st == VoiceStateRecording) {
    voice_engine_finish();
    return;
  }
  if (st != VoiceStateIdle) {
    return;
  }
  prv_idle_arm(hw);
  prv_activate_channel(hw);
}

static void prv_select_long(ClickRecognizerRef rec, void *ctx) {
  (void)rec;
  HomeWindow *hw = (HomeWindow *)ctx;
  if (voice_engine_state() == VoiceStateIdle) {
    prv_idle_cancel(hw);
    home_window_show_notice(hw, NULL);
    voice_engine_start(false);
  }
}

static void prv_back_click(ClickRecognizerRef rec, void *ctx) {
  (void)rec;
  (void)ctx;
  app_lifecycle_back_pressed();
  if (voice_engine_state() != VoiceStateIdle) {
    voice_engine_cancel(true);
    return;
  }
  window_stack_pop(true);
}

static void prv_click_config(void *ctx) {
  (void)ctx;
  window_single_click_subscribe(BUTTON_ID_UP, prv_up_click);
  window_single_click_subscribe(BUTTON_ID_DOWN, prv_down_click);
  window_single_click_subscribe(BUTTON_ID_SELECT, prv_select_click);
  window_long_click_subscribe(BUTTON_ID_SELECT, HOME_LONG_PRESS_PTT_MS, prv_select_long, NULL);
  window_single_click_subscribe(BUTTON_ID_BACK, prv_back_click);
  app_lifecycle_subscribe_buttons();
}

static void prv_window_appear(Window *window) {
  app_lifecycle_activity();
  HomeWindow *hw = (HomeWindow *)window_get_user_data(window);
  Layer *root = window_get_root_layer(window);
  GRect bounds = layer_get_bounds(root);

  window_set_background_color(window, GColorLightGray);
  settings_apply_backlight(false);
  hw->bt_connected = connection_service_peek_pebble_app_connection();

  if (!hw->panel_layer) {
    hw->panel_layer = layer_create(bounds);
    layer_set_update_proc(hw->panel_layer, prv_panel_draw);
    layer_add_child(root, hw->panel_layer);
  }
  window_set_click_config_provider_with_context(window, prv_click_config, hw);

  MicaVoiceObserver obs = {
    .on_state_changed = prv_voice_state_cb,
    .on_meter_updated = prv_voice_meter_cb,
    .on_transcript = prv_voice_transcript_cb,
    .on_notice = prv_voice_notice_cb,
    .on_fallback_dictation = prv_voice_fallback_cb,
  };
  voice_engine_set_observer(&obs, hw);

  if (!hw->tick_handle) {
    hw->tick_handle = events_tick_timer_service_subscribe_context(MINUTE_UNIT, prv_time_cb, hw);
    time_t now = time(NULL);
    prv_time_cb(localtime(&now), MINUTE_UNIT, hw);
  }
  if (!hw->conn_handle) {
    hw->conn_handle = events_connection_service_subscribe_context(
        (EventConnectionHandlers) {
          .pebble_app_connection_handler = prv_conn_cb,
          .pebblekit_connection_handler = NULL,
        }, hw);
  }
  if (!hw->touch_subscribed) {
    touch_service_subscribe(prv_touch_cb, hw);
    hw->touch_subscribed = true;
  }

  settings_set_change_cb(prv_on_settings_changed, hw);
  bus_send_u8(MESSAGE_KEY_SYS_READY, 1);
  if (hw->auto_start_voice) {
    hw->auto_start_voice = false;
    prv_idle_cancel(hw);
    voice_engine_start(false);
  } else {
    prv_idle_arm(hw);
    prv_anim_start(hw);
  }
  layer_mark_dirty(hw->panel_layer);
}

static void prv_window_disappear(Window *window) {
  HomeWindow *hw = (HomeWindow *)window_get_user_data(window);
  settings_set_change_cb(NULL, NULL);
  if (voice_engine_state() != VoiceStateIdle) {
    voice_engine_cancel(true);
  }
  voice_engine_clear_observer(hw);
  prv_anim_stop(hw);
  prv_idle_cancel(hw);
  if (hw->notice_timer) {
    app_timer_cancel(hw->notice_timer);
    hw->notice_timer = NULL;
  }
  if (hw->deferred_prompt_timer) {
    app_timer_cancel(hw->deferred_prompt_timer);
    hw->deferred_prompt_timer = NULL;
  }
  if (hw->touch_subscribed) {
    touch_service_unsubscribe();
    hw->touch_subscribed = false;
  }
  hw->touch_tracking = false;
  if (hw->tick_handle) {
    events_tick_timer_service_unsubscribe(hw->tick_handle);
    hw->tick_handle = NULL;
  }
  if (hw->conn_handle) {
    events_connection_service_unsubscribe(hw->conn_handle);
    hw->conn_handle = NULL;
  }
  if (hw->panel_layer) {
    layer_destroy(hw->panel_layer);
    hw->panel_layer = NULL;
  }
}

HomeWindow *home_window_create(const MicaHomeDelegates *delegates) {
  HomeWindow *hw = (HomeWindow *)calloc(1, sizeof(HomeWindow));
  if (!hw) return NULL;
  if (delegates) {
    hw->delegates = *delegates;
  }
  hw->window = window_create();
  window_set_user_data(hw->window, hw);
  window_set_window_handlers(hw->window, (WindowHandlers) {
    .appear = prv_window_appear,
    .disappear = prv_window_disappear,
  });
  return hw;
}

void home_window_request_auto_voice(HomeWindow *hw, uint32_t chat_timeout_ms) {
  if (!hw) return;
  hw->auto_start_voice = true;
  hw->next_chat_timeout_ms = chat_timeout_ms;
}

void home_window_push(HomeWindow *hw) {
  app_lifecycle_activity();
  if (hw && hw->window) {
    window_stack_push(hw->window, true);
  }
}

void home_window_destroy(HomeWindow *hw) {
  if (!hw) return;
  prv_anim_stop(hw);
  prv_idle_cancel(hw);
  if (hw->notice_timer) {
    app_timer_cancel(hw->notice_timer);
    hw->notice_timer = NULL;
  }
  if (hw->deferred_prompt_timer) {
    app_timer_cancel(hw->deferred_prompt_timer);
    hw->deferred_prompt_timer = NULL;
  }
  if (hw->pending_prompt) {
    free(hw->pending_prompt);
    hw->pending_prompt = NULL;
  }
  if (hw->dictation_busy) {
    hw->dictation_busy = false;
    app_lifecycle_busy_dec();
  }
  if (hw->dictation) {
    dictation_session_destroy(hw->dictation);
    hw->dictation = NULL;
  }
  if (hw->panel_layer) {
    layer_destroy(hw->panel_layer);
    hw->panel_layer = NULL;
  }
  if (hw->window) {
    window_destroy(hw->window);
    hw->window = NULL;
  }
  free(hw);
}
