#include <pebble.h>

#include "core/bus.h"
#include "core/fonts.h"
#include "core/log.h"
#include "core/settings.h"

#define APP_TAG "APP"

// Phase 0 bring-up boot window (replaced by preserved Radio LCD HomeWindow in Phase 1).
static Window *s_boot_window = NULL;
static Layer *s_boot_layer = NULL;

static void prv_boot_draw(Layer *layer, GContext *ctx) {
  const GRect bounds = layer_get_bounds(layer);
  graphics_context_set_fill_color(ctx, GColorLightGray);
  graphics_fill_rect(ctx, bounds, 0, GCornerNone);
  graphics_context_set_text_color(ctx, GColorBlack);
  graphics_draw_text(ctx, "MICA 0.4",
      fonts_get()->channel_hero,
      GRect(0, 82, bounds.size.w, 36),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  graphics_draw_text(ctx, "PHASE 0 CORE READY",
      fonts_get()->small_en,
      GRect(0, 124, bounds.size.w, 20),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
}

static void prv_boot_load(Window *window) {
  Layer *root = window_get_root_layer(window);
  s_boot_layer = layer_create(layer_get_bounds(root));
  layer_set_update_proc(s_boot_layer, prv_boot_draw);
  layer_add_child(root, s_boot_layer);
  bus_send_u8(MESSAGE_KEY_SYS_READY, 1);
}

static void prv_boot_unload(Window *window) {
  (void)window;
  if (s_boot_layer) {
    layer_destroy(s_boot_layer);
    s_boot_layer = NULL;
  }
}

static void prv_init(void) {
  MICA_LOG_I(APP_TAG, "Mica v0.4.0 init (emery)");
  bus_init();
  settings_init();
  app_touch_navigation_enable(true);
  fonts_init();

  s_boot_window = window_create();
  window_set_window_handlers(s_boot_window, (WindowHandlers) {
    .load = prv_boot_load,
    .unload = prv_boot_unload,
  });
  window_stack_push(s_boot_window, false);
}

static void prv_deinit(void) {
  if (s_boot_window) {
    window_destroy(s_boot_window);
    s_boot_window = NULL;
  }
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
