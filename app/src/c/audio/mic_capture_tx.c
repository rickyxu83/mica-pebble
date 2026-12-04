#include "mic_capture_tx.h"

#include <pebble.h>
#include <stdlib.h>
#include <string.h>

#include "../core/bus.h"
#include "../core/log.h"
#include "../core/protocol.h"

#define MIC_TAG "MIC"

// Elastic fragmentation-safe slot pool:
// Each slot is ~332 B. Target 75 slots (~24.9 KB = 6.0 s of 8 kHz ADPCM or 3.0 s u-law),
// minimum 16 slots (~5.3 KB = 1.28 s ADPCM) so Turn 2+ works even under heavy heap use.
#define MIC_RING_MAX_SLOTS    75U
#define MIC_RING_MIN_SLOTS    16U
#define MIC_WARMUP_CALLBACKS  8U    // 8 * 20 ms = 160 ms MEMS PDM & 35 ms motor settle (proven on emery)
#define MIC_TAIL_GUARD_SLOTS  3U    // 3 * 20 ms = 60 ms pre-encode tail buffer for button-click guard
#define MIC_TAIL_FRAME_MAX    320U  // 20 ms @ 16 kHz per Pebble mic_capture callback
#define MIC_RETRY_DELAY_MS    35U
#define MIC_MAX_RETRIES       25U   // Bounded across BOTH sync and async send failures

typedef enum {
  TxNone = 0,
  TxStart,
  TxChunk,
  TxEnd,
} TxKind;

typedef struct {
  bool capturing;
  bool finishing;
  bool start_sent;
  bool end_sent;
  bool tx_in_flight;
  TxKind tx_kind;
  uint8_t tx_retries;
  uint32_t round_id;
  MicaVoiceCodec codec;
  uint16_t next_seq;
  uint16_t chunks_sent;
  uint16_t dropped_chunks;
  uint8_t warmup_left;

  MicaDspState dsp;
  MicaVoiceChunk active;
  bool active_open;

  MicaVoiceChunk *ring[MIC_RING_MAX_SLOTS];
  uint8_t ring_cap;
  uint8_t ring_head;
  uint8_t ring_tail;
  uint8_t ring_count;
  uint8_t *tx_wire_buf; // Allocated only during capture/flush (zero idle BSS)

  // 60 ms (3 x 20 ms) pre-encode tail FIFO for selective stop-button transient discard
  int16_t *tail_pcm;    // MIC_TAIL_GUARD_SLOTS * MIC_TAIL_FRAME_MAX samples (1920 B, capture-only)
  uint16_t tail_lens[MIC_TAIL_GUARD_SLOTS];
  uint8_t tail_head;
  uint8_t tail_count;

  AppTimer *tx_timer;
  MicaBusHandle outbox_handle;
  MicTxHandlers handlers;
  void *context;
} MicTxState;

static MicTxState s_tx;

static void prv_try_send_next(void);

static void prv_cleanup(void) {
  if (s_tx.tx_timer) {
    app_timer_cancel(s_tx.tx_timer);
    s_tx.tx_timer = NULL;
  }
  if (s_tx.outbox_handle != MICA_BUS_INVALID_HANDLE) {
    bus_unregister_outbox(s_tx.outbox_handle);
    s_tx.outbox_handle = MICA_BUS_INVALID_HANDLE;
  }
  for (uint8_t i = 0; i < MIC_RING_MAX_SLOTS; ++i) {
    if (s_tx.ring[i]) {
      free(s_tx.ring[i]);
      s_tx.ring[i] = NULL;
    }
  }
  if (s_tx.tx_wire_buf) {
    free(s_tx.tx_wire_buf);
    s_tx.tx_wire_buf = NULL;
  }
  if (s_tx.tail_pcm) {
    free(s_tx.tail_pcm);
    s_tx.tail_pcm = NULL;
  }
  s_tx.tail_head = 0;
  s_tx.tail_count = 0;
  s_tx.ring_cap = 0;
  s_tx.ring_head = 0;
  s_tx.ring_tail = 0;
  s_tx.ring_count = 0;
  s_tx.capturing = false;
  s_tx.finishing = false;
  s_tx.tx_in_flight = false;
  s_tx.tx_kind = TxNone;
  s_tx.active_open = false;
}

static void prv_abort_with_status(MicTxStatus status) {
  if (s_tx.capturing) {
    mic_capture_stop();
  }
  void (*stopped_cb)(MicTxStatus, void *) = s_tx.handlers.on_stopped;
  void (*flushed_cb)(bool, uint16_t, uint16_t, void *) = s_tx.handlers.on_flushed;
  bool was_finishing = s_tx.finishing;
  uint16_t sent = s_tx.chunks_sent;
  uint16_t dropped = s_tx.dropped_chunks;
  void *ctx = s_tx.context;
  prv_cleanup();
  if (was_finishing && flushed_cb) {
    flushed_cb(false, sent, dropped, ctx);
  } else if (stopped_cb) {
    stopped_cb(status, ctx);
  }
}

static void prv_tx_timer_cb(void *context) {
  (void)context;
  s_tx.tx_timer = NULL;
  if (!s_tx.capturing && !s_tx.finishing) {
    return;
  }
  prv_try_send_next();
}

static void prv_schedule_retry(void) {
  s_tx.tx_retries++;
  if (s_tx.tx_retries >= MIC_MAX_RETRIES) {
    MICA_LOG_W(MIC_TAG, "tx retries exhausted (%u)", (unsigned)s_tx.tx_retries);
    prv_abort_with_status(MicTxErrBleDisconnected);
    return;
  }
  if (s_tx.tx_timer) {
    app_timer_cancel(s_tx.tx_timer);
  }
  s_tx.tx_timer = app_timer_register(MIC_RETRY_DELAY_MS, prv_tx_timer_cb, NULL);
}

static void prv_on_chunk_ready(const MicaVoiceChunk *chunk, void *ctx) {
  (void)ctx;
  if (s_tx.ring_cap == 0) {
    return;
  }
  // Never silently evict mid-sentence packets: if the multi-second buffer fills,
  // abort cleanly and surface an explicit BLE congestion error to the user.
  if (s_tx.ring_count >= s_tx.ring_cap) {
    s_tx.dropped_chunks++;
    MICA_LOG_W(MIC_TAG, "ring overflow (cap=%u, sent=%u) -> aborting round",
        (unsigned)s_tx.ring_cap, (unsigned)s_tx.chunks_sent);
    prv_abort_with_status(MicTxErrBleOverflow);
    return;
  }
  *s_tx.ring[s_tx.ring_tail] = *chunk;
  s_tx.ring_tail = (uint8_t)((s_tx.ring_tail + 1U) % s_tx.ring_cap);
  s_tx.ring_count++;
}

static void prv_encode_frame(const int16_t *samples, size_t sample_count, bool notify_level) {
  uint8_t level = dsp_process_16k(&s_tx.dsp, samples, sample_count,
      &s_tx.active, &s_tx.active_open, &s_tx.next_seq,
      prv_on_chunk_ready, NULL);
  if (s_tx.ring_cap == 0) {
    return;
  }
  if (notify_level && s_tx.handlers.on_level) {
    s_tx.handlers.on_level(level, s_tx.context);
  }
}

static void prv_capture_data_cb(const int16_t *samples, size_t sample_count, void *context) {
  (void)context;
  if (!s_tx.capturing || s_tx.ring_cap == 0 || !samples || sample_count == 0) {
    return;
  }
  if (s_tx.warmup_left > 0) {
    dsp_warmup(&s_tx.dsp, samples, sample_count);
    s_tx.warmup_left--;
    return;
  }
  if (s_tx.tail_pcm && sample_count <= MIC_TAIL_FRAME_MAX) {
    if (s_tx.tail_count >= MIC_TAIL_GUARD_SLOTS) {
      const int16_t *oldest = s_tx.tail_pcm + ((size_t)s_tx.tail_head * MIC_TAIL_FRAME_MAX);
      size_t oldest_len = s_tx.tail_lens[s_tx.tail_head];
      s_tx.tail_head = (uint8_t)((s_tx.tail_head + 1U) % MIC_TAIL_GUARD_SLOTS);
      s_tx.tail_count--;
      prv_encode_frame(oldest, oldest_len, true);
      if (!s_tx.capturing) {
        return;
      }
    }
    uint8_t dst_slot = (uint8_t)((s_tx.tail_head + s_tx.tail_count) % MIC_TAIL_GUARD_SLOTS);
    memcpy(s_tx.tail_pcm + ((size_t)dst_slot * MIC_TAIL_FRAME_MAX),
        samples, sample_count * sizeof(int16_t));
    s_tx.tail_lens[dst_slot] = (uint16_t)sample_count;
    s_tx.tail_count++;
  } else {
    prv_encode_frame(samples, sample_count, true);
    if (!s_tx.capturing) {
      return;
    }
  }
  if (!s_tx.tx_in_flight && (!s_tx.start_sent || s_tx.ring_count > 0)) {
    prv_try_send_next();
  }
}

static void prv_capture_stopped_cb(MicCaptureStopReason reason, void *context) {
  (void)context;
  MICA_LOG_W(MIC_TAG, "mic_capture stopped involuntarily reason=%d", (int)reason);
  prv_abort_with_status(MicTxErrInterrupted);
}

static void prv_complete_flush(bool ok) {
  void (*flushed_cb)(bool, uint16_t, uint16_t, void *) = s_tx.handlers.on_flushed;
  uint16_t sent = s_tx.chunks_sent;
  uint16_t dropped = s_tx.dropped_chunks;
  void *ctx = s_tx.context;
  MICA_LOG_I(MIC_TAG, "flush ok=%d round=%lu chunks=%u dropped=%u",
      (int)ok, (unsigned long)s_tx.round_id, (unsigned)sent, (unsigned)dropped);
  prv_cleanup();
  if (flushed_cb) {
    flushed_cb(ok, sent, dropped, ctx);
  }
}

static void prv_try_send_next(void) {
  if (s_tx.tx_in_flight || (!s_tx.capturing && !s_tx.finishing)) {
    return;
  }
  TxKind kind = TxNone;
  if (!s_tx.start_sent) {
    kind = TxStart;
  } else if (s_tx.ring_count > 0 && s_tx.ring_cap > 0) {
    kind = TxChunk;
  } else if (s_tx.finishing && !s_tx.end_sent) {
    kind = TxEnd;
  } else {
    return;
  }

  DictionaryIterator *iter = NULL;
  AppMessageResult begin_res = app_message_outbox_begin(&iter);
  if (begin_res != APP_MSG_OK || !iter) {
    prv_schedule_retry();
    return;
  }

  if (kind == TxStart) {
    uint16_t codec_tag = (s_tx.codec == MicaCodecUlaw8k)
        ? MICA_VOICE_CODEC_ULAW_8K : MICA_VOICE_CODEC_ADPCM_8K;
    dict_write_uint16(iter, MESSAGE_KEY_VOICE_START, codec_tag);
    dict_write_uint32(iter, MESSAGE_KEY_VOICE_ROUND, s_tx.round_id);
  } else if (kind == TxChunk) {
    const MicaVoiceChunk *slot = s_tx.ring[s_tx.ring_head];
    size_t wire_len = dsp_serialize_chunk(slot, s_tx.tx_wire_buf, MICA_VOICE_PACKET_BYTES);
    if (wire_len == 0) {
      MICA_LOG_E(MIC_TAG, "serialize chunk failed");
      prv_abort_with_status(MicTxErrInterrupted);
      return;
    }
    dict_write_data(iter, MESSAGE_KEY_VOICE_CHUNK, s_tx.tx_wire_buf, (uint16_t)wire_len);
    dict_write_uint32(iter, MESSAGE_KEY_VOICE_ROUND, s_tx.round_id);
  } else if (kind == TxEnd) {
    uint32_t packed = (((uint32_t)s_tx.dropped_chunks) << 16) | (uint32_t)s_tx.chunks_sent;
    dict_write_uint32(iter, MESSAGE_KEY_VOICE_END, packed);
    dict_write_uint32(iter, MESSAGE_KEY_VOICE_ROUND, s_tx.round_id);
  }

  AppMessageResult send_res = app_message_outbox_send();
  if (send_res == APP_MSG_OK) {
    s_tx.tx_in_flight = true;
    s_tx.tx_kind = kind;
  } else {
    prv_schedule_retry();
  }
}

static bool prv_is_our_outbox(DictionaryIterator *iter) {
  if (!iter) {
    return false;
  }
  return dict_find(iter, MESSAGE_KEY_VOICE_START) != NULL ||
         dict_find(iter, MESSAGE_KEY_VOICE_CHUNK) != NULL ||
         dict_find(iter, MESSAGE_KEY_VOICE_END) != NULL;
}

static void prv_on_outbox_sent(DictionaryIterator *iter, void *context) {
  (void)context;
  if (!s_tx.tx_in_flight || !prv_is_our_outbox(iter)) {
    return;
  }
  TxKind done = s_tx.tx_kind;
  s_tx.tx_in_flight = false;
  s_tx.tx_kind = TxNone;
  s_tx.tx_retries = 0;

  if (done == TxStart) {
    s_tx.start_sent = true;
  } else if (done == TxChunk) {
    if (s_tx.ring_count > 0 && s_tx.ring_cap > 0) {
      s_tx.ring_head = (uint8_t)((s_tx.ring_head + 1U) % s_tx.ring_cap);
      s_tx.ring_count--;
    }
    s_tx.chunks_sent++;
  } else if (done == TxEnd) {
    s_tx.end_sent = true;
    prv_complete_flush(true);
    return;
  }

  if (s_tx.ring_count > 0 || (s_tx.finishing && !s_tx.end_sent)) {
    prv_try_send_next();
  }
}

static void prv_on_outbox_failed(DictionaryIterator *iter, AppMessageResult reason, void *context) {
  (void)context;
  if (!s_tx.tx_in_flight || !prv_is_our_outbox(iter)) {
    return;
  }
  MICA_LOG_W(MIC_TAG, "outbox failed kind=%d reason=%d retry=%u",
      (int)s_tx.tx_kind, (int)reason, (unsigned)s_tx.tx_retries);
  s_tx.tx_in_flight = false;
  s_tx.tx_kind = TxNone;
  prv_schedule_retry();
}

MicTxStatus mic_tx_start(uint32_t round_id,
                         MicaVoiceCodec codec,
                         MicTxHandlers handlers,
                         void *context) {
  mic_tx_cancel();
  memset(&s_tx, 0, sizeof(s_tx));
  s_tx.outbox_handle = MICA_BUS_INVALID_HANDLE;

  s_tx.tx_wire_buf = (uint8_t *)malloc(MICA_VOICE_PACKET_BYTES);
  if (!s_tx.tx_wire_buf) {
    prv_cleanup();
    return MicTxErrNoMemory;
  }
  // Best-effort 60 ms pre-encode tail buffer (~1.9 KB); if heap is tight, capture still works.
  s_tx.tail_pcm = (int16_t *)malloc(MIC_TAIL_GUARD_SLOTS * MIC_TAIL_FRAME_MAX * sizeof(int16_t));

  for (uint8_t i = 0; i < MIC_RING_MAX_SLOTS; ++i) {
    MicaVoiceChunk *slot = (MicaVoiceChunk *)malloc(sizeof(MicaVoiceChunk));
    if (!slot) {
      break;
    }
    s_tx.ring[s_tx.ring_cap++] = slot;
  }
  if (s_tx.ring_cap < MIC_RING_MIN_SLOTS) {
    MICA_LOG_W(MIC_TAG, "low heap: got %u slots (<%u)", (unsigned)s_tx.ring_cap, (unsigned)MIC_RING_MIN_SLOTS);
    prv_cleanup();
    return MicTxErrNoMemory;
  }

  s_tx.round_id = round_id;
  s_tx.codec = codec;
  s_tx.handlers = handlers;
  s_tx.context = context;
  s_tx.warmup_left = MIC_WARMUP_CALLBACKS;
  dsp_init(&s_tx.dsp, codec);

  s_tx.outbox_handle = bus_register_outbox(prv_on_outbox_sent, prv_on_outbox_failed, NULL);

  MicCaptureHandlers cap_handlers = {
    .data = prv_capture_data_cb,
    .stopped = prv_capture_stopped_cb,
  };
  MicCaptureStartResult res = mic_capture_start(cap_handlers, NULL);
  if (res != MicCaptureStartOk) {
    MICA_LOG_W(MIC_TAG, "mic_capture_start failed=%d", (int)res);
    prv_cleanup();
    return MicTxErrMicStart;
  }

  s_tx.capturing = true;
  MICA_LOG_I(MIC_TAG, "start round=%lu codec=%d slots=%u",
      (unsigned long)round_id, (int)codec, (unsigned)s_tx.ring_cap);
  prv_try_send_next();
  return MicTxOk;
}

void mic_tx_finish(void) {
  if (!s_tx.capturing) {
    return;
  }
  s_tx.capturing = false;
  mic_capture_stop();

  // Selectively discard stop-button mechanical shock (>= -3 dBFS) and its ring-down
  // from the held last 60 ms BEFORE encoding finishes, preserving normal trailing consonants.
  if (s_tx.tail_pcm && s_tx.tail_count > 0) {
    const int16_t *frames[MIC_TAIL_GUARD_SLOTS];
    size_t lens[MIC_TAIL_GUARD_SLOTS];
    for (uint8_t i = 0; i < s_tx.tail_count; ++i) {
      uint8_t idx = (uint8_t)((s_tx.tail_head + i) % MIC_TAIL_GUARD_SLOTS);
      frames[i] = s_tx.tail_pcm + ((size_t)idx * MIC_TAIL_FRAME_MAX);
      lens[i] = s_tx.tail_lens[idx];
    }
    size_t keep = dsp_find_tail_cut(&s_tx.dsp, frames, lens, s_tx.tail_count);
    if (keep < s_tx.tail_count) {
      MICA_LOG_I(MIC_TAG, "tail transient guard dropped %u/%u frames (<=60ms)",
          (unsigned)(s_tx.tail_count - keep), (unsigned)s_tx.tail_count);
    }
    for (size_t i = 0; i < keep; ++i) {
      prv_encode_frame(frames[i], lens[i], false);
      if (s_tx.ring_cap == 0) {
        return;
      }
    }
    s_tx.tail_head = 0;
    s_tx.tail_count = 0;
  }

  dsp_flush_partial(&s_tx.dsp, &s_tx.active, &s_tx.active_open, prv_on_chunk_ready, NULL);
  if (s_tx.ring_cap == 0) {
    // Overflow abort fired during flush
    return;
  }
  s_tx.finishing = true;
  if (!s_tx.tx_in_flight) {
    prv_try_send_next();
  }
}

void mic_tx_cancel(void) {
  if (s_tx.capturing) {
    mic_capture_stop();
  }
  prv_cleanup();
}

bool mic_tx_is_capturing(void) {
  return s_tx.capturing;
}

bool mic_tx_is_busy(void) {
  return s_tx.capturing || s_tx.finishing;
}
