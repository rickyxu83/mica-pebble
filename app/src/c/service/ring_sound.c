#include "ring_sound.h"

#include <pebble.h>

#include "../core/log.h"

#define RING_SOUND_TAG       "SOUND"
#define RING_SOUND_VOLUME    70U
#define RING_SOUND_TONE_MS   150U
#define RING_SOUND_GAP_MS    60U
#define RING_SOUND_LOW_MIDI  88U // E6, ~1319 Hz
#define RING_SOUND_HIGH_MIDI 93U // A6, ~1760 Hz

void ring_sound_play(bool enabled) {
#if PBL_API_EXISTS(speaker_play_notes) && PBL_API_EXISTS(speaker_is_muted)
  if (!enabled) {
    MICA_LOG_I(RING_SOUND_TAG, "skip: setting disabled");
    return;
  }
  // System mute and Quiet Time are authoritative; vibration/flash continue.
  if (speaker_is_muted()) {
    MICA_LOG_I(RING_SOUND_TAG, "skip: system muted");
    return;
  }
  static const SpeakerNote notes[] = {
    { RING_SOUND_LOW_MIDI,  SpeakerWaveformSquare, RING_SOUND_TONE_MS, 0, 0 },
    { 0,                    SpeakerWaveformSquare, RING_SOUND_GAP_MS,  0, 0 },
    { RING_SOUND_LOW_MIDI,  SpeakerWaveformSquare, RING_SOUND_TONE_MS, 0, 0 },
    { 0,                    SpeakerWaveformSquare, RING_SOUND_GAP_MS,  0, 0 },
    { RING_SOUND_HIGH_MIDI, SpeakerWaveformSquare, RING_SOUND_TONE_MS, 0, 0 },
  };
  bool ok = speaker_play_notes(notes, sizeof(notes) / sizeof(notes[0]), RING_SOUND_VOLUME);
  // Unsupported hardware / busy audio pipeline degrades to vibration only.
  MICA_LOG_I(RING_SOUND_TAG, "play notes=3 total_ms=%u volume=%u ok=%d",
      (unsigned)(3 * RING_SOUND_TONE_MS + 2 * RING_SOUND_GAP_MS),
      (unsigned)RING_SOUND_VOLUME, (int)ok);
#else
  (void)enabled;
#endif
}

void ring_sound_stop(void) {
#if PBL_API_EXISTS(speaker_stop)
  speaker_stop();
  MICA_LOG_I(RING_SOUND_TAG, "stop");
#endif
}
