#include "chat_service.h"

#include <pebble.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "../core/bus.h"
#include "../core/log.h"
#include "../core/protocol.h"
#include "../service/app_lifecycle.h"
#include "../service/vibe_player.h"

#define CHAT_TAG "CHAT"
#define CHAT_TX_RETRY_MS    450U
#define CHAT_TX_MAX_RETRIES 5U

struct MicaChatSession {
  MicaChatItem items[MICA_CHAT_MAX_ITEMS];
  uint16_t count;
  char thread_id[48];
  char last_prompt[256];
  char pending_out[256];
  char pending_clarify_ctx[128];
  bool pending_is_clarify;
  bool has_pending_out;
  uint8_t tx_retries;
  AppTimer *tx_timer;

  bool busy;
  time_t query_started_at;
  MicaBusHandle bus_handle;
  MicaChatUpdatedCb on_updated;
  void *ctx;
};

static void prv_free_item(MicaChatItem *it) {
  if (it && it->text) {
    free(it->text);
    it->text = NULL;
  }
}

static MicaChatItem *prv_push_item(MicaChatSession *s, MicaChatItemKind kind, const char *text) {
  if (s->count >= MICA_CHAT_MAX_ITEMS) {
    prv_free_item(&s->items[0]);
    for (uint16_t i = 0; i + 1 < s->count; ++i) {
      s->items[i] = s->items[i + 1];
    }
    s->count--;
  }
  MicaChatItem *it = &s->items[s->count++];
  memset(it, 0, sizeof(*it));
  it->kind = kind;
  if (text) {
    size_t n = strlen(text);
    if (n > MICA_CHAT_MAX_TEXT) n = MICA_CHAT_MAX_TEXT;
    it->text = (char *)malloc(n + 1);
    if (it->text) {
      memcpy(it->text, text, n);
      it->text[n] = '\0';
    }
  }
  return it;
}

static void prv_notify(MicaChatSession *s) {
  if (s && s->on_updated) {
    s->on_updated(s, s->ctx);
  }
}

static void prv_append_assistant(MicaChatSession *s, const char *chunk) {
  if (!chunk || !chunk[0]) return;
  MicaChatItem *tail = (s->count > 0 && s->items[s->count - 1].kind == ChatItemAssistant)
      ? &s->items[s->count - 1]
      : prv_push_item(s, ChatItemAssistant, "");
  if (!tail) return;
  size_t cur = tail->text ? strlen(tail->text) : 0;
  size_t add = strlen(chunk);
  if (cur >= MICA_CHAT_MAX_TEXT) return;
  if (cur + add > MICA_CHAT_MAX_TEXT) add = MICA_CHAT_MAX_TEXT - cur;
  char *next = (char *)realloc(tail->text, cur + add + 1);
  if (!next) return;
  memcpy(next + cur, chunk, add);
  next[cur + add] = '\0';
  tail->text = next;
}

static void prv_try_tx(MicaChatSession *s);

static void prv_set_busy(MicaChatSession *s, bool busy) {
  if (!s || s->busy == busy) return;
  s->busy = busy;
  if (busy) app_lifecycle_busy_inc();
  else app_lifecycle_busy_dec();
}

static void prv_try_tx(MicaChatSession *s);

static void prv_tx_retry_cb(void *ctx) {
  MicaChatSession *s = (MicaChatSession *)ctx;
  if (!s) return;
  s->tx_timer = NULL;
  prv_try_tx(s);
}

static void prv_try_tx(MicaChatSession *s) {
  if (!s || !s->has_pending_out) return;
  DictionaryIterator *out = NULL;
  if (app_message_outbox_begin(&out) == APP_MSG_OK && out) {
    if (s->thread_id[0]) {
      dict_write_cstring(out, MESSAGE_KEY_CHAT_THREAD_ID, s->thread_id);
    }
    if (s->pending_is_clarify) {
      dict_write_cstring(out, MESSAGE_KEY_CARD_CLARIFY_CTX, s->pending_clarify_ctx);
      dict_write_cstring(out, MESSAGE_KEY_CARD_CLARIFY_ANS, s->pending_out);
    } else {
      dict_write_cstring(out, MESSAGE_KEY_CHAT_PROMPT, s->pending_out);
    }
    if (app_message_outbox_send() == APP_MSG_OK) {
      s->has_pending_out = false;
      s->tx_retries = 0;
      return;
    }
  }
  if (++s->tx_retries < CHAT_TX_MAX_RETRIES) {
    s->tx_timer = app_timer_register(CHAT_TX_RETRY_MS, prv_tx_retry_cb, s);
  } else {
    s->has_pending_out = false;
    prv_set_busy(s, false);
    prv_push_item(s, ChatItemStatus, "! BT send failed");
    prv_notify(s);
  }
}

static void prv_parse_clarify(MicaChatSession *s, const char *data, const char *ctx_str) {
  // Format: "question\nopt0\nopt1\n..."
  char copy[256];
  snprintf(copy, sizeof(copy), "%s", data);
  char *nl = strchr(copy, '\n');
  if (!nl) return;
  *nl = '\0';
  MicaChatItem *it = prv_push_item(s, ChatItemCardClarify, copy);
  if (!it) return;
  snprintf(it->clarify_ctx, sizeof(it->clarify_ctx), "%s", ctx_str ? ctx_str : copy);
  char *p = nl + 1;
  while (p && *p && it->clarify_count < MICA_CHAT_CLARIFY_OPTS) {
    char *next = strchr(p, '\n');
    if (next) *next = '\0';
    snprintf(it->clarify_opts[it->clarify_count], sizeof(it->clarify_opts[0]), "%s", p);
    it->clarify_count++;
    p = next ? (next + 1) : NULL;
  }
}

static void prv_on_inbox(DictionaryIterator *iter, void *context) {
  MicaChatSession *s = (MicaChatSession *)context;
  if (!s) return;
  app_lifecycle_activity();

  char str_buf[256];
  bus_read_str(iter, MESSAGE_KEY_CHAT_THREAD_ID, s->thread_id, sizeof(s->thread_id));

  if (bus_read_str(iter, MESSAGE_KEY_CHAT_STATUS, str_buf, sizeof(str_buf))) {
    prv_push_item(s, ChatItemStatus, str_buf);
    prv_notify(s);
  }

  uint32_t card_type = 0;
  if (bus_read_u32(iter, MESSAGE_KEY_CARD_TYPE, &card_type)) {
    char cdata[256] = "";
    bus_read_str(iter, MESSAGE_KEY_CARD_DATA, cdata, sizeof(cdata));
    if (card_type == MICA_CARD_WEATHER && cdata[0]) {
      prv_push_item(s, ChatItemCardWeather, cdata);
      prv_notify(s);
    } else if (card_type == MICA_CARD_TIMER && cdata[0]) {
      char *sep = strchr(cdata, '|');
      time_t target = (time_t)strtol(cdata, NULL, 10);
      const char *label = sep ? (sep + 1) : "";
      MicaChatItem *it = prv_push_item(s, ChatItemCardTimer, label);
      if (it) it->timer_target = target;
      prv_notify(s);
    } else if (card_type == MICA_CARD_CLARIFY && cdata[0]) {
      char cctx[128] = "";
      bus_read_str(iter, MESSAGE_KEY_CARD_CLARIFY_CTX, cctx, sizeof(cctx));
      prv_parse_clarify(s, cdata, cctx);
      prv_notify(s);
    }
  }

  if (bus_read_str(iter, MESSAGE_KEY_CHAT_CHUNK, str_buf, sizeof(str_buf))) {
    prv_append_assistant(s, str_buf);
    prv_notify(s);
  }

  uint32_t done_flag = 0;
  if (bus_read_u32(iter, MESSAGE_KEY_CHAT_DONE, &done_flag)) {
    bool was_busy = s->busy;
    prv_set_busy(s, false);
    if (was_busy && s->query_started_at > 0 && (time(NULL) - s->query_started_at) >= 5) {
      vibe_play_haptic();
    }
    prv_notify(s);
  }
}

MicaChatSession *chat_session_create(MicaChatUpdatedCb on_updated, void *ctx) {
  MicaChatSession *s = (MicaChatSession *)calloc(1, sizeof(MicaChatSession));
  if (!s) return NULL;
  s->on_updated = on_updated;
  s->ctx = ctx;
  s->bus_handle = bus_register_inbox(prv_on_inbox, s);
  return s;
}

void chat_session_destroy(MicaChatSession *s) {
  if (!s) return;
  prv_set_busy(s, false);
  if (s->tx_timer) {
    app_timer_cancel(s->tx_timer);
    s->tx_timer = NULL;
  }
  bus_unregister_inbox(s->bus_handle);
  s->bus_handle = MICA_BUS_INVALID_HANDLE;
  for (uint16_t i = 0; i < s->count; ++i) {
    prv_free_item(&s->items[i]);
  }
  free(s);
}

void chat_session_send_prompt(MicaChatSession *s, const char *prompt) {
  if (!s || !prompt || !prompt[0]) return;
  snprintf(s->last_prompt, sizeof(s->last_prompt), "%s", prompt);
  snprintf(s->pending_out, sizeof(s->pending_out), "%s", prompt);
  s->pending_is_clarify = false;
  s->has_pending_out = true;
  s->tx_retries = 0;
  prv_set_busy(s, true);
  s->query_started_at = time(NULL);
  prv_push_item(s, ChatItemUser, prompt);
  prv_notify(s);
  prv_try_tx(s);
}

void chat_session_retry_last(MicaChatSession *s) {
  if (!s || !s->last_prompt[0] || s->busy) return;
  char copy[256];
  snprintf(copy, sizeof(copy), "%s", s->last_prompt);
  chat_session_send_prompt(s, copy);
}

static MicaChatItem *prv_active_clarify(MicaChatSession *s) {
  if (!s || s->count == 0) return NULL;
  MicaChatItem *tail = &s->items[s->count - 1];
  if (tail->kind == ChatItemCardClarify && !tail->clarify_answered && tail->clarify_count > 0) {
    return tail;
  }
  return NULL;
}

bool chat_session_has_active_clarify(const MicaChatSession *s) {
  return prv_active_clarify((MicaChatSession *)s) != NULL;
}

void chat_session_step_clarify(MicaChatSession *s, int delta) {
  MicaChatItem *c = prv_active_clarify(s);
  if (!c) return;
  int next = (int)c->clarify_selected + delta;
  if (next < 0) next = (int)c->clarify_count - 1;
  else if (next >= (int)c->clarify_count) next = 0;
  c->clarify_selected = (uint8_t)next;
  prv_notify(s);
}

void chat_session_answer_clarify(MicaChatSession *s, uint8_t option_index) {
  MicaChatItem *c = prv_active_clarify(s);
  if (!c || option_index >= c->clarify_count) return;
  c->clarify_selected = option_index;
  c->clarify_answered = true;
  const char *ans = c->clarify_opts[option_index];
  snprintf(s->pending_clarify_ctx, sizeof(s->pending_clarify_ctx), "%s", c->clarify_ctx);
  snprintf(s->pending_out, sizeof(s->pending_out), "%s", ans);
  s->pending_is_clarify = true;
  s->has_pending_out = true;
  s->tx_retries = 0;
  prv_set_busy(s, true);
  s->query_started_at = time(NULL);
  prv_push_item(s, ChatItemUser, ans);
  prv_notify(s);
  prv_try_tx(s);
}

bool chat_session_is_busy(const MicaChatSession *s) { return s && s->busy; }
uint16_t chat_session_count(const MicaChatSession *s) { return s ? s->count : 0; }
const MicaChatItem *chat_session_item(const MicaChatSession *s, uint16_t index) {
  return (s && index < s->count) ? &s->items[index] : NULL;
}
