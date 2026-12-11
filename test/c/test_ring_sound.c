#include <assert.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include <pebble.h>
#include "service/ring_sound.h"

static bool s_muted;
static bool s_play_result;
static uint32_t s_play_count;
static uint32_t s_stop_count;
static uint32_t s_note_count;
static uint8_t s_volume;
static SpeakerNote s_notes[5];

void app_log(uint8_t log_level, const char *src_filename, int src_line_number,
             const char *fmt, ...) {
  (void)log_level; (void)src_filename; (void)src_line_number; (void)fmt;
}

bool speaker_play_notes(const SpeakerNote *notes, uint32_t num_notes, uint8_t volume) {
  s_play_count++;
  assert(num_notes == 5);
  memcpy(s_notes, notes, sizeof(s_notes));
  s_note_count = num_notes;
  s_volume = volume;
  return s_play_result;
}

bool speaker_is_muted(void) {
  return s_muted;
}

void speaker_stop(void) {
  s_stop_count++;
}

static void reset_mock(void) {
  s_muted = false;
  s_play_result = true;
  s_play_count = 0;
  s_stop_count = 0;
  s_note_count = 0;
  s_volume = 0;
  memset(s_notes, 0, sizeof(s_notes));
}

static void test_tone_group_and_repeat(void) {
  reset_mock();
  ring_sound_play(true);
  ring_sound_play(true); // Same call each RING_VIBE_MS period.
  assert(s_play_count == 2);
  assert(s_note_count == 5 && s_volume == 70);
  const uint16_t durations[] = {150, 60, 150, 60, 150};
  const uint8_t pitches[] = {88, 0, 88, 0, 93};
  uint32_t total = 0;
  for (uint8_t i = 0; i < 5; ++i) {
    assert(s_notes[i].duration_ms == durations[i]);
    assert(s_notes[i].midi_note == pitches[i]);
    assert(s_notes[i].waveform == SpeakerWaveformSquare);
    assert(s_notes[i].velocity == 0 && s_notes[i].reserved == 0);
    total += s_notes[i].duration_ms;
  }
  assert(total == 570 && total < 1000);
  ring_sound_stop();
  assert(s_stop_count == 1);
}

static void test_disabled_and_muted_are_silent(void) {
  reset_mock();
  ring_sound_play(false);
  assert(s_play_count == 0);
  ring_sound_stop();

  reset_mock();
  s_muted = true;
  ring_sound_play(true);
  assert(s_play_count == 0);
  ring_sound_stop();
  assert(s_stop_count == 1); // Still safe and required on unload.
}

static void test_api_failure_degrades_without_crash(void) {
  reset_mock();
  s_play_result = false;
  ring_sound_play(true);
  assert(s_play_count == 1);
  ring_sound_stop();
  assert(s_stop_count == 1);
}

int main(void) {
  test_tone_group_and_repeat();
  test_disabled_and_muted_are_silent();
  test_api_failure_degrades_without_crash();
  printf("C ring sound tests passed (3-note 570ms group + volume 70 + switch + mute + stop + fallback)\n");
  return 0;
}
