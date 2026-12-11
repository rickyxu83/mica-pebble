#pragma once

#include <stdbool.h>

// Plays the shared timer/alarm/reminder tone group when enabled and not muted.
void ring_sound_play(bool enabled);

// Immediately stops any tail when the ringing window leaves the screen.
void ring_sound_stop(void);
