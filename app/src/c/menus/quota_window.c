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

#include "quota_window.h"
#include "usage_layer.h"
#include "../util/fonts.h"
#include "../util/thinking_layer.h"
#include "../util/style.h"
#include "../util/round.h"
#include "../util/transition.h"
#include "../util/i18n.h"
#include "../util/memory/malloc.h"
#include "../util/memory/sdk.h"
#include "../util/logging.h"

#include <pebble.h>
#include <pebble-events/pebble-events.h>

typedef struct {
  UsageLayer* usage_layer;
  TextLayer* explanation_layer;
  ThinkingLayer* loading_layer;
  EventHandle app_message_handle;
  ScrollLayer* scroll_layer;
  StatusBarLayer* status_bar;
  char explanation[620];
} QuotaWindowData;

static void prv_window_load(Window* window);
static void prv_window_appear(Window* window);
static void prv_window_unload(Window* window);
static void prv_fetch_quota(Window* window);
static void prv_app_message_received(DictionaryIterator* iter, void* context);

void push_quota_window() {
  QuotaWindowData* data = bmalloc(sizeof(QuotaWindowData));
  Window* window = bwindow_create();
  window_set_user_data(window, data);
  window_set_window_handlers(window, (WindowHandlers) {
    .load = prv_window_load,
    .appear = prv_window_appear,
    .unload = prv_window_unload,
  });
  mica_animate_window_push(window);
}

static void prv_window_load(Window* window) {
  QuotaWindowData* data = window_get_user_data(window);
  Layer* root_layer = window_get_root_layer(window);
  GRect bounds = layer_get_bounds(root_layer);
  const FontsConfig *fonts = fonts_get_config();
  data->status_bar = bstatus_bar_layer_create();
  bobby_status_bar_config(data->status_bar);
  data->scroll_layer = bscroll_layer_create(GRect(0, STATUS_BAR_LAYER_HEIGHT, bounds.size.w, bounds.size.h - STATUS_BAR_LAYER_HEIGHT));
  scroll_layer_set_content_size(data->scroll_layer, GSize(bounds.size.w, 300));
  scroll_layer_set_click_config_onto_window(data->scroll_layer, window);
  scroll_layer_set_shadow_hidden(data->scroll_layer, true);
  data->usage_layer = usage_layer_create(GRect(10, 5, bounds.size.w - 20, 20));
  data->explanation_layer = btext_layer_create(GRect(10, 25, bounds.size.w - 20, 750));
  text_layer_set_font(data->explanation_layer, fonts->text_font);
  scroll_layer_add_child(data->scroll_layer, (Layer *)data->explanation_layer);
  scroll_layer_add_child(data->scroll_layer, (Layer *)data->usage_layer);
  // We need to look up the quota, so we'll show a running pony while we do that.
  data->loading_layer = thinking_layer_create(GRect(bounds.size.w / 2 - THINKING_LAYER_WIDTH / 2,
      bounds.size.h / 2 - THINKING_LAYER_HEIGHT / 2, THINKING_LAYER_WIDTH, THINKING_LAYER_HEIGHT));
  layer_add_child(root_layer, data->loading_layer);
  layer_add_child(root_layer, (Layer *)data->status_bar);
  data->app_message_handle = events_app_message_register_inbox_received(prv_app_message_received, window);
  prv_fetch_quota(window);
}

static void prv_window_appear(Window* window) {
  QuotaWindowData* data = window_get_user_data(window);
  mica_page_apply_background(window);
  mica_page_status_bar_colors(data->status_bar);
}

static void prv_window_unload(Window* window) {
  mica_transition_cancel_for_window(window);
  QuotaWindowData* data = window_get_user_data(window);
  usage_layer_destroy(data->usage_layer);
  text_layer_destroy(data->explanation_layer);
  if (data->loading_layer) {
    thinking_layer_destroy(data->loading_layer);
    data->loading_layer = NULL;
  }
  events_app_message_unsubscribe(data->app_message_handle);
  scroll_layer_destroy(data->scroll_layer);
  status_bar_layer_destroy(data->status_bar);
  free(data);
  window_destroy(window);
}

static void prv_fetch_quota(Window* window) {
  DictionaryIterator* iter;
  AppMessageResult res = app_message_outbox_begin(&iter);
  if (res != APP_MSG_OK || !iter) {
    BOBBY_LOG(APP_LOG_LEVEL_WARNING, "Failed to request quota: %d", res);
    return;
  }
  dict_write_uint8(iter, MESSAGE_KEY_QUOTA_REQUEST, 1);
  app_message_outbox_send();
}

static void prv_app_message_received(DictionaryIterator* iter, void* context) {
  Window *window = (Window *)context;
  QuotaWindowData* data = window_get_user_data(window);
  Layer* root_layer = window_get_root_layer(window);
  GRect bounds = layer_get_bounds(root_layer);
  Tuple* tuple = dict_find(iter, MESSAGE_KEY_QUOTA_RESPONSE_USED);
  if(!tuple) {
    return;
  }
  int used = tuple->value->int32;
  tuple = dict_find(iter, MESSAGE_KEY_QUOTA_RESPONSE_REMAINING);
  if (!tuple) {
    return;
  }
  int remaining = tuple->value->int32;
  uint64_t percentage = PERCENTAGE_MAX;
  BOBBY_LOG(APP_LOG_LEVEL_INFO, "Quota: %d used, %d remaining", used, remaining);
  Tuple *gemini_tuple = dict_find(iter, MESSAGE_KEY_QUOTA_IS_GEMINI_API);
  Tuple *text_tuple = dict_find(iter, MESSAGE_KEY_QUOTA_RESPONSE_TEXT);
  int64_t total = (int64_t)used + (int64_t)remaining;
  if (gemini_tuple && gemini_tuple->value->int32 && text_tuple && text_tuple->length > 0) {
    if (total > 0 && used > 0) {
      percentage = ((uint64_t)used * PERCENTAGE_MAX) / (uint64_t)total;
    } else {
      percentage = 0;
    }
    strncpy(data->explanation, text_tuple->value->cstring, sizeof(data->explanation) - 1);
    data->explanation[sizeof(data->explanation) - 1] = '\0';
  } else if (used == 0 && remaining == 0) {
    percentage = 0;
    strncpy(data->explanation, S(STR_NO_SUBSCRIPTION), sizeof(data->explanation) - 1);
    data->explanation[sizeof(data->explanation) - 1] = '\0';
  } else if (total <= 0) {
    percentage = used > 0 ? PERCENTAGE_MAX : 0;
    snprintf(data->explanation, sizeof(data->explanation), "You've reached or exceeded your Mica monthly budget estimate. The estimate is informational only; your provider bills actual usage.");
  } else {
    int display_percent = used > 0 ? (int)(((uint64_t)used * 100) / (uint64_t)total) : 0;
    percentage = used > 0 ? ((uint64_t)used * PERCENTAGE_MAX) / (uint64_t)total : 0;
    snprintf(data->explanation, sizeof(data->explanation), "You've used %d%% of your Mica monthly budget estimate. The estimate is informational only; your provider bills actual usage.", display_percent);
  }
  if (percentage > PERCENTAGE_MAX) {
    percentage = PERCENTAGE_MAX;
  }
  text_layer_set_text(data->explanation_layer, data->explanation);
  usage_layer_set_percentage(data->usage_layer, (int16_t)percentage);
  if (data->loading_layer) {
    thinking_layer_destroy(data->loading_layer);
    data->loading_layer = NULL;
  }
  layer_add_child(root_layer, (Layer *)data->scroll_layer);
  mica_round_scroll_text(data->explanation_layer, data->scroll_layer);
  GSize text_size = text_layer_get_content_size(data->explanation_layer);
  text_size.h += 5;
  text_layer_set_size(data->explanation_layer, text_size);
  scroll_layer_set_content_size(data->scroll_layer, GSize(bounds.size.w, text_size.h + 25));
}
