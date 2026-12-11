#include <assert.h>
#include <math.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <pebble.h>
#include "audio/dsp_codec.h"
#include "audio/mic_capture_tx.h"
#include "core/bus.h"
#include "core/protocol.h"
#include "core/settings.h"
#include "service/voice_engine.h"

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

// ---------------------------------------------------------------------------
// Minimal deterministic virtual Pebble runtime for voice_engine + mic_capture_tx
// ---------------------------------------------------------------------------

static uint64_t s_now_ms = 10000ULL;

struct AppTimer {
  bool active;
  uint64_t fire_ms;
  AppTimerCallback cb;
  void *ctx;
};

#define MAX_TIMERS 32
static struct AppTimer s_timers[MAX_TIMERS];

void app_log(uint8_t log_level, const char *src_filename, int src_line_number,
             const char *fmt, ...) {
  (void)log_level;
  (void)src_filename;
  (void)src_line_number;
  (void)fmt;
}

void time_ms(time_t *tloc, uint16_t *out_ms) {
  if (tloc) *tloc = (time_t)(s_now_ms / 1000ULL);
  if (out_ms) *out_ms = (uint16_t)(s_now_ms % 1000ULL);
}

AppTimer *app_timer_register(uint32_t timeout_ms, AppTimerCallback callback, void *callback_data) {
  for (int i = 0; i < MAX_TIMERS; ++i) {
    if (!s_timers[i].active) {
      s_timers[i].active = true;
      s_timers[i].fire_ms = s_now_ms + (uint64_t)timeout_ms;
      s_timers[i].cb = callback;
      s_timers[i].ctx = callback_data;
      return &s_timers[i];
    }
  }
  assert(0 && "timer pool exhausted");
  return NULL;
}

void app_timer_cancel(AppTimer *timer) {
  if (timer) {
    timer->active = false;
    timer->cb = NULL;
  }
}

static void sim_advance_to(uint64_t target_ms) {
  assert(target_ms >= s_now_ms);
  while (true) {
    int best = -1;
    uint64_t best_ms = target_ms + 1ULL;
    for (int i = 0; i < MAX_TIMERS; ++i) {
      if (s_timers[i].active && s_timers[i].fire_ms <= target_ms && s_timers[i].fire_ms < best_ms) {
        best = i;
        best_ms = s_timers[i].fire_ms;
      }
    }
    if (best < 0) {
      s_now_ms = target_ms;
      return;
    }
    s_now_ms = best_ms;
    AppTimerCallback cb = s_timers[best].cb;
    void *ctx = s_timers[best].ctx;
    s_timers[best].active = false;
    s_timers[best].cb = NULL;
    if (cb) {
      cb(ctx);
    }
  }
}

// Vibration event trace
typedef struct {
  uint64_t at_ms;
  uint32_t duration_ms;
  bool mic_was_open;
} VibeEvent;

static VibeEvent s_vibes[32];
static int s_vibe_count = 0;
static int s_vibe_cancel_count = 0;
static uint64_t s_last_vibe_cancel_ms = 0;

// Mic capture mock
static bool s_mic_open = false;
static int s_mic_start_count = 0;
static int s_mic_stop_count = 0;
static uint64_t s_mic_open_ms = 0;
static MicCaptureHandlers s_mic_handlers;
static void *s_mic_ctx = NULL;

void vibes_enqueue_custom_pattern(VibePattern pattern) {
  uint32_t total = 0;
  for (uint32_t i = 0; i < pattern.num_segments; ++i) {
    total += pattern.durations[i];
  }
  assert(s_vibe_count < 32);
  s_vibes[s_vibe_count].at_ms = s_now_ms;
  s_vibes[s_vibe_count].duration_ms = total;
  s_vibes[s_vibe_count].mic_was_open = s_mic_open;
  s_vibe_count++;
}

void vibes_short_pulse(void) {
  assert(s_vibe_count < 32);
  s_vibes[s_vibe_count].at_ms = s_now_ms;
  s_vibes[s_vibe_count].duration_ms = 200;
  s_vibes[s_vibe_count].mic_was_open = s_mic_open;
  s_vibe_count++;
}

void vibes_cancel(void) {
  s_vibe_cancel_count++;
  s_last_vibe_cancel_ms = s_now_ms;
}

bool connection_service_peek_pebble_app_connection(void) {
  return true;
}

MicCaptureStartResult mic_capture_start(MicCaptureHandlers handlers, void *context) {
  s_mic_open = true;
  s_mic_start_count++;
  s_mic_open_ms = s_now_ms;
  s_mic_handlers = handlers;
  s_mic_ctx = context;
  return MicCaptureStartOk;
}

void mic_capture_stop(void) {
  s_mic_open = false;
  s_mic_stop_count++;
}

// Lifecycle hooks are outside this focused voice test harness.
void app_lifecycle_activity(void) {}

// Settings stubs
static MicaSettings s_settings;
const MicaSettings *settings_get(void) { return &s_settings; }
bool settings_is_zh(void) { return true; }
static bool s_stt_ready = true;
bool settings_is_stt_ready(void) { return s_stt_ready; }
bool settings_is_quiet_listen(void) { return false; }
bool settings_use_ulaw_codec(void) { return false; } // ADPCM 8 kHz
bool settings_is_config_open(void) { return false; }
void settings_clear_config_open(void) {}
void settings_set_change_cb(MicaSettingsChangedCb cb, void *ctx) { (void)cb; (void)ctx; }
void settings_apply_backlight(bool preview_interaction) { (void)preview_interaction; }
void settings_apply_recording_backlight(uint8_t intensity, bool enable_now) {
  (void)intensity; (void)enable_now;
}
void settings_release_backlight(bool reset_system_color) { (void)reset_system_color; }

// Bus & Outbox mock (captures real VOICE_START / VOICE_CHUNK / VOICE_END wire packets)
struct DictionaryIterator {
  Tuple items[8];
  uint8_t count;
  uint8_t blob_buf[512];
};

static struct DictionaryIterator s_outbox;
static MicaBusInboxHandler s_inbox_cb = NULL;
static void *s_inbox_ctx = NULL;
static MicaBusOutboxSentHandler s_outbox_sent_cb = NULL;
static MicaBusOutboxFailedHandler s_outbox_fail_cb = NULL;
static void *s_outbox_ctx = NULL;

typedef struct {
  uint8_t bytes[MICA_VOICE_PACKET_BYTES];
  size_t len;
  MicaVoiceState state_when_sent;
} CapturedPacket;

#define MAX_CAPTURED_PACKETS 256
static CapturedPacket s_packets[MAX_CAPTURED_PACKETS];
static int s_packet_count = 0;
static int s_voice_start_count = 0;
static int s_voice_end_count = 0;
static uint32_t s_voice_end_packed = 0;

MicaBusHandle bus_register_inbox(MicaBusInboxHandler handler, void *context) {
  s_inbox_cb = handler;
  s_inbox_ctx = context;
  return 1;
}
void bus_unregister_inbox(MicaBusHandle handle) { (void)handle; s_inbox_cb = NULL; }

MicaBusHandle bus_register_outbox(MicaBusOutboxSentHandler sent_cb,
                                  MicaBusOutboxFailedHandler failed_cb,
                                  void *context) {
  s_outbox_sent_cb = sent_cb;
  s_outbox_fail_cb = failed_cb;
  s_outbox_ctx = context;
  return 2;
}
void bus_unregister_outbox(MicaBusHandle handle) {
  (void)handle;
  s_outbox_sent_cb = NULL;
  s_outbox_fail_cb = NULL;
}

AppMessageResult bus_send_u8(uint32_t key, uint8_t value) {
  (void)key; (void)value;
  return APP_MSG_OK;
}

bool bus_read_u32(DictionaryIterator *iter, uint32_t key, uint32_t *out) {
  Tuple *t = dict_find(iter, key);
  if (!t || !out) return false;
  *out = t->value_storage.uint32;
  return true;
}
bool bus_read_str(DictionaryIterator *iter, uint32_t key, char *dst, size_t dst_size) {
  (void)iter; (void)key; (void)dst; (void)dst_size;
  return false;
}

AppMessageResult app_message_outbox_begin(DictionaryIterator **iterator) {
  memset(&s_outbox, 0, sizeof(s_outbox));
  *iterator = &s_outbox;
  return APP_MSG_OK;
}

void dict_write_uint8(DictionaryIterator *iter, uint32_t key, uint8_t value) {
  Tuple *t = &iter->items[iter->count++];
  t->key = key; t->type = TUPLE_UINT; t->length = 1; t->value_storage.uint8 = value;
}
void dict_write_uint16(DictionaryIterator *iter, uint32_t key, uint16_t value) {
  Tuple *t = &iter->items[iter->count++];
  t->key = key; t->type = TUPLE_UINT; t->length = 2; t->value_storage.uint16 = value;
}
void dict_write_uint32(DictionaryIterator *iter, uint32_t key, uint32_t value) {
  Tuple *t = &iter->items[iter->count++];
  t->key = key; t->type = TUPLE_UINT; t->length = 4; t->value_storage.uint32 = value;
}
void dict_write_data(DictionaryIterator *iter, uint32_t key, const uint8_t *data, uint16_t size) {
  assert(size <= sizeof(iter->blob_buf));
  memcpy(iter->blob_buf, data, size);
  Tuple *t = &iter->items[iter->count++];
  t->key = key; t->type = TUPLE_BYTE_ARRAY; t->length = size; t->value_storage.data = iter->blob_buf;
}
Tuple *dict_find(const DictionaryIterator *iter, uint32_t key) {
  for (uint8_t i = 0; i < iter->count; ++i) {
    if (iter->items[i].key == key) {
      return (Tuple *)&iter->items[i];
    }
  }
  return NULL;
}

static void prv_deliver_outbox_cb(void *ctx) {
  (void)ctx;
  if (s_outbox_sent_cb) {
    s_outbox_sent_cb(&s_outbox, s_outbox_ctx);
  }
}

AppMessageResult app_message_outbox_send(void) {
  Tuple *t_start = dict_find(&s_outbox, MESSAGE_KEY_VOICE_START);
  Tuple *t_chunk = dict_find(&s_outbox, MESSAGE_KEY_VOICE_CHUNK);
  Tuple *t_end = dict_find(&s_outbox, MESSAGE_KEY_VOICE_END);
  if (t_start) {
    s_voice_start_count++;
  } else if (t_chunk) {
    assert(s_packet_count < MAX_CAPTURED_PACKETS);
    assert(t_chunk->length <= MICA_VOICE_PACKET_BYTES);
    memcpy(s_packets[s_packet_count].bytes, t_chunk->value_storage.data, t_chunk->length);
    s_packets[s_packet_count].len = t_chunk->length;
    s_packets[s_packet_count].state_when_sent = voice_engine_state();
    s_packet_count++;
  } else if (t_end) {
    s_voice_end_count++;
    s_voice_end_packed = t_end->value_storage.uint32;
  }
  // Complete BLE outbox delivery 1 ms later so recursion mirrors PebbleOS async outbox_sent.
  app_timer_register(1, prv_deliver_outbox_cb, NULL);
  return APP_MSG_OK;
}

// ---------------------------------------------------------------------------
// Wire packet decoder + WAV builder (matches dsp_codec.h & PKJS stt/decoder.js)
// ---------------------------------------------------------------------------

static size_t decode_packets_to_wav(uint8_t **out_wav, size_t *out_wav_bytes,
                                    int16_t **out_pcm, size_t *out_pcm_samples) {
  size_t cap = (size_t)s_packet_count * (MICA_VOICE_PAYLOAD_BYTES * 2U) + 64U;
  int16_t *pcm = (int16_t *)calloc(cap, sizeof(int16_t));
  assert(pcm != NULL);
  size_t total = 0;

  for (int p = 0; p < s_packet_count; ++p) {
    const uint8_t *b = s_packets[p].bytes;
    size_t len = s_packets[p].len;
    assert(len > MICA_VOICE_HDR_BYTES);
    uint16_t seq = (uint16_t)b[0] | ((uint16_t)b[1] << 8);
    assert(seq == (uint16_t)p);
    int32_t pred = (int16_t)((uint16_t)b[2] | ((uint16_t)b[3] << 8));
    int32_t index = (int32_t)b[4];
    assert(index >= 0 && index <= 88);
    uint8_t crc = dsp_crc8(b, 5);
    for (size_t i = MICA_VOICE_HDR_BYTES; i < len; ++i) {
      crc ^= b[i];
      for (int bit = 0; bit < 8; ++bit) {
        crc = (crc & 0x80) ? (uint8_t)((crc << 1) ^ 0x07) : (uint8_t)(crc << 1);
      }
    }
    assert(crc == b[5]);

    const uint8_t *payload = b + MICA_VOICE_HDR_BYTES;
    size_t payload_len = len - MICA_VOICE_HDR_BYTES;
    for (size_t i = 0; i < payload_len; ++i) {
      pcm[total++] = dsp_ima_decode_nibble(&pred, &index, payload[i] & 0x0F);
      pcm[total++] = dsp_ima_decode_nibble(&pred, &index, (payload[i] >> 4) & 0x0F);
    }
  }

  // Wrap decoded 8 kHz mono 16-bit PCM into a standard 44-byte RIFF/WAVE buffer.
  uint32_t data_bytes = (uint32_t)(total * 2U);
  uint32_t wav_bytes = 44U + data_bytes;
  uint8_t *wav = (uint8_t *)malloc(wav_bytes);
  assert(wav != NULL);
  memcpy(wav + 0, "RIFF", 4);
  uint32_t riff_sz = 36U + data_bytes;
  memcpy(wav + 4, &riff_sz, 4);
  memcpy(wav + 8, "WAVEfmt ", 8);
  uint32_t fmt_sz = 16; uint16_t audio_fmt = 1, ch = 1, block_align = 2, bits = 16;
  uint32_t sr = 8000, byte_rate = 16000;
  memcpy(wav + 16, &fmt_sz, 4);
  memcpy(wav + 20, &audio_fmt, 2);
  memcpy(wav + 22, &ch, 2);
  memcpy(wav + 24, &sr, 4);
  memcpy(wav + 28, &byte_rate, 4);
  memcpy(wav + 32, &block_align, 2);
  memcpy(wav + 34, &bits, 2);
  memcpy(wav + 36, "data", 4);
  memcpy(wav + 40, &data_bytes, 4);
  memcpy(wav + 44, pcm, data_bytes);

  *out_wav = wav;
  *out_wav_bytes = wav_bytes;
  *out_pcm = pcm;
  *out_pcm_samples = total;
  return total;
}

static double tone_magnitude(const int16_t *pcm, size_t start, size_t count, double freq_hz, double sr_hz) {
  double re = 0.0, im = 0.0;
  for (size_t i = 0; i < count; ++i) {
    double ph = 2.0 * M_PI * freq_hz * (double)i / sr_hz;
    re += (double)pcm[start + i] * cos(ph);
    im += (double)pcm[start + i] * sin(ph);
  }
  return (2.0 * sqrt(re * re + im * im)) / (double)count;
}

static double calc_rms(const int16_t *pcm, size_t start, size_t count) {
  double acc = 0.0;
  for (size_t i = 0; i < count; ++i) {
    double v = (double)pcm[start + i];
    acc += v * v;
  }
  return sqrt(acc / (double)count);
}

// ---------------------------------------------------------------------------
// Observer & harness helpers
// ---------------------------------------------------------------------------

static MicaVoiceState s_state_log[32];
static uint64_t s_state_ts[32];
static int s_state_log_count = 0;
static int s_preroll_meter_updates = 0;
static uint8_t s_preroll_max_env = 0;
static int s_fallback_count = 0;

static void obs_fallback_cb(void *ctx) {
  (void)ctx;
  s_fallback_count++;
}

static void obs_state_cb(MicaVoiceState state, void *ctx) {
  (void)ctx;
  assert(s_state_log_count < 32);
  s_state_log[s_state_log_count] = state;
  s_state_ts[s_state_log_count] = s_now_ms;
  s_state_log_count++;
}

static void obs_meter_cb(uint8_t env, uint8_t peak_hold, uint8_t ui_shade, uint8_t elapsed_sec, void *ctx) {
  (void)peak_hold; (void)ui_shade; (void)elapsed_sec; (void)ctx;
  if (voice_engine_state() == VoiceStatePreparing) {
    s_preroll_meter_updates++;
    if (env > s_preroll_max_env) s_preroll_max_env = env;
  }
}

static void reset_sim(void) {
  voice_engine_deinit();
  memset(s_timers, 0, sizeof(s_timers));
  s_now_ms = 10000ULL;
  s_vibe_count = 0;
  s_vibe_cancel_count = 0;
  s_last_vibe_cancel_ms = 0;
  s_mic_open = false;
  s_mic_start_count = 0;
  s_mic_stop_count = 0;
  s_mic_open_ms = 0;
  s_packet_count = 0;
  s_voice_start_count = 0;
  s_voice_end_count = 0;
  s_voice_end_packed = 0;
  s_state_log_count = 0;
  s_preroll_meter_updates = 0;
  s_preroll_max_env = 0;
  s_fallback_count = 0;
  s_stt_ready = true;

  voice_engine_init();
  MicaVoiceObserver obs = {
    .on_state_changed = obs_state_cb,
    .on_meter_updated = obs_meter_cb,
    .on_transcript = NULL,
    .on_notice = NULL,
    .on_fallback_dictation = obs_fallback_cb,
  };
  voice_engine_set_observer(&obs, NULL);
}

static void feed_16k_cb(const int16_t *samples, size_t n) {
  assert(s_mic_open && s_mic_handlers.data != NULL);
  s_mic_handlers.data(samples, n, s_mic_ctx);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

static void test_vibe_before_mic_and_preroll_wav_head(void) {
  reset_sim();
  const uint64_t t0 = s_now_ms;

  assert(voice_engine_start(false) == true);
  assert(voice_engine_state() == VoiceStateProbing);
  // Confirmation vibe fired immediately BEFORE mic open; mic MUST NOT be open yet.
  assert(s_vibe_count == 1);
  assert(s_vibes[0].at_ms == t0);
  assert(s_vibes[0].duration_ms == VOICE_VIBE_CUE_MS);
  assert(s_vibes[0].mic_was_open == false);
  assert(s_mic_open == false);
  assert(s_mic_start_count == 0);

  // Midway through settle (50 ms > 35 ms vibe, still < 85 ms settle): mic STILL closed.
  sim_advance_to(t0 + 50);
  assert(s_mic_open == false);
  assert(s_mic_start_count == 0);

  // At t0 + VOICE_VIBE_SETTLE_MS (85 ms): vibes_cancel() runs, then mic opens into VoiceStatePreparing.
  sim_advance_to(t0 + VOICE_VIBE_SETTLE_MS);
  assert(s_mic_open == true);
  assert(s_mic_start_count == 1);
  assert(s_mic_open_ms == t0 + VOICE_VIBE_SETTLE_MS);
  assert(s_mic_open_ms >= s_vibes[0].at_ms + s_vibes[0].duration_ms + 50);
  assert(s_vibe_cancel_count >= 1);
  assert(s_last_vibe_cancel_ms == s_mic_open_ms);
  assert(voice_engine_state() == VoiceStatePreparing);
  assert(voice_engine_elapsed_sec() == 0);

  // Feed 50 callbacks * 20 ms = 1000 ms (320 samples @ 16 kHz each) DURING VoiceStatePreparing:
  //   - callbacks 0..7 (160 ms): DC transient warmup (must be discarded by MIC_WARMUP_CALLBACKS=8)
  //   - callbacks 8..49 (840 ms): known 500 Hz sine wave (amp=2200) inside the 1 s pre-roll!
  int16_t buf[320];
  size_t sample_idx = 0;
  for (int cb = 0; cb < 50; ++cb) {
    if (cb < 8) {
      for (int i = 0; i < 320; ++i) buf[i] = 12000; // Hardware DC startup transient
    } else {
      for (int i = 0; i < 320; ++i) {
        double ph = 2.0 * M_PI * 500.0 * (double)(sample_idx++) / 16000.0;
        buf[i] = (int16_t)lrint(2200.0 * sin(ph));
      }
    }
    feed_16k_cb(buf, 320);
    // Advance 20 ms per hardware mic callback
    sim_advance_to(s_now_ms + 20);
    if (cb < 49) {
      assert(voice_engine_state() == VoiceStatePreparing);
    }
  }

  // Right after 1000 ms pre-roll: state MUST have transitioned seamlessly to VoiceStateRecording!
  assert(voice_engine_state() == VoiceStateRecording);
  assert(voice_engine_elapsed_sec() == 1);      // Pre-roll counted in total elapsed seconds!
  assert(s_mic_start_count == 1);               // Same continuous mic stream (no restart!)
  assert(s_mic_stop_count == 0);
  assert(s_vibe_count == 1);                    // ZERO vibrations during pre-roll or transition!
  assert(s_preroll_meter_updates > 0);          // Live S-Meter animated during pre-roll!
  assert(s_preroll_max_env >= 60);              // Meter actually responded to speech during pre-roll!

  // Confirm chunks were already being captured and sent during VoiceStatePreparing.
  int preroll_pkts = 0;
  for (int p = 0; p < s_packet_count; ++p) {
    if (s_packets[p].state_when_sent == VoiceStatePreparing) {
      preroll_pkts++;
    }
  }
  assert(preroll_pkts >= 6);

  // Feed 25 callbacks (500 ms) of silence during VoiceStateRecording so head vs tail is unmistakable.
  memset(buf, 0, sizeof(buf));
  for (int cb = 0; cb < 25; ++cb) {
    feed_16k_cb(buf, 320);
    sim_advance_to(s_now_ms + 20);
  }
  assert(s_vibe_count == 1);

  // Finish recording and flush outbox
  voice_engine_finish();
  assert(voice_engine_state() == VoiceStateTranscribing);
  sim_advance_to(s_now_ms + 500);

  assert(s_voice_start_count == 1);
  assert(s_voice_end_count == 1);
  assert((s_voice_end_packed & 0xFFFFU) == (uint32_t)s_packet_count);
  assert((s_voice_end_packed >> 16) == 0U); // Zero dropped chunks
  assert(s_vibe_count == 1);                // Still ZERO vibes after mic opened!

  // Decode all uploaded packets into a standard RIFF/WAVE buffer and inspect the WAV head!
  uint8_t *wav = NULL;
  size_t wav_bytes = 0;
  int16_t *pcm = NULL;
  size_t pcm_samples = 0;
  decode_packets_to_wav(&wav, &wav_bytes, &pcm, &pcm_samples);

  assert(memcmp(wav, "RIFF", 4) == 0);
  assert(memcmp(wav + 8, "WAVE", 4) == 0);
  // Expect ~840 ms (pre-roll after 160 ms warmup) + 500 ms (silence) = ~1340 ms @ 8 kHz (~10720 samples)
  assert(pcm_samples >= 9500 && pcm_samples <= 11500);

  // Head of WAV (samples 200..6000 = 25..750 ms, 100% captured during VoiceStatePreparing!)
  double head_500 = tone_magnitude(pcm, 200, 5800, 500.0, 8000.0);
  double head_250 = tone_magnitude(pcm, 200, 5800, 250.0, 8000.0);
  double head_1000 = tone_magnitude(pcm, 200, 5800, 1000.0, 8000.0);
  double head_rms = calc_rms(pcm, 200, 5800);
  // Tail of WAV (last 3000 samples = 375 ms of VoiceStateRecording silence)
  double tail_rms = calc_rms(pcm, pcm_samples - 3000, 3000);

  double snr_db = 20.0 * log10((head_rms + 1e-6) / (tail_rms + 1e-6));
  printf("  Pre-roll WAV head: samples=%zu 500Hz_mag=%.1f (250Hz=%.1f 1kHz=%.1f) head_rms=%.1f tail_rms=%.1f SNR=%.1fdB\n",
      pcm_samples, head_500, head_250, head_1000, head_rms, tail_rms, snr_db);

  assert(head_500 > 4000.0);           // 2200 * 4 (+12 dB gain) ~= 8800, well above 4000!
  assert(head_500 > head_250 * 10.0);  // Unmistakably the 500 Hz pre-roll waveform
  assert(head_500 > head_1000 * 10.0);
  assert(snr_db > 25.0);               // Pre-roll speech clearly present at WAV start vs silence tail

  free(wav);
  free(pcm);
}

static void test_early_finish_during_preroll(void) {
  reset_sim();
  const uint64_t t0 = s_now_ms;
  assert(voice_engine_start(false) == true);
  sim_advance_to(t0 + VOICE_VIBE_SETTLE_MS);
  assert(voice_engine_state() == VoiceStatePreparing);

  int16_t buf[320];
  size_t sample_idx = 0;
  // 8 warmup callbacks + 20 callbacks (400 ms) of 600 Hz tone = 560 ms total (< 1000 ms pre-roll)
  for (int cb = 0; cb < 28; ++cb) {
    if (cb < 8) {
      memset(buf, 0, sizeof(buf));
    } else {
      for (int i = 0; i < 320; ++i) {
        double ph = 2.0 * M_PI * 600.0 * (double)(sample_idx++) / 16000.0;
        buf[i] = (int16_t)lrint(2000.0 * sin(ph));
      }
    }
    feed_16k_cb(buf, 320);
    sim_advance_to(s_now_ms + 20);
  }
  assert(voice_engine_state() == VoiceStatePreparing);

  // User clicks SELECT early while still in VoiceStatePreparing: must finish and upload!
  voice_engine_finish();
  assert(voice_engine_state() == VoiceStateTranscribing);
  sim_advance_to(s_now_ms + 300);
  assert(s_voice_end_count == 1);
  assert(s_packet_count > 0);
  assert(s_vibe_count == 1);

  uint8_t *wav = NULL; size_t wav_bytes = 0;
  int16_t *pcm = NULL; size_t pcm_samples = 0;
  decode_packets_to_wav(&wav, &wav_bytes, &pcm, &pcm_samples);
  double head_600 = tone_magnitude(pcm, 100, pcm_samples - 200, 600.0, 8000.0);
  assert(head_600 > 3500.0);
  free(wav);
  free(pcm);
}

static void test_max_duration_includes_preroll_and_cancel_during_settle(void) {
  // Part A: Max duration cap (15 s total = 1 s pre-roll + 14 s recording)
  reset_sim();
  const uint64_t t0 = s_now_ms;
  assert(voice_engine_start(false) == true);
  sim_advance_to(t0 + VOICE_VIBE_SETTLE_MS);
  assert(voice_engine_state() == VoiceStatePreparing);

  // Advance 14.5 seconds -> still recording (elapsed = 14)
  sim_advance_to(t0 + VOICE_VIBE_SETTLE_MS + 14500);
  assert(voice_engine_state() == VoiceStateRecording);
  assert(voice_engine_elapsed_sec() == 14);
  assert(s_vibe_count == 1);

  // Advance past 15.0 seconds -> auto-finished into VoiceStateTranscribing
  sim_advance_to(t0 + VOICE_VIBE_SETTLE_MS + 15000);
  assert(voice_engine_state() == VoiceStateTranscribing);
  assert(s_vibe_count == 1);

  // Part B: Cancel during 85 ms vibe-settle MUST NOT open mic
  reset_sim();
  const uint64_t t1 = s_now_ms;
  assert(voice_engine_start(false) == true);
  sim_advance_to(t1 + 30);
  voice_engine_cancel(false);
  assert(voice_engine_state() == VoiceStateIdle);
  sim_advance_to(t1 + 300);
  assert(s_mic_start_count == 0);
  assert(s_mic_open == false);
}

// Resident pool: allocated once at voice_engine_init and kept across rounds.
// Multiple dictation rounds (home first turn + conversation follow-ups) must see
// the same full slot count every time.
#define EXPECT_POOL_SLOTS 75U

static void run_short_round(void) {
  const uint64_t t0 = s_now_ms;
  assert(voice_engine_start(false) == true);
  sim_advance_to(t0 + VOICE_VIBE_SETTLE_MS);
  assert(voice_engine_state() == VoiceStatePreparing);
  // 8 warmup callbacks + 5 callbacks (100 ms) of 700 Hz tone
  int16_t buf[320];
  size_t sample_idx = 0;
  for (int cb = 0; cb < 13; ++cb) {
    if (cb < 8) {
      memset(buf, 0, sizeof(buf));
    } else {
      for (int i = 0; i < 320; ++i) {
        double ph = 2.0 * M_PI * 700.0 * (double)(sample_idx++) / 16000.0;
        buf[i] = (int16_t)lrint(1800.0 * sin(ph));
      }
    }
    feed_16k_cb(buf, 320);
    sim_advance_to(s_now_ms + 20);
  }
  voice_engine_finish();
  assert(voice_engine_state() == VoiceStateTranscribing);
  sim_advance_to(s_now_ms + 500); // flush outbox
  voice_engine_cancel(false);     // back to Idle for the next follow-up round
  assert(voice_engine_state() == VoiceStateIdle);
}

static void test_pool_slots_constant_across_rounds(void) {
  reset_sim();
  assert(mic_tx_pool_capacity() == EXPECT_POOL_SLOTS); // resident at engine init

  run_short_round(); // Round 1 (home first turn)
  assert(mic_tx_pool_capacity() == EXPECT_POOL_SLOTS);
  assert(s_mic_start_count == 1);
  assert(s_packet_count > 0);
  assert((s_voice_end_packed >> 16) == 0U); // no overflow drop with full pool

  run_short_round(); // Round 2 (conversation follow-up, heap pressured by history)
  assert(mic_tx_pool_capacity() == EXPECT_POOL_SLOTS);
  assert(s_mic_start_count == 2);
  assert((s_voice_end_packed >> 16) == 0U);
}

static void test_system_dictation_fallback_avoids_mic_and_cloud_stream(void) {
  reset_sim();
  s_stt_ready = false; // provider=system maps to STT_READY=0 in PKJS config
  const uint64_t t0 = s_now_ms;
  assert(voice_engine_start(false) == true);
  assert(voice_engine_state() == VoiceStateProbing);
  sim_advance_to(t0 + 1300);
  assert(voice_engine_state() == VoiceStateIdle);
  assert(s_fallback_count == 1);
  assert(s_mic_start_count == 0);
  assert(s_voice_start_count == 0);
}

int main(void) {
  test_system_dictation_fallback_avoids_mic_and_cloud_stream();
  test_vibe_before_mic_and_preroll_wav_head();
  test_early_finish_during_preroll();
  test_max_duration_includes_preroll_and_cancel_during_settle();
  test_pool_slots_constant_across_rounds();
  printf("C host voice pre-roll tests passed (vibe-before-mic + 1s pre-roll WAV head + early finish + 15s cap + resident pool)\n");
  return 0;
}
