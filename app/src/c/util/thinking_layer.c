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

#include "thinking_layer.h"

#include <pebble.h>

#include "memory/sdk.h"

// Retro Radio LCD [RX] scanning indicator while Mica is thinking / receiving.
#define WAVE_CYCLE_MS 1200
#define REVEAL_IN_MS 160
#define REVEAL_OUT_MS 120

static void prv_animation_update(Animation* animation, const AnimationProgress progress);
static void prv_reveal_update(Animation* animation, const AnimationProgress progress);
static void prv_reveal_stopped(Animation* animation, bool finished, void* context);
static void prv_destroy_now(ThinkingLayer *layer);
static void prv_update_proc(Layer *layer, GContext *ctx);

static AnimationImplementation s_animation_implementation;
static AnimationImplementation s_reveal_implementation;

typedef struct {
  Animation *animation;
  Animation *reveal_animation;
  AnimationProgress progress;
  AnimationProgress reveal;
  AnimationProgress reveal_from;
  AnimationProgress reveal_to;
  GRect frame;
  bool dismissing;
} ThinkingLayerData;

static void prv_update_proc(Layer *layer, GContext *ctx) {
  ThinkingLayerData *data = layer_get_data(layer);
  if (!data || data->reveal == 0) {
    return;
  }
  const GRect bounds = layer_get_bounds(layer);
  const int16_t box_w = (int16_t)((int32_t)(bounds.size.w - 4) *
      (int32_t)data->reveal / (int32_t)ANIMATION_NORMALIZED_MAX);
  const int16_t box_h = bounds.size.h - 4;
  if (box_w < 36 || box_h < 18) {
    return;
  }
  const int16_t x0 = (bounds.size.w - box_w) / 2;
  const int16_t y0 = 2;
  const GRect pill = GRect(x0, y0, box_w, box_h);

  graphics_context_set_fill_color(ctx, GColorWhite);
  graphics_fill_rect(ctx, pill, 5, GCornersAll);
  graphics_context_set_stroke_color(ctx, GColorBlack);
  graphics_context_set_stroke_width(ctx, 2);
  graphics_draw_round_rect(ctx, pill, 5);

  if (box_w < 72) {
    return;
  }
  // Left solid [RX] badge
  const GRect rx_badge = GRect(x0 + 6, y0 + (box_h - 16) / 2, 28, 16);
  graphics_context_set_fill_color(ctx, GColorBlack);
  graphics_fill_rect(ctx, rx_badge, 3, GCornersAll);
  graphics_context_set_text_color(ctx, GColorWhite);
  graphics_draw_text(ctx, "RX", fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD),
      GRect(rx_badge.origin.x, rx_badge.origin.y - 1, rx_badge.size.w, 16),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);

  // 8 uniform-height scanner blocks sweeping left <-> right
  const int segs = 8;
  const int16_t seg_w = 10;
  const int16_t seg_gap = 4;
  const int16_t seg_h = 10;
  const int16_t sx0 = x0 + 42;
  const int16_t sy0 = y0 + (box_h - seg_h) / 2;
  const int phase = (int)(((uint64_t)data->progress * 12) / ANIMATION_NORMALIZED_MAX);
  const int head = (phase <= 6) ? phase : (12 - phase);
  for (int i = 0; i < segs; ++i) {
    int16_t sx = sx0 + i * (seg_w + seg_gap);
    if (sx + seg_w > x0 + box_w - 6) {
      break;
    }
    GRect sr = GRect(sx, sy0, seg_w, seg_h);
    if (i == head || i == head + 1) {
      graphics_context_set_fill_color(ctx, GColorBlack);
      graphics_fill_rect(ctx, sr, 0, GCornerNone);
    } else {
      graphics_context_set_stroke_color(ctx, GColorBlack);
      graphics_context_set_stroke_width(ctx, 1);
      graphics_draw_rect(ctx, sr);
    }
  }
}

ThinkingLayer* thinking_layer_create(GRect rect) {
  if (s_animation_implementation.update == NULL) {
    s_animation_implementation = (AnimationImplementation){
        .update = prv_animation_update
    };
    s_reveal_implementation = (AnimationImplementation){
        .update = prv_reveal_update
    };
  }

  ThinkingLayer* layer = blayer_create_with_data(rect, sizeof(ThinkingLayerData));
  ThinkingLayerData* data = layer_get_data(layer);
  data->progress = 0;
  data->reveal = 0;
  data->reveal_from = 0;
  data->reveal_to = ANIMATION_NORMALIZED_MAX;
  data->frame = rect;
  data->dismissing = false;
  layer_set_update_proc(layer, prv_update_proc);

  data->animation = animation_create();
  animation_set_curve(data->animation, AnimationCurveLinear);
  animation_set_duration(data->animation, WAVE_CYCLE_MS);
  animation_set_play_count(data->animation, ANIMATION_PLAY_COUNT_INFINITE);
  animation_set_handlers(data->animation, (AnimationHandlers){
      .started = NULL,
      .stopped = NULL,
  }, layer);
  animation_set_implementation(data->animation, &s_animation_implementation);
  animation_schedule(data->animation);

  data->reveal_animation = animation_create();
  animation_set_curve(data->reveal_animation, AnimationCurveEaseOut);
  animation_set_duration(data->reveal_animation, REVEAL_IN_MS);
  animation_set_handlers(data->reveal_animation, (AnimationHandlers){
      .started = NULL,
      .stopped = prv_reveal_stopped,
  }, layer);
  animation_set_implementation(data->reveal_animation, &s_reveal_implementation);
  animation_schedule(data->reveal_animation);
  return layer;
}

static void prv_deferred_anim_destroy(void *ctx) {
  animation_destroy((Animation *)ctx);
}

static void prv_destroy_now(ThinkingLayer *layer) {
  ThinkingLayerData* data = layer_get_data(layer);
  Animation *reveal = data->reveal_animation;
  data->reveal_animation = NULL;
  if (reveal) {
    animation_unschedule(reveal);
    animation_destroy(reveal);
  }
  if (data->animation) {
    animation_unschedule(data->animation);
    animation_destroy(data->animation);
    data->animation = NULL;
  }
  layer_remove_from_parent(layer);
  layer_destroy(layer);
}

void thinking_layer_destroy(ThinkingLayer *layer) {
  ThinkingLayerData* data = layer_get_data(layer);
  if (data->dismissing) {
    return;
  }
  prv_destroy_now(layer);
}

void thinking_layer_dismiss(ThinkingLayer *layer) {
  ThinkingLayerData* data = layer_get_data(layer);
  if (data->dismissing) {
    return;
  }
  if (data->reveal_animation) {
    Animation *old = data->reveal_animation;
    data->reveal_animation = NULL;
    animation_unschedule(old);
    animation_destroy(old);
  }
  data->dismissing = true;
  if (data->animation) {
    animation_unschedule(data->animation);
  }
  data->reveal_from = data->reveal;
  data->reveal_to = 0;
  data->reveal_animation = animation_create();
  animation_set_curve(data->reveal_animation, AnimationCurveEaseIn);
  animation_set_duration(data->reveal_animation, REVEAL_OUT_MS);
  animation_set_handlers(data->reveal_animation, (AnimationHandlers){
      .started = NULL,
      .stopped = prv_reveal_stopped,
  }, layer);
  animation_set_implementation(data->reveal_animation, &s_reveal_implementation);
  animation_schedule(data->reveal_animation);
}

static void prv_animation_update(Animation* animation, const AnimationProgress progress) {
  ThinkingLayer* layer = animation_get_context(animation);
  ThinkingLayerData* data = layer_get_data(layer);
  data->progress = progress;
  layer_mark_dirty(layer);
}

static void prv_reveal_update(Animation* animation, const AnimationProgress progress) {
  ThinkingLayer* layer = animation_get_context(animation);
  ThinkingLayerData* data = layer_get_data(layer);
  data->reveal = data->reveal_from +
      (AnimationProgress)(((int32_t)data->reveal_to - (int32_t)data->reveal_from) *
          (int32_t)progress / (int32_t)ANIMATION_NORMALIZED_MAX);
  layer_mark_dirty(layer);
}

static void prv_reveal_stopped(Animation* animation, bool finished, void* context) {
  (void)finished;
  ThinkingLayer* layer = context;
  ThinkingLayerData* data = layer_get_data(layer);
  if (data->reveal_animation != animation) {
    return;
  }
  data->reveal_animation = NULL;
  data->reveal = data->reveal_to;
  layer_mark_dirty(layer);
  app_timer_register(1, prv_deferred_anim_destroy, animation);
  if (data->dismissing) {
    prv_destroy_now(layer);
  }
}
