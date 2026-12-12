#include "chat_window.h"

#include <pebble.h>
#include <pebble-events/pebble-events.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "../core/fonts.h"
#include "../core/log.h"
#include "../core/protocol.h"
#include "../core/settings.h"
#include "../service/app_lifecycle.h"
#include "../service/chat_service.h"
#include "../service/voice_engine.h"
#include "radio_hud.h"

#define CHAT_WIN_TAG    "CHATUI"
#define CHAT_HDR_H      22
#define CHAT_FOOTER_H   24
#define CHAT_DRAWER_H   88   // Compact bottom voice drawer reusing radio_hud S-Meter + bar
#define CHAT_PAD        6
#define CHAT_SCROLL_STEP 42

typedef struct {
  Window *window;
  Layer *hdr_layer;
  ScrollLayer *scroll_layer;
  Layer *tape_layer;
  Layer *drawer_layer;

  MicaChatSession *session;
  DictationSession *dictation;
  bool dictation_busy;
  EventHandle tick_handle;
  AppTimer *scan_timer;
  AppTimer *timeout_timer;
  uint32_t idle_timeout_ms;

  char clock_str[8];
  char notice_text[44];
  char initial_prompt[256];
  AppTimer *notice_timer;
  uint8_t scan_pos;
  int8_t scan_dir;
  int16_t content_h;
  bool auto_start_voice;
} ChatWin;

static void prv_reset_timeout(ChatWin *cw);
static void prv_layout_and_redraw(ChatWin *cw, bool scroll_to_bottom);

static void prv_notice_cb(void *ctx) {
  ChatWin *cw = (ChatWin *)ctx;
  if (!cw) return;
  cw->notice_timer = NULL;
  cw->notice_text[0] = '\0';
  if (cw->drawer_layer) layer_mark_dirty(cw->drawer_layer);
}

static void prv_show_notice(ChatWin *cw, const char *msg) {
  if (!cw) return;
  if (cw->notice_timer) {
    app_timer_cancel(cw->notice_timer);
    cw->notice_timer = NULL;
  }
  if (msg && msg[0]) {
    snprintf(cw->notice_text, sizeof(cw->notice_text), "%s", msg);
    cw->notice_timer = app_timer_register(2500, prv_notice_cb, cw);
  } else {
    cw->notice_text[0] = '\0';
  }
  if (cw->drawer_layer) layer_mark_dirty(cw->drawer_layer);
}

static void prv_timeout_fired(void *ctx) {
  ChatWin *cw = (ChatWin *)ctx;
  if (!cw) return;
  cw->timeout_timer = NULL;
  if (voice_engine_state() == VoiceStateIdle && !chat_session_is_busy(cw->session) &&
      !settings_is_config_open()) {
    window_stack_pop(true);
  }
}

static void prv_reset_timeout(ChatWin *cw) {
  if (!cw) return;
  if (cw->timeout_timer) {
    app_timer_cancel(cw->timeout_timer);
    cw->timeout_timer = NULL;
  }
  if (cw->idle_timeout_ms > 0 && voice_engine_state() == VoiceStateIdle &&
      !chat_session_is_busy(cw->session)) {
    cw->timeout_timer = app_timer_register(cw->idle_timeout_ms, prv_timeout_fired, cw);
  }
}

static void prv_scan_cb(void *ctx) {
  ChatWin *cw = (ChatWin *)ctx;
  if (!cw) return;
  cw->scan_timer = NULL;
  bool need = (voice_engine_state() == VoiceStateTranscribing) || chat_session_is_busy(cw->session);
  if (!need) return;
  int next = (int)cw->scan_pos + (int)cw->scan_dir;
  if (next >= 12) { next = 12; cw->scan_dir = -1; }
  else if (next <= 0) { next = 0; cw->scan_dir = 1; }
  cw->scan_pos = (uint8_t)next;
  if (cw->drawer_layer) layer_mark_dirty(cw->drawer_layer);
  if (cw->tape_layer) layer_mark_dirty(cw->tape_layer);
  cw->scan_timer = app_timer_register(180, prv_scan_cb, cw);
}

static void prv_ensure_scan(ChatWin *cw) {
  bool need = (voice_engine_state() == VoiceStateTranscribing) || chat_session_is_busy(cw->session);
  if (need && !cw->scan_timer) {
    cw->scan_dir = 1;
    cw->scan_timer = app_timer_register(180, prv_scan_cb, cw);
  } else if (!need && cw->scan_timer) {
    app_timer_cancel(cw->scan_timer);
    cw->scan_timer = NULL;
  }
}

static int16_t prv_measure_item(const MicaChatItem *it, int16_t w, bool zh) {
  GFont f = zh ? fonts_get()->zh_18 : fonts_get()->body_en;
  if (it->kind == ChatItemUser) {
    GSize sz = graphics_text_layout_get_content_size(it->text ? it->text : "", f,
        GRect(0, 0, w - 16, 400), GTextOverflowModeWordWrap, GTextAlignmentLeft);
    return sz.h + 12;
  }
  if (it->kind == ChatItemStatus) {
    return 26;
  }
  if (it->kind == ChatItemCardWeather) {
    return 72;
  }
  if (it->kind == ChatItemCardTimer) {
    return 52;
  }
  if (it->kind == ChatItemCardClarify) {
    GSize qsz = graphics_text_layout_get_content_size(it->text ? it->text : "", f,
        GRect(0, 0, w - 20, 200), GTextOverflowModeWordWrap, GTextAlignmentLeft);
    return qsz.h + 14 + (int16_t)it->clarify_count * 26;
  }
  // Assistant reply: full-width dense typography
  GSize sz = graphics_text_layout_get_content_size(it->text ? it->text : "", f,
      GRect(0, 0, w - 12, 1600), GTextOverflowModeWordWrap, GTextAlignmentLeft);
  return sz.h + 10;
}

static void prv_draw_weather_card(GContext *ctx, GRect r, const char *packed, bool zh) {
  // Format: place|temp|feels|lo|hi|cond|icon|unit
  char copy[128];
  snprintf(copy, sizeof(copy), "%s", packed ? packed : "");
  char *toks[8] = {0};
  int nt = 0;
  char *p = copy;
  while (p && nt < 8) {
    toks[nt++] = p;
    char *sep = strchr(p, '|');
    if (sep) { *sep = '\0'; p = sep + 1; } else break;
  }
  const char *place = nt > 0 ? toks[0] : "";
  const char *temp  = nt > 1 ? toks[1] : "--";
  const char *feels = nt > 2 ? toks[2] : "--";
  const char *lo    = nt > 3 ? toks[3] : "--";
  const char *hi    = nt > 4 ? toks[4] : "--";
  const char *cond  = nt > 5 ? toks[5] : "";
  const char *unit  = nt > 7 ? toks[7] : "°C";

  graphics_context_set_fill_color(ctx, GColorWhite);
  graphics_fill_rect(ctx, r, 4, GCornersAll);
  graphics_context_set_stroke_color(ctx, GColorBlack);
  graphics_context_set_stroke_width(ctx, 2);
  graphics_draw_round_rect(ctx, r, 4);

  graphics_context_set_text_color(ctx, GColorBlack);
  char big[16];
  snprintf(big, sizeof(big), "%s%s", temp, unit);
  graphics_draw_text(ctx, big, fonts_get_system_font(FONT_KEY_GOTHIC_28_BOLD),
      GRect(r.origin.x + 8, r.origin.y + 4, 82, 32),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);

  graphics_draw_text(ctx, place, zh ? fonts_get()->zh_18 : fonts_get()->small_en,
      GRect(r.origin.x + 90, r.origin.y + 6, r.size.w - 98, 22),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);

  char line2[64];
  snprintf(line2, sizeof(line2), "%s  %s~%s%s (%s%s)",
      cond, lo, hi, unit, zh ? "体感" : "FL ", feels);
  graphics_draw_text(ctx, line2, zh ? fonts_get()->zh_18 : fonts_get()->small_en,
      GRect(r.origin.x + 8, r.origin.y + 40, r.size.w - 16, 24),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
}

static void prv_draw_timer_card(GContext *ctx, GRect r, const MicaChatItem *it, bool zh) {
  graphics_context_set_fill_color(ctx, GColorWhite);
  graphics_fill_rect(ctx, r, 4, GCornersAll);
  graphics_context_set_stroke_color(ctx, GColorBlack);
  graphics_context_set_stroke_width(ctx, 2);
  graphics_draw_round_rect(ctx, r, 4);

  int32_t rem = (int32_t)(it->timer_target - time(NULL));
  if (rem < 0) rem = 0;
  char tbuf[16];
  if (rem >= 3600) snprintf(tbuf, sizeof(tbuf), "%ld:%02ld:%02ld", (long)(rem / 3600), (long)((rem % 3600) / 60), (long)(rem % 60));
  else snprintf(tbuf, sizeof(tbuf), "%02ld:%02ld", (long)(rem / 60), (long)(rem % 60));

  graphics_context_set_text_color(ctx, GColorBlack);
  graphics_draw_text(ctx, tbuf, fonts_get_system_font(FONT_KEY_GOTHIC_28_BOLD),
      GRect(r.origin.x + 8, r.origin.y + 8, 96, 32),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
  const char *lbl = (it->text && it->text[0]) ? it->text : (zh ? "计时器" : "TIMER");
  graphics_draw_text(ctx, lbl, zh ? fonts_get()->zh_18 : fonts_get()->small_en,
      GRect(r.origin.x + 104, r.origin.y + 14, r.size.w - 112, 24),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);
}

static void prv_tape_draw(Layer *layer, GContext *ctx) {
  Window *w = layer_get_window(layer);
  ChatWin *cw = w ? (ChatWin *)window_get_user_data(w) : NULL;
  if (!cw) return;
  GRect b = layer_get_bounds(layer);
  bool zh = settings_is_zh();
  GFont body_f = zh ? fonts_get()->zh_18 : fonts_get()->body_en;

  graphics_context_set_fill_color(ctx, GColorWhite);
  graphics_fill_rect(ctx, b, 0, GCornerNone);

  int16_t y = 4;
  uint16_t n = chat_session_count(cw->session);
  for (uint16_t i = 0; i < n; ++i) {
    const MicaChatItem *it = chat_session_item(cw->session, i);
    if (!it) continue;
    int16_t ih = prv_measure_item(it, b.size.w, zh);

    if (it->kind == ChatItemUser) {
      GRect box = GRect(4, y, b.size.w - 8, ih - 4);
      graphics_context_set_fill_color(ctx, GColorBlack);
      graphics_fill_rect(ctx, box, 4, GCornersAll);
      graphics_context_set_text_color(ctx, GColorWhite);
      graphics_draw_text(ctx, it->text ? it->text : "", body_f,
          GRect(box.origin.x + 6, box.origin.y + 3, box.size.w - 12, box.size.h - 4),
          GTextOverflowModeWordWrap, GTextAlignmentLeft, NULL);
    } else if (it->kind == ChatItemStatus) {
      GRect pill = GRect(6, y + 2, b.size.w - 12, 20);
      graphics_context_set_stroke_color(ctx, GColorBlack);
      graphics_context_set_stroke_width(ctx, 1);
      graphics_draw_round_rect(ctx, pill, 3);
      graphics_context_set_text_color(ctx, GColorBlack);
      graphics_draw_text(ctx, it->text ? it->text : "", zh ? fonts_get()->zh_18 : fonts_get()->small_en,
          GRect(pill.origin.x + 4, pill.origin.y, pill.size.w - 8, 20),
          GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
    } else if (it->kind == ChatItemCardWeather) {
      prv_draw_weather_card(ctx, GRect(6, y + 2, b.size.w - 12, ih - 6), it->text, zh);
    } else if (it->kind == ChatItemCardTimer) {
      prv_draw_timer_card(ctx, GRect(6, y + 2, b.size.w - 12, ih - 6), it, zh);
    } else if (it->kind == ChatItemCardClarify) {
      GRect box = GRect(6, y + 2, b.size.w - 12, ih - 4);
      graphics_context_set_stroke_color(ctx, GColorBlack);
      graphics_context_set_stroke_width(ctx, 2);
      graphics_draw_round_rect(ctx, box, 4);
      graphics_context_set_text_color(ctx, GColorBlack);
      GSize qsz = graphics_text_layout_get_content_size(it->text ? it->text : "", body_f,
          GRect(0, 0, box.size.w - 12, 160), GTextOverflowModeWordWrap, GTextAlignmentLeft);
      graphics_draw_text(ctx, it->text ? it->text : "", body_f,
          GRect(box.origin.x + 6, box.origin.y + 4, box.size.w - 12, qsz.h + 4),
          GTextOverflowModeWordWrap, GTextAlignmentLeft, NULL);
      int16_t oy = box.origin.y + qsz.h + 10;
      for (uint8_t o = 0; o < it->clarify_count; ++o) {
        bool sel = (!it->clarify_answered && o == it->clarify_selected);
        GRect row = GRect(box.origin.x + 4, oy, box.size.w - 8, 22);
        if (sel) {
          graphics_context_set_fill_color(ctx, GColorBlack);
          graphics_fill_rect(ctx, row, 3, GCornersAll);
          graphics_context_set_text_color(ctx, GColorWhite);
        } else {
          graphics_context_set_text_color(ctx, GColorBlack);
        }
        graphics_draw_text(ctx, it->clarify_opts[o], body_f,
            GRect(row.origin.x + 6, row.origin.y + 1, row.size.w - 12, 20),
            GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
        oy += 26;
      }
    } else {
      graphics_context_set_text_color(ctx, GColorBlack);
      graphics_draw_text(ctx, it->text ? it->text : "", body_f,
          GRect(6, y + 2, b.size.w - 12, ih),
          GTextOverflowModeWordWrap, GTextAlignmentLeft, NULL);
    }
    y += ih + 4;
  }

  if (chat_session_is_busy(cw->session)) {
    // Compact 8-block [RX] bouncing scanner pill
    GRect bar = GRect(6, y + 2, 112, 20);
    graphics_context_set_stroke_color(ctx, GColorBlack);
    graphics_context_set_stroke_width(ctx, 1);
    graphics_draw_round_rect(ctx, bar, 3);
    graphics_context_set_text_color(ctx, GColorBlack);
    graphics_draw_text(ctx, "RX", fonts_get()->small_en,
        GRect(bar.origin.x + 4, bar.origin.y + 1, 22, 16),
        GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
    int active_seg = cw->scan_pos % 8;
    for (int s = 0; s < 8; ++s) {
      GRect r = GRect(bar.origin.x + 28 + s * 10, bar.origin.y + 5, 7, 10);
      if (s == active_seg || s == active_seg + 1) {
        graphics_context_set_fill_color(ctx, GColorBlack);
        graphics_fill_rect(ctx, r, 0, GCornerNone);
      } else {
        graphics_draw_rect(ctx, r);
      }
    }
  }
}

static void prv_hdr_draw(Layer *layer, GContext *ctx) {
  Window *w = layer_get_window(layer);
  ChatWin *cw = w ? (ChatWin *)window_get_user_data(w) : NULL;
  if (!cw) return;
  GRect b = layer_get_bounds(layer);
  MicaVoiceState vst = voice_engine_state();

  graphics_context_set_fill_color(ctx, GColorBlack);
  graphics_fill_rect(ctx, b, 0, GCornerNone);
  graphics_context_set_text_color(ctx, GColorWhite);

  const char *badge = "OK";
  if (vst == VoiceStateRecording) badge = "TX REC";
  else if (vst == VoiceStatePreparing || vst == VoiceStateProbing) badge = "PREP";
  else if (vst == VoiceStateTranscribing) badge = "STT";
  else if (chat_session_is_busy(cw->session)) badge = "RX AI";

  char left[28];
  snprintf(left, sizeof(left), "[%s] MICA", badge);
  graphics_draw_text(ctx, left, fonts_get()->small_en,
      GRect(6, 3, 128, 18), GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);

  graphics_draw_text(ctx, cw->clock_str, fonts_get()->small_en,
      GRect(b.size.w - 52, 3, 46, 18), GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);
}

static void prv_drawer_draw(Layer *layer, GContext *ctx) {
  Window *w = layer_get_window(layer);
  ChatWin *cw = w ? (ChatWin *)window_get_user_data(w) : NULL;
  if (!cw) return;
  GRect b = layer_get_bounds(layer);
  bool zh = settings_is_zh();
  MicaVoiceState vst = voice_engine_state();

  if (vst != VoiceStateIdle) {
    GColor surface = radio_hud_surface_color(vst, voice_engine_ui_shade());
    graphics_context_set_fill_color(ctx, surface);
    graphics_fill_rect(ctx, b, 0, GCornerNone);
    graphics_context_set_fill_color(ctx, GColorBlack);
    graphics_fill_rect(ctx, GRect(0, 0, b.size.w, 2), 0, GCornerNone);

    // Compact shared S-Meter + integrated bottom control bar
    radio_hud_draw_smeter(ctx, b.size.w, 6, vst, voice_engine_env(), voice_engine_peak_hold(),
        connection_service_peek_pebble_app_connection(), 0, cw->scan_pos);
    radio_hud_draw_bottom_bar(ctx, layer, b.size.w, b.size.h, vst, zh);
    return;
  }

  // Idle slim footer strip
  graphics_context_set_fill_color(ctx, GColorBlack);
  graphics_fill_rect(ctx, b, 0, GCornerNone);
  graphics_context_set_text_color(ctx, GColorWhite);
  const char *hint;
  if (cw->notice_text[0]) {
    hint = cw->notice_text;
  } else if (chat_session_has_active_clarify(cw->session)) {
    hint = zh ? "上下选择 · 中键确认" : "UP/DN:PICK · SEL:OK";
  } else {
    hint = zh ? "中键追问 · 上下翻页" : "SELECT:TALK · SCROLL";
  }
  graphics_draw_text(ctx, hint, zh ? fonts_get()->zh_18 : fonts_get()->small_en,
      GRect(6, zh ? 1 : 4, b.size.w - 12, 20),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
}

static void prv_layout_and_redraw(ChatWin *cw, bool scroll_to_bottom) {
  if (!cw || !cw->window || !cw->scroll_layer || !cw->tape_layer ||
      !cw->drawer_layer || !cw->hdr_layer) {
    return;
  }
  GRect root_b = layer_get_bounds(window_get_root_layer(cw->window));
  bool voice_open = (voice_engine_state() != VoiceStateIdle);
  int16_t bottom_h = voice_open ? CHAT_DRAWER_H : CHAT_FOOTER_H;
  int16_t scroll_h = root_b.size.h - CHAT_HDR_H - bottom_h;

  layer_set_frame(scroll_layer_get_layer(cw->scroll_layer),
      GRect(0, CHAT_HDR_H, root_b.size.w, scroll_h));
  layer_set_frame(cw->drawer_layer,
      GRect(0, root_b.size.h - bottom_h, root_b.size.w, bottom_h));

  bool zh = settings_is_zh();
  int16_t y = 8;
  uint16_t n = chat_session_count(cw->session);
  for (uint16_t i = 0; i < n; ++i) {
    const MicaChatItem *it = chat_session_item(cw->session, i);
    if (it) y += prv_measure_item(it, root_b.size.w, zh) + 4;
  }
  if (chat_session_is_busy(cw->session)) y += 28;
  if (y < scroll_h) y = scroll_h;
  cw->content_h = y;

  layer_set_frame(cw->tape_layer, GRect(0, 0, root_b.size.w, cw->content_h));
  scroll_layer_set_content_size(cw->scroll_layer, GSize(root_b.size.w, cw->content_h));
  if (scroll_to_bottom && cw->content_h > scroll_h) {
    scroll_layer_set_content_offset(cw->scroll_layer, GPoint(0, -(cw->content_h - scroll_h)), true);
  }
  layer_mark_dirty(cw->hdr_layer);
  layer_mark_dirty(cw->tape_layer);
  layer_mark_dirty(cw->drawer_layer);
  prv_ensure_scan(cw);
  prv_reset_timeout(cw);
}

static void prv_chat_updated(MicaChatSession *sess, void *ctx) {
  (void)sess;
  prv_layout_and_redraw((ChatWin *)ctx, true);
}

static void prv_dictation_cb(DictationSession *s, DictationSessionStatus st, char *text, void *ctx) {
  (void)s;
  ChatWin *cw = (ChatWin *)ctx;
  if (!cw) return;
  if (cw->dictation_busy) {
    cw->dictation_busy = false;
    app_lifecycle_busy_dec();
  }
  if (st == DictationSessionStatusSuccess && text && text[0]) {
    chat_session_send_prompt(cw->session, text);
  } else if (chat_session_count(cw->session) == 0 && st == DictationSessionStatusFailureTranscriptionRejected) {
    window_stack_pop(true);
  } else {
    prv_reset_timeout(cw);
  }
}

static void prv_start_dictation(ChatWin *cw) {
  if (!cw->dictation) {
    cw->dictation = dictation_session_create(256, prv_dictation_cb, cw);
  }
  if (!cw->dictation) {
    prv_show_notice(cw, settings_is_zh() ? "听写不可用" : "NO DICTATION");
    return;
  }
  dictation_session_enable_confirmation(cw->dictation,
      (settings_get()->flags & MICA_CFG_FLAG_CONFIRM_TRANSCRIPTS) != 0);
  MICA_LOG_I(CHAT_WIN_TAG, "start system DictationSession");
  if (!cw->dictation_busy) {
    cw->dictation_busy = true;
    app_lifecycle_busy_inc();
  }
  dictation_session_start(cw->dictation);
}

// VoiceEngine observer
static void prv_v_state(MicaVoiceState st, void *ctx) {
  (void)st;
  prv_layout_and_redraw((ChatWin *)ctx, true);
}
static void prv_v_meter(uint8_t env, uint8_t pk, uint8_t sh, uint8_t sec, void *ctx) {
  (void)env; (void)pk; (void)sh; (void)sec;
  ChatWin *cw = (ChatWin *)ctx;
  if (cw && cw->drawer_layer) layer_mark_dirty(cw->drawer_layer);
}
static void prv_v_text(const char *text, void *ctx) {
  ChatWin *cw = (ChatWin *)ctx;
  if (cw && text && text[0]) chat_session_send_prompt(cw->session, text);
}
static void prv_v_notice(const char *msg, void *ctx) {
  prv_show_notice((ChatWin *)ctx, msg);
}
static void prv_v_fallback(void *ctx) {
  prv_start_dictation((ChatWin *)ctx);
}

static void prv_up_click(ClickRecognizerRef rec, void *ctx) {
  (void)rec;
  ChatWin *cw = (ChatWin *)ctx;
  if (voice_engine_state() != VoiceStateIdle) return;
  if (chat_session_has_active_clarify(cw->session)) {
    chat_session_step_clarify(cw->session, -1);
    return;
  }
  GPoint off = scroll_layer_get_content_offset(cw->scroll_layer);
  off.y += CHAT_SCROLL_STEP;
  if (off.y > 0) off.y = 0;
  scroll_layer_set_content_offset(cw->scroll_layer, off, true);
  prv_reset_timeout(cw);
}

static void prv_down_click(ClickRecognizerRef rec, void *ctx) {
  (void)rec;
  ChatWin *cw = (ChatWin *)ctx;
  if (voice_engine_state() != VoiceStateIdle) return;
  if (chat_session_has_active_clarify(cw->session)) {
    chat_session_step_clarify(cw->session, 1);
    return;
  }
  GRect sb = layer_get_bounds(scroll_layer_get_layer(cw->scroll_layer));
  int16_t min_y = -(cw->content_h - sb.size.h);
  if (min_y > 0) min_y = 0;
  GPoint off = scroll_layer_get_content_offset(cw->scroll_layer);
  off.y -= CHAT_SCROLL_STEP;
  if (off.y < min_y) off.y = min_y;
  scroll_layer_set_content_offset(cw->scroll_layer, off, true);
  prv_reset_timeout(cw);
}

static void prv_select_click(ClickRecognizerRef rec, void *ctx) {
  (void)rec;
  ChatWin *cw = (ChatWin *)ctx;
  MicaVoiceState vst = voice_engine_state();
  if (vst == VoiceStatePreparing || vst == VoiceStateRecording) {
    voice_engine_finish();
    return;
  }
  if (vst != VoiceStateIdle) return;
  if (chat_session_has_active_clarify(cw->session)) {
    uint16_t cnt = chat_session_count(cw->session);
    const MicaChatItem *tail = chat_session_item(cw->session, cnt - 1);
    if (tail) chat_session_answer_clarify(cw->session, tail->clarify_selected);
    return;
  }
  if (!chat_session_is_busy(cw->session)) {
    voice_engine_start(true);
  }
}

static void prv_select_long(ClickRecognizerRef rec, void *ctx) {
  (void)rec;
  ChatWin *cw = (ChatWin *)ctx;
  // Guarded strictly by VoiceStateIdle (fixes D-17!)
  if (voice_engine_state() != VoiceStateIdle || chat_session_is_busy(cw->session)) {
    return;
  }
  chat_session_retry_last(cw->session);
}

static void prv_back_click(ClickRecognizerRef rec, void *ctx) {
  (void)rec; (void)ctx;
  app_lifecycle_back_pressed();
  if (voice_engine_state() != VoiceStateIdle) {
    voice_engine_cancel(true);
    return;
  }
  window_stack_pop(true);
}

static void prv_clicks(void *ctx) {
  (void)ctx;
  window_single_repeating_click_subscribe(BUTTON_ID_UP, 120, prv_up_click);
  window_single_repeating_click_subscribe(BUTTON_ID_DOWN, 120, prv_down_click);
  window_single_click_subscribe(BUTTON_ID_SELECT, prv_select_click);
  window_long_click_subscribe(BUTTON_ID_SELECT, 450, prv_select_long, NULL);
  window_single_click_subscribe(BUTTON_ID_BACK, prv_back_click);
  app_lifecycle_subscribe_buttons();
}

static void prv_tick(struct tm *t, TimeUnits units, void *ctx) {
  (void)units;
  ChatWin *cw = (ChatWin *)ctx;
  if (!cw) return;
  strftime(cw->clock_str, sizeof(cw->clock_str), "%H:%M", t);
  if (cw->hdr_layer) layer_mark_dirty(cw->hdr_layer);
  if (cw->tape_layer) layer_mark_dirty(cw->tape_layer);
}

static void prv_appear(Window *window) {
  app_lifecycle_activity();
  ChatWin *cw = (ChatWin *)window_get_user_data(window);
  MicaVoiceObserver obs = {
    .on_state_changed = prv_v_state,
    .on_meter_updated = prv_v_meter,
    .on_transcript = prv_v_text,
    .on_notice = prv_v_notice,
    .on_fallback_dictation = prv_v_fallback,
  };
  voice_engine_set_observer(&obs, cw);
  if (cw->auto_start_voice) {
    cw->auto_start_voice = false;
    voice_engine_start(true);
  }
  prv_layout_and_redraw(cw, true);
}

static void prv_disappear(Window *window) {
  ChatWin *cw = (ChatWin *)window_get_user_data(window);
  if (voice_engine_state() != VoiceStateIdle) {
    voice_engine_cancel(true);
  }
  voice_engine_clear_observer(cw);
}

static void prv_load(Window *window) {
  ChatWin *cw = (ChatWin *)window_get_user_data(window);
  Layer *root = window_get_root_layer(window);
  GRect b = layer_get_bounds(root);

  cw->hdr_layer = layer_create(GRect(0, 0, b.size.w, CHAT_HDR_H));
  layer_set_update_proc(cw->hdr_layer, prv_hdr_draw);
  layer_add_child(root, cw->hdr_layer);

  cw->scroll_layer = scroll_layer_create(GRect(0, CHAT_HDR_H, b.size.w, b.size.h - CHAT_HDR_H - CHAT_FOOTER_H));
  cw->tape_layer = layer_create(GRect(0, 0, b.size.w, b.size.h));
  layer_set_update_proc(cw->tape_layer, prv_tape_draw);
  scroll_layer_add_child(cw->scroll_layer, cw->tape_layer);
  layer_add_child(root, scroll_layer_get_layer(cw->scroll_layer));

  cw->drawer_layer = layer_create(GRect(0, b.size.h - CHAT_FOOTER_H, b.size.w, CHAT_FOOTER_H));
  layer_set_update_proc(cw->drawer_layer, prv_drawer_draw);
  layer_add_child(root, cw->drawer_layer);

  window_set_click_config_provider_with_context(window, prv_clicks, cw);

  cw->tick_handle = events_tick_timer_service_subscribe_context(SECOND_UNIT, prv_tick, cw);
  time_t now = time(NULL);
  prv_tick(localtime(&now), SECOND_UNIT, cw);

  // Send deferred initial prompt ONLY after all layers exist (fixes CH-04 brief NULL deref).
  if (cw->initial_prompt[0]) {
    char prompt_copy[256];
    snprintf(prompt_copy, sizeof(prompt_copy), "%s", cw->initial_prompt);
    cw->initial_prompt[0] = '\0';
    chat_session_send_prompt(cw->session, prompt_copy);
  }
}

static void prv_unload(Window *window) {
  ChatWin *cw = (ChatWin *)window_get_user_data(window);
  if (!cw) return;
  if (cw->scan_timer) app_timer_cancel(cw->scan_timer);
  if (cw->timeout_timer) app_timer_cancel(cw->timeout_timer);
  if (cw->notice_timer) app_timer_cancel(cw->notice_timer);
  if (cw->tick_handle) events_tick_timer_service_unsubscribe(cw->tick_handle);
  if (cw->dictation_busy) {
    cw->dictation_busy = false;
    app_lifecycle_busy_dec();
  }
  if (cw->dictation) dictation_session_destroy(cw->dictation);
  if (cw->session) chat_session_destroy(cw->session);
  if (cw->drawer_layer) layer_destroy(cw->drawer_layer);
  if (cw->tape_layer) layer_destroy(cw->tape_layer);
  if (cw->scroll_layer) scroll_layer_destroy(cw->scroll_layer);
  if (cw->hdr_layer) layer_destroy(cw->hdr_layer);
  window_destroy(window);
  free(cw);
}

void chat_window_push(uint32_t timeout_ms, const char *initial_prompt) {
  app_lifecycle_activity();
  ChatWin *cw = (ChatWin *)calloc(1, sizeof(ChatWin));
  if (!cw) return;
  cw->idle_timeout_ms = timeout_ms;
  cw->session = chat_session_create(prv_chat_updated, cw);
  cw->window = window_create();
  window_set_user_data(cw->window, cw);
  window_set_window_handlers(cw->window, (WindowHandlers) {
    .load = prv_load,
    .appear = prv_appear,
    .disappear = prv_disappear,
    .unload = prv_unload,
  });
  if (initial_prompt && initial_prompt[0]) {
    snprintf(cw->initial_prompt, sizeof(cw->initial_prompt), "%s", initial_prompt);
  } else {
    cw->auto_start_voice = true;
  }
  window_stack_push(cw->window, true);
}
