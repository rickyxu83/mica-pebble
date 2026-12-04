#include "health_service.h"

#include <pebble.h>
#include <stdio.h>

#include "../core/bus.h"
#include "../core/log.h"

#define HEALTH_TAG "HLTH"
#define HEALTH_MAX_RETRIES 8

static MicaBusHandle s_inbox_handle = MICA_BUS_INVALID_HANDLE;
static AppTimer *s_retry_timer = NULL;
static uint32_t s_pending_req_id = 0;
static char s_pending_csv[96];
static uint8_t s_retries = 0;

static int32_t prv_sum_metric(HealthMetric metric, time_t start, time_t end) {
  if (start >= end) {
    return -1;
  }
  if (!(health_service_metric_accessible(metric, start, end) & HealthServiceAccessibilityMaskAvailable)) {
    return -1;
  }
  return (int32_t)health_service_sum(metric, start, end);
}

static int32_t prv_peek_hr(bool current) {
  time_t now = time(NULL);
  if (!(health_service_metric_accessible(HealthMetricHeartRateBPM, now, now) &
        HealthServiceAccessibilityMaskAvailable)) {
    return -1;
  }
  HealthValue v = current ? health_service_peek_current_value(HealthMetricHeartRateBPM)
                          : health_service_peek_current_value(HealthMetricHeartRateRawBPM);
  return v > 0 ? (int32_t)v : -1;
}

static void prv_collect_csv(char *dst, size_t cap) {
  time_t now = time(NULL);
  time_t day_start = time_start_of_today();
  time_t sleep_start = day_start - 12 * 3600;
  time_t sleep_end = day_start + 12 * 3600;
  if (sleep_end > now) {
    sleep_end = now;
  }

  int32_t steps = prv_sum_metric(HealthMetricStepCount, day_start, now);
  int32_t sleep_s = prv_sum_metric(HealthMetricSleepSeconds, sleep_start, sleep_end);
  int32_t restful_s = prv_sum_metric(HealthMetricSleepRestfulSeconds, sleep_start, sleep_end);
  int32_t sleep_m = sleep_s >= 0 ? (sleep_s / 60) : -1;
  int32_t restful_m = restful_s >= 0 ? (restful_s / 60) : -1;
  int32_t cur_hr = prv_peek_hr(true);
  int32_t rest_hr = -1;
  if (sleep_start < sleep_end &&
      (health_service_metric_accessible(HealthMetricHeartRateBPM, sleep_start, sleep_end) &
       HealthServiceAccessibilityMaskAvailable)) {
    HealthValue r = health_service_aggregate_averaged(HealthMetricHeartRateBPM, sleep_start, sleep_end,
        HealthAggregationMin, HealthServiceTimeScopeOnce);
    if (r > 0) rest_hr = (int32_t)r;
  }
  int32_t active_s = prv_sum_metric(HealthMetricActiveSeconds, day_start, now);
  int32_t active_m = active_s >= 0 ? (active_s / 60) : -1;
  int32_t dist_m = prv_sum_metric(HealthMetricWalkedDistanceMeters, day_start, now);

  snprintf(dst, cap, "%ld,%ld,%ld,%ld,%ld,%ld,%ld,-1,-1,-1",
      (long)steps, (long)sleep_m, (long)restful_m, (long)rest_hr,
      (long)cur_hr, (long)active_m, (long)dist_m);
}

static void prv_try_send(void);

static void prv_retry_cb(void *ctx) {
  (void)ctx;
  s_retry_timer = NULL;
  prv_try_send();
}

static void prv_try_send(void) {
  DictionaryIterator *out = NULL;
  AppMessageResult r = app_message_outbox_begin(&out);
  if (r == APP_MSG_OK && out) {
    if (s_pending_req_id != 0) {
      dict_write_uint32(out, MESSAGE_KEY_REQ_ID, s_pending_req_id);
    }
    dict_write_cstring(out, MESSAGE_KEY_HEALTH_DATA, s_pending_csv);
    if (app_message_outbox_send() == APP_MSG_OK) {
      s_retries = 0;
      return;
    }
  }
  if (++s_retries < HEALTH_MAX_RETRIES) {
    s_retry_timer = app_timer_register(250, prv_retry_cb, NULL);
  } else {
    MICA_LOG_W(HEALTH_TAG, "health reply dropped after retries");
    s_retries = 0;
  }
}

static void prv_on_inbox(DictionaryIterator *iter, void *ctx) {
  (void)ctx;
  uint32_t req = 0;
  if (!bus_read_u32(iter, MESSAGE_KEY_HEALTH_REQ, &req)) {
    return;
  }
  s_pending_req_id = 0;
  bus_read_u32(iter, MESSAGE_KEY_REQ_ID, &s_pending_req_id);
  prv_collect_csv(s_pending_csv, sizeof(s_pending_csv));
  if (s_retry_timer) {
    app_timer_cancel(s_retry_timer);
    s_retry_timer = NULL;
  }
  s_retries = 0;
  prv_try_send();
}

void health_service_init(void) {
  if (s_inbox_handle != MICA_BUS_INVALID_HANDLE) return;
  s_inbox_handle = bus_register_inbox(prv_on_inbox, NULL);
}

void health_service_deinit(void) {
  if (s_retry_timer) {
    app_timer_cancel(s_retry_timer);
    s_retry_timer = NULL;
  }
  bus_unregister_inbox(s_inbox_handle);
  s_inbox_handle = MICA_BUS_INVALID_HANDLE;
}
