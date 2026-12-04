#include <pebble.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "core/bus.h"
#include "core/fonts.h"
#include "core/log.h"
#include "core/settings.h"
#include "service/voice_engine.h"
#include "ui/home_window.h"

#define APP_TAG "APP"

static HomeWindow *s_home = NULL;

// Phase 1 transcript inspection window (replaced by full ChatWindow in Phase 3)
typedef struct {
  Window *window;
  Layer *layer;
  char text[256];
} TranscriptPreview;

static void prv_preview_draw(Layer *layer, GContext *ctx) {
  Window *w = layer_get_window(layer);
  TranscriptPreview *tp = w ? (TranscriptPreview *)window_get_user_data(w) : NULL;
  if (!tp) return;
  GRect b = layer_get_bounds(layer);
  graphics_context_set_fill_color(ctx, GColorWhite);
  graphics_fill_rect(ctx, b, 0, GCornerNone);

  graphics_context_set_fill_color(ctx, GColorBlack);
  graphics_fill_rect(ctx, GRect(0, 0, b.size.w, 24), 0, GCornerNone);
  graphics_context_set_text_color(ctx, GColorWhite);
  graphics_draw_text(ctx, settings_is_zh() ? "STT 识别结果" : "STT RESULT",
      settings_is_zh() ? fonts_get()->zh_18 : fonts_get()->small_en,
      GRect(6, 2, b.size.w - 12, 20),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);

  graphics_context_set_text_color(ctx, GColorBlack);
  graphics_draw_text(ctx, tp->text,
      settings_is_zh() ? fonts_get()->zh_18 : fonts_get()->body_en,
      GRect(8, 32, b.size.w - 16, b.size.h - 40),
      GTextOverflowModeWordWrap, GTextAlignmentLeft, NULL);
}

static void prv_preview_unload(Window *window) {
  TranscriptPreview *tp = (TranscriptPreview *)window_get_user_data(window);
  if (!tp) return;
  if (tp->layer) layer_destroy(tp->layer);
  window_destroy(window);
  free(tp);
}

static void prv_open_transcript_preview(const char *prompt) {
  TranscriptPreview *tp = (TranscriptPreview *)calloc(1, sizeof(TranscriptPreview));
  if (!tp) return;
  snprintf(tp->text, sizeof(tp->text), "%s", prompt ? prompt : "");
  tp->window = window_create();
  window_set_user_data(tp->window, tp);
  window_set_window_handlers(tp->window, (WindowHandlers) {
    .unload = prv_preview_unload,
  });
  Layer *root = window_get_root_layer(tp->window);
  tp->layer = layer_create(layer_get_bounds(root));
  layer_set_update_proc(tp->layer, prv_preview_draw);
  layer_add_child(root, tp->layer);
  window_stack_push(tp->window, true);
}

static void prv_on_open_channel(MicaChannel ch) {
  if (!s_home) return;
  const bool zh = settings_is_zh();
  switch (ch) {
    case MicaChannelAlarms:
      home_window_show_notice(s_home, zh ? "Phase 2 接入闹钟页" : "Alarms in Phase 2");
      break;
    case MicaChannelTimers:
      home_window_show_notice(s_home, zh ? "Phase 2 接入计时页" : "Timers in Phase 2");
      break;
    case MicaChannelReminders:
      home_window_show_notice(s_home, zh ? "Phase 2 接入提醒页" : "Reminders in Phase 2");
      break;
    case MicaChannelBrief:
      home_window_show_notice(s_home, zh ? "Phase 3 接入今日简报" : "Brief in Phase 3");
      break;
    case MicaChannelMenu:
    default:
      home_window_show_notice(s_home, zh ? "Phase 2 接入更多菜单" : "Menu in Phase 2");
      break;
  }
}

static void prv_init(void) {
  MICA_LOG_I(APP_TAG, "Mica v0.4.0 init (Phase 1)");
  bus_init();
  settings_init();
  app_touch_navigation_enable(true);
  fonts_init();
  voice_engine_init();

  MicaHomeDelegates delegates = {
    .on_open_channel = prv_on_open_channel,
    .on_submit_prompt = prv_open_transcript_preview,
    .peek_next_alarm = NULL,
  };
  s_home = home_window_create(&delegates);
  home_window_push(s_home);
}

static void prv_deinit(void) {
  if (s_home) {
    home_window_destroy(s_home);
    s_home = NULL;
  }
  voice_engine_deinit();
  fonts_deinit();
  settings_deinit();
  bus_deinit();
  MICA_LOG_I(APP_TAG, "Mica v0.4.0 deinit");
}

int main(void) {
  prv_init();
  app_event_loop();
  prv_deinit();
  return 0;
}
