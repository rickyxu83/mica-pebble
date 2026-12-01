/*
 * Copyright 2026 Mica contributors.
 * Licensed under the Apache License, Version 2.0.
 *
 * Experimental Speaker API PCM receiver (SDK 4.44+):
 * Receives 8 kHz 8-bit signed mono PCM chunks via AppMessage and plays
 * them through speaker_stream_open / speaker_stream_write / speaker_stream_close,
 * always respecting speaker_is_muted().
 */

#include "speaker_audio.h"
#include "logging.h"

#include <pebble-events/pebble-events.h>

#define SPEAKER_IDLE_TIMEOUT_MS 3000
#define SPEAKER_DEFAULT_VOLUME 85

static EventHandle s_inbox_handle;
static AppTimer *s_idle_timer;
static bool s_stream_open;
static uint32_t s_total_received;
static uint32_t s_total_written;
static uint32_t s_chunk_count;
static uint64_t s_stream_start_ms;

static uint64_t prv_now_ms(void) {
  time_t s;
  uint16_t ms;
  time_ms(&s, &ms);
  return ((uint64_t)(uint32_t)s * 1000) + ms;
}

static void prv_cancel_idle_timer(void) {
  if (s_idle_timer) {
    app_timer_cancel(s_idle_timer);
    s_idle_timer = NULL;
  }
}

static void prv_close_stream(const char *reason) {
  prv_cancel_idle_timer();
  if (!s_stream_open) {
    return;
  }
  s_stream_open = false;
  speaker_stream_close();
  uint32_t elapsed = (uint32_t)(prv_now_ms() - s_stream_start_ms);
  BOBBY_LOG(APP_LOG_LEVEL_INFO,
      "Speaker stream closed (%s): chunks=%lu recv=%luB written=%luB dropped=%luB elapsed=%lums muted=%d",
      reason,
      (unsigned long)s_chunk_count,
      (unsigned long)s_total_received,
      (unsigned long)s_total_written,
      (unsigned long)(s_total_received - s_total_written),
      (unsigned long)elapsed,
      (int)speaker_is_muted());
}

static void prv_idle_timeout(void *context) {
  s_idle_timer = NULL;
  prv_close_stream("idle-timeout");
}

static void prv_arm_idle_timer(void) {
  prv_cancel_idle_timer();
  s_idle_timer = app_timer_register(SPEAKER_IDLE_TIMEOUT_MS, prv_idle_timeout, NULL);
}

static void prv_inbox_received(DictionaryIterator *iter, void *context) {
  Tuple *start_tuple = dict_find(iter, MESSAGE_KEY_AUDIO_OUT_START);
  if (start_tuple) {
    if (speaker_is_muted()) {
      BOBBY_LOG(APP_LOG_LEVEL_INFO, "Speaker is muted; skipping AUDIO_OUT_START.");
      speaker_audio_stop();
      return;
    }
    if (s_stream_open) {
      speaker_stop();
      s_stream_open = false;
    }
    uint8_t volume = SPEAKER_DEFAULT_VOLUME;
    if (start_tuple->type == TUPLE_UINT || start_tuple->type == TUPLE_INT) {
      int32_t v = start_tuple->value->int32;
      if (v > 0 && v <= 100) {
        volume = (uint8_t)v;
      }
    }
    s_total_received = 0;
    s_total_written = 0;
    s_chunk_count = 0;
    s_stream_start_ms = prv_now_ms();
    if (speaker_stream_open(SpeakerPcmFormat_8kHz_8bit, volume)) {
      s_stream_open = true;
      prv_arm_idle_timer();
      BOBBY_LOG(APP_LOG_LEVEL_INFO, "Speaker stream opened (8kHz 8-bit, vol=%u).", (unsigned)volume);
    } else {
      BOBBY_LOG(APP_LOG_LEVEL_WARNING, "speaker_stream_open() failed.");
    }
  }

  Tuple *chunk_tuple = dict_find(iter, MESSAGE_KEY_AUDIO_OUT_CHUNK);
  if (chunk_tuple && chunk_tuple->type == TUPLE_BYTE_ARRAY && chunk_tuple->length > 0) {
    if (!s_stream_open || speaker_is_muted()) {
      return;
    }
    s_chunk_count++;
    s_total_received += chunk_tuple->length;
    uint32_t written = speaker_stream_write(chunk_tuple->value->data, chunk_tuple->length);
    s_total_written += written;
    prv_arm_idle_timer();
  }

  Tuple *end_tuple = dict_find(iter, MESSAGE_KEY_AUDIO_OUT_END);
  if (end_tuple) {
    prv_close_stream("end");
  }
}

void speaker_audio_init(void) {
  if (!s_inbox_handle) {
    s_inbox_handle = events_app_message_register_inbox_received(prv_inbox_received, NULL);
  }
}

void speaker_audio_stop(void) {
  prv_cancel_idle_timer();
  if (s_stream_open) {
    s_stream_open = false;
    speaker_stop();
  }
}

void speaker_audio_deinit(void) {
  speaker_audio_stop();
  if (s_inbox_handle) {
    events_app_message_unsubscribe(s_inbox_handle);
    s_inbox_handle = NULL;
  }
}
