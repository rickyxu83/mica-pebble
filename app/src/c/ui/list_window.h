#pragma once

#include <stdint.h>

// Pushes the unified instrument list window for MICA_SCHED_KIND_ALARM / TIMER / REMINDER.
void list_window_push(uint8_t sched_kind);
