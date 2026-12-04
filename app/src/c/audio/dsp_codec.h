#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

// 8 kHz block-independent packet format:
//   Header (6 bytes): [seq_lo, seq_hi, pred_lo, pred_hi, step_idx, crc8]
//   Payload (up to 320 bytes):
//     - IMA-ADPCM 4-bit: 320 B = 640 samples @ 8 kHz = 80 ms per packet (4.0 KB/s)
//     - G.711 u-law 8-bit: 320 B = 320 samples @ 8 kHz = 40 ms per packet (8.0 KB/s)
#define MICA_VOICE_HDR_BYTES       6U
#define MICA_VOICE_PAYLOAD_BYTES   320U
#define MICA_VOICE_PACKET_BYTES    (MICA_VOICE_HDR_BYTES + MICA_VOICE_PAYLOAD_BYTES)
#define MICA_TAIL_TRANSIENT_THRESH 23198  // -3 dBFS peak (32768 * 10^(-3/20))

typedef enum {
  MicaCodecAdpcm8k = 0,
  MicaCodecUlaw8k = 1,
} MicaVoiceCodec;

typedef struct {
  MicaVoiceCodec codec;

  // 1st-order 111 Hz high-pass filter state (Q10 low-pass tracker)
  bool dc_seeded;
  int32_t hpf_lp_q10;

  // 7-tap symmetric anti-aliasing LPF delay line (16 kHz)
  int16_t lpf_hist[6];

  // Adaptive voice-band VU tracker (measured on anti-aliased 60-3400 Hz signal)
  int32_t hp_floor;
  int32_t hp_ceil;

  // Continuous IMA-ADPCM encoder state
  int32_t ima_pred;
  int32_t ima_idx;

  // 2:1 decimation phase & odd nibble staging for ADPCM
  uint8_t decim_phase;
  int16_t pending_sample;
  bool has_pending_sample;
  uint8_t nibble_lo;
  bool has_nibble_lo;
} MicaDspState;

typedef struct {
  uint16_t seq;
  int16_t pred_before;
  uint8_t step_idx_before;
  uint16_t payload_len;
  uint8_t payload[MICA_VOICE_PAYLOAD_BYTES];
} MicaVoiceChunk;

void dsp_init(MicaDspState *st, MicaVoiceCodec codec);

// Pure primitives (host-testable)
uint8_t dsp_crc8(const uint8_t *data, size_t len);
int16_t dsp_soft_gain(int32_t clean_sample);
uint8_t dsp_ulaw_encode(int16_t pcm);
int16_t dsp_ulaw_decode(uint8_t u);
uint8_t dsp_ima_encode_nibble(MicaDspState *st, int16_t sample);
int16_t dsp_ima_decode_nibble(int32_t *pred, int32_t *idx, uint8_t nibble);

// Feeds raw 16 kHz PCM samples during warm-up (primes DC + LPF + HPF without emitting bytes).
void dsp_warmup(MicaDspState *st, const int16_t *samples, size_t count);

typedef void (*MicaChunkEmitFn)(const MicaVoiceChunk *chunk, void *ctx);

// Processes raw 16 kHz PCM samples: DC block -> 7-tap LPF -> soft gain ->
// 2:1 decimate -> ADPCM or u-law encode into `active`. Calls `on_chunk` when
// `active` reaches MICA_VOICE_PAYLOAD_BYTES. Returns voice-only VU level 0..255.
uint8_t dsp_process_16k(MicaDspState *st,
                        const int16_t *samples,
                        size_t count,
                        MicaVoiceChunk *active,
                        bool *active_open,
                        uint16_t *next_seq,
                        MicaChunkEmitFn on_chunk,
                        void *emit_ctx);

// Inspects pending tail frames (last <=60 ms) prior to encoding without mutating `st`.
// Returns the number of leading frames to keep (0..frame_count): if any frame's
// post-HPF, post-preamp peak reaches >= MICA_TAIL_TRANSIENT_THRESH (-3 dBFS),
// that frame and any subsequent ring-down frames are discarded.
size_t dsp_find_tail_cut(const MicaDspState *st,
                         const int16_t *const *frames,
                         const size_t *lens,
                         size_t frame_count);

// Flushes any trailing odd nibble in ADPCM mode and seals the partial chunk.
void dsp_flush_partial(MicaDspState *st,
                       MicaVoiceChunk *active,
                       bool *active_open,
                       MicaChunkEmitFn on_chunk,
                       void *emit_ctx);

// Serializes a MicaVoiceChunk into a wire packet (header + CRC8 + payload).
// Returns total wire bytes written (6 + chunk->payload_len).
size_t dsp_serialize_chunk(const MicaVoiceChunk *chunk, uint8_t *out_buf, size_t out_cap);
