#include <assert.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include <pebble.h>
#include "core/settings.h"
#include "service/app_lifecycle.h"
#include "service/voice_engine.h"

static uint64_t s_now_ms;
static MicaSettings s_settings;
static bool s_config_open;
static MicaVoiceState s_voice_state;
static uint32_t s_pop_all_count;
static uint32_t s_voice_cancel_count;

struct AppTimer { bool active; uint64_t fire_ms; AppTimerCallback cb; void *ctx; };
static struct AppTimer s_timer;

void app_log(uint8_t level, const char *file, int line, const char *fmt, ...) {
  (void)level; (void)file; (void)line; (void)fmt;
}
void time_ms(time_t *tloc, uint16_t *out_ms) {
  if (tloc) *tloc = (time_t)(s_now_ms / 1000ULL);
  if (out_ms) *out_ms = (uint16_t)(s_now_ms % 1000ULL);
}
AppTimer *app_timer_register(uint32_t timeout_ms, AppTimerCallback callback, void *ctx) {
  assert(timeout_ms == 1000);
  assert(!s_timer.active);
  s_timer.active = true;
  s_timer.fire_ms = s_now_ms + timeout_ms;
  s_timer.cb = callback;
  s_timer.ctx = ctx;
  return &s_timer;
}
void app_timer_cancel(AppTimer *timer) {
  assert(timer == &s_timer);
  s_timer.active = false;
  s_timer.cb = NULL;
}
static void advance(uint32_t ms) {
  uint64_t target = s_now_ms + ms;
  while (s_timer.active && s_timer.fire_ms <= target) {
    s_now_ms = s_timer.fire_ms;
    AppTimerCallback cb = s_timer.cb;
    s_timer.active = false;
    s_timer.cb = NULL;
    cb(s_timer.ctx);
  }
  s_now_ms = target;
}
void window_raw_click_subscribe(ButtonId id, ClickHandler down, ClickHandler up, void *ctx) {
  (void)id; (void)down; (void)up; (void)ctx;
}
void window_stack_pop_all(bool animated) { (void)animated; s_pop_all_count++; }

const MicaSettings *settings_get(void) { return &s_settings; }
bool settings_is_config_open(void) { return s_config_open; }
MicaVoiceState voice_engine_state(void) { return s_voice_state; }
void voice_engine_cancel(bool notify_phone) { (void)notify_phone; s_voice_cancel_count++; }

static void reset_sim(void) {
  app_lifecycle_deinit();
  memset(&s_timer, 0, sizeof(s_timer));
  memset(&s_settings, 0, sizeof(s_settings));
  s_now_ms = 100000;
  s_settings.idle_exit_sec = 30;
  s_config_open = false;
  s_voice_state = VoiceStateIdle;
  s_pop_all_count = 0;
  s_voice_cancel_count = 0;
  app_lifecycle_init();
}

static void test_timeout_and_activity_reset(void) {
  reset_sim();
  advance(29000);
  assert(s_pop_all_count == 0);
  advance(1000);
  assert(s_pop_all_count == 1);

  reset_sim();
  advance(20000);
  app_lifecycle_activity();
  advance(29000);
  assert(s_pop_all_count == 0);
  advance(1000);
  assert(s_pop_all_count == 1);
}

static void test_busy_refcount_and_voice_are_excluded(void) {
  reset_sim();
  app_lifecycle_busy_inc();
  app_lifecycle_busy_inc();
  app_lifecycle_busy_dec();
  advance(60000);
  assert(s_pop_all_count == 0);
  assert(app_lifecycle_is_busy());
  app_lifecycle_busy_dec();
  advance(29000);
  assert(s_pop_all_count == 0);
  advance(1000);
  assert(s_pop_all_count == 1);

  reset_sim();
  s_voice_state = VoiceStateRecording;
  advance(60000);
  assert(s_pop_all_count == 0);
  s_voice_state = VoiceStateIdle;
  advance(30000);
  assert(s_pop_all_count == 1);
}

static void test_off_config_and_live_setting_change(void) {
  reset_sim();
  s_config_open = true;
  advance(60000);
  assert(s_pop_all_count == 0);
  s_config_open = false;
  advance(30000);
  assert(s_pop_all_count == 1);

  reset_sim();
  s_settings.idle_exit_sec = 0;
  advance(180000);
  assert(s_pop_all_count == 0);

  reset_sim();
  advance(10000);
  s_settings.idle_exit_sec = 0;
  advance(60000);
  assert(s_pop_all_count == 0);
  s_settings.idle_exit_sec = 30;
  advance(29000);
  assert(s_pop_all_count == 0);
  advance(1000);
  assert(s_pop_all_count == 1);
}

static void test_direct_exit_cleans_voice_and_is_idempotent(void) {
  reset_sim();
  s_voice_state = VoiceStateTranscribing;
  app_lifecycle_exit();
  assert(s_voice_cancel_count == 1);
  assert(s_pop_all_count == 1);
  app_lifecycle_exit();
  assert(s_voice_cancel_count == 1 && s_pop_all_count == 1);
}

int main(void) {
  test_timeout_and_activity_reset();
  test_busy_refcount_and_voice_are_excluded();
  test_off_config_and_live_setting_change();
  test_direct_exit_cleans_voice_and_is_idempotent();
  printf("C app lifecycle tests passed (30s + activity reset + busy refcount + voice/config guards + off + live setting + exit cleanup)\n");
  return 0;
}
