#include <assert.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include <pebble.h>
#include "core/bus.h"
#include "core/persist.h"
#include "core/protocol.h"
#include "service/schedule_service.h"

// Deterministic virtual Pebble runtime for the real (non-MICA_HOST_TEST) service.
static time_t s_now = 1767225600; // 2026-01-01 00:00:00 UTC
static AppLaunchReason s_launch_reason;
static bool s_has_launch_event;
static WakeupId s_launch_wid;
static int32_t s_launch_cookie;
static WakeupId s_next_wid = 100;
static int s_wakeup_cancel_all_count;

struct AppTimer {
  bool active;
  AppTimerCallback cb;
  void *ctx;
};
static struct AppTimer s_timer;

time_t __wrap_time(time_t *out) {
  if (out) *out = s_now;
  return s_now;
}

void app_log(uint8_t log_level, const char *src_filename, int src_line_number,
             const char *fmt, ...) {
  (void)log_level; (void)src_filename; (void)src_line_number; (void)fmt;
}

AppTimer *app_timer_register(uint32_t timeout_ms, AppTimerCallback callback, void *callback_data) {
  assert(timeout_ms == 1000);
  assert(!s_timer.active);
  s_timer.active = true;
  s_timer.cb = callback;
  s_timer.ctx = callback_data;
  return &s_timer;
}

void app_timer_cancel(AppTimer *timer) {
  assert(timer == &s_timer);
  s_timer.active = false;
  s_timer.cb = NULL;
  s_timer.ctx = NULL;
}

static void fire_foreground_timer(void) {
  assert(s_timer.active && s_timer.cb);
  AppTimerCallback cb = s_timer.cb;
  void *ctx = s_timer.ctx;
  s_timer.active = false;
  s_timer.cb = NULL;
  s_timer.ctx = NULL;
  cb(ctx);
}

AppLaunchReason launch_reason(void) {
  return s_launch_reason;
}

WakeupId wakeup_schedule(time_t timestamp, int32_t cookie, bool notify_if_missed) {
  (void)cookie;
  assert(timestamp > s_now);
  assert(notify_if_missed);
  return s_next_wid++;
}

void wakeup_cancel_all(void) {
  s_wakeup_cancel_all_count++;
}

bool wakeup_get_launch_event(WakeupId *wakeup_id, int32_t *cookie) {
  if (!s_has_launch_event) return false;
  if (wakeup_id) *wakeup_id = s_launch_wid;
  if (cookie) *cookie = s_launch_cookie;
  return true;
}

static MicaScheduleRecord s_saved;
static bool s_has_saved;
static MicaScheduleChunk s_chunks[MICA_SCHED_CHUNK_COUNT];
static bool s_chunk_valid[MICA_SCHED_CHUNK_COUNT];
static bool s_chunk_mode;

bool persist_exists(const uint32_t key) {
  if (key < MICA_PERSIST_KEY_SCHEDULES ||
      key >= MICA_PERSIST_KEY_SCHEDULES + MICA_SCHED_CHUNK_COUNT) return false;
  uint8_t c = (uint8_t)(key - MICA_PERSIST_KEY_SCHEDULES);
  return s_chunk_mode ? s_chunk_valid[c] : (c == 0 && s_has_saved);
}

int persist_read_data(const uint32_t key, void *buffer, const size_t buffer_size) {
  assert(key >= MICA_PERSIST_KEY_SCHEDULES &&
         key < MICA_PERSIST_KEY_SCHEDULES + MICA_SCHED_CHUNK_COUNT);
  uint8_t c = (uint8_t)(key - MICA_PERSIST_KEY_SCHEDULES);
  if (s_chunk_mode) {
    if (!s_chunk_valid[c] || buffer_size != sizeof(MicaScheduleChunk)) return -1;
    memcpy(buffer, &s_chunks[c], sizeof(MicaScheduleChunk));
    return (int)sizeof(MicaScheduleChunk);
  }
  if (c != 0 || !s_has_saved || buffer_size != sizeof(s_saved)) return -1;
  memcpy(buffer, &s_saved, sizeof(s_saved));
  return (int)sizeof(s_saved);
}

int persist_write_data(const uint32_t key, const void *data, const size_t size) {
  assert(key >= MICA_PERSIST_KEY_SCHEDULES &&
         key < MICA_PERSIST_KEY_SCHEDULES + MICA_SCHED_CHUNK_COUNT);
  uint8_t c = (uint8_t)(key - MICA_PERSIST_KEY_SCHEDULES);
  if (size == sizeof(MicaScheduleChunk)) {
    assert(size <= 256);
    if (!s_chunk_mode) {
      s_chunk_mode = true;
      memset(s_chunk_valid, 0, sizeof(s_chunk_valid));
    }
    memcpy(&s_chunks[c], data, sizeof(MicaScheduleChunk));
    s_chunk_valid[c] = true;
    if (c == MICA_SCHED_CHUNK_COUNT - 1) {
      for (uint8_t i = 0; i < MICA_SCHED_CHUNK_COUNT; ++i) assert(s_chunk_valid[i]);
      assert(schedule_unpack_chunks(s_chunks, &s_saved));
      s_has_saved = true;
    }
    return (int)size;
  }
  assert(c == 0 && size == sizeof(s_saved));
  memcpy(&s_saved, data, sizeof(s_saved));
  s_has_saved = true;
  return (int)size;
}

AppMessageResult app_message_outbox_begin(DictionaryIterator **iterator) {
  if (iterator) *iterator = NULL;
  return APP_MSG_BUSY;
}
AppMessageResult app_message_outbox_send(void) { return APP_MSG_BUSY; }
void dict_write_uint32(DictionaryIterator *iter, uint32_t key, uint32_t value) {
  (void)iter; (void)key; (void)value;
}
void dict_write_int32(DictionaryIterator *iter, uint32_t key, int32_t value) {
  (void)iter; (void)key; (void)value;
}
void dict_write_cstring(DictionaryIterator *iter, uint32_t key, const char *value) {
  (void)iter; (void)key; (void)value;
}

MicaBusHandle bus_register_inbox(MicaBusInboxHandler handler, void *context) {
  (void)handler; (void)context;
  return 1;
}
void bus_unregister_inbox(MicaBusHandle handle) { (void)handle; }
bool bus_read_u32(DictionaryIterator *iter, uint32_t key, uint32_t *out) {
  (void)iter; (void)key; (void)out;
  return false;
}
bool bus_read_str(DictionaryIterator *iter, uint32_t key, char *dst, size_t dst_size) {
  (void)iter; (void)key; (void)dst; (void)dst_size;
  return false;
}

static MicaScheduleItem s_fired[8];
static uint16_t s_fired_count;
static void on_fired(const MicaScheduleItem *item) {
  assert(item);
  assert(s_fired_count < 8);
  s_fired[s_fired_count++] = *item;
}

static MicaScheduleItem make_item(uint32_t id, uint8_t kind, time_t target,
                                  uint8_t repeat, int32_t wid) {
  MicaScheduleItem item;
  memset(&item, 0, sizeof(item));
  item.id = id;
  item.kind = kind;
  item.target_time = target;
  item.repeat_mask = repeat;
  item.wakeup_id = wid;
  snprintf(item.title, sizeof(item.title), "id-%lu", (unsigned long)id);
  return item;
}

static void seed_items(const MicaScheduleItem *items, uint16_t count, uint32_t next_id) {
  schedule_pack_record(items, count, next_id, &s_saved);
  s_has_saved = true;
  s_chunk_mode = false; // Exercise legacy read + automatic chunked migration.
}

static const MicaScheduleItem *saved_by_id(uint32_t id) {
  if (!s_has_saved) return NULL;
  for (uint16_t i = 0; i < s_saved.count; ++i) {
    if (s_saved.items[i].id == id) return &s_saved.items[i];
  }
  return NULL;
}

static void reset_runtime(void) {
  memset(&s_timer, 0, sizeof(s_timer));
  memset(&s_saved, 0, sizeof(s_saved));
  memset(&s_chunks, 0, sizeof(s_chunks));
  memset(s_chunk_valid, 0, sizeof(s_chunk_valid));
  memset(s_fired, 0, sizeof(s_fired));
  s_has_saved = false;
  s_chunk_mode = false;
  s_fired_count = 0;
  s_launch_reason = APP_LAUNCH_USER;
  s_has_launch_event = false;
  s_launch_wid = -1;
  s_launch_cookie = 0;
  s_next_wid = 100;
  s_wakeup_cancel_all_count = 0;
}

static void set_wakeup_launch(uint32_t cookie, WakeupId wid) {
  s_launch_reason = APP_LAUNCH_WAKEUP;
  s_has_launch_event = true;
  s_launch_cookie = (int32_t)cookie;
  s_launch_wid = wid;
}

static void test_wakeup_preserves_every_one_shot_kind(void) {
  const uint8_t kinds[] = {
    MICA_SCHED_KIND_ALARM, MICA_SCHED_KIND_TIMER, MICA_SCHED_KIND_REMINDER
  };
  for (uint8_t k = 0; k < 3; ++k) {
    reset_runtime();
    MicaScheduleItem item = make_item(42 + k, kinds[k], s_now - 1, 0, 77 + k);
    seed_items(&item, 1, 100);
    set_wakeup_launch(item.id, item.wakeup_id);

    schedule_init();
    // Regression: init used to delete this expired item before launch matching.
    assert(s_saved.count == 1);
    MicaScheduleItem fired;
    assert(schedule_handle_wakeup_launch(&fired));
    assert(fired.id == item.id && fired.kind == kinds[k]);
    assert(s_saved.count == 0);
    assert(s_fired_count == 0); // Cold launch is returned to app.c, not foreground callback.
    schedule_deinit();
  }
}

static void test_wakeup_consumes_target_then_restores_prune_and_repeat(void) {
  reset_runtime();
  MicaScheduleItem items[3];
  items[0] = make_item(1, MICA_SCHED_KIND_TIMER, s_now - 1, 0, 51);
  items[1] = make_item(2, MICA_SCHED_KIND_REMINDER, s_now - 500, 0, 52);
  items[2] = make_item(3, MICA_SCHED_KIND_ALARM, s_now - 3600, 0x7F, 53);
  seed_items(items, 3, 4);
  set_wakeup_launch(1, 51);
  schedule_init();
  MicaScheduleItem fired;
  assert(schedule_handle_wakeup_launch(&fired) && fired.id == 1);
  assert(s_saved.count == 1); // target + stale one-shot removed, repeat retained
  const MicaScheduleItem *repeat = saved_by_id(3);
  assert(repeat && repeat->target_time > s_now && repeat->repeat_mask == 0x7F);
  assert(repeat->wakeup_id >= 0);
  schedule_deinit();
}

static void test_chunked_record_survives_wakeup_reinit(void) {
  reset_runtime();
  schedule_init();
  schedule_set_fired_cb(on_fired);
  uint32_t id = 0;
  time_t target = s_now + 20;
  assert(schedule_add(MICA_SCHED_KIND_TIMER, target, 0, "chunked", &id) == 0);
  assert(s_chunk_mode && s_saved.count == 1);
  WakeupId wid = saved_by_id(id)->wakeup_id;
  schedule_deinit();

  // Keep persisted chunks, simulate process death and later OS wakeup.
  s_fired_count = 0;
  s_now = target;
  set_wakeup_launch(id, wid);
  schedule_init();
  MicaScheduleItem fired;
  assert(schedule_handle_wakeup_launch(&fired));
  assert(fired.id == id && fired.kind == MICA_SCHED_KIND_TIMER);
  assert(s_saved.count == 0);
  schedule_deinit();
}

static void test_repeating_wakeup_rolls_and_rings(void) {
  reset_runtime();
  MicaScheduleItem item = make_item(9, MICA_SCHED_KIND_ALARM, s_now - 10, 0x7F, 59);
  seed_items(&item, 1, 10);
  set_wakeup_launch(9, 59);
  schedule_init();
  MicaScheduleItem fired;
  assert(schedule_handle_wakeup_launch(&fired));
  assert(fired.id == 9 && fired.target_time == s_now - 10);
  const MicaScheduleItem *saved = saved_by_id(9);
  assert(s_saved.count == 1 && saved && saved->target_time > s_now);
  schedule_deinit();
}

static void test_unmatched_wakeup_and_normal_launch_keep_old_prune_semantics(void) {
  reset_runtime();
  MicaScheduleItem items[2];
  items[0] = make_item(4, MICA_SCHED_KIND_TIMER, s_now - 1, 0, 61);
  items[1] = make_item(5, MICA_SCHED_KIND_TIMER, s_now + 500, 0, 62);
  seed_items(items, 2, 6);
  set_wakeup_launch(999, 999);
  schedule_init();
  MicaScheduleItem fired;
  assert(!schedule_handle_wakeup_launch(&fired));
  assert(s_saved.count == 1 && saved_by_id(5) && !saved_by_id(4));
  schedule_deinit();

  reset_runtime();
  seed_items(items, 2, 6);
  schedule_init(); // ordinary launch still prunes immediately
  assert(s_saved.count == 1 && saved_by_id(5) && !saved_by_id(4));
  schedule_deinit();
}

static void test_foreground_timer_dispatches_all_one_shot_kinds(void) {
  reset_runtime();
  schedule_init();
  schedule_set_fired_cb(on_fired);
  uint32_t ids[3] = {0};
  time_t target = s_now + 10;
  assert(schedule_add(MICA_SCHED_KIND_TIMER, target, 0, "timer", &ids[0]) == 0);
  assert(schedule_add(MICA_SCHED_KIND_ALARM, target, 0, "alarm", &ids[1]) == 0);
  assert(schedule_add(MICA_SCHED_KIND_REMINDER, target, 0, "reminder", &ids[2]) == 0);
  assert(s_saved.count == 3);

  s_now = target;
  for (uint16_t i = 0; i < 3; ++i) {
    fire_foreground_timer();
    assert(s_fired_count == i + 1);
    assert(s_fired[i].id == ids[i]);
    assert(s_saved.count == 2 - i); // fired item consumed before callback
  }
  assert(s_timer.active); // recurring foreground poll remains armed
  schedule_deinit();
  assert(!s_timer.active);
}

static void test_foreground_list_prune_cannot_race_due_item(void) {
  reset_runtime();
  schedule_init();
  schedule_set_fired_cb(on_fired);
  uint32_t id = 0;
  time_t target = s_now + 5;
  assert(schedule_add(MICA_SCHED_KIND_REMINDER, target, 0, "due", &id) == 0);
  s_now = target + 1;

  MicaScheduleItem listed[MICA_SCHED_MAX_ITEMS];
  uint16_t n = schedule_list(0, listed, MICA_SCHED_MAX_ITEMS);
  assert(n == 0);
  assert(s_fired_count == 1 && s_fired[0].id == id);
  assert(s_saved.count == 0);
  schedule_deinit();
}

static void test_foreground_repeating_alarm_fires_and_rolls(void) {
  reset_runtime();
  schedule_init();
  schedule_set_fired_cb(on_fired);
  uint32_t id = 0;
  time_t target = s_now + 5;
  assert(schedule_add(MICA_SCHED_KIND_ALARM, target, 0x7F, "daily", &id) == 0);
  s_now = target;
  fire_foreground_timer();
  assert(s_fired_count == 1 && s_fired[0].id == id);
  const MicaScheduleItem *saved = saved_by_id(id);
  assert(s_saved.count == 1 && saved && saved->target_time > s_now);
  assert(saved->repeat_mask == 0x7F && saved->wakeup_id >= 0);
  schedule_deinit();
}

int main(void) {
  test_wakeup_preserves_every_one_shot_kind();
  test_wakeup_consumes_target_then_restores_prune_and_repeat();
  test_chunked_record_survives_wakeup_reinit();
  test_repeating_wakeup_rolls_and_rings();
  test_unmatched_wakeup_and_normal_launch_keep_old_prune_semantics();
  test_foreground_timer_dispatches_all_one_shot_kinds();
  test_foreground_list_prune_cannot_race_due_item();
  test_foreground_repeating_alarm_fires_and_rolls();
  printf("C schedule service tests passed (wakeup prune race + one-shots + repeat + foreground dispatch)\n");
  return 0;
}
