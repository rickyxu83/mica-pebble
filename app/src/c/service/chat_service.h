#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <time.h>

#define MICA_CHAT_MAX_ITEMS      12U
#define MICA_CHAT_MAX_TEXT       1024U
#define MICA_CHAT_CLARIFY_OPTS   4U

typedef enum {
  ChatItemUser = 0,
  ChatItemAssistant,
  ChatItemStatus,
  ChatItemCardWeather,
  ChatItemCardTimer,
  ChatItemCardClarify,
} MicaChatItemKind;

typedef struct {
  MicaChatItemKind kind;
  char *text; // Heap string (owned by session; bounded <= MICA_CHAT_MAX_TEXT)
  // Card metadata
  time_t timer_target;
  char clarify_ctx[128];
  uint8_t clarify_count;
  uint8_t clarify_selected;
  bool clarify_answered;
  char clarify_opts[MICA_CHAT_CLARIFY_OPTS][32];
} MicaChatItem;

typedef struct MicaChatSession MicaChatSession;

typedef void (*MicaChatUpdatedCb)(MicaChatSession *sess, void *ctx);

MicaChatSession *chat_session_create(MicaChatUpdatedCb on_updated, void *ctx);
void chat_session_destroy(MicaChatSession *sess);

void chat_session_send_prompt(MicaChatSession *sess, const char *prompt);
void chat_session_answer_clarify(MicaChatSession *sess, uint8_t option_index);
void chat_session_retry_last(MicaChatSession *sess);

bool chat_session_is_busy(const MicaChatSession *sess);
bool chat_session_has_active_clarify(const MicaChatSession *sess);
void chat_session_step_clarify(MicaChatSession *sess, int delta);

uint16_t chat_session_count(const MicaChatSession *sess);
const MicaChatItem *chat_session_item(const MicaChatSession *sess, uint16_t index);
