#pragma once

#include <pebble.h>
#include <stdbool.h>
#include <stdint.h>

typedef void (*MicAdpcmLevelHandler)(uint8_t level, void *context);
typedef void (*MicAdpcmStoppedHandler)(MicCaptureStopReason reason, void *context);
typedef void (*MicAdpcmFlushedHandler)(bool ok, void *context);

typedef struct {
  MicAdpcmLevelHandler on_level;
  MicAdpcmStoppedHandler on_stopped;
  MicAdpcmFlushedHandler on_flushed;
} MicAdpcmHandlers;

// Starts local 16 kHz PCM capture via mic_capture_start(), runs a 364 Hz
// high-pass voice-only level meter (rejecting watch-case finger taps) to feed
// on_level locally with zero BLE latency, downsamples to 8 kHz 4-bit IMA-ADPCM
// (4 KB/s), and streams ordered reliable chunks to the phone via AppMessage.
// Returns MicCaptureStartOk on success, or an error code so the caller can
// transparently fall back to mic_stream_to_phone_start().
MicCaptureStartResult mic_adpcm_start(uint32_t round_id, MicAdpcmHandlers handlers, void *context);

// Starts local capture in pre-roll mode: runs the 160 ms MEMS warm-up and
// buffers encoded ADPCM chunks locally in the ring buffer without sending
// STT_CAP_START / STT_CAP_DATA over BLE until mic_adpcm_enable_tx() is called.
// Calling mic_adpcm_cancel() discards the pre-roll with zero BLE messages sent.
MicCaptureStartResult mic_adpcm_start_preroll(uint32_t round_id, MicAdpcmHandlers handlers, void *context);

// Releases the pre-roll transmit gate and begins streaming STT_CAP_START
// followed by all buffered pre-roll chunks and live audio to the phone.
void mic_adpcm_enable_tx(void);

// Stops capturing new audio immediately and flushes any remaining buffered
// ADPCM chunks followed by STT_CAP_END. Calls on_flushed once STT_CAP_END is
// acknowledged (or immediately if no chunks remain and send completes/fails).
void mic_adpcm_finish(void);

// Immediately aborts capture and any pending upload, freeing the ring buffer.
void mic_adpcm_cancel(void);

// Allocates the next app-lifetime monotonic STT round ID shared across
// RootWindow (in-place PTT) and SessionWindow (follow-up turns).
uint32_t mic_adpcm_next_round(void);

// True while actively capturing from the watch microphone.
bool mic_adpcm_is_capturing(void);

// True while either capturing or flushing final chunks to the phone.
bool mic_adpcm_is_busy(void);
