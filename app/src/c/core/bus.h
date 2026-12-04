#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef MICA_HOST_TEST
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
  void *value_ptr;
} MicaTestTuple;
#else
#include <pebble.h>
#endif

// Pure, strict tuple readers (zero unchecked casts or out-of-bounds reads).
#ifndef MICA_HOST_TEST
bool bus_tuple_read_u32(const Tuple *t, uint32_t *out);
bool bus_tuple_read_i32(const Tuple *t, int32_t *out);
bool bus_tuple_read_bool(const Tuple *t, bool *out);
bool bus_tuple_read_str(const Tuple *t, char *dst, size_t dst_size);
bool bus_tuple_read_bytes(const Tuple *t, const uint8_t **out_ptr, uint16_t *out_len);

bool bus_read_u32(DictionaryIterator *iter, uint32_t key, uint32_t *out);
bool bus_read_i32(DictionaryIterator *iter, uint32_t key, int32_t *out);
bool bus_read_bool(DictionaryIterator *iter, uint32_t key, bool *out);
bool bus_read_str(DictionaryIterator *iter, uint32_t key, char *dst, size_t dst_size);
bool bus_read_bytes(DictionaryIterator *iter, uint32_t key, const uint8_t **out_ptr, uint16_t *out_len);

typedef void (*MicaBusInboxHandler)(DictionaryIterator *iter, void *context);
typedef void (*MicaBusOutboxSentHandler)(DictionaryIterator *iter, void *context);
typedef void (*MicaBusOutboxFailedHandler)(DictionaryIterator *iter, AppMessageResult reason, void *context);

typedef int32_t MicaBusHandle;
#define MICA_BUS_INVALID_HANDLE (-1)

void bus_init(void);
void bus_deinit(void);

MicaBusHandle bus_register_inbox(MicaBusInboxHandler handler, void *context);
void bus_unregister_inbox(MicaBusHandle handle);

MicaBusHandle bus_register_outbox(MicaBusOutboxSentHandler sent_cb,
                                  MicaBusOutboxFailedHandler failed_cb,
                                  void *context);
void bus_unregister_outbox(MicaBusHandle handle);

AppMessageResult bus_send_u8(uint32_t key, uint8_t value);
#endif
