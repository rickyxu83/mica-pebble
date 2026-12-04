#include "dsp_codec.h"

#include <string.h>

// 364 Hz high-pass voice-only level meter constants
#define HPF_ALPHA_Q8       224  // 224/256 = 0.875 -> fc ~364 Hz @ 16 kHz
#define LEVEL_SILENCE_MAD  12
#define LEVEL_INIT_FLOOR   24
#define LEVEL_MIN_FLOOR    10
#define LEVEL_MAX_FLOOR    600
#define LEVEL_MIN_SPAN     140
#define LEVEL_MAX_CEIL     3600

// 7-tap linear-phase anti-aliasing LPF @ 16 kHz (fc ~3.2 kHz, sum = 128):
//   h = [-7, 0, 38, 66, 38, 0, -7] / 128
// Eliminates 4-8 kHz folding into 0-4 kHz during 2:1 decimation with pure shifts/adds.
static inline int32_t prv_lpf_step(MicaDspState *st, int16_t x) {
  int32_t x0 = x;
  int32_t x2 = st->lpf_hist[1];
  int32_t x3 = st->lpf_hist[2];
  int32_t x4 = st->lpf_hist[3];
  int32_t x6 = st->lpf_hist[5];

  st->lpf_hist[5] = st->lpf_hist[4];
  st->lpf_hist[4] = st->lpf_hist[3];
  st->lpf_hist[3] = st->lpf_hist[2];
  st->lpf_hist[2] = st->lpf_hist[1];
  st->lpf_hist[1] = st->lpf_hist[0];
  st->lpf_hist[0] = x;

  int32_t acc = -7 * (x0 + x6) + 38 * (x2 + x4) + 66 * x3;
  // Round to nearest
  if (acc >= 0) {
    acc = (acc + 64) >> 7;
  } else {
    acc = -(((-acc) + 64) >> 7);
  }
  if (acc > 32767) acc = 32767;
  else if (acc < -32768) acc = -32768;
  return acc;
}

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

void dsp_init(MicaDspState *st, MicaVoiceCodec codec) {
  if (!st) {
    return;
  }
  memset(st, 0, sizeof(*st));
  st->codec = codec;
  st->hp_floor = LEVEL_INIT_FLOOR;
  st->hp_ceil = LEVEL_INIT_FLOOR + LEVEL_MIN_SPAN;
}

uint8_t dsp_crc8(const uint8_t *data, size_t len) {
  uint8_t crc = 0x00;
  for (size_t i = 0; i < len; ++i) {
    crc ^= data[i];
    for (int b = 0; b < 8; ++b) {
      if (crc & 0x80) {
        crc = (uint8_t)((crc << 1) ^ 0x07);
      } else {
        crc = (uint8_t)(crc << 1);
      }
    }
  }
  return crc;
}

// Gentle +6 dB (2x) gain with soft-knee limiter above 24000 so normal wrist speech
// is lifted cleanly above noise floor while loud close-talk syllables never hard-clip.
int16_t dsp_soft_gain(int32_t clean_sample) {
  int32_t boosted = clean_sample << 1; // +6 dB
  int32_t sign = (boosted < 0) ? -1 : 1;
  int32_t mag = (boosted < 0) ? -boosted : boosted;
  if (mag > 24000) {
    // Soft compression: 24000..65536 maps smoothly into 24000..32400
    int32_t excess = mag - 24000;
    int32_t compressed = 24000 + (excess * 8400) / (excess + 12000);
    if (compressed > 32767) {
      compressed = 32767;
    }
    mag = compressed;
  }
  int32_t out = sign * mag;
  if (out > 32767) out = 32767;
  else if (out < -32768) out = -32768;
  return (int16_t)out;
}

// Standard ITU-T G.711 u-law encoder (bias 0x84, clip 32635)
uint8_t dsp_ulaw_encode(int16_t pcm) {
  int32_t sign = (pcm < 0) ? 0x80 : 0x00;
  int32_t mag = (pcm < 0) ? -(int32_t)pcm : (int32_t)pcm;
  if (mag > 32635) {
    mag = 32635;
  }
  mag += 0x84;
  int32_t exp = 7;
  for (int32_t mask = 0x4000; (mag & mask) == 0 && exp > 0; mask >>= 1) {
    exp--;
  }
  int32_t mant = (mag >> (exp + 3)) & 0x0F;
  return (uint8_t)(~(sign | (exp << 4) | mant));
}

int16_t dsp_ulaw_decode(uint8_t u) {
  uint8_t inv = (uint8_t)(~u);
  int32_t sign = (inv & 0x80);
  int32_t exp = (inv >> 4) & 0x07;
  int32_t mant = inv & 0x0F;
  int32_t mag = ((mant << 3) + 0x84) << exp;
  mag -= 0x84;
  return (int16_t)(sign ? -mag : mag);
}

uint8_t dsp_ima_encode_nibble(MicaDspState *st, int16_t sample) {
  int32_t step = s_ima_step_table[st->ima_idx];
  int32_t diff = (int32_t)sample - st->ima_pred;
  uint8_t code = 0;
  if (diff < 0) {
    code = 8;
    diff = -diff;
  }
  int32_t vpdiff = step >> 3;
  if (diff >= step) { code |= 4; diff -= step; vpdiff += step; }
  step >>= 1;
  if (diff >= step) { code |= 2; diff -= step; vpdiff += step; }
  step >>= 1;
  if (diff >= step) { code |= 1; vpdiff += step; }

  if (code & 8) st->ima_pred -= vpdiff;
  else st->ima_pred += vpdiff;
  if (st->ima_pred > 32767) st->ima_pred = 32767;
  else if (st->ima_pred < -32768) st->ima_pred = -32768;

  st->ima_idx += s_ima_index_table[code];
  if (st->ima_idx < 0) st->ima_idx = 0;
  else if (st->ima_idx > 88) st->ima_idx = 88;
  return code;
}

int16_t dsp_ima_decode_nibble(int32_t *pred, int32_t *idx, uint8_t nibble) {
  int32_t step = s_ima_step_table[*idx];
  int32_t diff = step >> 3;
  if (nibble & 4) diff += step;
  if (nibble & 2) diff += (step >> 1);
  if (nibble & 1) diff += (step >> 2);
  if (nibble & 8) *pred -= diff;
  else *pred += diff;
  if (*pred > 32767) *pred = 32767;
  else if (*pred < -32768) *pred = -32768;
  *idx += s_ima_index_table[nibble & 0x0F];
  if (*idx < 0) *idx = 0;
  else if (*idx > 88) *idx = 88;
  return (int16_t)*pred;
}

static inline int16_t prv_dc_block_and_gain(MicaDspState *st, int16_t raw) {
  int32_t x = raw;
  if (!st->dc_seeded) {
    st->dc_q8 = x << 8;
    st->dc_seeded = true;
  } else {
    st->dc_q8 += ((x << 8) - st->dc_q8) >> 6;
  }
  int32_t clean = x - (st->dc_q8 >> 8);
  return dsp_soft_gain(clean);
}

static uint8_t prv_update_voice_level(MicaDspState *st, int32_t mad) {
  if (mad <= LEVEL_SILENCE_MAD) {
    return 0;
  }
  if (mad < st->hp_floor) {
    st->hp_floor -= (st->hp_floor - mad) >> 2;
  } else if (mad < st->hp_floor + 30) {
    st->hp_floor += 1;
  }
  if (st->hp_floor < LEVEL_MIN_FLOOR) st->hp_floor = LEVEL_MIN_FLOOR;
  else if (st->hp_floor > LEVEL_MAX_FLOOR) st->hp_floor = LEVEL_MAX_FLOOR;

  int32_t gate = st->hp_floor + (st->hp_floor >> 2) + 12;
  int32_t min_ceil = gate + LEVEL_MIN_SPAN;
  if (mad <= gate) {
    if (st->hp_ceil > min_ceil) {
      st->hp_ceil -= (st->hp_ceil - min_ceil) >> 5;
    }
    return 0;
  }
  if (st->hp_ceil < min_ceil) {
    st->hp_ceil = min_ceil;
  }
  if (mad > st->hp_ceil) {
    int32_t inc = (mad - st->hp_ceil) >> 3;
    if (inc > (st->hp_ceil >> 3)) inc = st->hp_ceil >> 3;
    st->hp_ceil += (inc > 0 ? inc : 1);
    if (st->hp_ceil > LEVEL_MAX_CEIL) st->hp_ceil = LEVEL_MAX_CEIL;
  } else {
    int32_t dec = (st->hp_ceil - min_ceil) >> 6;
    if (dec > 0) st->hp_ceil -= dec;
  }

  int32_t span = st->hp_ceil - gate;
  if (span < LEVEL_MIN_SPAN) span = LEVEL_MIN_SPAN;
  int32_t excess = mad - gate;
  if (excess >= span) return 255;

  int32_t x_q8 = (excess << 8) / span;
  int32_t inv = 256 - x_q8;
  int32_t curved_q8 = 256 - ((inv * inv) >> 8);
  if (curved_q8 < 22) curved_q8 = 22;
  else if (curved_q8 > 255) curved_q8 = 255;
  return (uint8_t)curved_q8;
}

void dsp_warmup(MicaDspState *st, const int16_t *samples, size_t count) {
  if (!st || !samples) {
    return;
  }
  int32_t prev_x = st->hpf_prev_x;
  int32_t prev_y = st->hpf_prev_y;
  for (size_t i = 0; i < count; ++i) {
    int16_t c = prv_dc_block_and_gain(st, samples[i]);
    (void)prv_lpf_step(st, c);
    int32_t y = (HPF_ALPHA_Q8 * (prev_y + (int32_t)c - prev_x)) >> 8;
    prev_x = c;
    prev_y = y;
  }
  st->hpf_prev_x = prev_x;
  st->hpf_prev_y = prev_y;
}

static void prv_ensure_chunk_open(MicaDspState *st,
                                  MicaVoiceChunk *active,
                                  bool *active_open,
                                  uint16_t *next_seq) {
  if (*active_open) {
    return;
  }
  active->seq = (*next_seq)++;
  active->pred_before = (st->codec == MicaCodecAdpcm8k) ? (int16_t)st->ima_pred : 0;
  active->step_idx_before = (st->codec == MicaCodecAdpcm8k) ? (uint8_t)st->ima_idx : 0;
  active->payload_len = 0;
  *active_open = true;
}

uint8_t dsp_process_16k(MicaDspState *st,
                        const int16_t *samples,
                        size_t count,
                        MicaVoiceChunk *active,
                        bool *active_open,
                        uint16_t *next_seq,
                        MicaChunkEmitFn on_chunk,
                        void *emit_ctx) {
  if (!st || !samples || count == 0 || !active || !active_open || !next_seq) {
    return 0;
  }
  int32_t prev_x = st->hpf_prev_x;
  int32_t prev_y = st->hpf_prev_y;
  uint32_t abs_sum = 0;

  for (size_t i = 0; i < count; ++i) {
    int16_t c = prv_dc_block_and_gain(st, samples[i]);
    int32_t y = (HPF_ALPHA_Q8 * (prev_y + (int32_t)c - prev_x)) >> 8;
    prev_x = c;
    prev_y = y;
    abs_sum += (uint32_t)(y < 0 ? -y : y);

    int16_t filtered = (int16_t)prv_lpf_step(st, c);

    // 2:1 decimation: take every 2nd anti-aliased sample -> 8 kHz
    st->decim_phase ^= 1U;
    if (st->decim_phase != 0) {
      continue;
    }

    if (st->codec == MicaCodecUlaw8k) {
      prv_ensure_chunk_open(st, active, active_open, next_seq);
      active->payload[active->payload_len++] = dsp_ulaw_encode(filtered);
      if (active->payload_len >= MICA_VOICE_PAYLOAD_BYTES) {
        if (on_chunk) {
          on_chunk(active, emit_ctx);
        }
        *active_open = false;
      }
    } else {
      if (!st->has_nibble_lo) {
        prv_ensure_chunk_open(st, active, active_open, next_seq);
        st->nibble_lo = dsp_ima_encode_nibble(st, filtered);
        st->has_nibble_lo = true;
      } else {
        uint8_t hi = dsp_ima_encode_nibble(st, filtered);
        active->payload[active->payload_len++] = (uint8_t)((st->nibble_lo & 0x0F) | ((hi & 0x0F) << 4));
        st->has_nibble_lo = false;
        if (active->payload_len >= MICA_VOICE_PAYLOAD_BYTES) {
          if (on_chunk) {
            on_chunk(active, emit_ctx);
          }
          *active_open = false;
        }
      }
    }
  }

  st->hpf_prev_x = prev_x;
  st->hpf_prev_y = prev_y;
  return prv_update_voice_level(st, (int32_t)(abs_sum / count));
}

void dsp_flush_partial(MicaDspState *st,
                       MicaVoiceChunk *active,
                       bool *active_open,
                       MicaChunkEmitFn on_chunk,
                       void *emit_ctx) {
  if (!st || !active || !active_open || !(*active_open)) {
    return;
  }
  if (st->codec == MicaCodecAdpcm8k && st->has_nibble_lo &&
      active->payload_len < MICA_VOICE_PAYLOAD_BYTES) {
    uint8_t hi = dsp_ima_encode_nibble(st, (int16_t)st->ima_pred);
    active->payload[active->payload_len++] = (uint8_t)((st->nibble_lo & 0x0F) | ((hi & 0x0F) << 4));
    st->has_nibble_lo = false;
  }
  if (active->payload_len > 0 && on_chunk) {
    on_chunk(active, emit_ctx);
  }
  *active_open = false;
}

size_t dsp_serialize_chunk(const MicaVoiceChunk *chunk, uint8_t *out_buf, size_t out_cap) {
  if (!chunk || !out_buf) {
    return 0;
  }
  size_t total = MICA_VOICE_HDR_BYTES + chunk->payload_len;
  if (chunk->payload_len > MICA_VOICE_PAYLOAD_BYTES || out_cap < total) {
    return 0;
  }
  out_buf[0] = (uint8_t)(chunk->seq & 0xFF);
  out_buf[1] = (uint8_t)((chunk->seq >> 8) & 0xFF);
  out_buf[2] = (uint8_t)((uint16_t)chunk->pred_before & 0xFF);
  out_buf[3] = (uint8_t)(((uint16_t)chunk->pred_before >> 8) & 0xFF);
  out_buf[4] = chunk->step_idx_before;
  memcpy(out_buf + MICA_VOICE_HDR_BYTES, chunk->payload, chunk->payload_len);

  // CRC-8 over header[0..4] + payload
  uint8_t crc = dsp_crc8(out_buf, 5);
  for (size_t i = 0; i < chunk->payload_len; ++i) {
    crc ^= chunk->payload[i];
    for (int b = 0; b < 8; ++b) {
      crc = (crc & 0x80) ? (uint8_t)((crc << 1) ^ 0x07) : (uint8_t)(crc << 1);
    }
  }
  out_buf[5] = crc;
  return total;
}
