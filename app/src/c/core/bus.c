#include "bus.h"
#include "log.h"

#include <string.h>

#ifndef MICA_HOST_TEST
#include <pebble-events/pebble-events.h>

#define BUS_TAG "BUS"
#define BUS_MAX_HANDLERS 8
#define BUS_INBOX_SIZE   1024
#define BUS_OUTBOX_SIZE  1024

typedef struct {
  bool active;
  bool pending_remove;
  MicaBusInboxHandler fn;
  void *ctx;
} InboxSlot;

typedef struct {
  bool active;
  bool pending_remove;
  MicaBusOutboxSentHandler sent_fn;
  MicaBusOutboxFailedHandler failed_fn;
  void *ctx;
} OutboxSlot;

static InboxSlot s_inbox[BUS_MAX_HANDLERS];
static OutboxSlot s_outbox[BUS_MAX_HANDLERS];
static bool s_initialized = false;
static bool s_in_inbox_dispatch = false;
static bool s_in_outbox_dispatch = false;
static EventHandle s_inbox_evt = NULL;
static EventHandle s_sent_evt = NULL;
static EventHandle s_failed_evt = NULL;

bool bus_tuple_read_u32(const Tuple *t, uint32_t *out) {
  if (!t || !out) {
    return false;
  }
  if (t->type == TUPLE_UINT) {
    if (t->length == 1) { *out = t->value->uint8; return true; }
    if (t->length == 2) { *out = t->value->uint16; return true; }
    if (t->length == 4) { *out = t->value->uint32; return true; }
    return false;
  }
  if (t->type == TUPLE_INT) {
    int32_t v = 0;
    if (t->length == 1) v = t->value->int8;
    else if (t->length == 2) v = t->value->int16;
    else if (t->length == 4) v = t->value->int32;
    else return false;
    if (v < 0) return false;
    *out = (uint32_t)v;
    return true;
  }
  return false;
}

bool bus_tuple_read_i32(const Tuple *t, int32_t *out) {
  if (!t || !out) {
    return false;
  }
  if (t->type == TUPLE_INT) {
    if (t->length == 1) { *out = t->value->int8; return true; }
    if (t->length == 2) { *out = t->value->int16; return true; }
    if (t->length == 4) { *out = t->value->int32; return true; }
    return false;
  }
  if (t->type == TUPLE_UINT) {
    if (t->length == 1) { *out = (int32_t)t->value->uint8; return true; }
    if (t->length == 2) { *out = (int32_t)t->value->uint16; return true; }
    if (t->length == 4 && t->value->uint32 <= 0x7FFFFFFFU) {
      *out = (int32_t)t->value->uint32;
      return true;
    }
    return false;
  }
  return false;
}

bool bus_tuple_read_bool(const Tuple *t, bool *out) {
  if (!t || !out) {
    return false;
  }
  uint32_t u = 0;
  if (bus_tuple_read_u32(t, &u)) {
    *out = (u != 0);
    return true;
  }
  int32_t i = 0;
  if (bus_tuple_read_i32(t, &i)) {
    *out = (i != 0);
    return true;
  }
  return false;
}

bool bus_tuple_read_str(const Tuple *t, char *dst, size_t dst_size) {
  if (!t || !dst || dst_size == 0 || t->type != TUPLE_CSTRING) {
    return false;
  }
  const char *src = t->value->cstring;
  size_t max_copy = dst_size - 1;
  size_t src_len = t->length;
  if (src_len > 0 && src[src_len - 1] == '\0') {
    src_len--;
  }
  if (src_len > max_copy) {
    src_len = max_copy;
  }
  if (src_len > 0) {
    memcpy(dst, src, src_len);
  }
  dst[src_len] = '\0';
  return true;
}

bool bus_tuple_read_bytes(const Tuple *t, const uint8_t **out_ptr, uint16_t *out_len) {
  if (!t || !out_ptr || !out_len || t->type != TUPLE_BYTE_ARRAY) {
    return false;
  }
  *out_ptr = t->value->data;
  *out_len = t->length;
  return true;
}

bool bus_read_u32(DictionaryIterator *iter, uint32_t key, uint32_t *out) {
  return iter ? bus_tuple_read_u32(dict_find(iter, key), out) : false;
}

bool bus_read_i32(DictionaryIterator *iter, uint32_t key, int32_t *out) {
  return iter ? bus_tuple_read_i32(dict_find(iter, key), out) : false;
}

bool bus_read_bool(DictionaryIterator *iter, uint32_t key, bool *out) {
  return iter ? bus_tuple_read_bool(dict_find(iter, key), out) : false;
}

bool bus_read_str(DictionaryIterator *iter, uint32_t key, char *dst, size_t dst_size) {
  return iter ? bus_tuple_read_str(dict_find(iter, key), dst, dst_size) : false;
}

bool bus_read_bytes(DictionaryIterator *iter, uint32_t key, const uint8_t **out_ptr, uint16_t *out_len) {
  return iter ? bus_tuple_read_bytes(dict_find(iter, key), out_ptr, out_len) : false;
}

static void prv_sweep_inbox(void) {
  for (int i = 0; i < BUS_MAX_HANDLERS; ++i) {
    if (s_inbox[i].pending_remove) {
      memset(&s_inbox[i], 0, sizeof(s_inbox[i]));
    }
  }
}

static void prv_sweep_outbox(void) {
  for (int i = 0; i < BUS_MAX_HANDLERS; ++i) {
    if (s_outbox[i].pending_remove) {
      memset(&s_outbox[i], 0, sizeof(s_outbox[i]));
    }
  }
}

static void prv_on_inbox(DictionaryIterator *iter, void *context) {
  (void)context;
  s_in_inbox_dispatch = true;
  for (int i = 0; i < BUS_MAX_HANDLERS; ++i) {
    if (s_inbox[i].active && !s_inbox[i].pending_remove && s_inbox[i].fn) {
      s_inbox[i].fn(iter, s_inbox[i].ctx);
    }
  }
  s_in_inbox_dispatch = false;
  prv_sweep_inbox();
}

static void prv_on_outbox_sent(DictionaryIterator *iter, void *context) {
  (void)context;
  s_in_outbox_dispatch = true;
  for (int i = 0; i < BUS_MAX_HANDLERS; ++i) {
    if (s_outbox[i].active && !s_outbox[i].pending_remove && s_outbox[i].sent_fn) {
      s_outbox[i].sent_fn(iter, s_outbox[i].ctx);
    }
  }
  s_in_outbox_dispatch = false;
  prv_sweep_outbox();
}

static void prv_on_outbox_failed(DictionaryIterator *iter, AppMessageResult reason, void *context) {
  (void)context;
  s_in_outbox_dispatch = true;
  for (int i = 0; i < BUS_MAX_HANDLERS; ++i) {
    if (s_outbox[i].active && !s_outbox[i].pending_remove && s_outbox[i].failed_fn) {
      s_outbox[i].failed_fn(iter, reason, s_outbox[i].ctx);
    }
  }
  s_in_outbox_dispatch = false;
  prv_sweep_outbox();
}

void bus_init(void) {
  if (s_initialized) {
    return;
  }
  memset(s_inbox, 0, sizeof(s_inbox));
  memset(s_outbox, 0, sizeof(s_outbox));
  events_app_message_request_inbox_size(BUS_INBOX_SIZE);
  events_app_message_request_outbox_size(BUS_OUTBOX_SIZE);
  s_inbox_evt = events_app_message_register_inbox_received(prv_on_inbox, NULL);
  s_sent_evt = events_app_message_register_outbox_sent(prv_on_outbox_sent, NULL);
  s_failed_evt = events_app_message_register_outbox_failed(prv_on_outbox_failed, NULL);
  events_app_message_open();
  s_initialized = true;
  MICA_LOG_I(BUS_TAG, "opened inbox=%d outbox=%d", BUS_INBOX_SIZE, BUS_OUTBOX_SIZE);
}

void bus_deinit(void) {
  if (!s_initialized) {
    return;
  }
  if (s_inbox_evt) { events_app_message_unsubscribe(s_inbox_evt); s_inbox_evt = NULL; }
  if (s_sent_evt) { events_app_message_unsubscribe(s_sent_evt); s_sent_evt = NULL; }
  if (s_failed_evt) { events_app_message_unsubscribe(s_failed_evt); s_failed_evt = NULL; }
  memset(s_inbox, 0, sizeof(s_inbox));
  memset(s_outbox, 0, sizeof(s_outbox));
  s_initialized = false;
}

MicaBusHandle bus_register_inbox(MicaBusInboxHandler handler, void *context) {
  if (!handler) {
    return MICA_BUS_INVALID_HANDLE;
  }
  for (int i = 0; i < BUS_MAX_HANDLERS; ++i) {
    if (!s_inbox[i].active) {
      s_inbox[i].active = true;
      s_inbox[i].pending_remove = false;
      s_inbox[i].fn = handler;
      s_inbox[i].ctx = context;
      return (MicaBusHandle)i;
    }
  }
  MICA_LOG_E(BUS_TAG, "inbox handler table full");
  return MICA_BUS_INVALID_HANDLE;
}

void bus_unregister_inbox(MicaBusHandle handle) {
  if (handle < 0 || handle >= BUS_MAX_HANDLERS || !s_inbox[handle].active) {
    return;
  }
  if (s_in_inbox_dispatch) {
    s_inbox[handle].pending_remove = true;
  } else {
    memset(&s_inbox[handle], 0, sizeof(s_inbox[handle]));
  }
}

MicaBusHandle bus_register_outbox(MicaBusOutboxSentHandler sent_cb,
                                  MicaBusOutboxFailedHandler failed_cb,
                                  void *context) {
  if (!sent_cb && !failed_cb) {
    return MICA_BUS_INVALID_HANDLE;
  }
  for (int i = 0; i < BUS_MAX_HANDLERS; ++i) {
    if (!s_outbox[i].active) {
      s_outbox[i].active = true;
      s_outbox[i].pending_remove = false;
      s_outbox[i].sent_fn = sent_cb;
      s_outbox[i].failed_fn = failed_cb;
      s_outbox[i].ctx = context;
      return (MicaBusHandle)i;
    }
  }
  MICA_LOG_E(BUS_TAG, "outbox handler table full");
  return MICA_BUS_INVALID_HANDLE;
}

void bus_unregister_outbox(MicaBusHandle handle) {
  if (handle < 0 || handle >= BUS_MAX_HANDLERS || !s_outbox[handle].active) {
    return;
  }
  if (s_in_outbox_dispatch) {
    s_outbox[handle].pending_remove = true;
  } else {
    memset(&s_outbox[handle], 0, sizeof(s_outbox[handle]));
  }
}

AppMessageResult bus_send_u8(uint32_t key, uint8_t value) {
  DictionaryIterator *iter = NULL;
  AppMessageResult res = app_message_outbox_begin(&iter);
  if (res != APP_MSG_OK || !iter) {
    MICA_LOG_W(BUS_TAG, "outbox_begin key=%lu failed=%d", (unsigned long)key, (int)res);
    return res;
  }
  dict_write_uint8(iter, key, value);
  res = app_message_outbox_send();
  if (res != APP_MSG_OK) {
    MICA_LOG_W(BUS_TAG, "outbox_send key=%lu failed=%d", (unsigned long)key, (int)res);
  }
  return res;
}
#endif
