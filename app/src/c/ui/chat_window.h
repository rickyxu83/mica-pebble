#pragma once

#include <stdint.h>

// Pushes the redesigned instrument-style ChatWindow.
// If initial_prompt is NULL, starts voice capture immediately (Quick Launch / Dictation).
// If timeout_ms > 0, auto-pops the window after timeout_ms of idle time.
void chat_window_push(uint32_t timeout_ms, const char *initial_prompt);
