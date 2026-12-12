#include "app_lifecycle.h"

#include <pebble.h>

#include "../core/log.h"
#include "../core/settings.h"
#include "voice_engine.h"

#define LIFE_TAG "LIFE"
#define LIFE_TICK_MS 1000U

static AppTimer *s_timer = NULL;
static uint64_t s_last_activity_ms = 0;
static uint8_t s_busy_count = 0;
static bool s_exiting = false;
static bool s_return_watchface = false;

static uint64_t prv_now_ms(void) {
  time_t s;
  uint16_t ms;
  time_ms(&s, &ms);
  return ((uint64_t)(uint32_t)s * 1000ULL) + ms;
}

static void prv_tick(void *context) {
  (void)context;
  s_timer = NULL;
  if (s_exiting) return;
  uint64_t now = prv_now_ms();
  uint16_t sec = settings_get()->idle_exit_sec;
  if (sec == 0 || s_busy_count > 0 || voice_engine_state() != VoiceStateIdle ||
      settings_is_config_open()) {
    // Busy time never counts toward idle; resume a complete interval afterwards.
    s_last_activity_ms = now;
  } else if (now - s_last_activity_ms >= (uint64_t)sec * 1000ULL) {
    MICA_LOG_I(LIFE_TAG, "idle timeout sec=%u -> exit", (unsigned)sec);
    app_lifecycle_exit();
    return;
  }
  s_timer = app_timer_register(LIFE_TICK_MS, prv_tick, NULL);
}

void app_lifecycle_activity(void) {
  s_last_activity_ms = prv_now_ms();
}

void app_lifecycle_busy_inc(void) {
  if (s_busy_count < 255U) s_busy_count++;
  app_lifecycle_activity();
}

void app_lifecycle_busy_dec(void) {
  if (s_busy_count > 0U) s_busy_count--;
  app_lifecycle_activity();
}

bool app_lifecycle_is_busy(void) {
  return s_busy_count > 0;
}

void app_lifecycle_exit(void) {
  if (s_exiting) return;
  s_exiting = true;
  s_return_watchface = true;
  if (s_timer) {
    app_timer_cancel(s_timer);
    s_timer = NULL;
  }
  if (voice_engine_state() != VoiceStateIdle) {
    voice_engine_cancel(true);
  }
  // Popping all windows runs their normal unload/deinit cleanup before app exit.
  window_stack_pop_all(false);
}

void app_lifecycle_init(void) {
  s_exiting = false;
  s_return_watchface = false;
  s_busy_count = 0;
  app_lifecycle_activity();
  s_timer = app_timer_register(LIFE_TICK_MS, prv_tick, NULL);
}

void app_lifecycle_deinit(void) {
  if (s_timer) {
    app_timer_cancel(s_timer);
    s_timer = NULL;
  }
  s_exiting = true;
  s_busy_count = 0;
}

void app_lifecycle_back_pressed(void) {
  app_lifecycle_activity();
  // v0.4.10 policy: every Back-initiated exit is an intentional successful
  // action. The flag has no effect while a short Back merely pops one window;
  // it only applies when the app actually exits (including long Back).
  s_return_watchface = true;
}

bool app_lifecycle_return_watchface(void) {
  return s_return_watchface;
}

static void prv_button_activity(ClickRecognizerRef recognizer, void *ctx) {
  (void)recognizer; (void)ctx;
  app_lifecycle_activity();
}

void app_lifecycle_subscribe_buttons(void) {
  // Pebble explicitly forbids raw/long overrides for BUTTON_ID_BACK.
  window_raw_click_subscribe(BUTTON_ID_UP, prv_button_activity, NULL, NULL);
  window_raw_click_subscribe(BUTTON_ID_DOWN, prv_button_activity, NULL, NULL);
  window_raw_click_subscribe(BUTTON_ID_SELECT, prv_button_activity, NULL, NULL);
}
