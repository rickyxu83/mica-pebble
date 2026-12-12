#include <pebble.h>

#include "core/bus.h"
#include "core/fonts.h"
#include "core/log.h"
#include "core/protocol.h"
#include "core/settings.h"
#include "service/app_lifecycle.h"
#include "service/health_service.h"
#include "service/ring_sound.h"
#include "service/schedule_service.h"
#include "service/vibe_player.h"
#include "service/voice_engine.h"
#include "ui/chat_window.h"
#include "ui/home_window.h"
#include "ui/list_window.h"
#include "ui/menu_window.h"
#include "ui/ring_window.h"

#define APP_TAG "APP"
#define QUICK_LAUNCH_TIMEOUT_MS 60000U

static HomeWindow *s_home = NULL;
static MicaBusHandle s_prompt_handle = MICA_BUS_INVALID_HANDLE;

static void prv_on_schedule_fired(const MicaScheduleItem *fired) {
  ring_window_push(fired);
}

static void prv_submit_prompt(const char *prompt, uint32_t chat_timeout_ms) {
  chat_window_push(chat_timeout_ms, prompt);
}

static void prv_open_brief(void) {
  chat_window_push(0, settings_is_zh() ? "今日简报" : "Daily brief");
}

static void prv_on_open_channel(MicaChannel ch) {
  switch (ch) {
    case MicaChannelAlarms:
      list_window_push(MICA_SCHED_KIND_ALARM);
      break;
    case MicaChannelTimers:
      list_window_push(MICA_SCHED_KIND_TIMER);
      break;
    case MicaChannelReminders:
      list_window_push(MICA_SCHED_KIND_REMINDER);
      break;
    case MicaChannelBrief:
      prv_open_brief();
      break;
    case MicaChannelMenu:
    default:
      menu_window_push(prv_open_brief);
      break;
  }
}

static void prv_on_phone_prompt(DictionaryIterator *iter, void *ctx) {
  (void)ctx;
  char prompt[256];
  if (bus_read_str(iter, MESSAGE_KEY_CHAT_PROMPT, prompt, sizeof(prompt)) && prompt[0]) {
    chat_window_push(0, prompt);
  }
}

static void prv_init(void) {
  MICA_LOG_I(APP_TAG, "Mica v0.4.10 init");
  bus_init();
  settings_init();
  app_touch_navigation_enable(true);
  fonts_init();
  schedule_init();
  health_service_init();
  voice_engine_init();
  app_lifecycle_init();
  s_prompt_handle = bus_register_inbox(prv_on_phone_prompt, NULL);

  MicaScheduleItem fired;
  bool wakeup_fired = schedule_handle_wakeup_launch(&fired);
  schedule_set_fired_cb(prv_on_schedule_fired);
  if (wakeup_fired) {
    ring_window_push(&fired);
    return;
  }

  MicaHomeDelegates delegates = {
    .on_open_channel = prv_on_open_channel,
    .on_submit_prompt = prv_submit_prompt,
    .peek_next_alarm = schedule_peek_next_alarm,
  };
  s_home = home_window_create(&delegates);

  // Quick Launch voice mode starts directly on the Walkie-Talkie Radio LCD
  // (in-place S-Meter, never an empty blank ChatWindow) and forwards timeout to chat.
  if (launch_reason() == APP_LAUNCH_QUICK_LAUNCH) {
    uint8_t ql = settings_get()->quick_launch;
    if (ql == MicaQuickLaunchConverseTimeout) {
      home_window_request_auto_voice(s_home, QUICK_LAUNCH_TIMEOUT_MS);
    } else if (ql == MicaQuickLaunchConverse) {
      home_window_request_auto_voice(s_home, 0);
    }
  }
  home_window_push(s_home);
}

static void prv_deinit(void) {
  bus_unregister_inbox(s_prompt_handle);
  s_prompt_handle = MICA_BUS_INVALID_HANDLE;
  if (voice_engine_state() != VoiceStateIdle) {
    // Native long-Back and window-stack exit both land here; abort the request
    // explicitly so PKJS invalidates generation and releases its XHR/mic state.
    voice_engine_cancel(true);
  }
  app_lifecycle_deinit();
  if (s_home) {
    home_window_destroy(s_home);
    s_home = NULL;
  }
  vibe_stop();
  ring_sound_stop();
  voice_engine_deinit();
  health_service_deinit();
  schedule_deinit();
  fonts_deinit();
  settings_deinit();
  bus_deinit();
  if (app_lifecycle_return_watchface()) {
    // Explicit in-app exit actions must land on the default watchface, never
    // merely return to wherever the app happened to be launched from.
    exit_reason_set(APP_EXIT_ACTION_PERFORMED_SUCCESSFULLY);
    MICA_LOG_I(APP_TAG, "exit reason set: performed successfully");
  }
  MICA_LOG_I(APP_TAG, "Mica v0.4.10 deinit");
}

int main(void) {
  prv_init();
  app_event_loop();
  prv_deinit();
  return 0;
}
