#include "list_window.h"

#include <pebble.h>
#include <pebble-events/pebble-events.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "../core/bus.h"
#include "../core/fonts.h"
#include "../core/protocol.h"
#include "../core/settings.h"
#include "../service/app_lifecycle.h"
#include "../service/schedule_service.h"

#define LIST_HEADER_H 28
#define LIST_FOOTER_H 24
#define LIST_ROW_H    44

typedef struct {
  Window *window;
  Layer *header_layer;
  Layer *body_layer;
  MenuLayer *menu_layer;
  uint8_t kind;
  MicaScheduleItem items[MICA_SCHED_MAX_ITEMS];
  uint16_t count;
  bool confirming_delete;
  uint32_t confirm_id;
  EventHandle tick_handle;
  char clock_str[8];
} ListWin;

static void prv_format_repeat(uint8_t mask, bool zh, char *dst, size_t cap) {
  if (mask == 0) {
    dst[0] = '\0';
    return;
  }
  if (mask == 0x7F) {
    snprintf(dst, cap, "%s", zh ? "每天" : "Daily");
    return;
  }
  if (mask == 0x1F) {
    snprintf(dst, cap, "%s", zh ? "工作日" : "Wkdays");
    return;
  }
  static const char *s_zh[7] = {"一", "二", "三", "四", "五", "六", "日"};
  static const char *s_en[7] = {"M", "T", "W", "T", "F", "S", "S"};
  size_t pos = 0;
  if (zh) {
    int w = snprintf(dst, cap, "周");
    if (w > 0) pos = (size_t)w;
  }
  for (int i = 0; i < 7 && pos + 4 < cap; ++i) {
    if (mask & (1U << i)) {
      int w = snprintf(dst + pos, cap - pos, "%s", zh ? s_zh[i] : s_en[i]);
      if (w > 0) pos += (size_t)w;
    }
  }
}

static void prv_reload(ListWin *lw) {
  lw->count = schedule_list(lw->kind, lw->items, MICA_SCHED_MAX_ITEMS);
  if (lw->confirming_delete) {
    bool still_exists = false;
    for (uint16_t i = 0; i < lw->count; ++i) {
      if (lw->items[i].id == lw->confirm_id) { still_exists = true; break; }
    }
    if (!still_exists) {
      lw->confirming_delete = false;
      lw->confirm_id = 0;
    }
  }
  if (lw->menu_layer) {
    layer_set_hidden(menu_layer_get_layer(lw->menu_layer), lw->count == 0);
    menu_layer_reload_data(lw->menu_layer);
  }
  if (lw->header_layer) layer_mark_dirty(lw->header_layer);
  if (lw->body_layer) layer_mark_dirty(lw->body_layer);
}

static void prv_header_draw(Layer *layer, GContext *ctx) {
  Window *w = layer_get_window(layer);
  ListWin *lw = w ? (ListWin *)window_get_user_data(w) : NULL;
  if (!lw) return;
  GRect b = layer_get_bounds(layer);
  bool zh = settings_is_zh();

  graphics_context_set_fill_color(ctx, GColorBlack);
  graphics_fill_rect(ctx, b, 0, GCornerNone);
  graphics_context_set_text_color(ctx, GColorWhite);

  const char *ch_label = "CH-01";
  const char *title = zh ? "闹钟" : "ALARMS";
  if (lw->kind == MICA_SCHED_KIND_TIMER) {
    ch_label = "CH-02";
    title = zh ? "计时器" : "TIMERS";
  } else if (lw->kind == MICA_SCHED_KIND_REMINDER) {
    ch_label = "CH-03";
    title = zh ? "提醒" : "REMIND";
  }
  char left[32];
  snprintf(left, sizeof(left), "%s %s (%u)", ch_label, title, (unsigned)lw->count);
  graphics_draw_text(ctx, left, zh ? fonts_get()->zh_18 : fonts_get()->small_en,
      GRect(6, zh ? 3 : 5, b.size.w - 58, 22),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);

  graphics_draw_text(ctx, lw->clock_str, fonts_get()->small_en,
      GRect(b.size.w - 52, 6, 46, 18),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);
}

static void prv_body_draw(Layer *layer, GContext *ctx) {
  Window *w = layer_get_window(layer);
  ListWin *lw = w ? (ListWin *)window_get_user_data(w) : NULL;
  if (!lw) return;
  GRect b = layer_get_bounds(layer);
  bool zh = settings_is_zh();

  graphics_context_set_fill_color(ctx, GColorLightGray);
  graphics_fill_rect(ctx, b, 0, GCornerNone);

  if (lw->count == 0) {
    // Clean LCD wireframe empty card
    GRect card = GRect(12, 34, b.size.w - 24, 108);
    graphics_context_set_fill_color(ctx, GColorWhite);
    graphics_fill_rect(ctx, card, 6, GCornersAll);
    graphics_context_set_stroke_color(ctx, GColorBlack);
    graphics_context_set_stroke_width(ctx, 2);
    graphics_draw_round_rect(ctx, card, 6);

    graphics_context_set_text_color(ctx, GColorBlack);
    const char *empty_t = zh ? "暂无记录" : "NO ITEMS";
    const char *hint = zh ? "返回主页长按中键\n语音快速新建" : "Hold SELECT on Home\nto create by voice";
    graphics_draw_text(ctx, empty_t, zh ? fonts_get()->zh_18 : fonts_get()->title_en,
        GRect(card.origin.x + 8, card.origin.y + 18, card.size.w - 16, 26),
        GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
    graphics_draw_text(ctx, hint, zh ? fonts_get()->zh_18 : fonts_get()->small_en,
        GRect(card.origin.x + 8, card.origin.y + 52, card.size.w - 16, 46),
        GTextOverflowModeWordWrap, GTextAlignmentCenter, NULL);
  }

  // Bottom bar: either delete confirm prompt or normal hint
  GRect foot = GRect(0, b.size.h - LIST_FOOTER_H, b.size.w, LIST_FOOTER_H);
  graphics_context_set_fill_color(ctx, lw->confirming_delete ? GColorRed : GColorBlack);
  graphics_fill_rect(ctx, foot, 0, GCornerNone);
  graphics_context_set_text_color(ctx, GColorWhite);
  const char *f_text;
  if (lw->confirming_delete) {
    f_text = zh ? "再按中键删除 · 返回取消" : "SELECT: DEL · BACK: KEEP";
  } else if (lw->count > 0) {
    f_text = zh ? "长按中键删除条目" : "HOLD SELECT TO DELETE";
  } else {
    f_text = zh ? "离线本地事实源" : "OFFLINE LOCAL STORE";
  }
  graphics_draw_text(ctx, f_text, zh ? fonts_get()->zh_18 : fonts_get()->small_en,
      GRect(4, foot.origin.y + (zh ? 1 : 4), foot.size.w - 8, 20),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
}

static uint16_t prv_num_rows(MenuLayer *ml, uint16_t section, void *ctx) {
  (void)ml; (void)section;
  ListWin *lw = (ListWin *)ctx;
  return lw ? lw->count : 0;
}

static int16_t prv_cell_height(MenuLayer *ml, MenuIndex *idx, void *ctx) {
  (void)ml; (void)idx; (void)ctx;
  return LIST_ROW_H;
}

static void prv_draw_row(GContext *ctx, const Layer *cell, MenuIndex *idx, void *context) {
  ListWin *lw = (ListWin *)context;
  if (!lw || idx->row >= lw->count) return;
  const MicaScheduleItem *it = &lw->items[idx->row];
  bool sel = menu_cell_layer_is_highlighted(cell);
  bool zh = settings_is_zh();
  GRect b = layer_get_bounds(cell);

  graphics_context_set_fill_color(ctx, sel ? GColorBlack : GColorWhite);
  graphics_fill_rect(ctx, b, 0, GCornerNone);
  graphics_context_set_text_color(ctx, sel ? GColorWhite : GColorBlack);

  char primary[20];
  time_t now = time(NULL);
  if (it->kind == MICA_SCHED_KIND_TIMER) {
    int32_t rem = (int32_t)(it->target_time - now);
    if (rem < 0) rem = 0;
    int h = rem / 3600;
    int m = (rem % 3600) / 60;
    int s = rem % 60;
    if (h > 0) snprintf(primary, sizeof(primary), "%d:%02d:%02d", h, m, s);
    else snprintf(primary, sizeof(primary), "%02d:%02d", m, s);
  } else {
    struct tm *t = localtime(&it->target_time);
    strftime(primary, sizeof(primary), "%H:%M", t);
  }

  graphics_draw_text(ctx, primary, fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD),
      GRect(8, 2, 86, 26),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);

  char sub[48] = "";
  if (it->kind == MICA_SCHED_KIND_ALARM && it->repeat_mask != 0) {
    char rep[20];
    prv_format_repeat(it->repeat_mask, zh, rep, sizeof(rep));
    if (it->title[0]) snprintf(sub, sizeof(sub), "%s · %s", rep, it->title);
    else snprintf(sub, sizeof(sub), "%s", rep);
  } else if (it->title[0]) {
    snprintf(sub, sizeof(sub), "%s", it->title);
  } else if (it->kind == MICA_SCHED_KIND_REMINDER) {
    struct tm *t = localtime(&it->target_time);
    strftime(sub, sizeof(sub), "%m/%d", t);
  }

  if (sub[0]) {
    graphics_draw_text(ctx, sub, zh ? fonts_get()->zh_18 : fonts_get()->small_en,
        GRect(92, 10, b.size.w - 98, 24),
        GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);
  }

  // Row bottom divider
  graphics_context_set_fill_color(ctx, sel ? GColorDarkGray : GColorLightGray);
  graphics_fill_rect(ctx, GRect(0, b.size.h - 1, b.size.w, 1), 0, GCornerNone);
}

static void prv_notify_phone_delete(uint8_t kind, uint32_t id) {
  if (kind != MICA_SCHED_KIND_REMINDER) {
    return;
  }
  DictionaryIterator *out = NULL;
  if (app_message_outbox_begin(&out) == APP_MSG_OK && out) {
    dict_write_uint8(out, MESSAGE_KEY_SCHED_OP, MICA_SCHED_OP_DELETE);
    dict_write_uint8(out, MESSAGE_KEY_SCHED_KIND, kind);
    dict_write_uint32(out, MESSAGE_KEY_SCHED_ID, id);
    app_message_outbox_send();
  }
}

static void prv_select_click(MenuLayer *ml, MenuIndex *idx, void *ctx) {
  (void)ml;
  ListWin *lw = (ListWin *)ctx;
  if (!lw || idx->row >= lw->count) return;
  if (lw->confirming_delete && lw->items[idx->row].id == lw->confirm_id) {
    uint32_t del_id = lw->confirm_id;
    lw->confirming_delete = false;
    lw->confirm_id = 0;
    schedule_delete_by_id(del_id);
    prv_notify_phone_delete(lw->kind, del_id);
    vibes_short_pulse();
    prv_reload(lw);
  } else if (lw->confirming_delete) {
    lw->confirming_delete = false;
    lw->confirm_id = 0;
    layer_mark_dirty(lw->body_layer);
  }
}

static void prv_select_long(MenuLayer *ml, MenuIndex *idx, void *ctx) {
  (void)ml;
  ListWin *lw = (ListWin *)ctx;
  if (!lw || idx->row >= lw->count) return;
  lw->confirming_delete = true;
  lw->confirm_id = lw->items[idx->row].id;
  vibes_short_pulse();
  layer_mark_dirty(lw->body_layer);
}

static void prv_tick(struct tm *t, TimeUnits units, void *ctx) {
  (void)units;
  ListWin *lw = (ListWin *)ctx;
  if (!lw) return;
  strftime(lw->clock_str, sizeof(lw->clock_str), "%H:%M", t);
  if (lw->header_layer) layer_mark_dirty(lw->header_layer);
  if (lw->kind == MICA_SCHED_KIND_TIMER && lw->count > 0 && lw->menu_layer) {
    layer_mark_dirty(menu_layer_get_layer(lw->menu_layer));
  }
}

static void prv_back_click(ClickRecognizerRef rec, void *ctx) {
  (void)rec; (void)ctx;
  app_lifecycle_back_pressed();
  window_stack_pop(true);
}

static void prv_clicks(void *ctx) {
  ListWin *lw = (ListWin *)ctx;
  app_lifecycle_subscribe_buttons();
  window_single_click_subscribe(BUTTON_ID_BACK, prv_back_click);
  menu_layer_set_click_config_onto_window(lw->menu_layer, lw->window);
}

static void prv_window_activity(Window *window) {
  (void)window;
  app_lifecycle_activity();
}

static void prv_load(Window *window) {
  ListWin *lw = (ListWin *)window_get_user_data(window);
  Layer *root = window_get_root_layer(window);
  GRect b = layer_get_bounds(root);

  lw->body_layer = layer_create(b);
  layer_set_update_proc(lw->body_layer, prv_body_draw);
  layer_add_child(root, lw->body_layer);

  lw->header_layer = layer_create(GRect(0, 0, b.size.w, LIST_HEADER_H));
  layer_set_update_proc(lw->header_layer, prv_header_draw);
  layer_add_child(root, lw->header_layer);

  GRect ml_frame = GRect(0, LIST_HEADER_H, b.size.w, b.size.h - LIST_HEADER_H - LIST_FOOTER_H);
  lw->menu_layer = menu_layer_create(ml_frame);
  menu_layer_set_callbacks(lw->menu_layer, lw, (MenuLayerCallbacks) {
    .get_num_rows = prv_num_rows,
    .get_cell_height = prv_cell_height,
    .draw_row = prv_draw_row,
    .select_click = prv_select_click,
    .select_long_click = prv_select_long,
  });
  window_set_click_config_provider_with_context(lw->window, prv_clicks, lw);
  layer_add_child(root, menu_layer_get_layer(lw->menu_layer));

  TimeUnits unit = (lw->kind == MICA_SCHED_KIND_TIMER) ? SECOND_UNIT : MINUTE_UNIT;
  lw->tick_handle = events_tick_timer_service_subscribe_context(unit, prv_tick, lw);
  time_t now = time(NULL);
  prv_tick(localtime(&now), unit, lw);
  prv_reload(lw);
}

static void prv_unload(Window *window) {
  ListWin *lw = (ListWin *)window_get_user_data(window);
  if (!lw) return;
  if (lw->tick_handle) {
    events_tick_timer_service_unsubscribe(lw->tick_handle);
    lw->tick_handle = NULL;
  }
  if (lw->menu_layer) menu_layer_destroy(lw->menu_layer);
  if (lw->header_layer) layer_destroy(lw->header_layer);
  if (lw->body_layer) layer_destroy(lw->body_layer);
  window_destroy(window);
  free(lw);
}

void list_window_push(uint8_t sched_kind) {
  app_lifecycle_activity();
  ListWin *lw = (ListWin *)calloc(1, sizeof(ListWin));
  if (!lw) return;
  lw->kind = sched_kind;
  lw->window = window_create();
  window_set_user_data(lw->window, lw);
  window_set_window_handlers(lw->window, (WindowHandlers) {
    .appear = prv_window_activity,
    .load = prv_load,
    .unload = prv_unload,
  });
  window_stack_push(lw->window, true);
}
