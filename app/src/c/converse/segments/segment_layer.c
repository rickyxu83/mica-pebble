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

#include "segment_layer.h"
#include "../conversation.h"
#include "info_layer.h"
#include "message_layer.h"
#include "widgets/weather_single_day.h"
#include "widgets/weather_current.h"
#include "widgets/weather_multi_day.h"
#include "widgets/number.h"
#include "widgets/timer.h"
#include "widgets/clarification.h"
#include "widgets/map.h"
#include "../../util/fonts.h"
#include "../../util/memory/sdk.h"
#include "../../util/logging.h"
#include "../../features.h"

#include <pebble.h>


typedef enum {
  SegmentTypeNone,
  SegmentTypeMessage,
  SegmentTypeInfo,
  SegmentTypeWeatherSingleDayWidget,
  SegmentTypeWeatherCurrentWidget,
  SegmentTypeWeatherMultiDayWidget,
  SegmentTypeTimerWidget,
  SegmentTypeNumberWidget,
  SegmentTypeClarificationWidget,
#if ENABLE_FEATURE_MAPS
  SegmentTypeMapWidget,
#endif
} SegmentType;

typedef struct {
  ConversationEntry* entry;
  TextLayer* assistant_label_layer;
  SegmentType type;
  union {
    // fun fact: every member of this union is actually a Layer*.
    // given this, we can get away with using a generic layer for layer-accepting functions.
    // also as a result, there is absolutely no warning if you call the wrong methods on these, sigh.
    Layer* layer;
    InfoLayer* info_layer;
    MessageLayer* message_layer;
    WeatherSingleDayWidget* weather_single_day_widget;
    WeatherCurrentWidget* weather_current_widget;
    WeatherMultiDayWidget* weather_multi_day_widget;
    TimerWidget* timer_widget;
    NumberWidget* number_widget;
    ClarificationWidget* clarification_widget;
#if ENABLE_FEATURE_MAPS
    MapWidget* map_widget;
#endif
  };
} SegmentLayerData;

static SegmentType prv_get_segment_type(ConversationEntry* entry);

#define ASSISTANT_LABEL_OFFSET 24

static void prv_segment_update_proc(Layer *layer, GContext *ctx) {
  SegmentLayerData *data = layer_get_data(layer);
  if (!data || !data->assistant_label_layer) {
    return;
  }
  const GRect bounds = layer_get_bounds(layer);
  // Outlined [RX] badge matching RootWindow's [SQL] badge style
  const GRect rx_pill = GRect(8, 4, 26, 15);
  graphics_context_set_stroke_color(ctx, GColorBlack);
  graphics_context_set_stroke_width(ctx, 1);
  graphics_draw_round_rect(ctx, rx_pill, 3);
  graphics_context_set_text_color(ctx, GColorBlack);
  graphics_draw_text(ctx, "RX", fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD),
      GRect(rx_pill.origin.x, rx_pill.origin.y - 1, rx_pill.size.w, 16),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);

  graphics_context_set_fill_color(ctx, GColorBlack);
  graphics_fill_rect(ctx, GRect(8, ASSISTANT_LABEL_OFFSET - 3, bounds.size.w - 16, 1), 0, GCornerNone);
}

SegmentLayer* segment_layer_create(GRect rect, ConversationEntry* entry, bool assistant_label) {
  Layer* layer = blayer_create_with_data(rect, sizeof(SegmentLayerData));
  SegmentLayerData* data = layer_get_data(layer);
  data->entry = entry;
  data->type = prv_get_segment_type(entry);
  layer_set_update_proc(layer, prv_segment_update_proc);
  GRect child_frame = GRect(0, 0, rect.size.w, rect.size.h);
#if defined(PBL_ROUND)
  // Text layers apply their own inner inset; offsetting both parent and child
  // confuses Pebble's nested dirty-region rendering. Cards use a parent inset.
  if (data->type != SegmentTypeMessage && data->type != SegmentTypeInfo) {
    child_frame = GRect(24, 0, rect.size.w - 48, rect.size.h);
  }
#endif
  if (assistant_label) {
    data->assistant_label_layer = btext_layer_create(GRect(39, 3, rect.size.w - 47, 16));
    text_layer_set_background_color(data->assistant_label_layer, GColorClear);
    text_layer_set_text_color(data->assistant_label_layer, GColorBlack);
    text_layer_set_font(data->assistant_label_layer, fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD));
    layer_add_child(layer, text_layer_get_layer(data->assistant_label_layer));
    text_layer_set_text(data->assistant_label_layer, "MICA");
    text_layer_set_text_alignment(data->assistant_label_layer, GTextAlignmentLeft);
    child_frame.origin.y = ASSISTANT_LABEL_OFFSET;
    child_frame.size.h -= ASSISTANT_LABEL_OFFSET;
  } else {
    data->assistant_label_layer = NULL;
  }
  data->layer = NULL;
  switch (data->type) {
    case SegmentTypeNone:
      break;
    case SegmentTypeMessage:
      data->message_layer = message_layer_create(child_frame, entry);
      break;
    case SegmentTypeInfo:
      data->info_layer = info_layer_create(child_frame, entry);
      break;
    case SegmentTypeWeatherSingleDayWidget:
      data->weather_single_day_widget = weather_single_day_widget_create(child_frame, entry);
      break;
    case SegmentTypeWeatherCurrentWidget:
      data->weather_current_widget = weather_current_widget_create(child_frame, entry);
      break;
    case SegmentTypeWeatherMultiDayWidget:
      data->weather_multi_day_widget = weather_multi_day_widget_create(child_frame, entry);
      break;
    case SegmentTypeTimerWidget:
      data->timer_widget = timer_widget_create(child_frame, entry);
      break;
    case SegmentTypeNumberWidget:
      data->number_widget = number_widget_create(child_frame, entry);
      break;
    case SegmentTypeClarificationWidget:
      data->clarification_widget = clarification_widget_create(child_frame, entry);
      break;
#if ENABLE_FEATURE_MAPS
    case SegmentTypeMapWidget:
      data->map_widget = map_widget_create(child_frame, entry);
      break;
#endif
  }
  GSize child_size = GSizeZero;
  if (data->layer) {
    layer_add_child(layer, data->layer);
    child_size = layer_get_frame(data->layer).size;
  }
  GRect final_size = GRect(rect.origin.x, rect.origin.y, rect.size.w, child_size.h);
  if (data->assistant_label_layer) {
    final_size.size.h += ASSISTANT_LABEL_OFFSET;
  }
  layer_set_frame(layer, final_size);
  return layer;
}

void segment_layer_destroy(SegmentLayer* layer) {
  BOBBY_LOG(APP_LOG_LEVEL_INFO, "destroying SegmentLayer %p.", layer);
  SegmentLayerData* data = layer_get_data(layer);
  switch (data->type) {
    case SegmentTypeNone:
      break;
    case SegmentTypeMessage:
      message_layer_destroy(data->message_layer);
      break;
    case SegmentTypeInfo:
      info_layer_destroy(data->info_layer);
      break;
    case SegmentTypeWeatherSingleDayWidget:
      weather_single_day_widget_destroy(data->weather_single_day_widget);
      break;
    case SegmentTypeWeatherCurrentWidget:
      weather_current_widget_destroy(data->weather_current_widget);
      break;
    case SegmentTypeWeatherMultiDayWidget:
      weather_multi_day_widget_destroy(data->weather_multi_day_widget);
      break;
    case SegmentTypeTimerWidget:
      timer_widget_destroy(data->timer_widget);
      break;
    case SegmentTypeNumberWidget:
      number_widget_destroy(data->number_widget);
      break;
    case SegmentTypeClarificationWidget:
      clarification_widget_destroy(data->clarification_widget);
      break;
#if ENABLE_FEATURE_MAPS
    case SegmentTypeMapWidget:
      map_widget_destroy(data->map_widget);
      break;
#endif
  }
  if (data->assistant_label_layer) {
    text_layer_destroy(data->assistant_label_layer);
  }
  layer_destroy(layer);
}

ConversationEntry* segment_layer_get_entry(SegmentLayer* layer) {
  SegmentLayerData* data = layer_get_data(layer);
  return data->entry;
}

void segment_layer_update(SegmentLayer* layer) {
  SegmentLayerData* data = layer_get_data(layer);
  switch (data->type) {
    case SegmentTypeNone:
      break;
    case SegmentTypeMessage:
      message_layer_update(data->message_layer);
      break;
    case SegmentTypeInfo:
      info_layer_update(data->info_layer);
      break;
    case SegmentTypeWeatherSingleDayWidget:
      weather_single_day_widget_update(data->weather_single_day_widget);
      break;
    case SegmentTypeWeatherCurrentWidget:
      weather_current_widget_update(data->weather_current_widget);
      break;
    case SegmentTypeWeatherMultiDayWidget:
      weather_multi_day_widget_update(data->weather_multi_day_widget);
      break;
    case SegmentTypeTimerWidget:
      timer_widget_update(data->timer_widget);
      break;
    case SegmentTypeNumberWidget:
      number_widget_update(data->number_widget);
      break;
    case SegmentTypeClarificationWidget:
      clarification_widget_update(data->clarification_widget);
      break;
#if ENABLE_FEATURE_MAPS
    case SegmentTypeMapWidget:
      map_widget_update(data->map_widget);
      break;
#endif
  }
  if (!data->layer) {
    return;
  }
  GSize child_size = layer_get_frame(data->layer).size;
  GPoint origin = layer_get_frame(layer).origin;
  GRect final_frame = GRect(origin.x, origin.y, layer_get_frame(layer).size.w, child_size.h);
  if (data->assistant_label_layer) {
    final_frame.size.h += ASSISTANT_LABEL_OFFSET;
  }
  layer_set_frame(layer, final_frame);
}

static SegmentType prv_get_segment_type(ConversationEntry* entry) {
  switch (conversation_entry_get_type(entry)) {
    case EntryTypeDeleted:
      return SegmentTypeNone;
    case EntryTypePrompt:
    case EntryTypeResponse:
      return SegmentTypeMessage;
    case EntryTypeThought:
    case EntryTypeError:
    case EntryTypeAction:
      return SegmentTypeInfo;
    case EntryTypeWidget:
      switch (conversation_entry_get_widget(entry)->type) {
        case ConversationWidgetTypeWeatherSingleDay:
          return SegmentTypeWeatherSingleDayWidget;
        case ConversationWidgetTypeWeatherCurrent:
          return SegmentTypeWeatherCurrentWidget;
        case ConversationWidgetTypeWeatherMultiDay:
          return SegmentTypeWeatherMultiDayWidget;
        case ConversationWidgetTypeTimer:
          return SegmentTypeTimerWidget;
        case ConversationWidgetTypeNumber:
          return SegmentTypeNumberWidget;
        case ConversationWidgetTypeClarification:
          return SegmentTypeClarificationWidget;
#if ENABLE_FEATURE_MAPS
        case ConversationWidgetTypeMap:
          return SegmentTypeMapWidget;
#endif
      }
      break;
  }
  BOBBY_LOG(APP_LOG_LEVEL_WARNING, "Unknown entry type %d.", conversation_entry_get_type(entry));
  return SegmentTypeNone;
}
