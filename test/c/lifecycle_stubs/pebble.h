#pragma once

#include <stdbool.h>
#include <stdint.h>
#include <time.h>

#ifndef __FILE_NAME__
#define __FILE_NAME__ __FILE__
#endif

#define APP_LOG_LEVEL_ERROR   1
#define APP_LOG_LEVEL_WARNING 50
#define APP_LOG_LEVEL_INFO    100
#define APP_LOG_LEVEL_DEBUG   200

void app_log(uint8_t log_level, const char *src_filename, int src_line_number,
             const char *fmt, ...);
void time_ms(time_t *tloc, uint16_t *out_ms);

typedef struct AppTimer AppTimer;
typedef struct Window { int dummy; } Window;
typedef void (*AppTimerCallback)(void *data);
AppTimer *app_timer_register(uint32_t timeout_ms, AppTimerCallback callback, void *callback_data);
void app_timer_cancel(AppTimer *timer);

typedef struct ClickRecognizer *ClickRecognizerRef;
typedef void (*ClickHandler)(ClickRecognizerRef recognizer, void *context);
typedef enum { BUTTON_ID_BACK = 0, BUTTON_ID_UP, BUTTON_ID_SELECT, BUTTON_ID_DOWN } ButtonId;
void window_raw_click_subscribe(ButtonId button_id, ClickHandler down_handler,
                                ClickHandler up_handler, void *context);
Window *window_stack_get_top_window(void);
void window_stack_pop_all(bool animated);
