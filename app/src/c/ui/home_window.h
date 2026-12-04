#pragma once

#include <pebble.h>
#include <stdbool.h>
#include <time.h>

typedef enum {
  MicaChannelAlarms = 0,     // CH-01
  MicaChannelTimers,         // CH-02
  MicaChannelReminders,      // CH-03
  MicaChannelBrief,          // CH-04
  MicaChannelMenu,           // CH-05
  MICA_CHANNEL_COUNT
} MicaChannel;

typedef struct {
  void (*on_open_channel)(MicaChannel ch);
  void (*on_submit_prompt)(const char *prompt, uint32_t chat_timeout_ms);
  bool (*peek_next_alarm)(time_t *out_time);
} MicaHomeDelegates;

typedef struct HomeWindow HomeWindow;

HomeWindow *home_window_create(const MicaHomeDelegates *delegates);
void home_window_request_auto_voice(HomeWindow *hw, uint32_t chat_timeout_ms);
void home_window_push(HomeWindow *hw);
void home_window_destroy(HomeWindow *hw);
void home_window_show_notice(HomeWindow *hw, const char *text);
