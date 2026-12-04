#include "mic_adpcm.h"

#include <pebble-events/pebble-events.h>
#include <string.h>

#include "logging.h"

// 8 kHz 4-bit IMA-ADPCM: each 20 ms mic_capture callback (320 samples @ 16 kHz)
// decimates to 160 samples @ 8 kHz -> 80 ADPCM bytes.
// Grouping 8 callbacks = 160 ms = 640 ADPCM bytes per AppMessage packet
// (~6.25 unidirectional reliable packets/sec).
#define ADPCM_CHUNK_MAX_BYTES 640
#define ADPCM_PACKET_HEADER_BYTES 5 // [seq_lo, seq_hi, pred_lo, pred_hi, step_idx]
#define ADPCM_RING_MAX_SLOTS 16     // 16 * 160 ms = 2.56 s burst buffer (~10.3 KB across 646B slots)
#define ADPCM_RING_MIN_SLOTS 6      // graceful minimum (~1.0 s) even under heavy conversation heap use
#define ADPCM_RETRY_DELAY_MS 35
#define ADPCM_MAX_RETRIES 25

// Discard the first 160 ms (8 x 20 ms callbacks) while the Pebble MEMS PDM
// decimation filter settles so hardware startup DC pops never enter ADPCM or
// poison the VU meter's adaptive ceiling.
#define ADPCM_WARMUP_CALLBACKS 8
// Preset IMA-ADPCM initial step index to mid-range (index 32 -> step 157) with
// ima_pred = 0 so the first loud syllable avoids the 100-300 ms slope-overload
// ramp-up from step 7. The first packet header carries step_idx_before = 32 so
// the phone decoder stays bit-for-bit synchronized from sample 0.
#define ADPCM_INIT_STEP_IDX 32
// +12 dB (x4) clean digital preamp after DC blocking: lifts un-gained watch
// MEMS speech cleanly above IMA-ADPCM's minimum step (7) without clipping.
#define ADPCM_PREAMP_SHIFT 2

// Local voice-only level meter constants (364 Hz HPF kills <150 Hz case taps).
#define HPF_ALPHA_Q8 224 // 224/256 = 0.875 -> f_c ≈ 364 Hz @ 16 kHz
#define LEVEL_SILENCE_MAD 12
#define LEVEL_INIT_FLOOR 24
#define LEVEL_MIN_FLOOR 10
#define LEVEL_MAX_FLOOR 600
#define LEVEL_MIN_SPAN 140
#define LEVEL_MAX_CEIL 3600

typedef struct {
  int16_t pred_before;
  uint8_t step_idx_before;
  uint16_t byte_len;
  uint8_t data[ADPCM_CHUNK_MAX_BYTES];
} AdpcmSlot;

typedef enum {
  TxNone = 0,
  TxStart,
  TxData,
  TxEnd,
} TxKind;

static const int8_t s_ima_index_table[16] = {
  -1, -1, -1, -1, 2, 4, 6, 8,
  -1, -1, -1, -1, 2, 4, 6, 8
};

static const int16_t s_ima_step_table[89] = {
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17,
  19, 21, 23, 25, 28, 31, 34, 37, 41, 45,
  50, 55, 60, 66, 73, 80, 88, 97, 107, 118,
  130, 143, 157, 173, 190, 209, 230, 253, 279, 307,
  337, 371, 408, 449, 494, 544, 598, 658, 724, 796,
  876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066,
  2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358,
  5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899,
  15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767
};

typedef struct {
  bool capturing;
  bool finishing;
  bool tx_enabled;
  bool start_sent;
  bool end_sent;
  bool tx_in_flight;
  TxKind tx_kind;
  uint8_t tx_retries;
  uint32_t round_id;
  uint16_t seq_sent;
  uint32_t dropped_slots;

  // Individually allocated 646 B ADPCM slots (avoids contiguous-heap OOM on
  // Turn 2+ when conversation segments fragment the Pebble heap).
  AdpcmSlot *ring[ADPCM_RING_MAX_SLOTS];
  uint8_t ring_capacity;
  uint8_t ring_head;
  uint8_t ring_tail;
  uint8_t ring_count;
  AdpcmSlot active_slot;
  bool active_slot_open;

  // Continuous IMA-ADPCM encoder state
  int32_t ima_pred;
  int32_t ima_idx;

  // MEMS DC-offset blocker & startup warm-up tracking
  bool dc_seeded;
  int32_t dc_q8;
  uint8_t warmup_left;

  // 364 Hz high-pass filter + voice-only adaptive level tracker
  int32_t hpf_prev_x;
  int32_t hpf_prev_y;
  int32_t hp_floor;
  int32_t hp_ceil;
  uint8_t last_level;

  AppTimer *tx_timer;
  EventHandle outbox_sent_handle;
  EventHandle outbox_failed_handle;

  MicAdpcmHandlers handlers;
  void *context;
} MicAdpcmState;

static MicAdpcmState s_cap;
static uint32_t s_round_counter;

uint32_t mic_adpcm_next_round(void) {
  return ++s_round_counter;
}

static void prv_schedule_tx(uint32_t delay_ms);
static void prv_try_send_next(void);

static void prv_cleanup_resources(void) {
  if (s_cap.tx_timer) {
    app_timer_cancel(s_cap.tx_timer);
    s_cap.tx_timer = NULL;
  }
  if (s_cap.outbox_sent_handle) {
    events_app_message_unsubscribe(s_cap.outbox_sent_handle);
    s_cap.outbox_sent_handle = NULL;
  }
  if (s_cap.outbox_failed_handle) {
    events_app_message_unsubscribe(s_cap.outbox_failed_handle);
    s_cap.outbox_failed_handle = NULL;
  }
  for (uint8_t i = 0; i < ADPCM_RING_MAX_SLOTS; ++i) {
    if (s_cap.ring[i]) {
      free(s_cap.ring[i]);
      s_cap.ring[i] = NULL;
    }
  }
  s_cap.ring_capacity = 0;
  s_cap.capturing = false;
  s_cap.finishing = false;
  s_cap.tx_enabled = false;
  s_cap.tx_in_flight = false;
  s_cap.tx_kind = TxNone;
  s_cap.ring_head = 0;
  s_cap.ring_tail = 0;
  s_cap.ring_count = 0;
  s_cap.active_slot_open = false;
}

static inline uint8_t prv_ima_encode_nibble(int16_t sample) {
  int32_t step = s_ima_step_table[s_cap.ima_idx];
  int32_t diff = (int32_t)sample - s_cap.ima_pred;
  uint8_t code = 0;
  if (diff < 0) {
    code = 8;
    diff = -diff;
  }
  int32_t vpdiff = step >> 3;
  if (diff >= step) {
    code |= 4;
    diff -= step;
    vpdiff += step;
  }
  step >>= 1;
  if (diff >= step) {
    code |= 2;
    diff -= step;
    vpdiff += step;
  }
  step >>= 1;
  if (diff >= step) {
    code |= 1;
    vpdiff += step;
  }
  if (code & 8) {
    s_cap.ima_pred -= vpdiff;
  } else {
    s_cap.ima_pred += vpdiff;
  }
  if (s_cap.ima_pred > 32767) {
    s_cap.ima_pred = 32767;
  } else if (s_cap.ima_pred < -32768) {
    s_cap.ima_pred = -32768;
  }
  s_cap.ima_idx += s_ima_index_table[code];
  if (s_cap.ima_idx < 0) {
    s_cap.ima_idx = 0;
  } else if (s_cap.ima_idx > 88) {
    s_cap.ima_idx = 88;
  }
  return code;
}

static void prv_enqueue_active_slot(void) {
  if (!s_cap.active_slot_open || s_cap.active_slot.byte_len == 0 || s_cap.ring_capacity == 0) {
    s_cap.active_slot_open = false;
    return;
  }
  if (s_cap.ring_count >= s_cap.ring_capacity) {
    // Ring full (phone BLE stalled): drop oldest slot rather than crashing.
    s_cap.ring_head = (uint8_t)((s_cap.ring_head + 1) % s_cap.ring_capacity);
    s_cap.ring_count--;
    s_cap.dropped_slots++;
  }
  *s_cap.ring[s_cap.ring_tail] = s_cap.active_slot;
  s_cap.ring_tail = (uint8_t)((s_cap.ring_tail + 1) % s_cap.ring_capacity);
  s_cap.ring_count++;
  s_cap.active_slot_open = false;
}

static inline int16_t prv_condition_sample(int16_t raw) {
  int32_t x = raw;
  if (!s_cap.dc_seeded) {
    s_cap.dc_q8 = x << 8;
    s_cap.dc_seeded = true;
  } else {
    // 1st-order DC blocker (alpha = 63/64 -> ~40 Hz cutoff @ 16 kHz)
    s_cap.dc_q8 += ((x << 8) - s_cap.dc_q8) >> 6;
  }
  int32_t clean = x - (s_cap.dc_q8 >> 8);
  int32_t boosted = clean << ADPCM_PREAMP_SHIFT;
  if (boosted > 32767) {
    boosted = 32767;
  } else if (boosted < -32768) {
    boosted = -32768;
  }
  return (int16_t)boosted;
}

static uint8_t prv_update_voice_level_from_mad(int32_t mad) {
  if (mad <= LEVEL_SILENCE_MAD) {
    return 0;
  }

  // Adaptive quiet-room noise floor (drops quickly in silence, rises gently).
  if (mad < s_cap.hp_floor) {
    s_cap.hp_floor = s_cap.hp_floor - ((s_cap.hp_floor - mad) >> 2);
  } else if (mad < s_cap.hp_floor + 30) {
    s_cap.hp_floor += 1;
  }
  if (s_cap.hp_floor < LEVEL_MIN_FLOOR) {
    s_cap.hp_floor = LEVEL_MIN_FLOOR;
  } else if (s_cap.hp_floor > LEVEL_MAX_FLOOR) {
    s_cap.hp_floor = LEVEL_MAX_FLOOR;
  }

  // Speech gate: exceed quiet room floor by +25% + 12 LSBs.
  int32_t gate = s_cap.hp_floor + (s_cap.hp_floor >> 2) + 12;
  if (mad <= gate) {
    // Gently relax speech ceiling during pauses so soft follow-up syllables stay lively.
    int32_t min_ceil = gate + LEVEL_MIN_SPAN;
    if (s_cap.hp_ceil > min_ceil) {
      s_cap.hp_ceil -= (s_cap.hp_ceil - min_ceil) >> 5;
    }
    return 0;
  }

  // Capped ceiling rise: a single 20 ms mechanical bump can move hp_ceil by at
  // most +12.5% per frame so it can never hijack the scale for normal speech.
  int32_t min_ceil = gate + LEVEL_MIN_SPAN;
  if (s_cap.hp_ceil < min_ceil) {
    s_cap.hp_ceil = min_ceil;
  }
  if (mad > s_cap.hp_ceil) {
    int32_t inc = (mad - s_cap.hp_ceil) >> 3;
    if (inc > (s_cap.hp_ceil >> 3)) {
      inc = s_cap.hp_ceil >> 3;
    }
    s_cap.hp_ceil += (inc > 0 ? inc : 1);
    if (s_cap.hp_ceil > LEVEL_MAX_CEIL) {
      s_cap.hp_ceil = LEVEL_MAX_CEIL;
    }
  } else {
    int32_t dec = (s_cap.hp_ceil - min_ceil) >> 6;
    if (dec > 0) {
      s_cap.hp_ceil -= dec;
    }
  }

  int32_t span = s_cap.hp_ceil - gate;
  if (span < LEVEL_MIN_SPAN) {
    span = LEVEL_MIN_SPAN;
  }
  int32_t excess = mad - gate;
  if (excess >= span) {
    return 255;
  }
  // Perceptual square-root-like boost: y = 1 - (1 - x)^2 lifts soft speech
  // cleanly off -20 while reserving +3 for loud syllables.
  int32_t x_q8 = (excess << 8) / span; // 0..255
  int32_t inv = 256 - x_q8;
  int32_t curved_q8 = 256 - ((inv * inv) >> 8);
  if (curved_q8 < 22) {
    curved_q8 = 22;
  } else if (curved_q8 > 255) {
    curved_q8 = 255;
  }
  return (uint8_t)curved_q8;
}

static void prv_capture_data_cb(const int16_t *samples, size_t sample_count, void *context) {
  (void)context;
  if (!s_cap.capturing || s_cap.ring_capacity == 0 || !samples || sample_count < 4) {
    return;
  }

  // Warm-up blanking: let MEMS PDM hardware DC transient settle for 160 ms
  // while priming the DC blocker & HPF state without emitting garbage audio.
  if (s_cap.warmup_left > 0) {
    int32_t prev_x = s_cap.hpf_prev_x;
    int32_t prev_y = s_cap.hpf_prev_y;
    for (size_t i = 0; i < sample_count; ++i) {
      int32_t c = prv_condition_sample(samples[i]);
      int32_t y = (HPF_ALPHA_Q8 * (prev_y + c - prev_x)) >> 8;
      prev_x = c;
      prev_y = y;
    }
    s_cap.hpf_prev_x = prev_x;
    s_cap.hpf_prev_y = prev_y;
    s_cap.warmup_left--;
    return;
  }

  // Condition samples (40 Hz DC blocker + +12 dB preamp), compute 364 Hz HPF
  // voice-only level, decimate 16 kHz -> 8 kHz, and encode 4-bit IMA-ADPCM in
  // a single fast integer pass.
  int32_t prev_x = s_cap.hpf_prev_x;
  int32_t prev_y = s_cap.hpf_prev_y;
  uint32_t abs_sum = 0;
  size_t quads = sample_count / 4;
  for (size_t i = 0; i < quads; ++i) {
    size_t idx0 = i * 4;
    int32_t c0 = prv_condition_sample(samples[idx0]);
    int32_t y0 = (HPF_ALPHA_Q8 * (prev_y + c0 - prev_x)) >> 8;
    prev_x = c0; prev_y = y0;
    abs_sum += (uint32_t)(y0 < 0 ? -y0 : y0);

    int32_t c1 = prv_condition_sample(samples[idx0 + 1]);
    int32_t y1 = (HPF_ALPHA_Q8 * (prev_y + c1 - prev_x)) >> 8;
    prev_x = c1; prev_y = y1;
    abs_sum += (uint32_t)(y1 < 0 ? -y1 : y1);

    int32_t c2 = prv_condition_sample(samples[idx0 + 2]);
    int32_t y2 = (HPF_ALPHA_Q8 * (prev_y + c2 - prev_x)) >> 8;
    prev_x = c2; prev_y = y2;
    abs_sum += (uint32_t)(y2 < 0 ? -y2 : y2);

    int32_t c3 = prv_condition_sample(samples[idx0 + 3]);
    int32_t y3 = (HPF_ALPHA_Q8 * (prev_y + c3 - prev_x)) >> 8;
    prev_x = c3; prev_y = y3;
    abs_sum += (uint32_t)(y3 < 0 ? -y3 : y3);

    if (!s_cap.active_slot_open) {
      s_cap.active_slot.pred_before = (int16_t)s_cap.ima_pred;
      s_cap.active_slot.step_idx_before = (uint8_t)s_cap.ima_idx;
      s_cap.active_slot.byte_len = 0;
      s_cap.active_slot_open = true;
    }
    int16_t s0 = (int16_t)((c0 + c1) >> 1);
    int16_t s1 = (int16_t)((c2 + c3) >> 1);
    uint8_t n0 = prv_ima_encode_nibble(s0);
    uint8_t n1 = prv_ima_encode_nibble(s1);
    s_cap.active_slot.data[s_cap.active_slot.byte_len++] = (uint8_t)((n0 & 0x0F) | ((n1 & 0x0F) << 4));
    if (s_cap.active_slot.byte_len >= ADPCM_CHUNK_MAX_BYTES) {
      prv_enqueue_active_slot();
    }
  }
  s_cap.hpf_prev_x = prev_x;
  s_cap.hpf_prev_y = prev_y;

  uint8_t lvl = prv_update_voice_level_from_mad((int32_t)(abs_sum / (quads * 4)));
  s_cap.last_level = lvl;
  if (s_cap.handlers.on_level) {
    s_cap.handlers.on_level(lvl, s_cap.context);
  }

  if (s_cap.tx_enabled && !s_cap.tx_in_flight && (!s_cap.start_sent || s_cap.ring_count > 0)) {
    prv_try_send_next();
  }
}

static void prv_capture_stopped_cb(MicCaptureStopReason reason, void *context) {
  (void)context;
  BOBBY_LOG(APP_LOG_LEVEL_WARNING, "mic_capture stopped involuntarily: reason=%d", (int)reason);
  MicAdpcmStoppedHandler cb = s_cap.handlers.on_stopped;
  void *cb_ctx = s_cap.context;
  prv_cleanup_resources();
  if (cb) {
    cb(reason, cb_ctx);
  }
}

static void prv_tx_timer_cb(void *context) {
  (void)context;
  s_cap.tx_timer = NULL;
  if (!s_cap.capturing && !s_cap.finishing) {
    return;
  }
  prv_try_send_next();
}

static void prv_schedule_tx(uint32_t delay_ms) {
  if (s_cap.tx_timer) {
    app_timer_cancel(s_cap.tx_timer);
  }
  s_cap.tx_timer = app_timer_register(delay_ms, prv_tx_timer_cb, NULL);
}

static void prv_complete_flush(bool ok) {
  MicAdpcmFlushedHandler cb = s_cap.handlers.on_flushed;
  void *cb_ctx = s_cap.context;
  BOBBY_LOG(APP_LOG_LEVEL_INFO, "mic_adpcm flush complete: ok=%d chunks=%u dropped=%lu",
      (int)ok, (unsigned)s_cap.seq_sent, (unsigned long)s_cap.dropped_slots);
  prv_cleanup_resources();
  if (cb) {
    cb(ok, cb_ctx);
  }
}

static void prv_try_send_next(void) {
  if (!s_cap.tx_enabled || s_cap.tx_in_flight || (!s_cap.capturing && !s_cap.finishing)) {
    return;
  }

  TxKind kind = TxNone;
  if (!s_cap.start_sent) {
    kind = TxStart;
  } else if (s_cap.ring_count > 0 && s_cap.ring_capacity > 0) {
    kind = TxData;
  } else if (s_cap.finishing && !s_cap.end_sent) {
    kind = TxEnd;
  } else {
    return;
  }

  DictionaryIterator *iter = NULL;
  AppMessageResult begin_res = app_message_outbox_begin(&iter);
  if (begin_res != APP_MSG_OK || !iter) {
    prv_schedule_tx(ADPCM_RETRY_DELAY_MS);
    return;
  }

  if (kind == TxStart) {
    dict_write_uint32(iter, MESSAGE_KEY_STT_CAP_START, 8000);
    dict_write_uint32(iter, MESSAGE_KEY_STT_ROUND, s_cap.round_id);
  } else if (kind == TxData) {
    const AdpcmSlot *slot = s_cap.ring[s_cap.ring_head];
    static uint8_t s_pkt[ADPCM_PACKET_HEADER_BYTES + ADPCM_CHUNK_MAX_BYTES];
    uint16_t seq = s_cap.seq_sent;
    s_pkt[0] = (uint8_t)(seq & 0xFF);
    s_pkt[1] = (uint8_t)((seq >> 8) & 0xFF);
    s_pkt[2] = (uint8_t)((uint16_t)slot->pred_before & 0xFF);
    s_pkt[3] = (uint8_t)(((uint16_t)slot->pred_before >> 8) & 0xFF);
    s_pkt[4] = slot->step_idx_before;
    memcpy(s_pkt + ADPCM_PACKET_HEADER_BYTES, slot->data, slot->byte_len);
    if (seq == 0) {
      APP_LOG(APP_LOG_LEVEL_INFO, "[MIC] first_pkt round=%lu seq=0 pred=%d step_idx=%u bytes=%u",
          (unsigned long)s_cap.round_id, (int)slot->pred_before,
          (unsigned)slot->step_idx_before, (unsigned)slot->byte_len);
    }
    dict_write_data(iter, MESSAGE_KEY_STT_CAP_DATA, s_pkt, ADPCM_PACKET_HEADER_BYTES + slot->byte_len);
    dict_write_uint32(iter, MESSAGE_KEY_STT_ROUND, s_cap.round_id);
  } else if (kind == TxEnd) {
    dict_write_uint32(iter, MESSAGE_KEY_STT_CAP_END, s_cap.seq_sent);
    dict_write_uint32(iter, MESSAGE_KEY_STT_ROUND, s_cap.round_id);
  }

  AppMessageResult send_res = app_message_outbox_send();
  if (send_res == APP_MSG_OK) {
    s_cap.tx_in_flight = true;
    s_cap.tx_kind = kind;
  } else {
    prv_schedule_tx(ADPCM_RETRY_DELAY_MS);
  }
}

static bool prv_is_our_outbox(DictionaryIterator *iter) {
  if (!iter) {
    return false;
  }
  return dict_find(iter, MESSAGE_KEY_STT_CAP_START) != NULL ||
         dict_find(iter, MESSAGE_KEY_STT_CAP_DATA) != NULL ||
         dict_find(iter, MESSAGE_KEY_STT_CAP_END) != NULL;
}

static void prv_outbox_sent_cb(DictionaryIterator *iter, void *context) {
  (void)context;
  if (!s_cap.tx_in_flight || !prv_is_our_outbox(iter)) {
    return;
  }
  TxKind done = s_cap.tx_kind;
  s_cap.tx_in_flight = false;
  s_cap.tx_kind = TxNone;
  s_cap.tx_retries = 0;

  if (done == TxStart) {
    s_cap.start_sent = true;
  } else if (done == TxData) {
    if (s_cap.ring_count > 0 && s_cap.ring_capacity > 0) {
      s_cap.ring_head = (uint8_t)((s_cap.ring_head + 1) % s_cap.ring_capacity);
      s_cap.ring_count--;
    }
    s_cap.seq_sent++;
  } else if (done == TxEnd) {
    s_cap.end_sent = true;
    prv_complete_flush(true);
    return;
  }

  if (s_cap.ring_count > 0 || (s_cap.finishing && !s_cap.end_sent)) {
    prv_try_send_next();
  }
}

static void prv_outbox_failed_cb(DictionaryIterator *iter, AppMessageResult reason, void *context) {
  (void)context;
  if (!s_cap.tx_in_flight || !prv_is_our_outbox(iter)) {
    return;
  }
  BOBBY_LOG(APP_LOG_LEVEL_WARNING, "mic_adpcm tx failed: kind=%d reason=%d retry=%u",
      (int)s_cap.tx_kind, (int)reason, (unsigned)s_cap.tx_retries);
  s_cap.tx_in_flight = false;
  s_cap.tx_kind = TxNone;
  s_cap.tx_retries++;
  if (s_cap.tx_retries >= ADPCM_MAX_RETRIES) {
    if (s_cap.finishing) {
      prv_complete_flush(false);
    } else {
      // Stop trying if phone connection truly died during capture.
      mic_capture_stop();
      MicAdpcmStoppedHandler cb = s_cap.handlers.on_stopped;
      void *cb_ctx = s_cap.context;
      prv_cleanup_resources();
      if (cb) {
        cb(MicCaptureStopReasonInterrupted, cb_ctx);
      }
    }
    return;
  }
  prv_schedule_tx(ADPCM_RETRY_DELAY_MS);
}

static MicCaptureStartResult prv_mic_adpcm_start_internal(uint32_t round_id, MicAdpcmHandlers handlers, void *context, bool enable_tx) {
  mic_adpcm_cancel();

  memset(&s_cap, 0, sizeof(s_cap));
  for (uint8_t i = 0; i < ADPCM_RING_MAX_SLOTS; ++i) {
    AdpcmSlot *slot = (AdpcmSlot *)malloc(sizeof(AdpcmSlot));
    if (!slot) {
      break;
    }
    s_cap.ring[s_cap.ring_capacity++] = slot;
  }
  if (s_cap.ring_capacity < ADPCM_RING_MIN_SLOTS) {
    BOBBY_LOG(APP_LOG_LEVEL_WARNING, "mic_adpcm: only allocated %u slots (<%u)",
        (unsigned)s_cap.ring_capacity, (unsigned)ADPCM_RING_MIN_SLOTS);
    prv_cleanup_resources();
    return MicCaptureStartErrNoMemory;
  }

  s_cap.round_id = round_id;
  s_cap.handlers = handlers;
  s_cap.context = context;
  s_cap.tx_enabled = enable_tx;
  s_cap.ima_pred = 0;
  s_cap.ima_idx = ADPCM_INIT_STEP_IDX;
  s_cap.hp_floor = LEVEL_INIT_FLOOR;
  s_cap.hp_ceil = LEVEL_INIT_FLOOR + LEVEL_MIN_SPAN;
  s_cap.warmup_left = ADPCM_WARMUP_CALLBACKS;

  s_cap.outbox_sent_handle = events_app_message_register_outbox_sent(prv_outbox_sent_cb, NULL);
  s_cap.outbox_failed_handle = events_app_message_register_outbox_failed(prv_outbox_failed_cb, NULL);

  MicCaptureHandlers cap_handlers = {
    .data = prv_capture_data_cb,
    .stopped = prv_capture_stopped_cb,
  };
  MicCaptureStartResult res = mic_capture_start(cap_handlers, NULL);
  if (res != MicCaptureStartOk) {
    BOBBY_LOG(APP_LOG_LEVEL_WARNING, "mic_capture_start failed: %d", (int)res);
    prv_cleanup_resources();
    return res;
  }

  s_cap.capturing = true;
  if (enable_tx) {
    APP_LOG(APP_LOG_LEVEL_INFO, "[MIC] start round=%lu init_step_idx=%d",
        (unsigned long)round_id, (int)ADPCM_INIT_STEP_IDX);
    prv_try_send_next();
  } else {
    APP_LOG(APP_LOG_LEVEL_INFO, "[MIC] preroll_start round=%lu init_step_idx=%d",
        (unsigned long)round_id, (int)ADPCM_INIT_STEP_IDX);
  }
  return MicCaptureStartOk;
}

MicCaptureStartResult mic_adpcm_start(uint32_t round_id, MicAdpcmHandlers handlers, void *context) {
  return prv_mic_adpcm_start_internal(round_id, handlers, context, true);
}

MicCaptureStartResult mic_adpcm_start_preroll(uint32_t round_id, MicAdpcmHandlers handlers, void *context) {
  return prv_mic_adpcm_start_internal(round_id, handlers, context, false);
}

void mic_adpcm_enable_tx(void) {
  if ((!s_cap.capturing && !s_cap.finishing) || s_cap.tx_enabled) {
    return;
  }
  s_cap.tx_enabled = true;
  APP_LOG(APP_LOG_LEVEL_INFO, "[MIC] preroll_enable_tx round=%lu slots=%u active_b=%u",
      (unsigned long)s_cap.round_id, (unsigned)s_cap.ring_count,
      (unsigned)(s_cap.active_slot_open ? s_cap.active_slot.byte_len : 0));
  if (!s_cap.tx_in_flight) {
    prv_try_send_next();
  }
}

void mic_adpcm_finish(void) {
  if (!s_cap.capturing) {
    return;
  }
  s_cap.capturing = false;
  s_cap.tx_enabled = true;
  mic_capture_stop();
  prv_enqueue_active_slot();
  s_cap.finishing = true;
  if (!s_cap.tx_in_flight) {
    prv_try_send_next();
  }
}

void mic_adpcm_cancel(void) {
  if (s_cap.capturing && !s_cap.tx_enabled) {
    APP_LOG(APP_LOG_LEVEL_INFO, "[MIC] preroll_discard round=%lu slots=%u",
        (unsigned long)s_cap.round_id, (unsigned)s_cap.ring_count);
  }
  if (s_cap.capturing) {
    mic_capture_stop();
  }
  prv_cleanup_resources();
}

bool mic_adpcm_is_capturing(void) {
  return s_cap.capturing;
}

bool mic_adpcm_is_busy(void) {
  return s_cap.capturing || s_cap.finishing;
}
