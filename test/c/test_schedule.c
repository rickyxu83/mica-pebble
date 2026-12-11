#include <assert.h>
#include <stdio.h>
#include <string.h>
#include <time.h>

#include "service/schedule_service.h"

static void test_repeat_next_occurrence_long_offline(void) {
  // Scheduled on Monday 07:30 local time, repeating Mon-Fri (0x1F)
  struct tm base = {0};
  base.tm_year = 2026 - 1900;
  base.tm_mon = 0;  // Jan
  base.tm_mday = 5; // 2026-01-05 is Monday
  base.tm_hour = 7;
  base.tm_min = 30;
  base.tm_isdst = -1;
  time_t sched = mktime(&base);

  // Case 1: fired normally at 07:30 Monday -> next is Tuesday 07:30
  time_t next1 = schedule_next_occurrence(sched, 0x1F, sched);
  struct tm *t1 = localtime(&next1);
  assert(t1->tm_mday == 6 && t1->tm_hour == 7 && t1->tm_min == 30);

  // Case 2: watch powered off for 20 days (now = Sunday Jan 25 10:00) -> must recover to Monday Jan 26 07:30!
  struct tm late = base;
  late.tm_mday = 25;
  late.tm_hour = 10;
  late.tm_min = 0;
  late.tm_isdst = -1;
  time_t now_late = mktime(&late);
  time_t next2 = schedule_next_occurrence(sched, 0x1F, now_late);
  assert(next2 > now_late);
  struct tm *t2 = localtime(&next2);
  assert(t2->tm_mday == 26 && t2->tm_hour == 7 && t2->tm_min == 30);
}

static void test_pack_unpack_and_sort(void) {
  MicaScheduleItem items[3];
  memset(items, 0, sizeof(items));
  items[0].id = 1; items[0].kind = MICA_SCHED_KIND_ALARM;    items[0].target_time = 2000; snprintf(items[0].title, 32, "Late");
  items[1].id = 2; items[1].kind = MICA_SCHED_KIND_TIMER;    items[1].target_time = 1000; snprintf(items[1].title, 32, "Early");
  items[2].id = 3; items[2].kind = MICA_SCHED_KIND_REMINDER; items[2].target_time = 1500; snprintf(items[2].title, 32, "Mid");

  schedule_sort_items(items, 3);
  assert(items[0].id == 2 && items[1].id == 3 && items[2].id == 1);

  MicaScheduleRecord rec;
  schedule_pack_record(items, 3, 4, &rec);

  MicaScheduleItem out[MICA_SCHED_MAX_ITEMS];
  uint16_t cnt = 0;
  uint32_t next_id = 0;
  assert(schedule_unpack_record(&rec, out, &cnt, &next_id));
  assert(cnt == 3 && next_id == 4);
  assert(strcmp(out[1].title, "Mid") == 0);

  // Every persist chunk fits the SDK's 256-byte key limit and the whole-record
  // checksum rejects torn/mixed writes.
  assert(sizeof(MicaScheduleChunk) <= 256);
  MicaScheduleChunk chunks[MICA_SCHED_CHUNK_COUNT];
  for (uint8_t c = 0; c < MICA_SCHED_CHUNK_COUNT; ++c) {
    schedule_pack_chunk(&rec, c, &chunks[c]);
  }
  MicaScheduleRecord chunked;
  assert(schedule_unpack_chunks(chunks, &chunked));
  assert(chunked.count == 3 && chunked.next_id == 4);
  assert(chunked.checksum == rec.checksum);
  chunks[0].items[0].id = 99;
  assert(!schedule_unpack_chunks(chunks, &chunked));

  // Tamper checksum
  rec.items[0].target_time = 9999;
  assert(!schedule_unpack_record(&rec, out, &cnt, &next_id));
}

int main(void) {
  test_repeat_next_occurrence_long_offline();
  test_pack_unpack_and_sort();
  printf("C host schedule tests passed (DST/offline recovery + sort + checksum)\n");
  return 0;
}
