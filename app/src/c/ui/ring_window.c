#include "ring_window.h"

#include <pebble.h>
#include <stdio.h>
#include <stdlib.h>

#include "../core/fonts.h"
#include "../core/log.h"
#include "../core/protocol.h"
#include "../core/settings.h"
#include "../service/app_lifecycle.h"
#include "../service/ring_sound.h"
#include "../service/vibe_player.h"

#define RING_MAX_MS    600000U // 10 min auto-stop
#define RING_VIBE_MS   2500U
#define RING_FLASH_MS  600U
#define RING_TAG       "RING"

typedef struct {
  Window *window;
  Layer *layer;
  MicaScheduleItem item;
  AppTimer *vibe_timer;
  AppTimer *flash_timer;
  AppTimer *timeout_timer;
  bool invert;
  uint32_t elapsed_sec;
} RingWin;

static void prv_vibe_cb(void *ctx) {
  RingWin *rw = (RingWin *)ctx;
  if (!rw) return;
  MicaVibePattern pat = (MicaVibePattern)settings_get()->reminder_vibe;
  if (!rw->vibe_timer) {
    MICA_LOG_I(RING_TAG, "ring kind=%u vibe_pattern=%u repeat_ms=%u",
        (unsigned)rw->item.kind, (unsigned)pat, (unsigned)RING_VIBE_MS);
  }
  vibe_play_pattern(pat);
  ring_sound_play(settings_get()->ring_sound != 0);
  rw->vibe_timer = app_timer_register(RING_VIBE_MS, prv_vibe_cb, rw);
}

static void prv_flash_cb(void *ctx) {
  RingWin *rw = (RingWin *)ctx;
  if (!rw) return;
  rw->invert = !rw->invert;
  rw->elapsed_sec++;
  settings_apply_recording_backlight(rw->invert ? 255 : 110, true);
  if (rw->layer) layer_mark_dirty(rw->layer);
  rw->flash_timer = app_timer_register(RING_FLASH_MS, prv_flash_cb, rw);
}

static void prv_timeout_cb(void *ctx) {
  RingWin *rw = (RingWin *)ctx;
  if (!rw) return;
  rw->timeout_timer = NULL;
  window_stack_pop(true);
}

static void prv_draw(Layer *layer, GContext *ctx) {
  Window *w = layer_get_window(layer);
  RingWin *rw = w ? (RingWin *)window_get_user_data(w) : NULL;
  if (!rw) return;
  GRect b = layer_get_bounds(layer);
  bool zh = settings_is_zh();

  GColor bg = rw->invert ? GColorBlack : GColorWhite;
  GColor fg = rw->invert ? GColorWhite : GColorBlack;
  graphics_context_set_fill_color(ctx, bg);
  graphics_fill_rect(ctx, b, 0, GCornerNone);

  // Top banner
  graphics_context_set_fill_color(ctx, fg);
  graphics_fill_rect(ctx, GRect(0, 0, b.size.w, 30), 0, GCornerNone);
  graphics_context_set_text_color(ctx, bg);
  const char *hdr = "ALARM";
  if (rw->item.kind == MICA_SCHED_KIND_TIMER) hdr = zh ? "计时结束" : "TIME UP";
  else if (rw->item.kind == MICA_SCHED_KIND_REMINDER) hdr = zh ? "日程提醒" : "REMINDER";
  else hdr = zh ? "闹钟响铃" : "ALARM";
  graphics_draw_text(ctx, hdr, zh ? fonts_get()->zh_18 : fonts_get()->title_en,
      GRect(0, 3, b.size.w, 26), GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);

  // Hero time / elapsed
  graphics_context_set_text_color(ctx, fg);
  char hero[16];
  if (rw->item.kind == MICA_SCHED_KIND_TIMER) {
    uint32_t sec = (rw->elapsed_sec * RING_FLASH_MS) / 1000U;
    snprintf(hero, sizeof(hero), "-%02lu:%02lu", (unsigned long)(sec / 60), (unsigned long)(sec % 60));
  } else {
    time_t now = time(NULL);
    strftime(hero, sizeof(hero), "%H:%M", localtime(&now));
  }
  graphics_draw_text(ctx, hero, fonts_get()->channel_hero,
      GRect(8, 56, b.size.w - 16, 40), GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);

  if (rw->item.title[0]) {
    graphics_draw_text(ctx, rw->item.title, zh ? fonts_get()->zh_18 : fonts_get()->body_en,
        GRect(12, 108, b.size.w - 24, 52), GTextOverflowModeWordWrap, GTextAlignmentCenter, NULL);
  }

  // Bottom key legend
  graphics_context_set_fill_color(ctx, fg);
  graphics_fill_rect(ctx, GRect(8, b.size.h - 46, b.size.w - 16, 38), 5, GCornersAll);
  graphics_context_set_text_color(ctx, bg);
  const char *legend = (rw->item.kind == MICA_SCHED_KIND_TIMER)
      ? (zh ? "上键 +1分 · 中/下停止" : "UP:+1M · SEL/DN:STOP")
      : (zh ? "上键贪睡10分 · 下键停止" : "UP:SNOOZE · DN:STOP");
  graphics_draw_text(ctx, legend, zh ? fonts_get()->zh_18 : fonts_get()->small_en,
      GRect(10, b.size.h - 38, b.size.w - 20, 24),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
}

static void prv_snooze_click(ClickRecognizerRef rec, void *ctx) {
  (void)rec;
  RingWin *rw = (RingWin *)ctx;
  if (!rw) return;
  app_lifecycle_activity();
  time_t delay = (rw->item.kind == MICA_SCHED_KIND_TIMER) ? 60 : 600;
  schedule_add(rw->item.kind, time(NULL) + delay, 0, rw->item.title, NULL);
  vibes_short_pulse();
  window_stack_pop(true);
}

static void prv_dismiss_click(ClickRecognizerRef rec, void *ctx) {
  (void)ctx;
  if (click_recognizer_get_button_id(rec) == BUTTON_ID_BACK) {
    app_lifecycle_back_pressed();
  } else {
    app_lifecycle_activity();
  }
  window_stack_pop(true);
}

static void prv_clicks(void *ctx) {
  (void)ctx;
  window_single_click_subscribe(BUTTON_ID_UP, prv_snooze_click);
  window_single_click_subscribe(BUTTON_ID_DOWN, prv_dismiss_click);
  window_single_click_subscribe(BUTTON_ID_SELECT, prv_dismiss_click);
  window_single_click_subscribe(BUTTON_ID_BACK, prv_dismiss_click);
  app_lifecycle_subscribe_buttons();
}

static void prv_window_activity(Window *window) {
  (void)window;
  app_lifecycle_activity();
}

static void prv_load(Window *window) {
  RingWin *rw = (RingWin *)window_get_user_data(window);
  Layer *root = window_get_root_layer(window);
  rw->layer = layer_create(layer_get_bounds(root));
  layer_set_update_proc(rw->layer, prv_draw);
  layer_add_child(root, rw->layer);
  window_set_click_config_provider_with_context(window, prv_clicks, rw);
  app_lifecycle_busy_inc();

  prv_vibe_cb(rw);
  rw->flash_timer = app_timer_register(RING_FLASH_MS, prv_flash_cb, rw);
  rw->timeout_timer = app_timer_register(RING_MAX_MS, prv_timeout_cb, rw);
}

static void prv_unload(Window *window) {
  RingWin *rw = (RingWin *)window_get_user_data(window);
  if (!rw) return;
  app_lifecycle_busy_dec();
  vibe_stop();
  ring_sound_stop();
  settings_apply_backlight(false);
  if (rw->vibe_timer) app_timer_cancel(rw->vibe_timer);
  if (rw->flash_timer) app_timer_cancel(rw->flash_timer);
  if (rw->timeout_timer) app_timer_cancel(rw->timeout_timer);
  if (rw->layer) layer_destroy(rw->layer);
  window_destroy(window);
  free(rw);
}

void ring_window_push(const MicaScheduleItem *item) {
  if (!item) return;
  app_lifecycle_activity();
  RingWin *rw = (RingWin *)calloc(1, sizeof(RingWin));
  if (!rw) return;
  rw->item = *item;
  rw->window = window_create();
  window_set_user_data(rw->window, rw);
  window_set_window_handlers(rw->window, (WindowHandlers) {
    .appear = prv_window_activity,
    .load = prv_load,
    .unload = prv_unload,
  });
  window_stack_push(rw->window, true);
}
