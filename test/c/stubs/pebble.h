#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <time.h>

#ifndef __FILE_NAME__
#define __FILE_NAME__ __FILE__
#endif

// Log levels
#define APP_LOG_LEVEL_ERROR   1
#define APP_LOG_LEVEL_WARNING 50
#define APP_LOG_LEVEL_INFO    100
#define APP_LOG_LEVEL_DEBUG   200
void app_log(uint8_t log_level, const char *src_filename, int src_line_number,
             const char *fmt, ...);

// Time & timers
typedef struct AppTimer AppTimer;
typedef void (*AppTimerCallback)(void *data);
void time_ms(time_t *tloc, uint16_t *out_ms);
AppTimer *app_timer_register(uint32_t timeout_ms, AppTimerCallback callback, void *callback_data);
void app_timer_cancel(AppTimer *timer);

// Vibes
typedef struct {
  const uint32_t *durations;
  uint32_t num_segments;
} VibePattern;
void vibes_enqueue_custom_pattern(VibePattern pattern);
void vibes_short_pulse(void);
void vibes_cancel(void);

// Connection service
bool connection_service_peek_pebble_app_connection(void);

// AppMessage / Dictionary
typedef enum {
  APP_MSG_OK = 0,
  APP_MSG_SEND_TIMEOUT = 2,
  APP_MSG_BUSY = 64,
} AppMessageResult;

typedef enum {
  TUPLE_BYTE_ARRAY = 0,
  TUPLE_CSTRING = 1,
  TUPLE_UINT = 2,
  TUPLE_INT = 3,
} TupleType;

typedef struct {
  uint32_t key;
  TupleType type;
  uint16_t length;
  union {
    uint8_t *data;
    char *cstring;
    uint8_t uint8;
    uint16_t uint16;
    uint32_t uint32;
    int8_t int8;
    int16_t int16;
    int32_t int32;
  } value_storage;
} Tuple;

typedef struct DictionaryIterator DictionaryIterator;

AppMessageResult app_message_outbox_begin(DictionaryIterator **iterator);
AppMessageResult app_message_outbox_send(void);
void dict_write_uint8(DictionaryIterator *iter, uint32_t key, uint8_t value);
void dict_write_uint16(DictionaryIterator *iter, uint32_t key, uint16_t value);
void dict_write_uint32(DictionaryIterator *iter, uint32_t key, uint32_t value);
void dict_write_data(DictionaryIterator *iter, uint32_t key, const uint8_t *data, uint16_t size);
Tuple *dict_find(const DictionaryIterator *iter, uint32_t key);

// Message keys needed by voice_engine.c & mic_capture_tx.c
enum {
  MESSAGE_KEY_SYS_QUIET_REQ = 100,
  MESSAGE_KEY_SYS_QUIET_ACK = 101,
  MESSAGE_KEY_VOICE_ROUND = 200,
  MESSAGE_KEY_VOICE_START = 201,
  MESSAGE_KEY_VOICE_CHUNK = 202,
  MESSAGE_KEY_VOICE_END = 203,
  MESSAGE_KEY_VOICE_CANCEL = 204,
  MESSAGE_KEY_VOICE_TEXT = 205,
  MESSAGE_KEY_VOICE_ERROR = 206,
  MESSAGE_KEY_VOICE_FALLBACK = 207,
};

// Mic capture API (Pebble Emery SDK)
typedef enum {
  MicCaptureStartOk = 0,
  MicCaptureStartErrBusy = 1,
} MicCaptureStartResult;

typedef enum {
  MicCaptureStopReasonUser = 0,
  MicCaptureStopReasonInterrupted = 1,
} MicCaptureStopReason;

typedef struct {
  void (*data)(const int16_t *samples, size_t sample_count, void *context);
  void (*stopped)(MicCaptureStopReason reason, void *context);
} MicCaptureHandlers;

MicCaptureStartResult mic_capture_start(MicCaptureHandlers handlers, void *context);
void mic_capture_stop(void);
