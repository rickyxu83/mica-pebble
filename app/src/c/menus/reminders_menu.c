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

#include "reminders_menu.h"
#include "../util/face_layer.h"
#include "../util/fonts.h"
#include "../util/style.h"
#include "../util/round.h"
#include "../util/transition.h"
#include "../util/i18n.h"
#include "../util/thinking_layer.h"
#include "../util/vector_layer.h"
#include "../util/time.h"
#include "../util/memory/malloc.h"
#include "../util/memory/sdk.h"
#include <pebble.h>
#include <pebble-events/pebble-events.h>

typedef struct {
  char *text;
  char *id;
  time_t time;
} Reminder;

// Custom page header replacing the firmware status bar (whose time
// text is tiny and not resizable): a 36 px time line in
// GOTHIC_28_BOLD over a 1 px separator; content starts below both.
#define MENU_HEADER_HEIGHT 36
#define MENU_CONTENT_TOP (MENU_HEADER_HEIGHT + 1)

typedef struct {
  Window *window;
  MenuLayer *menu_layer;
  TextLayer *header_layer;
  Layer *header_separator;
  ThinkingLayer *loading_layer;
  TextLayer *empty_text_layer;
  FaceLayer *empty_face_layer;
  EventHandle app_message_handle;
  EventHandle header_tick_handle;
  char header_time[8];
  Reminder *reminders;
  uint16_t num_reminders;
  uint16_t reminders_capacity;
  bool loading;
} RemindersMenuData;

static void prv_window_load(Window *window);
static void prv_window_appear(Window *window);
static void prv_window_disappear(Window *window);
static void prv_window_unload(Window *window);
static void prv_fetch_reminders(Window *window);
static void prv_app_message_received(DictionaryIterator *iter, void *context);
static uint16_t prv_get_num_rows(MenuLayer *menu_layer, uint16_t section_index, void *context);
static void prv_draw_row(GContext *ctx, const Layer *cell_layer, MenuIndex *cell_index, void *context);
static void prv_select_click(MenuLayer *menu_layer, MenuIndex *cell_index, void *context);
static void prv_delete_reminder_callback(ActionMenu *action_menu, const ActionMenuItem *action, void *context);
static void prv_show_empty(Window *window);
static void prv_action_menu_did_close(ActionMenu *action_menu, const ActionMenuItem *menu_item, void *context);
static void prv_header_tick_handler(struct tm *tick_time, TimeUnits units_changed, void *context);
static void prv_header_create(Window *window);
static void prv_header_update_time(RemindersMenuData *data);
static void prv_header_apply_colors(RemindersMenuData *data, GColor background, GColor foreground);

void reminders_menu_push() {
  Window *window = bwindow_create();
  RemindersMenuData *data = bmalloc(sizeof(RemindersMenuData));
  memset(data, 0, sizeof(RemindersMenuData));
  data->window = window;
  window_set_user_data(window, data);
  window_set_window_handlers(window, (WindowHandlers) {
    .load = prv_window_load,
    .appear = prv_window_appear,
    .disappear = prv_window_disappear,
    .unload = prv_window_unload,
  });
  mica_animate_window_push(window);
}

static void prv_show_empty(Window *window) {
  RemindersMenuData *data = window_get_user_data(window);
  Layer *root_layer = window_get_root_layer(window);
  GRect bounds = layer_get_bounds(root_layer);
  const FontsConfig *fonts = fonts_get_config();

  // Remove the menu and loading animation if present
  layer_remove_from_parent(menu_layer_get_layer(data->menu_layer));
  if (data->loading_layer) {
    thinking_layer_destroy(data->loading_layer);
    data->loading_layer = NULL;
  }
  window_set_click_config_provider(window, NULL);

  // Create empty state text if not exists
  if (!data->empty_text_layer) {
    data->empty_text_layer = btext_layer_create(GRect(10, MENU_CONTENT_TOP + 4, bounds.size.w - 20, bounds.size.h - MENU_CONTENT_TOP - 44));
    text_layer_set_text_color(data->empty_text_layer, gcolor_legible_over(ACCENT_COLOUR));
    text_layer_set_background_color(data->empty_text_layer, GColorClear);
    text_layer_set_font(data->empty_text_layer, fonts->title_font);
    text_layer_set_text_alignment(data->empty_text_layer, GTextAlignmentCenter);
    text_layer_set_text(data->empty_text_layer, S(STR_NO_REMINDERS));
  }

  // Create the empty state's mascot if not exists: a live face
  // running its idle expression rotation, in the frame the static
  // mark bitmap used to occupy.
  if (!data->empty_face_layer) {
    data->empty_face_layer = face_layer_create(GRect(bounds.size.w / 2 - 32, bounds.size.h - 88, 64, 64));
    face_layer_set_expression(data->empty_face_layer, FaceEyeDot, FaceEyeDot,
        FaceMouthOmega, 0, 0, 0, FacePropNone);
  }

  window_set_background_color(window, BRANDED_BACKGROUND_COLOUR);
  prv_header_apply_colors(data, BRANDED_BACKGROUND_COLOUR, gcolor_legible_over(BRANDED_BACKGROUND_COLOUR));
  layer_add_child(root_layer, text_layer_get_layer(data->empty_text_layer));
  layer_add_child(root_layer, face_layer_get_layer(data->empty_face_layer));
  face_layer_idle_start(data->empty_face_layer);
}

static void prv_header_separator_update(Layer *layer, GContext *ctx) {
  graphics_context_set_fill_color(ctx, COLOR_FALLBACK(GColorDarkGray, GColorBlack));
  graphics_fill_rect(ctx, layer_get_bounds(layer), 0, GCornerNone);
}

static void prv_header_create(Window *window) {
  RemindersMenuData *data = window_get_user_data(window);
  Layer *root_layer = window_get_root_layer(window);
  GRect bounds = layer_get_bounds(root_layer);
  data->header_layer = btext_layer_create(GRect(0, 0, bounds.size.w, MENU_HEADER_HEIGHT));
  text_layer_set_font(data->header_layer, fonts_get_system_font(FONT_KEY_GOTHIC_28_BOLD));
  text_layer_set_text_alignment(data->header_layer, GTextAlignmentCenter);
  layer_add_child(root_layer, text_layer_get_layer(data->header_layer));
  data->header_separator = blayer_create(GRect(0, MENU_HEADER_HEIGHT, bounds.size.w, 1));
  layer_set_update_proc(data->header_separator, prv_header_separator_update);
  layer_add_child(root_layer, data->header_separator);
  prv_header_update_time(data);
}

static void prv_header_update_time(RemindersMenuData *data) {
  time_t now = time(NULL);
  format_time(data->header_time, sizeof(data->header_time), localtime(&now));
  text_layer_set_text(data->header_layer, data->header_time);
}

static void prv_header_tick_handler(struct tm *tick_time, TimeUnits units_changed, void *context) {
  RemindersMenuData *data = window_get_user_data(context);
  format_time(data->header_time, sizeof(data->header_time), tick_time);
  text_layer_set_text(data->header_layer, data->header_time);
}

static void prv_header_apply_colors(RemindersMenuData *data, GColor background, GColor foreground) {
  text_layer_set_background_color(data->header_layer, background);
  text_layer_set_text_color(data->header_layer, foreground);
}

static void prv_window_load(Window *window) {
  RemindersMenuData *data = window_get_user_data(window);
  Layer *root_layer = window_get_root_layer(window);
  GRect bounds = layer_get_bounds(root_layer);

  window_set_background_color(window, BRANDED_BACKGROUND_COLOUR);

  prv_header_create(window);
  prv_header_apply_colors(data, BRANDED_BACKGROUND_COLOUR, gcolor_legible_over(BRANDED_BACKGROUND_COLOUR));
  data->header_tick_handle = events_tick_timer_service_subscribe_context(MINUTE_UNIT, prv_header_tick_handler, window);

  // Create menu layer but don't add it yet
  data->menu_layer = bmenu_layer_create(GRect(0, MENU_CONTENT_TOP,
    bounds.size.w, bounds.size.h - MENU_CONTENT_TOP));
  menu_layer_set_callbacks(data->menu_layer, window, (MenuLayerCallbacks) {
    .get_num_rows = prv_get_num_rows,
    .draw_row = prv_draw_row,
    .select_click = prv_select_click,
  });
  menu_layer_set_highlight_colors(data->menu_layer, SELECTION_HIGHLIGHT_COLOUR, 
    gcolor_legible_over(SELECTION_HIGHLIGHT_COLOUR));
  mica_round_menu(data->menu_layer);

  // Show loading animation
  data->loading_layer = thinking_layer_create(GRect(
    bounds.size.w / 2 - THINKING_LAYER_WIDTH / 2,
    bounds.size.h / 2 - THINKING_LAYER_HEIGHT / 2,
    THINKING_LAYER_WIDTH, THINKING_LAYER_HEIGHT));
  layer_add_child(root_layer, data->loading_layer);

  data->loading = true;
  data->app_message_handle = events_app_message_register_inbox_received(prv_app_message_received, window);
  prv_fetch_reminders(window);
}

static void prv_window_appear(Window *window) {
  RemindersMenuData *data = window_get_user_data(window);
  mica_page_apply_background(window);
  prv_header_apply_colors(data, mica_page_color(), GColorBlack);
  prv_header_update_time(data);
  menu_layer_set_normal_colors(data->menu_layer, mica_page_color(), GColorBlack);
  menu_layer_set_highlight_colors(data->menu_layer, SELECTION_HIGHLIGHT_COLOUR,
      gcolor_legible_over(SELECTION_HIGHLIGHT_COLOUR));
}

static void prv_window_disappear(Window *window) {
  RemindersMenuData *data = window_get_user_data(window);
  if (data->empty_face_layer) {
    face_layer_idle_stop(data->empty_face_layer);
  }
}

static void prv_free_reminders(RemindersMenuData *data) {
  if (data->reminders) {
    for (uint16_t i = 0; i < data->num_reminders; i++) {
      free(data->reminders[i].text);
      free(data->reminders[i].id);
    }
    free(data->reminders);
    data->reminders = NULL;
  }
  data->num_reminders = 0;
  data->reminders_capacity = 0;
}

static void prv_window_unload(Window *window) {
  mica_transition_cancel_for_window(window);
  RemindersMenuData *data = window_get_user_data(window);
  if (data->header_tick_handle) {
    events_tick_timer_service_unsubscribe(data->header_tick_handle);
    data->header_tick_handle = NULL;
  }
  menu_layer_destroy(data->menu_layer);
  text_layer_destroy(data->header_layer);
  layer_destroy(data->header_separator);
  if (data->loading_layer) {
    thinking_layer_destroy(data->loading_layer);
    data->loading_layer = NULL;
  }
  if (data->empty_text_layer) {
    text_layer_destroy(data->empty_text_layer);
  }
  if (data->empty_face_layer) {
    face_layer_idle_stop(data->empty_face_layer);
    face_layer_destroy(data->empty_face_layer);
  }
  events_app_message_unsubscribe(data->app_message_handle);
  prv_free_reminders(data);
  free(data);
  window_destroy(window);
}

static void prv_fetch_reminders(Window *window) {
  DictionaryIterator *iter;
  AppMessageResult res = app_message_outbox_begin(&iter);
  if (res != APP_MSG_OK || !iter) {
    return;
  }
  dict_write_uint8(iter, MESSAGE_KEY_REMINDER_LIST_REQUEST, 1);
  app_message_outbox_send();
}

static void prv_app_message_received(DictionaryIterator *iter, void *context) {
  Window *window = (Window *)context;
  RemindersMenuData *data = window_get_user_data(window);
  Layer *root_layer = window_get_root_layer(window);

  Tuple *count_tuple = dict_find(iter, MESSAGE_KEY_REMINDER_COUNT);
  if (count_tuple) {
    prv_free_reminders(data);
    int32_t raw_count = count_tuple->value->int32;
    if (raw_count <= 0) {
      // No reminders - show empty state
      prv_show_empty(window);
      return;
    }
    if (raw_count > 64) {
      raw_count = 64;
    }
    data->reminders_capacity = (uint16_t)raw_count;
    data->reminders = bmalloc(sizeof(Reminder) * data->reminders_capacity);
    data->num_reminders = 0;
    return;
  }

  Tuple *text_tuple = dict_find(iter, MESSAGE_KEY_REMINDER_TEXT);
  Tuple *id_tuple = dict_find(iter, MESSAGE_KEY_REMINDER_ID);
  Tuple *time_tuple = dict_find(iter, MESSAGE_KEY_REMINDER_TIME);

  if (text_tuple && id_tuple && time_tuple && data->reminders && data->num_reminders < data->reminders_capacity) {
    // Allocate and copy the text
    size_t text_len = strlen(text_tuple->value->cstring) + 1;
    data->reminders[data->num_reminders].text = bmalloc(text_len);
    strncpy(data->reminders[data->num_reminders].text, text_tuple->value->cstring, text_len);

    // Allocate and copy the id
    size_t id_len = strlen(id_tuple->value->cstring) + 1;
    data->reminders[data->num_reminders].id = bmalloc(id_len);
    strncpy(data->reminders[data->num_reminders].id, id_tuple->value->cstring, id_len);
    
    // Copy the time
    data->reminders[data->num_reminders].time = (time_t)time_tuple->value->int32;
    data->num_reminders++;

    // If we've received all reminders, show the menu
    if (data->num_reminders == data->reminders_capacity) {
      window_set_background_color(window, GColorWhite);
      prv_header_apply_colors(data, GColorWhite, GColorBlack);
      data->loading = false;
      if (data->loading_layer) {
        thinking_layer_destroy(data->loading_layer);
        data->loading_layer = NULL;
      }
      layer_add_child(root_layer, menu_layer_get_layer(data->menu_layer));
      menu_layer_set_click_config_onto_window(data->menu_layer, window);
      menu_layer_reload_data(data->menu_layer);
    }
  }
}

static uint16_t prv_get_num_rows(MenuLayer *menu_layer, uint16_t section_index, void *context) {
  RemindersMenuData *data = window_get_user_data(context);
  return data->num_reminders;
}

static void prv_draw_row(GContext *ctx, const Layer *cell_layer, MenuIndex *cell_index, void *context) {
  RemindersMenuData *data = window_get_user_data(context);
  Reminder *reminder = &data->reminders[cell_index->row];
  const FontsConfig *fonts = fonts_get_config();

  char time_text[32];
  format_datetime(time_text, sizeof(time_text), reminder->time);

  GRect bounds = layer_get_bounds(cell_layer);
  GColor fg = menu_cell_layer_is_highlighted(cell_layer)
      ? gcolor_legible_over(SELECTION_HIGHLIGHT_COLOUR)
      : GColorBlack;
  graphics_context_set_text_color(ctx, fg);
  graphics_draw_text(ctx, reminder->text,
    i18n_is_chinese() ? fonts->title_font : fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD),
    GRect(4, i18n_is_chinese() ? 1 : -4, bounds.size.w - 8, 24),
    GTextOverflowModeTrailingEllipsis,
    GTextAlignmentLeft,
    NULL);
  graphics_draw_text(ctx, time_text,
    i18n_is_chinese() ? fonts->small_font : fonts_get_system_font(FONT_KEY_GOTHIC_18),
    GRect(4, i18n_is_chinese() ? 22 : 20, bounds.size.w - 8, 20),
    GTextOverflowModeTrailingEllipsis,
    GTextAlignmentLeft,
    NULL);
}

static void prv_action_menu_did_close(ActionMenu *action_menu, const ActionMenuItem *menu_item, void *context) {
  action_menu_hierarchy_destroy(action_menu_get_root_level(action_menu), NULL, NULL);
}

static void prv_select_click(MenuLayer *menu_layer, MenuIndex *cell_index, void *context) {
  RemindersMenuData *data = window_get_user_data(context);
  Reminder *reminder = &data->reminders[cell_index->row];
  
  // Show action menu for deletion
  ActionMenuLevel *root_level = baction_menu_level_create(1);
  action_menu_level_add_action(root_level, S(STR_DELETE), prv_delete_reminder_callback, reminder);
  
  ActionMenuConfig config = (ActionMenuConfig) {
    .root_level = root_level,
    .colors = {
      .background = BRANDED_BACKGROUND_COLOUR,
      .foreground = gcolor_legible_over(BRANDED_BACKGROUND_COLOUR),
    },
    .align = ActionMenuAlignCenter,
    .context = data,
    .did_close = prv_action_menu_did_close,
  };
  
  action_menu_open(&config);
}

static void prv_delete_reminder_callback(ActionMenu *action_menu, const ActionMenuItem *action, void *context) {
  Reminder *reminder = (Reminder *)action_menu_item_get_action_data(action);
  RemindersMenuData *data = action_menu_get_context(action_menu);
  
  // Send delete message to phone
  DictionaryIterator *iter;
  if (app_message_outbox_begin(&iter) == APP_MSG_OK && iter) {
    dict_write_cstring(iter, MESSAGE_KEY_REMINDER_DELETE, reminder->id);
    app_message_outbox_send();
  }
  
  // Update locally
  for (uint16_t i = 0; i < data->num_reminders; i++) {
    if (strcmp(data->reminders[i].id, reminder->id) == 0) {
      // Free the text of the deleted reminder
      free(data->reminders[i].text);
      free(data->reminders[i].id);
      // Move remaining reminders up
      memmove(&data->reminders[i], &data->reminders[i + 1], 
              (data->num_reminders - i - 1) * sizeof(Reminder));
      data->num_reminders--;
      
      if (data->num_reminders == 0) {
        prv_show_empty(data->window);
      } else {
        menu_layer_reload_data(data->menu_layer);
      }
      break;
    }
  }
} 
