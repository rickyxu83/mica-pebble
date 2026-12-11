#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <time.h>

#ifndef __FILE_NAME__
#define __FILE_NAME__ __FILE__
#endif

#define APP_LOG_LEVEL_ERROR   1
#define APP_LOG_LEVEL_WARNING 50
#define APP_LOG_LEVEL_INFO    100
#define APP_LOG_LEVEL_DEBUG   200
void app_log(uint8_t log_level, const char *src_filename, int src_line_number,
             const char *fmt, ...);

typedef struct AppTimer AppTimer;
typedef void (*AppTimerCallback)(void *data);
AppTimer *app_timer_register(uint32_t timeout_ms, AppTimerCallback callback, void *callback_data);
void app_timer_cancel(AppTimer *timer);

typedef int32_t WakeupId;
typedef enum {
  APP_LAUNCH_USER = 0,
  APP_LAUNCH_WAKEUP = 1,
} AppLaunchReason;
AppLaunchReason launch_reason(void);
WakeupId wakeup_schedule(time_t timestamp, int32_t cookie, bool notify_if_missed);
void wakeup_cancel_all(void);
bool wakeup_get_launch_event(WakeupId *wakeup_id, int32_t *cookie);

bool persist_exists(const uint32_t key);
int persist_read_data(const uint32_t key, void *buffer, const size_t buffer_size);
int persist_write_data(const uint32_t key, const void *data, const size_t size);

typedef enum {
  APP_MSG_OK = 0,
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

enum {
  MESSAGE_KEY_REQ_ID = 10000,
  MESSAGE_KEY_SCHED_OP = 10035,
  MESSAGE_KEY_SCHED_KIND = 10036,
  MESSAGE_KEY_SCHED_ID = 10037,
  MESSAGE_KEY_SCHED_META = 10038,
  MESSAGE_KEY_SCHED_RESULT = 10039,
};

AppMessageResult app_message_outbox_begin(DictionaryIterator **iterator);
AppMessageResult app_message_outbox_send(void);
void dict_write_uint32(DictionaryIterator *iter, uint32_t key, uint32_t value);
void dict_write_int32(DictionaryIterator *iter, uint32_t key, int32_t value);
void dict_write_cstring(DictionaryIterator *iter, uint32_t key, const char *value);
