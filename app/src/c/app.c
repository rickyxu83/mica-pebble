#include <pebble.h>
#include <stdio.h>
#include <stdlib.h>

#include "core/bus.h"
#include "core/fonts.h"
#include "core/log.h"
#include "core/protocol.h"
#include "core/settings.h"
#include "service/health_service.h"
#include "service/schedule_service.h"
#include "service/vibe_player.h"
#include "service/voice_engine.h"
#include "ui/home_window.h"
#include "ui/list_window.h"
#include "ui/menu_window.h"
#include "ui/ring_window.h"

#define APP_TAG "APP"

static HomeWindow *s_home = NULL;

// Phase 2 prompt reply viewer (upgraded to full ChatWindow with cards in Phase 3)
typedef struct {
  Window *window;
  Layer *layer;
  MicaBusHandle bus_handle;
  char prompt[160];
  char reply[512];
  size_t reply_len;
} SimpleReplyWin;

static void prv_reply_draw(Layer *layer, GContext *ctx) {
  Window *w = layer_get_window(layer);
  SimpleReplyWin *rw = w ? (SimpleReplyWin *)window_get_user_data(w) : NULL;
  if (!rw) return;
  GRect b = layer_get_bounds(layer);
  bool zh = settings_is_zh();

  graphics_context_set_fill_color(ctx, GColorWhite);
  graphics_fill_rect(ctx, b, 0, GCornerNone);
  graphics_context_set_fill_color(ctx, GColorBlack);
  graphics_fill_rect(ctx, GRect(0, 0, b.size.w, 26), 0, GCornerNone);

  graphics_context_set_text_color(ctx, GColorWhite);
  graphics_draw_text(ctx, rw->prompt, zh ? fonts_get()->zh_18 : fonts_get()->small_en,
      GRect(6, zh ? 2 : 5, b.size.w - 12, 22),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);

  graphics_context_set_text_color(ctx, GColorBlack);
  const char *body = rw->reply[0] ? rw->reply : (zh ? "处理中…" : "Working...");
  graphics_draw_text(ctx, body, zh ? fonts_get()->zh_18 : fonts_get()->body_en,
      GRect(8, 34, b.size.w - 16, b.size.h - 40),
      GTextOverflowModeWordWrap, GTextAlignmentLeft, NULL);
}

static void prv_reply_inbox(DictionaryIterator *iter, void *ctx) {
  SimpleReplyWin *rw = (SimpleReplyWin *)ctx;
  if (!rw) return;
  char chunk[160];
  if (bus_read_str(iter, MESSAGE_KEY_CHAT_CHUNK, chunk, sizeof(chunk))) {
    int w = snprintf(rw->reply + rw->reply_len, sizeof(rw->reply) - rw->reply_len, "%s", chunk);
    if (w > 0) {
      size_t add = (size_t)w;
      if (rw->reply_len + add >= sizeof(rw->reply)) {
        rw->reply_len = sizeof(rw->reply) - 1;
      } else {
        rw->reply_len += add;
      }
    }
    if (rw->layer) layer_mark_dirty(rw->layer);
  }
}

static void prv_reply_unload(Window *window) {
  SimpleReplyWin *rw = (SimpleReplyWin *)window_get_user_data(window);
  if (!rw) return;
  if (rw->bus_handle != MICA_BUS_INVALID_HANDLE) bus_unregister_inbox(rw->bus_handle);
  if (rw->layer) layer_destroy(rw->layer);
  window_destroy(window);
  free(rw);
}

static void prv_submit_prompt(const char *prompt) {
  if (!prompt || !prompt[0]) return;
  SimpleReplyWin *rw = (SimpleReplyWin *)calloc(1, sizeof(SimpleReplyWin));
  if (!rw) return;
  rw->bus_handle = MICA_BUS_INVALID_HANDLE;
  snprintf(rw->prompt, sizeof(rw->prompt), "%s", prompt);
  rw->window = window_create();
  window_set_user_data(rw->window, rw);
  window_set_window_handlers(rw->window, (WindowHandlers) { .unload = prv_reply_unload });
  Layer *root = window_get_root_layer(rw->window);
  rw->layer = layer_create(layer_get_bounds(root));
  layer_set_update_proc(rw->layer, prv_reply_draw);
  layer_add_child(root, rw->layer);
  rw->bus_handle = bus_register_inbox(prv_reply_inbox, rw);
  window_stack_push(rw->window, true);

  DictionaryIterator *out = NULL;
  if (app_message_outbox_begin(&out) == APP_MSG_OK && out) {
    dict_write_cstring(out, MESSAGE_KEY_CHAT_PROMPT, prompt);
    app_message_outbox_send();
  }
}

static void prv_open_brief(void) {
  prv_submit_prompt(settings_is_zh() ? "今日简报" : "Daily brief");
}

static void prv_on_open_channel(MicaChannel ch) {
  switch (ch) {
    case MicaChannelAlarms:
      list_window_push(MICA_SCHED_KIND_ALARM);
      break;
    case MicaChannelTimers:
      list_window_push(MICA_SCHED_KIND_TIMER);
      break;
    case MicaChannelReminders:
      list_window_push(MICA_SCHED_KIND_REMINDER);
      break;
    case MicaChannelBrief:
      prv_open_brief();
      break;
    case MicaChannelMenu:
    default:
      menu_window_push(prv_open_brief);
      break;
  }
}

static void prv_init(void) {
  MICA_LOG_I(APP_TAG, "Mica v0.4.0 init (Phase 2)");
  bus_init();
  settings_init();
  app_touch_navigation_enable(true);
  fonts_init();
  schedule_init();
  health_service_init();
  voice_engine_init();

  MicaScheduleItem fired;
  if (schedule_handle_wakeup_launch(&fired)) {
    ring_window_push(&fired);
    return;
  }

  MicaHomeDelegates delegates = {
    .on_open_channel = prv_on_open_channel,
    .on_submit_prompt = prv_submit_prompt,
    .peek_next_alarm = schedule_peek_next_alarm,
  };
  s_home = home_window_create(&delegates);
  home_window_push(s_home);
}

static void prv_deinit(void) {
  if (s_home) {
    home_window_destroy(s_home);
    s_home = NULL;
  }
  vibe_stop();
  voice_engine_deinit();
  health_service_deinit();
  schedule_deinit();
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
