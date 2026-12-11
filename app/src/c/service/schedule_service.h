#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <time.h>

#include "../core/protocol.h"

#define MICA_SCHED_MAX_ITEMS   16U
#define MICA_SCHED_TITLE_MAX   32U
#define MICA_SCHED_CHUNK_ITEMS 4U
#define MICA_SCHED_CHUNK_COUNT 4U
#define MICA_SCHED_CHUNK_VER   2U

// Repeat weekday bitmask: bit0 = Monday .. bit6 = Sunday, 0 = one-shot
typedef struct {
  uint32_t id;
  uint8_t kind;        // MICA_SCHED_KIND_ALARM / TIMER / REMINDER
  uint8_t repeat_mask; // Only valid for ALARM
  time_t target_time;
  int32_t wakeup_id;   // WakeupId (-1 if not currently armed in OS 8-slot wakeup table)
  char title[MICA_SCHED_TITLE_MAX];
} MicaScheduleItem;

typedef struct {
  uint32_t magic;
  uint16_t version;
  uint16_t count;
  uint32_t next_id;
  MicaScheduleItem items[MICA_SCHED_MAX_ITEMS];
  uint32_t checksum;
} MicaScheduleRecord;

// Pebble persist_write_data() is limited to 256 bytes per key. Four chunks
// cover all 16 items; record_checksum prevents mixing chunks from partial saves.
typedef struct {
  uint32_t magic;
  uint16_t version;
  uint8_t chunk_index;
  uint8_t chunk_count;
  uint16_t total_count;
  uint16_t count;
  uint32_t next_id;
  uint32_t record_checksum;
  MicaScheduleItem items[MICA_SCHED_CHUNK_ITEMS];
  uint32_t checksum;
} MicaScheduleChunk;

// Pure host-testable functions (DST-safe calendar rollover & checksummed serialization)
time_t schedule_next_occurrence(time_t scheduled, uint8_t repeat_mask, time_t now);
void schedule_pack_record(const MicaScheduleItem *items, uint16_t count,
                          uint32_t next_id, MicaScheduleRecord *rec);
bool schedule_unpack_record(const MicaScheduleRecord *rec,
                            MicaScheduleItem *out_items, uint16_t *out_count,
                            uint32_t *out_next_id);
void schedule_pack_chunk(const MicaScheduleRecord *rec, uint8_t chunk_index,
                         MicaScheduleChunk *out_chunk);
bool schedule_unpack_chunks(const MicaScheduleChunk chunks[MICA_SCHED_CHUNK_COUNT],
                            MicaScheduleRecord *out_rec);
void schedule_sort_items(MicaScheduleItem *items, uint16_t count);

#ifndef MICA_HOST_TEST
typedef void (*MicaScheduleChangeCb)(void);
typedef void (*MicaScheduleFiredCb)(const MicaScheduleItem *item);

void schedule_init(void);
void schedule_deinit(void);
void schedule_set_change_cb(MicaScheduleChangeCb cb);
void schedule_set_fired_cb(MicaScheduleFiredCb cb);

// Returns true if launched by a scheduled Mica wakeup (populates *out_item).
bool schedule_handle_wakeup_launch(MicaScheduleItem *out_item);

// Local API (source of truth — works 100% offline)
int32_t schedule_add(uint8_t kind, time_t target_time, uint8_t repeat_mask,
                     const char *title, uint32_t *out_id);
bool schedule_delete_by_id(uint32_t id);
bool schedule_delete_by_time(uint8_t kind, time_t target_time);
uint16_t schedule_clear_kind(uint8_t kind); // kind=0 clears all
uint16_t schedule_list(uint8_t kind, MicaScheduleItem *out_buf, uint16_t max_items);
bool schedule_peek_next_alarm(time_t *out_time);
#endif
