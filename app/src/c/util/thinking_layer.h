/*
 * Copyright 2025 Google LLC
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

#ifndef THINKING_LAYER_H
#define THINKING_LAYER_H

#include <pebble.h>

// Compact Radio LCD [RX] scanner strip shown while awaiting a reply.
#define THINKING_LAYER_WIDTH 168
#define THINKING_LAYER_HEIGHT 34

typedef Layer ThinkingLayer;


ThinkingLayer* thinking_layer_create(GRect rect);
void thinking_layer_destroy(ThinkingLayer *layer);
// Animated dismissal for a layer the caller has already detached from
// its parent: shrinks out, then destroys itself. Use thinking_layer_destroy
// for layers that are still parented (e.g. window teardown).
void thinking_layer_dismiss(ThinkingLayer *layer);

#endif
