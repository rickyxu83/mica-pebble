#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <string.h>

#include "audio/dsp_codec.h"

#define SAMPLE_RATE_IN 16000
#define TOTAL_IN_SAMPLES 3200  // 200 ms @ 16 kHz -> 1600 samples @ 8 kHz

typedef struct {
  uint8_t packets[16][MICA_VOICE_PACKET_BYTES];
  size_t lens[16];
  int count;
} CapturedPackets;

static void on_chunk(const MicaVoiceChunk *chunk, void *ctx) {
  CapturedPackets *cap = (CapturedPackets *)ctx;
  assert(cap->count < 16);
  size_t n = dsp_serialize_chunk(chunk, cap->packets[cap->count], MICA_VOICE_PACKET_BYTES);
  assert(n == MICA_VOICE_HDR_BYTES + chunk->payload_len);
  cap->lens[cap->count] = n;
  cap->count++;
}

static void test_anti_aliasing_lpf_and_adpcm_snr(void) {
  // 1) 400 Hz in-band speech tone -> ADPCM loopback must achieve SNR >= 25 dB
  int16_t in_buf[TOTAL_IN_SAMPLES];
  for (int i = 0; i < TOTAL_IN_SAMPLES; ++i) {
    double t = (double)i / SAMPLE_RATE_IN;
    in_buf[i] = (int16_t)(4000.0 * sin(2.0 * 3.141592653589793 * 400.0 * t));
  }

  MicaDspState st;
  dsp_init(&st, MicaCodecAdpcm8k);
  MicaVoiceChunk active;
  bool open = false;
  uint16_t seq = 0;
  CapturedPackets cap;
  memset(&cap, 0, sizeof(cap));

  // Process in realistic 320-sample (20 ms) callbacks
  for (int off = 0; off < TOTAL_IN_SAMPLES; off += 320) {
    (void)dsp_process_16k(&st, in_buf + off, 320, &active, &open, &seq, on_chunk, &cap);
  }
  dsp_flush_partial(&st, &active, &open, on_chunk, &cap);
  assert(cap.count == 3); // 1600 samples @ 8kHz = 800 ADPCM bytes -> 320 + 320 + 160

  // Verify CRC8 and decode all chunks back to 8 kHz PCM
  int16_t decoded[2048];
  int dec_n = 0;
  for (int p = 0; p < cap.count; ++p) {
    uint8_t *pkt = cap.packets[p];
    size_t len = cap.lens[p];
    uint16_t pseq = (uint16_t)(pkt[0] | (pkt[1] << 8));
    assert(pseq == (uint16_t)p);
    // Verify CRC8 matches header[0..4] + payload
    uint8_t crc = dsp_crc8(pkt, 5);
    for (size_t i = MICA_VOICE_HDR_BYTES; i < len; ++i) {
      crc ^= pkt[i];
      for (int b = 0; b < 8; ++b) {
        crc = (crc & 0x80) ? (uint8_t)((crc << 1) ^ 0x07) : (uint8_t)(crc << 1);
      }
    }
    assert(crc == pkt[5]);

    int32_t pred = (int16_t)(pkt[2] | (pkt[3] << 8));
    int32_t idx = pkt[4];
    for (size_t i = MICA_VOICE_HDR_BYTES; i < len; ++i) {
      decoded[dec_n++] = dsp_ima_decode_nibble(&pred, &idx, pkt[i] & 0x0F);
      decoded[dec_n++] = dsp_ima_decode_nibble(&pred, &idx, (pkt[i] >> 4) & 0x0F);
    }
  }
  assert(dec_n == 1600);

  // Measure true SINAD (least-squares projection onto 400 Hz sin+cos to separate
  // linear DC-blocker phase lead from actual codec/quantization distortion)
  double sc = 0.0, ss = 0.0, cc = 0.0, sn = 0.0;
  for (int k = 80; k < 1500; ++k) {
    double ph = 2.0 * 3.141592653589793 * 400.0 * ((double)k / 8000.0);
    double c = cos(ph), s = sin(ph), y = (double)decoded[k];
    sc += y * c;
    ss += y * s;
    cc += c * c;
    sn += s * s;
  }
  double ac = sc / cc, as = ss / sn;
  double sig_pow = 0.0, err_pow = 0.0;
  for (int k = 80; k < 1500; ++k) {
    double ph = 2.0 * 3.141592653589793 * 400.0 * ((double)k / 8000.0);
    double ref = ac * cos(ph) + as * sin(ph);
    double d = (double)decoded[k] - ref;
    sig_pow += ref * ref;
    err_pow += d * d;
  }
  double sinad = 10.0 * log10(sig_pow / (err_pow + 1.0));
  printf("  ADPCM 400Hz loopback SINAD = %.1f dB\n", sinad);
  assert(sinad >= 26.0);

  // 2) 6.5 kHz out-of-band noise must be heavily attenuated by the 7-tap LPF (>14 dB)
  int16_t hf_buf[1600];
  for (int i = 0; i < 1600; ++i) {
    double t = (double)i / SAMPLE_RATE_IN;
    hf_buf[i] = (int16_t)(5000.0 * sin(2.0 * 3.141592653589793 * 6500.0 * t));
  }
  dsp_init(&st, MicaCodecUlaw8k);
  memset(&cap, 0, sizeof(cap));
  open = false;
  seq = 0;
  for (int off = 0; off < 1600; off += 320) {
    (void)dsp_process_16k(&st, hf_buf + off, 320, &active, &open, &seq, on_chunk, &cap);
  }
  dsp_flush_partial(&st, &active, &open, on_chunk, &cap);
  double hf_out_rms = 0.0;
  int hf_n = 0;
  for (int p = 0; p < cap.count; ++p) {
    for (size_t i = MICA_VOICE_HDR_BYTES; i < cap.lens[p]; ++i) {
      int16_t s = dsp_ulaw_decode(cap.packets[p][i]);
      if (hf_n >= 40) hf_out_rms += (double)s * (double)s;
      hf_n++;
    }
  }
  hf_out_rms = sqrt(hf_out_rms / (hf_n - 40));
  double in_rms = 20000.0 / sqrt(2.0); // after +12 dB (4x)
  double atten_db = 20.0 * log10(in_rms / (hf_out_rms + 1.0));
  printf("  7-tap LPF 6.5kHz attenuation = %.1f dB\n", atten_db);
  assert(atten_db >= 14.0);
}

static void test_soft_limiter_no_hard_clip(void) {
  // Normal soft-speech level: exact 4x (+12 dB, matching proven v0.3.16 gain)
  assert(dsp_soft_gain(5000) == 20000);
  assert(dsp_soft_gain(-5000) == -20000);
  assert(dsp_soft_gain(250) == 1000);
  // Loud close-talk sample: compressed cleanly below 32767 (zero hard clipping!)
  int16_t loud = dsp_soft_gain(10000);
  assert(loud > 24000 && loud < 31000);
  int16_t max_in = dsp_soft_gain(32767);
  assert(max_in > 29000 && max_in < 32500);
}

static void test_vu_soft_voice_vs_keyboard_click(void) {
  MicaDspState st;
  dsp_init(&st, MicaCodecAdpcm8k);
  MicaVoiceChunk active;
  bool open = false;
  uint16_t seq = 0;
  CapturedPackets cap;
  memset(&cap, 0, sizeof(cap));

  int16_t frame[320];
  // 1) Quiet room ambient noise (raw amp 15 -> boosted 60) -> VU must stay 0
  for (int f = 0; f < 5; ++f) {
    for (int i = 0; i < 320; ++i) {
      frame[i] = (int16_t)((i & 1) ? 15 : -15);
    }
    uint8_t vu = dsp_process_16k(&st, frame, 320, &active, &open, &seq, on_chunk, &cap);
    assert(vu == 0);
  }

  // 2) Single sharp 6.5 kHz keyboard click (raw amp 6000) -> suppressed by LPF & spike cap
  for (int i = 0; i < 320; ++i) {
    double t = (double)i / SAMPLE_RATE_IN;
    frame[i] = (i < 64) ? (int16_t)(6000.0 * sin(2.0 * 3.141592653589793 * 6500.0 * t)) : 0;
  }
  uint8_t vu_click = dsp_process_16k(&st, frame, 320, &active, &open, &seq, on_chunk, &cap);

  // 3) Soft continuous wrist speech (300 Hz, raw amp 220 -> boosted 880) -> strong honest VU!
  uint8_t vu_voice = 0;
  for (int f = 0; f < 6; ++f) {
    for (int i = 0; i < 320; ++i) {
      double t = (double)(f * 320 + i) / SAMPLE_RATE_IN;
      frame[i] = (int16_t)(220.0 * sin(2.0 * 3.141592653589793 * 300.0 * t));
    }
    vu_voice = dsp_process_16k(&st, frame, 320, &active, &open, &seq, on_chunk, &cap);
  }
  printf("  VU check: 6.5kHz click=%u, soft 300Hz voice=%u\n", vu_click, vu_voice);
  assert(vu_voice >= 140);
  assert(vu_voice > vu_click + 60);
}

static void test_ulaw_roundtrip(void) {
  int16_t vals[] = {-20000, -5000, -500, 0, 500, 5000, 20000};
  for (size_t i = 0; i < sizeof(vals) / sizeof(vals[0]); ++i) {
    int16_t dec = dsp_ulaw_decode(dsp_ulaw_encode(vals[i]));
    int diff = dec - vals[i];
    if (diff < 0) diff = -diff;
    int tol = (vals[i] == 0) ? 16 : (int)(0.05 * (vals[i] < 0 ? -vals[i] : vals[i]) + 24);
    assert(diff <= tol);
  }
}

static void test_hpf_111hz_response(void) {
  // Verify 1st-order HPF (fc ≈ 111 Hz @ 16 kHz) across full DSP+ADPCM chain:
  // Hard constraints: 20 Hz cut >= 10 dB, 300 Hz cut < 1 dB, fc in 100..120 Hz.
  static const double freqs[] = {20, 50, 100, 111, 200, 300, 500, 1000, 2000, 3000};
  const size_t nf = sizeof(freqs) / sizeof(freqs[0]);
  double rel_db[10];
  double abs_db[10];
  double ref_1k = 0.0;

  // Use 1.0 s (16000 samples @ 16 kHz -> 8000 samples @ 8 kHz) so 20 Hz has 20 full cycles
  static int16_t in_1s[16000];
  static int16_t dec_1s[10000];
  for (size_t fi = 0; fi < nf; ++fi) {
    double f = freqs[fi];
    for (int i = 0; i < 16000; ++i) {
      in_1s[i] = (int16_t)(2000.0 * sin(2.0 * 3.141592653589793 * f * ((double)i / 16000.0)));
    }
    MicaDspState st;
    dsp_init(&st, MicaCodecAdpcm8k);
    MicaVoiceChunk active;
    bool open = false;
    uint16_t seq = 0;
    int dec_n = 0;

    // Inline capture helper via small local buffer (max 13 chunks for 1 s)
    CapturedPackets cap;
    memset(&cap, 0, sizeof(cap));
    for (int off = 0; off < 16000; off += 320) {
      (void)dsp_process_16k(&st, in_1s + off, 320, &active, &open, &seq, on_chunk, &cap);
    }
    dsp_flush_partial(&st, &active, &open, on_chunk, &cap);
    for (int p = 0; p < cap.count; ++p) {
      uint8_t *pkt = cap.packets[p];
      int32_t pred = (int16_t)(pkt[2] | (pkt[3] << 8));
      int32_t idx = pkt[4];
      for (size_t i = MICA_VOICE_HDR_BYTES; i < cap.lens[p]; ++i) {
        dec_1s[dec_n++] = dsp_ima_decode_nibble(&pred, &idx, pkt[i] & 0x0F);
        dec_1s[dec_n++] = dsp_ima_decode_nibble(&pred, &idx, (pkt[i] >> 4) & 0x0F);
      }
    }
    // Least-squares amplitude projection over steady-state window [1600..7600] (0.2s..0.95s)
    double sc = 0.0, ss = 0.0, cc = 0.0, sn = 0.0;
    for (int k = 1600; k < 7600 && k < dec_n; ++k) {
      double ph = 2.0 * 3.141592653589793 * f * ((double)k / 8000.0);
      double c = cos(ph), s = sin(ph), y = (double)dec_1s[k];
      sc += y * c; ss += y * s; cc += c * c; sn += s * s;
    }
    double ac = sc / cc, as = ss / sn;
    double out_amp = sqrt(ac * ac + as * as);
    abs_db[fi] = 20.0 * log10((out_amp + 1e-9) / 8000.0); // expected +12 dB = 4 * 2000
    if ((int)f == 1000) ref_1k = abs_db[fi];
  }
  printf("  HPF 111Hz full-chain sweep (rel 1kHz):");
  for (size_t fi = 0; fi < nf; ++fi) {
    rel_db[fi] = abs_db[fi] - ref_1k;
    printf(" %.0fHz=%.2fdB", freqs[fi], rel_db[fi]);
  }
  printf("\n");

  // Hard constraints from RC3 brief:
  assert(rel_db[0] <= -10.0);  // 20 Hz attenuation >= 10 dB (actual ~ -15 dB)
  assert(abs_db[0] <= -10.0);
  assert(rel_db[2] <= -2.5 && rel_db[2] >= -4.5); // 100 Hz near -3.5 dB
  assert(rel_db[3] <= -2.5 && rel_db[3] >= -3.6); // 111 Hz ≈ -3.0 dB
  assert(rel_db[5] > -1.0);    // 300 Hz attenuation < 1 dB (actual ~ -0.5 dB)
  assert(abs_db[5] > -1.0);
  assert(rel_db[6] > -0.5);    // 500 Hz essentially flat
  assert(rel_db[8] > -1.0);    // 2000 Hz unaffected
}

static void test_tail_transient_cut(void) {
  MicaDspState st;
  dsp_init(&st, MicaCodecAdpcm8k);
  int16_t warm[320];
  memset(warm, 0, sizeof(warm));
  dsp_warmup(&st, warm, 320);

  // Build 3 realistic 20 ms frames:
  // speech_frame: soft trailing consonant (-18 dBFS post-gain -> raw ~1000)
  // click_frame:  SELECT button mechanical shock (-0.4 dBFS post-gain -> raw ~8000 -> boosted ~28000 >= 23198)
  // decay_frame:  mechanical ring-down (-14 dBFS post-gain -> raw ~1600)
  int16_t speech_f[320], click_f[320], decay_f[320];
  for (int i = 0; i < 320; ++i) {
    double t = (double)i / 16000.0;
    speech_f[i] = (int16_t)(900.0 * sin(2.0 * 3.141592653589793 * 1200.0 * t));
    click_f[i]  = (i >= 40 && i < 120) ? (int16_t)(9500.0 * sin(2.0 * 3.141592653589793 * 300.0 * t)) : 0;
    decay_f[i]  = (int16_t)(1600.0 * sin(2.0 * 3.141592653589793 * 250.0 * t));
  }
  const size_t lens[3] = {320, 320, 320};

  // Case A: No click -> ALL 3 frames (60 ms) preserved!
  const int16_t *no_click[3] = {speech_f, speech_f, speech_f};
  assert(dsp_find_tail_cut(&st, no_click, lens, 3) == 3);

  // Case B: Speech in frame 0, button click in frame 1, ring-down in frame 2 -> keep=1 (preserve consonant, drop click+decay)
  const int16_t *mid_click[3] = {speech_f, click_f, decay_f};
  assert(dsp_find_tail_cut(&st, mid_click, lens, 3) == 1);

  // Case C: Click starts at frame 0 (like forensic-rc2-jian-sample.wav) -> keep=0 (drop all 60 ms)
  const int16_t *early_click[3] = {click_f, decay_f, decay_f};
  assert(dsp_find_tail_cut(&st, early_click, lens, 3) == 0);
}

int main(void) {
  test_soft_limiter_no_hard_clip();
  test_ulaw_roundtrip();
  test_anti_aliasing_lpf_and_adpcm_snr();
  test_vu_soft_voice_vs_keyboard_click();
  test_hpf_111hz_response();
  test_tail_transient_cut();
  printf("C host DSP/codec tests passed (HPF 111Hz + LPF + ADPCM SNR + u-law + CRC8 + soft-limiter + VU + tail-guard)\n");
  return 0;
}
