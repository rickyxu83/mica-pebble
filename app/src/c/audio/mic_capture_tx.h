#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "dsp_codec.h"

typedef enum {
  MicTxOk = 0,
  MicTxErrNoMemory,
  MicTxErrMicStart,
  MicTxErrBleOverflow,
  MicTxErrBleDisconnected,
  MicTxErrInterrupted,
} MicTxStatus;

typedef struct {
  void (*on_level)(uint8_t level, void *ctx);
  void (*on_stopped)(MicTxStatus status, void *ctx);
  void (*on_flushed)(bool ok, uint16_t chunks_sent, uint16_t dropped, void *ctx);
} MicTxHandlers;

MicTxStatus mic_tx_start(uint32_t round_id,
                         MicaVoiceCodec codec,
                         MicTxHandlers handlers,
                         void *context);
void mic_tx_finish(void);
void mic_tx_cancel(void);
bool mic_tx_is_capturing(void);
bool mic_tx_is_busy(void);
