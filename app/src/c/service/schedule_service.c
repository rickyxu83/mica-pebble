#include "schedule_service.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "../core/log.h"
#include "../core/persist.h"

#define SCHED_TAG "SCHED"
#define OS_MAX_WAKEUPS 8U
#define SCHED_FOREGROUND_POLL_MS 1000U

// Convert tm_wday (0=Sun..6=Sat) -> Mica bit index (0=Mon..6=Sun)
static int prv_wday_to_bit(int tm_wday) {
  return (tm_wday == 0) ? 6 : (tm_wday - 1);
}

// DST-safe & arbitrary-offline-gap-safe next occurrence calculation using calendar mktime.
time_t schedule_next_occurrence(time_t scheduled, uint8_t repeat_mask, time_t now) {
  if (repeat_mask == 0) {
    return 0;
  }
  struct tm sched_tm;
  struct tm *tmp = localtime(&scheduled);
  if (!tmp) {
    return 0;
  }
  sched_tm = *tmp;
  int target_hour = sched_tm.tm_hour;
  int target_min = sched_tm.tm_min;
  int target_sec = sched_tm.tm_sec;

  time_t base = (now > scheduled) ? now : scheduled;
  struct tm base_tm;
  tmp = localtime(&base);
  if (!tmp) {
    return 0;
  }
  base_tm = *tmp;

  for (int day_off = 0; day_off <= 8; ++day_off) {
    struct tm cand = base_tm;
    cand.tm_mday += day_off;
    cand.tm_hour = target_hour;
    cand.tm_min = target_min;
    cand.tm_sec = target_sec;
    cand.tm_isdst = -1; // Let mktime resolve DST transition cleanly
    time_t cand_ts = mktime(&cand);
    if (cand_ts <= base) {
      continue;
    }
    struct tm *resolved = localtime(&cand_ts);
    if (!resolved) {
      continue;
    }
    int bit = prv_wday_to_bit(resolved->tm_wday);
    if ((repeat_mask & (1U << bit)) != 0) {
      return cand_ts;
    }
  }
  return 0;
}

void schedule_sort_items(MicaScheduleItem *items, uint16_t count) {
  for (uint16_t i = 1; i < count; ++i) {
    MicaScheduleItem key = items[i];
    int j = (int)i - 1;
    while (j >= 0 && items[j].target_time > key.target_time) {
      items[j + 1] = items[j];
      j--;
    }
    items[j + 1] = key;
  }
}

void schedule_pack_record(const MicaScheduleItem *items, uint16_t count,
                          uint32_t next_id, MicaScheduleRecord *rec) {
  memset(rec, 0, sizeof(*rec));
  if (count > MICA_SCHED_MAX_ITEMS) count = MICA_SCHED_MAX_ITEMS;
  rec->magic = MICA_PERSIST_MAGIC;
  rec->version = MICA_SCHEDULES_VER;
  rec->count = count;
  rec->next_id = next_id ? next_id : 1;
  for (uint16_t i = 0; i < count; ++i) {
    rec->items[i] = items[i];
    rec->items[i].title[MICA_SCHED_TITLE_MAX - 1] = '\0';
  }
  rec->checksum = mica_fnv1a_32(&rec->count,
      (uint32_t)(sizeof(rec->count) + sizeof(rec->next_id) + sizeof(rec->items)));
}

bool schedule_unpack_record(const MicaScheduleRecord *rec,
                            MicaScheduleItem *out_items, uint16_t *out_count,
                            uint32_t *out_next_id) {
  if (!rec || !out_items || !out_count || !out_next_id) {
    return false;
  }
  if (rec->magic != MICA_PERSIST_MAGIC || rec->version != MICA_SCHEDULES_VER ||
      rec->count > MICA_SCHED_MAX_ITEMS) {
    return false;
  }
  uint32_t expected = mica_fnv1a_32(&rec->count,
      (uint32_t)(sizeof(rec->count) + sizeof(rec->next_id) + sizeof(rec->items)));
  if (rec->checksum != expected) {
    return false;
  }
  *out_count = rec->count;
  *out_next_id = rec->next_id ? rec->next_id : 1;
  for (uint16_t i = 0; i < rec->count; ++i) {
    out_items[i] = rec->items[i];
    out_items[i].title[MICA_SCHED_TITLE_MAX - 1] = '\0';
  }
  return true;
}

void schedule_pack_chunk(const MicaScheduleRecord *rec, uint8_t chunk_index,
                         MicaScheduleChunk *out_chunk) {
  if (!out_chunk) return;
  memset(out_chunk, 0, sizeof(*out_chunk));
  if (!rec || chunk_index >= MICA_SCHED_CHUNK_COUNT ||
      rec->count > MICA_SCHED_MAX_ITEMS) {
    return;
  }
  uint16_t start = (uint16_t)chunk_index * MICA_SCHED_CHUNK_ITEMS;
  uint16_t remaining = rec->count > start ? (uint16_t)(rec->count - start) : 0;
  uint16_t count = remaining > MICA_SCHED_CHUNK_ITEMS ? MICA_SCHED_CHUNK_ITEMS : remaining;
  out_chunk->magic = MICA_PERSIST_MAGIC;
  out_chunk->version = MICA_SCHED_CHUNK_VER;
  out_chunk->chunk_index = chunk_index;
  out_chunk->chunk_count = MICA_SCHED_CHUNK_COUNT;
  out_chunk->total_count = rec->count;
  out_chunk->count = count;
  out_chunk->next_id = rec->next_id;
  out_chunk->record_checksum = rec->checksum;
  for (uint16_t i = 0; i < count; ++i) {
    out_chunk->items[i] = rec->items[start + i];
  }
  out_chunk->checksum = mica_fnv1a_32(&out_chunk->version,
      (uint32_t)(offsetof(MicaScheduleChunk, checksum) - offsetof(MicaScheduleChunk, version)));
}

bool schedule_unpack_chunks(const MicaScheduleChunk chunks[MICA_SCHED_CHUNK_COUNT],
                            MicaScheduleRecord *out_rec) {
  if (!chunks || !out_rec) return false;
  MicaScheduleItem items[MICA_SCHED_MAX_ITEMS];
  memset(items, 0, sizeof(items));
  uint16_t total_count = chunks[0].total_count;
  uint32_t next_id = chunks[0].next_id;
  uint32_t record_checksum = chunks[0].record_checksum;
  if (total_count > MICA_SCHED_MAX_ITEMS) return false;
  for (uint8_t c = 0; c < MICA_SCHED_CHUNK_COUNT; ++c) {
    const MicaScheduleChunk *chunk = &chunks[c];
    if (chunk->magic != MICA_PERSIST_MAGIC || chunk->version != MICA_SCHED_CHUNK_VER ||
        chunk->chunk_index != c || chunk->chunk_count != MICA_SCHED_CHUNK_COUNT ||
        chunk->total_count != total_count || chunk->next_id != next_id ||
        chunk->record_checksum != record_checksum || chunk->count > MICA_SCHED_CHUNK_ITEMS) {
      return false;
    }
    uint32_t expected_checksum = mica_fnv1a_32(&chunk->version,
        (uint32_t)(offsetof(MicaScheduleChunk, checksum) - offsetof(MicaScheduleChunk, version)));
    if (chunk->checksum != expected_checksum) return false;
    uint16_t start = (uint16_t)c * MICA_SCHED_CHUNK_ITEMS;
    uint16_t remaining = total_count > start ? (uint16_t)(total_count - start) : 0;
    uint16_t expected_count = remaining > MICA_SCHED_CHUNK_ITEMS ? MICA_SCHED_CHUNK_ITEMS : remaining;
    if (chunk->count != expected_count) return false;
    for (uint16_t i = 0; i < chunk->count; ++i) {
      items[start + i] = chunk->items[i];
      items[start + i].title[MICA_SCHED_TITLE_MAX - 1] = '\0';
    }
  }
  MicaScheduleRecord candidate;
  schedule_pack_record(items, total_count, next_id, &candidate);
  if (candidate.checksum != record_checksum) return false;
  *out_rec = candidate;
  return true;
}

#ifndef MICA_HOST_TEST
#include <pebble.h>
#include "../core/bus.h"

static MicaScheduleItem s_items[MICA_SCHED_MAX_ITEMS];
static uint16_t s_count = 0;
static uint32_t s_next_id = 1;
static MicaBusHandle s_inbox_handle = MICA_BUS_INVALID_HANDLE;
static MicaScheduleChangeCb s_change_cb = NULL;
static MicaScheduleFiredCb s_fired_cb = NULL;
static AppTimer *s_foreground_timer = NULL;

static void prv_foreground_tick(void *context);

static void prv_save(void) {
  MicaScheduleRecord rec;
  schedule_pack_record(s_items, s_count, s_next_id, &rec);
  for (uint8_t c = 0; c < MICA_SCHED_CHUNK_COUNT; ++c) {
    MicaScheduleChunk chunk;
    schedule_pack_chunk(&rec, c, &chunk);
    int w = persist_write_data(MICA_PERSIST_KEY_SCHEDULES + c, &chunk, sizeof(chunk));
    if (w != (int)sizeof(chunk)) {
      MICA_LOG_W(SCHED_TAG, "persist_write chunk=%u size=%u failed=%d",
          (unsigned)c, (unsigned)sizeof(chunk), w);
    }
  }
}

// Re-arm earliest OS_MAX_WAKEUPS upcoming entries cleanly in Pebble OS wakeup table.
static void prv_sync_wakeups(void) {
  schedule_sort_items(s_items, s_count);
  wakeup_cancel_all();
  time_t now = time(NULL);
  uint16_t armed = 0;
  for (uint16_t i = 0; i < s_count; ++i) {
    s_items[i].wakeup_id = -1;
    if (armed >= OS_MAX_WAKEUPS || s_items[i].target_time <= now) {
      continue;
    }
    WakeupId wid = wakeup_schedule(s_items[i].target_time, (int32_t)s_items[i].id, true);
    if (wid >= 0) {
      s_items[i].wakeup_id = (int32_t)wid;
      armed++;
    } else {
      MICA_LOG_W(SCHED_TAG, "wakeup_schedule id=%lu err=%ld",
          (unsigned long)s_items[i].id, (long)wid);
    }
  }
  prv_save();
  if (s_change_cb) {
    s_change_cb();
  }
}

static void prv_prune_expired(void) {
  time_t now = time(NULL);
  bool changed = false;
  bool has_fired = false;
  MicaScheduleItem fired;
  memset(&fired, 0, sizeof(fired));
  uint16_t dst = 0;
  for (uint16_t i = 0; i < s_count; ++i) {
    MicaScheduleItem it = s_items[i];
    if (it.target_time <= now) {
      if (has_fired) {
        // Multiple simultaneous entries are dispatched one per second rather
        // than stacking several ring windows or silently dropping later ones.
        s_items[dst++] = it;
        continue;
      }
      if (it.kind == MICA_SCHED_KIND_ALARM && it.repeat_mask != 0) {
        // While the app is alive, a due repeating alarm must ring as well as roll.
        if (s_fired_cb && !has_fired) {
          fired = it;
          has_fired = true;
        }
        time_t next = schedule_next_occurrence(it.target_time, it.repeat_mask, now);
        if (next > now) {
          it.target_time = next;
          s_items[dst++] = it;
          changed = true;
          continue;
        }
      } else if (s_fired_cb) {
        // Consume the one-shot before notifying UI, so no list/prune path can
        // delete it first and no callback can observe it as still armed.
        fired = it;
        has_fired = true;
        changed = true;
        continue;
      }
      changed = true;
      continue;
    }
    s_items[dst++] = it;
  }
  s_count = dst;
  if (changed) {
    prv_sync_wakeups();
  }
  if (has_fired) {
    MICA_LOG_I(SCHED_TAG, "foreground fired id=%lu kind=%u",
        (unsigned long)fired.id, (unsigned)fired.kind);
    s_fired_cb(&fired);
  }
}

int32_t schedule_add(uint8_t kind, time_t target_time, uint8_t repeat_mask,
                     const char *title, uint32_t *out_id) {
  prv_prune_expired();
  time_t now = time(NULL);
  if (target_time <= now) {
    return -7; // In the past
  }
  if (s_count >= MICA_SCHED_MAX_ITEMS) {
    return -3; // Full
  }
  MicaScheduleItem item;
  memset(&item, 0, sizeof(item));
  item.id = s_next_id++;
  if (s_next_id == 0) s_next_id = 1;
  item.kind = kind;
  item.repeat_mask = (kind == MICA_SCHED_KIND_ALARM) ? (uint8_t)(repeat_mask & 0x7FU) : 0;
  item.target_time = target_time;
  item.wakeup_id = -1;
  if (title && title[0]) {
    snprintf(item.title, sizeof(item.title), "%s", title);
  }
  s_items[s_count++] = item;
  prv_sync_wakeups();
  if (out_id) *out_id = item.id;
  MICA_LOG_I(SCHED_TAG, "add id=%lu kind=%u ts=%ld rep=0x%x",
      (unsigned long)item.id, (unsigned)kind, (long)target_time, (unsigned)item.repeat_mask);
  return 0;
}

bool schedule_delete_by_id(uint32_t id) {
  for (uint16_t i = 0; i < s_count; ++i) {
    if (s_items[i].id == id) {
      for (uint16_t j = i; j + 1 < s_count; ++j) {
        s_items[j] = s_items[j + 1];
      }
      s_count--;
      prv_sync_wakeups();
      return true;
    }
  }
  return false;
}

bool schedule_delete_by_time(uint8_t kind, time_t target_time) {
  for (uint16_t i = 0; i < s_count; ++i) {
    if ((kind == 0 || s_items[i].kind == kind) && s_items[i].target_time == target_time) {
      return schedule_delete_by_id(s_items[i].id);
    }
  }
  return false;
}

uint16_t schedule_clear_kind(uint8_t kind) {
  uint16_t removed = 0;
  uint16_t dst = 0;
  for (uint16_t i = 0; i < s_count; ++i) {
    if (kind == 0 || s_items[i].kind == kind) {
      removed++;
    } else {
      s_items[dst++] = s_items[i];
    }
  }
  s_count = dst;
  if (removed > 0) {
    prv_sync_wakeups();
  }
  return removed;
}

uint16_t schedule_list(uint8_t kind, MicaScheduleItem *out_buf, uint16_t max_items) {
  prv_prune_expired();
  uint16_t n = 0;
  for (uint16_t i = 0; i < s_count && n < max_items; ++i) {
    if (kind == 0 || s_items[i].kind == kind) {
      out_buf[n++] = s_items[i];
    }
  }
  return n;
}

bool schedule_peek_next_alarm(time_t *out_time) {
  if (!out_time) return false;
  prv_prune_expired();
  for (uint16_t i = 0; i < s_count; ++i) {
    if (s_items[i].kind == MICA_SCHED_KIND_ALARM) {
      *out_time = s_items[i].target_time;
      return true;
    }
  }
  return false;
}

bool schedule_handle_wakeup_launch(MicaScheduleItem *out_item) {
  if (launch_reason() != APP_LAUNCH_WAKEUP) {
    return false;
  }
  WakeupId wid = 0;
  int32_t cookie = 0;
  if (!wakeup_get_launch_event(&wid, &cookie)) {
    MICA_LOG_W(SCHED_TAG, "wakeup launch without event; pruning expired items");
    prv_prune_expired();
    return false;
  }
  MICA_LOG_I(SCHED_TAG, "launch event wid=%ld cookie=%ld count=%u",
      (long)wid, (long)cookie, (unsigned)s_count);
  uint32_t target_id = (uint32_t)cookie;
  for (uint16_t i = 0; i < s_count; ++i) {
    if (s_items[i].id == target_id || s_items[i].wakeup_id == (int32_t)wid) {
      MicaScheduleItem fired = s_items[i];
      if (out_item) {
        *out_item = fired;
      }
      MICA_LOG_I(SCHED_TAG, "wakeup fired id=%lu kind=%u wid=%ld",
          (unsigned long)fired.id, (unsigned)fired.kind, (long)wid);
      if (fired.kind == MICA_SCHED_KIND_ALARM && fired.repeat_mask != 0) {
        time_t next = schedule_next_occurrence(fired.target_time, fired.repeat_mask, time(NULL));
        if (next > 0) {
          s_items[i].target_time = next;
          prv_sync_wakeups();
          prv_prune_expired();
          return true;
        }
      }
      schedule_delete_by_id(fired.id);
      // The launch item has been consumed; restore normal cleanup for every
      // other expired entry before entering the UI.
      prv_prune_expired();
      return true;
    }
  }
  // A stale/foreign wakeup event must not disable normal expired-item cleanup.
  MICA_LOG_W(SCHED_TAG, "wakeup event did not match any persisted item");
  prv_prune_expired();
  return false;
}

static void prv_reply_sched(uint32_t req_id, int32_t result, uint32_t id, const char *meta) {
  DictionaryIterator *out = NULL;
  if (app_message_outbox_begin(&out) != APP_MSG_OK || !out) {
    MICA_LOG_W(SCHED_TAG, "reply outbox_begin failed req=%lu", (unsigned long)req_id);
    return;
  }
  if (req_id != 0) dict_write_uint32(out, MESSAGE_KEY_REQ_ID, req_id);
  dict_write_int32(out, MESSAGE_KEY_SCHED_RESULT, result);
  if (id != 0) dict_write_uint32(out, MESSAGE_KEY_SCHED_ID, id);
  if (meta) dict_write_cstring(out, MESSAGE_KEY_SCHED_META, meta);
  app_message_outbox_send();
}

static void prv_on_inbox(DictionaryIterator *iter, void *context) {
  (void)context;
  uint32_t op = 0;
  if (!bus_read_u32(iter, MESSAGE_KEY_SCHED_OP, &op)) {
    return;
  }
  uint32_t req_id = 0;
  uint32_t kind = 0;
  uint32_t id_arg = 0;
  bus_read_u32(iter, MESSAGE_KEY_REQ_ID, &req_id);
  bus_read_u32(iter, MESSAGE_KEY_SCHED_KIND, &kind);
  bus_read_u32(iter, MESSAGE_KEY_SCHED_ID, &id_arg);

  if (op == MICA_SCHED_OP_SET) {
    char meta[96] = "";
    if (!bus_read_str(iter, MESSAGE_KEY_SCHED_META, meta, sizeof(meta))) {
      prv_reply_sched(req_id, -1, 0, NULL);
      return;
    }
    // Format: "<unix_ts>|<repeat_mask>|<title>"
    char *p1 = strchr(meta, '|');
    if (!p1) { prv_reply_sched(req_id, -1, 0, NULL); return; }
    *p1 = '\0';
    char *p2 = strchr(p1 + 1, '|');
    uint8_t rep = 0;
    const char *title = "";
    if (p2) {
      *p2 = '\0';
      rep = (uint8_t)atoi(p1 + 1);
      title = p2 + 1;
    } else {
      rep = (uint8_t)atoi(p1 + 1);
    }
    time_t ts = (time_t)strtol(meta, NULL, 10);
    uint32_t new_id = 0;
    int32_t rc = schedule_add((uint8_t)kind, ts, rep, title, &new_id);
    prv_reply_sched(req_id, rc, new_id, NULL);
  } else if (op == MICA_SCHED_OP_DELETE) {
    bool ok = false;
    if (id_arg != 0) {
      ok = schedule_delete_by_id(id_arg) || schedule_delete_by_time((uint8_t)kind, (time_t)id_arg);
    }
    prv_reply_sched(req_id, ok ? 0 : -4, id_arg, NULL);
  } else if (op == MICA_SCHED_OP_CLEAR_KIND) {
    uint16_t n = schedule_clear_kind((uint8_t)kind);
    prv_reply_sched(req_id, (int32_t)n, 0, NULL);
  } else if (op == MICA_SCHED_OP_LIST) {
    MicaScheduleItem list[MICA_SCHED_MAX_ITEMS];
    uint16_t n = schedule_list((uint8_t)kind, list, MICA_SCHED_MAX_ITEMS);
    char buf[768];
    size_t pos = 0;
    buf[0] = '\0';
    for (uint16_t i = 0; i < n && pos + 64 < sizeof(buf); ++i) {
      int w = snprintf(buf + pos, sizeof(buf) - pos, "%lu,%u,%ld,%u,%s\n",
          (unsigned long)list[i].id, (unsigned)list[i].kind,
          (long)list[i].target_time, (unsigned)list[i].repeat_mask, list[i].title);
      if (w > 0 && pos + (size_t)w < sizeof(buf)) {
        pos += (size_t)w;
      }
    }
    prv_reply_sched(req_id, (int32_t)n, 0, buf);
  }
}

static bool prv_load_chunked_record(MicaScheduleRecord *out_rec) {
  MicaScheduleChunk chunks[MICA_SCHED_CHUNK_COUNT];
  for (uint8_t c = 0; c < MICA_SCHED_CHUNK_COUNT; ++c) {
    if (!persist_exists(MICA_PERSIST_KEY_SCHEDULES + c) ||
        persist_read_data(MICA_PERSIST_KEY_SCHEDULES + c,
            &chunks[c], sizeof(chunks[c])) != (int)sizeof(chunks[c])) {
      return false;
    }
  }
  return schedule_unpack_chunks(chunks, out_rec);
}

void schedule_init(void) {
  s_count = 0;
  s_next_id = 1;
  MicaScheduleRecord rec;
  bool has_record = false;
  for (uint8_t c = 0; c < MICA_SCHED_CHUNK_COUNT; ++c) {
    if (persist_exists(MICA_PERSIST_KEY_SCHEDULES + c)) has_record = true;
  }
  bool loaded = false;
  bool loaded_legacy = false;
  if (prv_load_chunked_record(&rec)) {
    loaded = schedule_unpack_record(&rec, s_items, &s_count, &s_next_id);
  } else if (persist_exists(MICA_PERSIST_KEY_SCHEDULES) &&
      persist_read_data(MICA_PERSIST_KEY_SCHEDULES, &rec, sizeof(rec)) == (int)sizeof(rec)) {
    loaded = schedule_unpack_record(&rec, s_items, &s_count, &s_next_id);
    loaded_legacy = loaded;
  }
  if (has_record && !loaded) {
    MICA_LOG_W(SCHED_TAG, "corrupt schedule record; clearing");
    s_count = 0;
    s_next_id = 1;
    prv_save();
  } else if (loaded_legacy) {
    // Migrate any record written by a firmware with a larger persist limit.
    prv_save();
  }
  if (launch_reason() == APP_LAUNCH_WAKEUP) {
    // A just-fired one-shot is already <= now. Keep it alive until the launch
    // cookie/wid has been matched and consumed by schedule_handle_wakeup_launch().
    MICA_LOG_I(SCHED_TAG, "wakeup launch: defer expired-item prune");
  } else {
    prv_prune_expired();
  }
  s_inbox_handle = bus_register_inbox(prv_on_inbox, NULL);
  s_foreground_timer = app_timer_register(SCHED_FOREGROUND_POLL_MS, prv_foreground_tick, NULL);
}

static void prv_foreground_tick(void *context) {
  (void)context;
  s_foreground_timer = NULL;
  prv_prune_expired();
  if (s_fired_cb) {
    s_foreground_timer = app_timer_register(SCHED_FOREGROUND_POLL_MS, prv_foreground_tick, NULL);
  }
}

void schedule_deinit(void) {
  if (s_foreground_timer) {
    app_timer_cancel(s_foreground_timer);
    s_foreground_timer = NULL;
  }
  bus_unregister_inbox(s_inbox_handle);
  s_inbox_handle = MICA_BUS_INVALID_HANDLE;
  s_change_cb = NULL;
  s_fired_cb = NULL;
}

void schedule_set_change_cb(MicaScheduleChangeCb cb) {
  s_change_cb = cb;
}

void schedule_set_fired_cb(MicaScheduleFiredCb cb) {
  s_fired_cb = cb;
  if (s_fired_cb && !s_foreground_timer) {
    s_foreground_timer = app_timer_register(SCHED_FOREGROUND_POLL_MS, prv_foreground_tick, NULL);
  }
}
#endif
