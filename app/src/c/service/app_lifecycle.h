#pragma once

#include <stdbool.h>

void app_lifecycle_init(void);
void app_lifecycle_deinit(void);

// Any button, page transition, or displayed result is user activity.
void app_lifecycle_activity(void);

// Busy owners are ref-counted: LLM chat, system dictation, ringing, self-test.
void app_lifecycle_busy_inc(void);
void app_lifecycle_busy_dec(void);
bool app_lifecycle_is_busy(void);

// Shared direct-to-watchface path. Native long-Back already terminates the app;
// this is also used by the idle timeout.
void app_lifecycle_exit(void);

// Every Back release marks an intentional successful exit. It only affects
// actual app exit; short Back window-by-window navigation is otherwise intact.
void app_lifecycle_back_pressed(void);
bool app_lifecycle_return_watchface(void);

// Raw UP/DOWN/SELECT coexist with normal window click recognizers. Pebble does
// not allow raw/long Back overrides; Back's existing short-click handlers call
// app_lifecycle_activity(), while native long-Back performs the system exit.
void app_lifecycle_subscribe_buttons(void);
