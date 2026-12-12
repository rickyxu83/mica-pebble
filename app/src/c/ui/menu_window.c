#include "menu_window.h"

#include <pebble.h>
#include <stdio.h>
#include <stdlib.h>

#include "../core/bus.h"
#include "../core/fonts.h"
#include "../core/settings.h"
#include "../service/app_lifecycle.h"

#define MENU_HDR_H 28

typedef struct {
  Window *window;
  Layer *hdr_layer;
  MenuLayer *menu_layer;
  MicaMenuBriefHandler on_brief;
} MenuWin;

// Simple scrollable text info sub-window for Device Status / Self-Test / About
typedef struct {
  Window *window;
  Layer *layer;
  MicaBusHandle bus_handle;
  AppTimer *timeout_timer;
  bool busy;
  char title[32];
  char body[256];
} InfoWin;

static void prv_info_clicks(void *ctx);

static void prv_info_draw(Layer *layer, GContext *ctx) {
  Window *w = layer_get_window(layer);
  InfoWin *iw = w ? (InfoWin *)window_get_user_data(w) : NULL;
  if (!iw) return;
  GRect b = layer_get_bounds(layer);
  bool zh = settings_is_zh();

  graphics_context_set_fill_color(ctx, GColorWhite);
  graphics_fill_rect(ctx, b, 0, GCornerNone);
  graphics_context_set_fill_color(ctx, GColorBlack);
  graphics_fill_rect(ctx, GRect(0, 0, b.size.w, MENU_HDR_H), 0, GCornerNone);

  graphics_context_set_text_color(ctx, GColorWhite);
  graphics_draw_text(ctx, iw->title, zh ? fonts_get()->zh_18 : fonts_get()->small_en,
      GRect(8, zh ? 3 : 5, b.size.w - 16, 22),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);

  graphics_context_set_text_color(ctx, GColorBlack);
  graphics_draw_text(ctx, iw->body, zh ? fonts_get()->zh_18 : fonts_get()->body_en,
      GRect(8, MENU_HDR_H + 8, b.size.w - 16, b.size.h - MENU_HDR_H - 12),
      GTextOverflowModeWordWrap, GTextAlignmentLeft, NULL);
}

static void prv_info_unload(Window *window) {
  InfoWin *iw = (InfoWin *)window_get_user_data(window);
  if (!iw) return;
  if (iw->busy) {
    iw->busy = false;
    app_lifecycle_busy_dec();
  }
  if (iw->timeout_timer) app_timer_cancel(iw->timeout_timer);
  if (iw->bus_handle != MICA_BUS_INVALID_HANDLE) bus_unregister_inbox(iw->bus_handle);
  if (iw->layer) layer_destroy(iw->layer);
  window_destroy(window);
  free(iw);
}

static void prv_window_activity(Window *window) {
  (void)window;
  app_lifecycle_activity();
}

static InfoWin *prv_push_info(const char *title, const char *body) {
  app_lifecycle_activity();
  InfoWin *iw = (InfoWin *)calloc(1, sizeof(InfoWin));
  if (!iw) return NULL;
  iw->bus_handle = MICA_BUS_INVALID_HANDLE;
  snprintf(iw->title, sizeof(iw->title), "%s", title);
  snprintf(iw->body, sizeof(iw->body), "%s", body);
  iw->window = window_create();
  window_set_user_data(iw->window, iw);
  window_set_window_handlers(iw->window, (WindowHandlers) {
    .appear = prv_window_activity,
    .unload = prv_info_unload
  });
  window_set_click_config_provider_with_context(iw->window, prv_info_clicks, iw);
  Layer *root = window_get_root_layer(iw->window);
  iw->layer = layer_create(layer_get_bounds(root));
  layer_set_update_proc(iw->layer, prv_info_draw);
  layer_add_child(root, iw->layer);
  window_stack_push(iw->window, true);
  return iw;
}

static void prv_ping_timeout(void *ctx) {
  InfoWin *iw = (InfoWin *)ctx;
  if (!iw) return;
  iw->timeout_timer = NULL;
  if (iw->busy) {
    iw->busy = false;
    app_lifecycle_busy_dec();
  }
  snprintf(iw->body, sizeof(iw->body), "%s",
      settings_is_zh() ? "自检超时（12秒）\n请检查手机连接与网络" : "Self-test timeout (12s)");
  layer_mark_dirty(iw->layer);
}

static void prv_ping_inbox(DictionaryIterator *iter, void *ctx) {
  InfoWin *iw = (InfoWin *)ctx;
  if (!iw) return;
  char res[220];
  if (bus_read_str(iter, MESSAGE_KEY_SYS_PING_RES, res, sizeof(res))) {
    if (iw->timeout_timer) {
      app_timer_cancel(iw->timeout_timer);
      iw->timeout_timer = NULL;
    }
    if (iw->busy) {
      iw->busy = false;
      app_lifecycle_busy_dec();
    }
    snprintf(iw->body, sizeof(iw->body), "%s", res);
    layer_mark_dirty(iw->layer);
  }
}

static void prv_open_self_test(void) {
  bool zh = settings_is_zh();
  InfoWin *iw = prv_push_info(zh ? "连接自检" : "SELF TEST",
      zh ? "正在检测手机、LLM 与 STT 连接…" : "Testing phone, LLM & STT...");
  if (!iw) return;
  iw->busy = true;
  app_lifecycle_busy_inc();
  iw->bus_handle = bus_register_inbox(prv_ping_inbox, iw);
  iw->timeout_timer = app_timer_register(12000, prv_ping_timeout, iw);
  bus_send_u8(MESSAGE_KEY_SYS_PING_REQ, 1);
}

static void prv_open_device_status(void) {
  bool zh = settings_is_zh();
  bool bt = connection_service_peek_pebble_app_connection();
  BatteryChargeState bat = battery_state_service_peek();
  size_t free_heap = heap_bytes_free();
  char buf[220];
  if (zh) {
    snprintf(buf, sizeof(buf),
        "版本: Mica v0.4.10\n蓝牙: %s\n电量: %u%%\nSTT: %s\n编码: %s\n空闲堆: %lu B",
        bt ? "已连接" : "未连接",
        (unsigned)bat.charge_percent,
        settings_is_stt_ready() ? "手表直录" : "系统听写",
        settings_use_ulaw_codec() ? "u-law 8k" : "ADPCM 8k",
        (unsigned long)free_heap);
  } else {
    snprintf(buf, sizeof(buf),
        "Ver: Mica v0.4.10\nBT: %s\nBat: %u%%\nSTT: %s\nCodec: %s\nHeap: %lu B",
        bt ? "Connected" : "Offline",
        (unsigned)bat.charge_percent,
        settings_is_stt_ready() ? "Watch Mic" : "Dictation",
        settings_use_ulaw_codec() ? "u-law 8k" : "ADPCM 8k",
        (unsigned long)free_heap);
  }
  prv_push_info(zh ? "设备状态" : "STATUS", buf);
}

static void prv_open_about(void) {
  bool zh = settings_is_zh();
  prv_push_info(zh ? "关于 Mica" : "ABOUT MICA",
      zh ? "Mica v0.4.10 (Emery)\n纯原创语音助手\n支持多 AI / 抗混叠 STT\n离线闹钟·计时·提醒"
         : "Mica v0.4.10 (Emery)\nClean-slate voice assistant\nMulti-LLM & Anti-aliased STT\nOffline Alarms/Timers/Reminders");
}

static void prv_hdr_draw(Layer *layer, GContext *ctx) {
  GRect b = layer_get_bounds(layer);
  bool zh = settings_is_zh();
  graphics_context_set_fill_color(ctx, GColorBlack);
  graphics_fill_rect(ctx, b, 0, GCornerNone);
  graphics_context_set_text_color(ctx, GColorWhite);
  graphics_draw_text(ctx, zh ? "CH-05 更多菜单" : "CH-05 MORE MENU",
      zh ? fonts_get()->zh_18 : fonts_get()->small_en,
      GRect(8, zh ? 3 : 5, b.size.w - 16, 22),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
}

static uint16_t prv_num_rows(MenuLayer *ml, uint16_t sec, void *ctx) {
  (void)ml; (void)sec; (void)ctx;
  return 4;
}

static int16_t prv_cell_h(MenuLayer *ml, MenuIndex *idx, void *ctx) {
  (void)ml; (void)idx; (void)ctx;
  return 46;
}

static void prv_draw_row(GContext *ctx, const Layer *cell, MenuIndex *idx, void *context) {
  (void)context;
  bool sel = menu_cell_layer_is_highlighted(cell);
  bool zh = settings_is_zh();
  GRect b = layer_get_bounds(cell);

  graphics_context_set_fill_color(ctx, sel ? GColorBlack : GColorWhite);
  graphics_fill_rect(ctx, b, 0, GCornerNone);
  graphics_context_set_text_color(ctx, sel ? GColorWhite : GColorBlack);

  static const char *s_zh[4] = {"今日简报", "连接自检", "设备状态", "关于 Mica"};
  static const char *s_en[4] = {"Daily Brief", "Connection Test", "Device Status", "About Mica"};
  const char *label = (idx->row < 4) ? (zh ? s_zh[idx->row] : s_en[idx->row]) : "";
  graphics_draw_text(ctx, label, zh ? fonts_get()->zh_18 : fonts_get()->title_en,
      GRect(12, zh ? 12 : 8, b.size.w - 24, 28),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);

  graphics_context_set_fill_color(ctx, sel ? GColorDarkGray : GColorLightGray);
  graphics_fill_rect(ctx, GRect(0, b.size.h - 1, b.size.w, 1), 0, GCornerNone);
}

static void prv_select(MenuLayer *ml, MenuIndex *idx, void *ctx) {
  (void)ml;
  MenuWin *mw = (MenuWin *)ctx;
  switch (idx->row) {
    case 0:
      if (mw && mw->on_brief) mw->on_brief();
      break;
    case 1:
      prv_open_self_test();
      break;
    case 2:
      prv_open_device_status();
      break;
    case 3:
    default:
      prv_open_about();
      break;
  }
}

static void prv_back_click(ClickRecognizerRef rec, void *ctx) {
  (void)rec; (void)ctx;
  app_lifecycle_back_pressed();
  window_stack_pop(true);
}

static void prv_info_clicks(void *ctx) {
  (void)ctx;
  app_lifecycle_subscribe_buttons();
  window_single_click_subscribe(BUTTON_ID_BACK, prv_back_click);
}

static void prv_menu_clicks(void *ctx) {
  MenuWin *mw = (MenuWin *)ctx;
  app_lifecycle_subscribe_buttons();
  window_single_click_subscribe(BUTTON_ID_BACK, prv_back_click);
  menu_layer_set_click_config_onto_window(mw->menu_layer, mw->window);
}

static void prv_load(Window *window) {
  MenuWin *mw = (MenuWin *)window_get_user_data(window);
  Layer *root = window_get_root_layer(window);
  GRect b = layer_get_bounds(root);

  mw->hdr_layer = layer_create(GRect(0, 0, b.size.w, MENU_HDR_H));
  layer_set_update_proc(mw->hdr_layer, prv_hdr_draw);
  layer_add_child(root, mw->hdr_layer);

  mw->menu_layer = menu_layer_create(GRect(0, MENU_HDR_H, b.size.w, b.size.h - MENU_HDR_H));
  menu_layer_set_callbacks(mw->menu_layer, mw, (MenuLayerCallbacks) {
    .get_num_rows = prv_num_rows,
    .get_cell_height = prv_cell_h,
    .draw_row = prv_draw_row,
    .select_click = prv_select,
  });
  window_set_click_config_provider_with_context(mw->window, prv_menu_clicks, mw);
  layer_add_child(root, menu_layer_get_layer(mw->menu_layer));
}

static void prv_unload(Window *window) {
  MenuWin *mw = (MenuWin *)window_get_user_data(window);
  if (!mw) return;
  if (mw->menu_layer) menu_layer_destroy(mw->menu_layer);
  if (mw->hdr_layer) layer_destroy(mw->hdr_layer);
  window_destroy(window);
  free(mw);
}

void menu_window_push(MicaMenuBriefHandler on_brief) {
  app_lifecycle_activity();
  MenuWin *mw = (MenuWin *)calloc(1, sizeof(MenuWin));
  if (!mw) return;
  mw->on_brief = on_brief;
  mw->window = window_create();
  window_set_user_data(mw->window, mw);
  window_set_window_handlers(mw->window, (WindowHandlers) {
    .appear = prv_window_activity,
    .load = prv_load,
    .unload = prv_unload,
  });
  window_stack_push(mw->window, true);
}
