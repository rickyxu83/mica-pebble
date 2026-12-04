#pragma once

#include <stdbool.h>
#include <stdint.h>

// Timing constants (tunable in one place; verified by host tests).
#define VOICE_VIBE_CUE_MS          35U   // Tactile PTT confirmation pulse BEFORE mic opens
#define VOICE_VIBE_SETTLE_MS       85U   // 35 ms motor drive + 50 ms mechanical ringdown before mic open
#define VOICE_PREROLL_MS           1000U // ~1 s "Preparing..." pre-roll window while mic is ALREADY live
#define VOICE_MAX_DURATION_SEC     15U   // Total capture cap (includes the 1 s pre-roll window)

typedef enum {
  VoiceStateIdle = 0,
  VoiceStateProbing,
  VoiceStatePreparing,
  VoiceStateRecording,
  VoiceStateTranscribing,
} MicaVoiceState;

typedef struct {
  void (*on_state_changed)(MicaVoiceState state, void *ctx);
  void (*on_meter_updated)(uint8_t env, uint8_t peak_hold, uint8_t ui_shade, uint8_t elapsed_sec, void *ctx);
  void (*on_transcript)(const char *text, void *ctx);
  void (*on_notice)(const char *message, void *ctx);
  void (*on_fallback_dictation)(void *ctx);
} MicaVoiceObserver;

void voice_engine_init(void);
void voice_engine_deinit(void);

// Binds the currently active UI consumer (HomeWindow or ChatWindow).
void voice_engine_set_observer(const MicaVoiceObserver *obs, void *ctx);
void voice_engine_clear_observer(void *ctx);

// Controls
bool voice_engine_start(bool engage_quiet);
void voice_engine_finish(void);
void voice_engine_cancel(bool notify_phone);

// Read-only state queries for UI rendering
MicaVoiceState voice_engine_state(void);
uint8_t voice_engine_elapsed_sec(void);
uint8_t voice_engine_env(void);
uint8_t voice_engine_peak_hold(void);
uint8_t voice_engine_ui_shade(void);
