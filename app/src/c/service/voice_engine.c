#include "voice_engine.h"

#include <pebble.h>
#include <stdio.h>
#include <string.h>

#include "../audio/mic_capture_tx.h"
#include "../core/bus.h"
#include "../core/log.h"
#include "../core/protocol.h"
#include "../core/settings.h"
#include "app_lifecycle.h"

#define VOICE_TAG "VOICE"

#define VOICE_PROBE_TIMEOUT_MS     1200U
#define VOICE_STT_TIMEOUT_MS       35000U
#define VOICE_LEVEL_TICK_MS        85U
#define VOICE_LEVEL_STALE_MS       950U
#define VOICE_BACKLIGHT_MIN        96U
#define VOICE_BACKLIGHT_MAX        255U
#define VOICE_BACKLIGHT_MAX_STEP   20

static inline bool prv_is_capturing_state(MicaVoiceState st) {
  return st == VoiceStatePreparing || st == VoiceStateRecording;
}

static MicaVoiceState s_state = VoiceStateIdle;
static MicaVoiceObserver s_obs;
static void *s_obs_ctx = NULL;
static MicaBusHandle s_inbox_handle = MICA_BUS_INVALID_HANDLE;

static uint32_t s_round_counter = 0;
static uint32_t s_active_round = 0;
static bool s_quiet_engaged = false;
static bool s_cancelled = false;

static uint8_t s_elapsed_sec = 0;
static uint8_t s_level_target = 0;
static uint16_t s_level_env_q8 = 0;
static uint8_t s_peak_hold = 0;
static uint8_t s_peak_hold_ticks = 0;
static uint8_t s_bl_level = VOICE_BACKLIGHT_MIN;
static uint8_t s_ui_shade = 0;
static uint64_t s_level_rx_ms = 0;

static AppTimer *s_probe_timer = NULL;
static AppTimer *s_vibe_settle_timer = NULL;
static AppTimer *s_preroll_timer = NULL;
static AppTimer *s_sec_timer = NULL;
static AppTimer *s_level_timer = NULL;
static AppTimer *s_stt_timer = NULL;

static uint64_t prv_now_ms(void) {
  time_t s;
  uint16_t ms;
  time_ms(&s, &ms);
  return ((uint64_t)(uint32_t)s * 1000ULL) + ms;
}

static void prv_cancel_all_timers(void) {
  if (s_probe_timer)       { app_timer_cancel(s_probe_timer);       s_probe_timer = NULL; }
  if (s_vibe_settle_timer) { app_timer_cancel(s_vibe_settle_timer); s_vibe_settle_timer = NULL; }
  if (s_preroll_timer)     { app_timer_cancel(s_preroll_timer);     s_preroll_timer = NULL; }
  if (s_sec_timer)         { app_timer_cancel(s_sec_timer);         s_sec_timer = NULL; }
  if (s_level_timer)       { app_timer_cancel(s_level_timer);       s_level_timer = NULL; }
  if (s_stt_timer)         { app_timer_cancel(s_stt_timer);         s_stt_timer = NULL; }
}

static void prv_release_quiet(void) {
  if (s_quiet_engaged) {
    s_quiet_engaged = false;
    bus_send_u8(MESSAGE_KEY_SYS_QUIET_REQ, MICA_QUIET_REQ_STOP);
  }
}

static void prv_notify_state(MicaVoiceState next) {
  s_state = next;
  app_lifecycle_activity();
  if (s_obs.on_state_changed) {
    s_obs.on_state_changed(s_state, s_obs_ctx);
  }
}

static void prv_notify_notice(const char *zh, const char *en) {
  if (s_obs.on_notice) {
    s_obs.on_notice(settings_is_zh() ? zh : en, s_obs_ctx);
  }
}

static void prv_reset_meters(void) {
  s_elapsed_sec = 0;
  s_level_target = 0;
  s_level_env_q8 = 0;
  s_peak_hold = 0;
  s_peak_hold_ticks = 0;
  s_bl_level = VOICE_BACKLIGHT_MIN;
  s_ui_shade = 0;
}

static void prv_level_tick_cb(void *context) {
  (void)context;
  s_level_timer = NULL;
  if (!prv_is_capturing_state(s_state)) {
    return;
  }

  uint64_t now = prv_now_ms();
  if (s_level_rx_ms > 0 && now >= s_level_rx_ms && (now - s_level_rx_ms) > VOICE_LEVEL_STALE_MS) {
    s_level_target = (s_level_target > 40) ? (uint8_t)(s_level_target - 40) : 0;
  }

  int32_t target_q8 = ((int32_t)s_level_target) << 8;
  int32_t cur_q8 = (int32_t)s_level_env_q8;
  int32_t diff_q8 = target_q8 - cur_q8;
  int32_t step_q8 = 0;
  if (diff_q8 > 0) {
    step_q8 = (diff_q8 * 192) >> 8;
    if (step_q8 > (80 << 8)) step_q8 = 80 << 8;
    else if (step_q8 == 0) step_q8 = diff_q8;
  } else if (diff_q8 < 0) {
    step_q8 = (diff_q8 * 115) >> 8;
    if (step_q8 < -(46 << 8)) step_q8 = -(46 << 8);
    else if (step_q8 == 0) step_q8 = diff_q8;
  }
  int32_t next_q8 = cur_q8 + step_q8;
  if (next_q8 < 0) next_q8 = 0;
  else if (next_q8 > (255 << 8)) next_q8 = 255 << 8;
  uint8_t prev_env = (uint8_t)(cur_q8 >> 8);
  s_level_env_q8 = (uint16_t)next_q8;
  uint8_t env = (uint8_t)(next_q8 >> 8);

  uint8_t prev_peak = s_peak_hold;
  if (env >= s_peak_hold) {
    s_peak_hold = env;
    s_peak_hold_ticks = 3;
  } else if (s_peak_hold_ticks > 0) {
    s_peak_hold_ticks--;
  } else if (s_peak_hold > 14) {
    s_peak_hold -= 14;
  } else {
    s_peak_hold = 0;
  }

  uint8_t desired_bl = (uint8_t)(VOICE_BACKLIGHT_MIN +
      (((uint32_t)(VOICE_BACKLIGHT_MAX - VOICE_BACKLIGHT_MIN) * env) / 255U));
  int16_t delta = (int16_t)desired_bl - (int16_t)s_bl_level;
  if (delta >= 4 || delta <= -4) {
    if (delta > VOICE_BACKLIGHT_MAX_STEP) delta = VOICE_BACKLIGHT_MAX_STEP;
    else if (delta < -VOICE_BACKLIGHT_MAX_STEP) delta = -VOICE_BACKLIGHT_MAX_STEP;
    s_bl_level = (uint8_t)((int16_t)s_bl_level + delta);
    settings_apply_recording_backlight(s_bl_level, false);
  }

  uint8_t new_shade = s_ui_shade;
  if (new_shade == 0 && env >= 68) new_shade = 1;
  else if (new_shade != 0 && env <= 28) new_shade = 0;
  bool changed = (env != prev_env) || (s_peak_hold != prev_peak) || (new_shade != s_ui_shade);
  s_ui_shade = new_shade;

  if (changed && s_obs.on_meter_updated) {
    s_obs.on_meter_updated(env, s_peak_hold, s_ui_shade, s_elapsed_sec, s_obs_ctx);
  }
  s_level_timer = app_timer_register(VOICE_LEVEL_TICK_MS, prv_level_tick_cb, NULL);
}

static void prv_sec_tick_cb(void *context) {
  (void)context;
  s_sec_timer = NULL;
  if (!prv_is_capturing_state(s_state)) {
    return;
  }
  s_elapsed_sec++;
  if (s_elapsed_sec >= VOICE_MAX_DURATION_SEC) {
    voice_engine_finish();
    return;
  }
  if (s_obs.on_meter_updated) {
    s_obs.on_meter_updated((uint8_t)(s_level_env_q8 >> 8), s_peak_hold, s_ui_shade, s_elapsed_sec, s_obs_ctx);
  }
  s_sec_timer = app_timer_register(1000, prv_sec_tick_cb, NULL);
}

static void prv_preroll_done_cb(void *context) {
  (void)context;
  s_preroll_timer = NULL;
  if (s_state != VoiceStatePreparing) {
    return;
  }
  // Visual-only transition into active recording: zero vibration, zero mic restart,
  // zero buffer flush — all pre-roll audio remains seamlessly at the head of the stream.
  prv_notify_state(VoiceStateRecording);
}

static void prv_stt_timeout_cb(void *context) {
  (void)context;
  s_stt_timer = NULL;
  if (s_state != VoiceStateTranscribing) {
    return;
  }
  MICA_LOG_W(VOICE_TAG, "STT timeout round=%lu", (unsigned long)s_active_round);
  voice_engine_cancel(true);
  settings_apply_backlight(true);
  prv_notify_notice("识别超时 · 长按重试", "STT TIMEOUT · RETRY");
  vibes_short_pulse();
}

static void prv_mic_level_cb(uint8_t level, void *ctx) {
  (void)ctx;
  if (!prv_is_capturing_state(s_state)) {
    return;
  }
  s_level_target = level;
  s_level_rx_ms = prv_now_ms();
}

static void prv_mic_stopped_cb(MicTxStatus status, void *ctx) {
  (void)ctx;
  prv_cancel_all_timers();
  prv_release_quiet();
  prv_reset_meters();
  settings_apply_backlight(!s_cancelled);
  prv_notify_state(VoiceStateIdle);
  if (!s_cancelled) {
    if (status == MicTxErrBleOverflow) {
      prv_notify_notice("蓝牙拥堵 · 请重试", "BLE BUSY · RETRY");
    } else if (status == MicTxErrBleDisconnected) {
      prv_notify_notice("蓝牙断开 · 请重试", "BT LOST · RETRY");
    } else {
      prv_notify_notice("录音中断 · 长按重试", "MIC INTERRUPTED");
    }
    vibes_short_pulse();
  }
}

static void prv_mic_flushed_cb(bool ok, uint16_t chunks_sent, uint16_t dropped, void *ctx) {
  (void)chunks_sent;
  (void)dropped;
  (void)ctx;
  if (!ok && s_state == VoiceStateTranscribing && !s_cancelled) {
    voice_engine_cancel(true);
    settings_apply_backlight(true);
    prv_notify_notice("蓝牙发送失败 · 重试", "TX FAILED · RETRY");
    vibes_short_pulse();
  }
}

static void prv_open_mic_now(void) {
  // Belt-and-suspenders guard: guarantee no haptic pulse can overlap the live mic.
  vibes_cancel();
  s_active_round = ++s_round_counter;
  MicaVoiceCodec codec = settings_use_ulaw_codec() ? MicaCodecUlaw8k : MicaCodecAdpcm8k;
  MicTxHandlers handlers = {
    .on_level = prv_mic_level_cb,
    .on_stopped = prv_mic_stopped_cb,
    .on_flushed = prv_mic_flushed_cb,
  };
  MicTxStatus res = mic_tx_start(s_active_round, codec, handlers, NULL);
  if (res != MicTxOk) {
    MICA_LOG_W(VOICE_TAG, "mic_tx_start failed=%d -> fallback", (int)res);
    prv_release_quiet();
    prv_notify_state(VoiceStateIdle);
    if (s_obs.on_fallback_dictation) {
      s_obs.on_fallback_dictation(s_obs_ctx);
    }
    return;
  }

  prv_reset_meters();
  s_cancelled = false;
  s_level_rx_ms = prv_now_ms();
  settings_apply_recording_backlight(s_bl_level, true);
  // Enter ~1 s visual pre-roll while mic is ALREADY live and buffering into the upload stream.
  prv_notify_state(VoiceStatePreparing);
  s_preroll_timer = app_timer_register(VOICE_PREROLL_MS, prv_preroll_done_cb, NULL);
  s_sec_timer = app_timer_register(1000, prv_sec_tick_cb, NULL);
  s_level_timer = app_timer_register(VOICE_LEVEL_TICK_MS, prv_level_tick_cb, NULL);
}

static void prv_vibe_settle_cb(void *context) {
  (void)context;
  s_vibe_settle_timer = NULL;
  if (s_state != VoiceStateProbing) {
    return;
  }
  prv_open_mic_now();
}

static void prv_resolve_after_probe(void) {
  if (s_probe_timer) {
    app_timer_cancel(s_probe_timer);
    s_probe_timer = NULL;
  }
  if (s_vibe_settle_timer) {
    app_timer_cancel(s_vibe_settle_timer);
    s_vibe_settle_timer = NULL;
  }
  if (!settings_is_stt_ready()) {
    MICA_LOG_I(VOICE_TAG, "STT not ready -> hand off to system dictation");
    prv_release_quiet();
    prv_notify_state(VoiceStateIdle);
    if (s_obs.on_fallback_dictation) {
      s_obs.on_fallback_dictation(s_obs_ctx);
    }
    return;
  }
  // Fire 35 ms PTT cue BEFORE opening mic and wait VOICE_VIBE_SETTLE_MS (85 ms:
  // 35 ms drive + 50 ms mechanical ringdown) so zero motor vibration ever enters
  // the live microphone (v0.3.15 hard lesson).
  static const uint32_t s_ptt_seg[] = { VOICE_VIBE_CUE_MS };
  const VibePattern pat = { .durations = s_ptt_seg, .num_segments = 1 };
  vibes_enqueue_custom_pattern(pat);
  s_vibe_settle_timer = app_timer_register(VOICE_VIBE_SETTLE_MS, prv_vibe_settle_cb, NULL);
}

static void prv_probe_timeout_cb(void *context) {
  (void)context;
  s_probe_timer = NULL;
  if (s_state != VoiceStateProbing) {
    return;
  }
  MICA_LOG_I(VOICE_TAG, "probe timeout; using cached stt_ready=%d", (int)settings_is_stt_ready());
  prv_resolve_after_probe();
}

static void prv_on_inbox(DictionaryIterator *iter, void *context) {
  (void)context;
  if (s_state == VoiceStateProbing && !s_vibe_settle_timer) {
    uint32_t ack = 0;
    if (bus_read_u32(iter, MESSAGE_KEY_SYS_QUIET_ACK, &ack)) {
      prv_resolve_after_probe();
      return;
    }
  }
  if (!prv_is_capturing_state(s_state) && s_state != VoiceStateTranscribing) {
    return;
  }

  uint32_t rx_round = 0;
  bool has_round = bus_read_u32(iter, MESSAGE_KEY_VOICE_ROUND, &rx_round);
  if (has_round && rx_round != s_active_round) {
    return;
  }

  char text_buf[256];
  if (bus_read_str(iter, MESSAGE_KEY_VOICE_TEXT, text_buf, sizeof(text_buf)) &&
      s_state == VoiceStateTranscribing) {
    prv_cancel_all_timers();
    prv_release_quiet();
    prv_reset_meters();
    settings_apply_backlight(true);
    prv_notify_state(VoiceStateIdle);
    if (text_buf[0] != '\0') {
      if (s_obs.on_transcript) {
        s_obs.on_transcript(text_buf, s_obs_ctx);
      }
    } else {
      prv_notify_notice("未识别到语音 · 重试", "NO SPEECH · RETRY");
    }
    return;
  }

  char err_buf[64];
  if (bus_read_str(iter, MESSAGE_KEY_VOICE_ERROR, err_buf, sizeof(err_buf))) {
    MICA_LOG_W(VOICE_TAG, "STT error round=%lu msg=%s",
        (unsigned long)s_active_round, err_buf);
    voice_engine_cancel(false);
    settings_apply_backlight(true);
    if (err_buf[0] != '\0' && s_obs.on_notice) {
      s_obs.on_notice(err_buf, s_obs_ctx);
    } else {
      prv_notify_notice("识别失败 · 请重试", "STT ERROR · RETRY");
    }
    vibes_short_pulse();
    return;
  }

  uint32_t fb = 0;
  if (bus_read_u32(iter, MESSAGE_KEY_VOICE_FALLBACK, &fb) && fb != 0) {
    voice_engine_cancel(false);
    settings_apply_backlight(true);
    if (!settings_is_stt_ready() && s_obs.on_fallback_dictation) {
      s_obs.on_fallback_dictation(s_obs_ctx);
    } else {
      prv_notify_notice("未识别到语音 · 重试", "NO SPEECH · RETRY");
      vibes_short_pulse();
    }
  }
}

void voice_engine_init(void) {
  if (s_inbox_handle != MICA_BUS_INVALID_HANDLE) {
    return;
  }
  mic_tx_pool_init();
  s_state = VoiceStateIdle;
  prv_reset_meters();
  s_inbox_handle = bus_register_inbox(prv_on_inbox, NULL);
}

void voice_engine_deinit(void) {
  voice_engine_cancel(false);
  bus_unregister_inbox(s_inbox_handle);
  s_inbox_handle = MICA_BUS_INVALID_HANDLE;
  mic_tx_pool_deinit();
  memset(&s_obs, 0, sizeof(s_obs));
  s_obs_ctx = NULL;
}

void voice_engine_set_observer(const MicaVoiceObserver *obs, void *ctx) {
  if (obs) {
    s_obs = *obs;
    s_obs_ctx = ctx;
  } else {
    memset(&s_obs, 0, sizeof(s_obs));
    s_obs_ctx = NULL;
  }
}

void voice_engine_clear_observer(void *ctx) {
  if (s_obs_ctx == ctx) {
    memset(&s_obs, 0, sizeof(s_obs));
    s_obs_ctx = NULL;
  }
}

bool voice_engine_start(bool engage_quiet) {
  if (s_state != VoiceStateIdle) {
    return false;
  }
  s_cancelled = false;
  bool want_quiet = engage_quiet && settings_is_quiet_listen();
  // Fast zero-lag path: whenever STT is already synced ready, open the mic
  // IMMEDIATELY (both HomeWindow and ChatWindow) instead of stalling 200-1200 ms
  // on a BLE probe round-trip. PKJS engages/releases Quiet Time asynchronously
  // on VOICE_START/VOICE_END when quiet_listen is enabled.
  if (settings_is_stt_ready()) {
    prv_notify_state(VoiceStateProbing);
    prv_resolve_after_probe();
    return true;
  }
  if (connection_service_peek_pebble_app_connection()) {
    uint8_t req = want_quiet ? MICA_QUIET_REQ_START : MICA_QUIET_REQ_PROBE;
    if (bus_send_u8(MESSAGE_KEY_SYS_QUIET_REQ, req) == APP_MSG_OK) {
      s_quiet_engaged = want_quiet;
      prv_notify_state(VoiceStateProbing);
      s_probe_timer = app_timer_register(VOICE_PROBE_TIMEOUT_MS, prv_probe_timeout_cb, NULL);
      return true;
    }
  }
  prv_notify_state(VoiceStateProbing);
  prv_resolve_after_probe();
  return true;
}

void voice_engine_finish(void) {
  if (!prv_is_capturing_state(s_state)) {
    return;
  }
  if (s_preroll_timer) { app_timer_cancel(s_preroll_timer); s_preroll_timer = NULL; }
  if (s_sec_timer)     { app_timer_cancel(s_sec_timer);     s_sec_timer = NULL; }
  if (s_level_timer)   { app_timer_cancel(s_level_timer);   s_level_timer = NULL; }
  prv_reset_meters();
  mic_tx_finish();
  settings_apply_backlight(true);
  prv_notify_state(VoiceStateTranscribing);
  s_stt_timer = app_timer_register(VOICE_STT_TIMEOUT_MS, prv_stt_timeout_cb, NULL);
}

void voice_engine_cancel(bool notify_phone) {
  prv_cancel_all_timers();
  s_cancelled = true;
  if (mic_tx_is_busy()) {
    mic_tx_cancel();
  }
  prv_release_quiet();
  prv_reset_meters();
  settings_apply_backlight(false);
  if (notify_phone && s_active_round != 0) {
    DictionaryIterator *iter = NULL;
    if (app_message_outbox_begin(&iter) == APP_MSG_OK && iter) {
      dict_write_uint8(iter, MESSAGE_KEY_VOICE_CANCEL, 1);
      dict_write_uint32(iter, MESSAGE_KEY_VOICE_ROUND, s_active_round);
      app_message_outbox_send();
    }
  }
  if (s_state != VoiceStateIdle) {
    prv_notify_state(VoiceStateIdle);
  }
}

MicaVoiceState voice_engine_state(void) { return s_state; }
uint8_t voice_engine_elapsed_sec(void) { return s_elapsed_sec; }
uint8_t voice_engine_env(void) { return (uint8_t)(s_level_env_q8 >> 8); }
uint8_t voice_engine_peak_hold(void) { return s_peak_hold; }
uint8_t voice_engine_ui_shade(void) { return s_ui_shade; }
