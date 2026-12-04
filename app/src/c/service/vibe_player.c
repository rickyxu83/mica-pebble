#include "vibe_player.h"

#include <pebble.h>
#include <stdlib.h>

static uint32_t *s_durations = NULL;

static uint32_t prv_resource_for_pattern(MicaVibePattern pat) {
  switch (pat) {
    case MicaVibeReveille:   return RESOURCE_ID_VIBE_REVEILLE;
    case MicaVibeMario:      return RESOURCE_ID_VIBE_MARIO;
    case MicaVibeNudge:      return RESOURCE_ID_VIBE_NUDGE_NUDGE;
    case MicaVibeJackhammer: return RESOURCE_ID_VIBE_JACKHAMMER;
    case MicaVibeStandard:
    default:                 return RESOURCE_ID_VIBE_STANDARD;
  }
}

static void prv_play_resource(uint32_t res_id) {
  ResHandle rh = resource_get_handle(res_id);
  size_t sz = resource_size(rh);
  if (sz < 16 || sz > 512) {
    vibes_long_pulse();
    return;
  }
  uint8_t *buf = (uint8_t *)malloc(sz);
  if (!buf) {
    vibes_long_pulse();
    return;
  }
  resource_load(rh, buf, sz);

  // Parse standard Pebble .vibe binary ("VIBE" header -> "NOTE" chunk -> uint16 LE durations)
  uint32_t count = 0;
  size_t off = 8;
  uint32_t *durs = NULL;
  while (off + 8 <= sz) {
    uint32_t chunk_len = (uint32_t)buf[off + 4] | ((uint32_t)buf[off + 5] << 8) |
                         ((uint32_t)buf[off + 6] << 16) | ((uint32_t)buf[off + 7] << 24);
    if (buf[off] == 'N' && buf[off + 1] == 'O' && buf[off + 2] == 'T' && buf[off + 3] == 'E' &&
        off + 8 + chunk_len <= sz && chunk_len >= 4) {
      size_t n = chunk_len / 4;
      durs = (uint32_t *)malloc(n * sizeof(uint32_t));
      if (durs) {
        for (size_t i = 0; i < n; ++i) {
          size_t p = off + 8 + i * 4;
          uint16_t ms = (uint16_t)(buf[p] | (buf[p + 1] << 8));
          durs[i] = ms;
        }
        count = (uint32_t)n;
      }
      break;
    }
    off += 8 + chunk_len;
  }
  free(buf);

  if (durs && count > 0) {
    if (s_durations) free(s_durations);
    s_durations = durs;
    VibePattern vp = { .durations = s_durations, .num_segments = count };
    vibes_enqueue_custom_pattern(vp);
  } else {
    free(durs);
    vibes_long_pulse();
  }
}

void vibe_play_pattern(MicaVibePattern pat) {
  prv_play_resource(prv_resource_for_pattern(pat));
}

void vibe_play_haptic(void) {
  prv_play_resource(RESOURCE_ID_VIBE_HAPTIC_FEEDBACK);
}

void vibe_stop(void) {
  vibes_cancel();
  if (s_durations) {
    free(s_durations);
    s_durations = NULL;
  }
}
