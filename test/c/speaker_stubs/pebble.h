#pragma once

#include <stdbool.h>
#include <stdint.h>

#ifndef __FILE_NAME__
#define __FILE_NAME__ __FILE__
#endif

#define APP_LOG_LEVEL_ERROR   1
#define APP_LOG_LEVEL_WARNING 50
#define APP_LOG_LEVEL_INFO    100
#define APP_LOG_LEVEL_DEBUG   200
#define PBL_API_EXISTS(api) 1

void app_log(uint8_t log_level, const char *src_filename, int src_line_number,
             const char *fmt, ...);

typedef enum {
  SpeakerWaveformSine = 0,
  SpeakerWaveformSquare,
  SpeakerWaveformTriangle,
  SpeakerWaveformSawtooth,
  SpeakerWaveformCount
} SpeakerWaveform;

typedef struct __attribute__((__packed__)) {
  uint8_t midi_note;
  uint8_t waveform;
  uint16_t duration_ms;
  uint8_t velocity;
  uint8_t reserved;
} SpeakerNote;

bool speaker_play_notes(const SpeakerNote *notes, uint32_t num_notes, uint8_t volume);
bool speaker_is_muted(void);
void speaker_stop(void);
