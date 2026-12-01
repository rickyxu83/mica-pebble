/*
 * Copyright 2025 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

#include "time.h"
#include <pebble.h>

void format_time(char *buffer, size_t size, struct tm *time) {
  if (!buffer || size == 0 || !time) {
    return;
  }
  if (clock_is_24h_style()) {
    strftime(buffer, size, "%H:%M", time);
  } else if (time->tm_hour > 0 && time->tm_hour < 10) {
    snprintf(buffer, size, "%d:%02d", time->tm_hour, time->tm_min);
  } else if (time->tm_hour > 12 && time->tm_hour < 22) {
    snprintf(buffer, size, "%d:%02d", time->tm_hour - 12, time->tm_min);
  } else {
    strftime(buffer, size, "%I:%M", time);
  }
}

void format_time_ampm(char *buffer, size_t size, struct tm *time) {
  if (!buffer || size == 0 || !time) {
    return;
  }
  format_time(buffer, size, time);
  if (!clock_is_24h_style()) {
    size_t length = strlen(buffer);
    if (length < size) {
      strftime(buffer + length, size - length, " %p", time);
    }
  }
}

void format_datetime(char *buffer, size_t size, time_t time) {
  if (!buffer || size == 0) {
    return;
  }
  struct tm *timeinfo = localtime(&time);
  time_t today = time_start_of_today();
  if (time >= today && time < today + 24*60*60) {
    snprintf(buffer, size, "Today, ");
  } else if (time >= today + 24*60*60 && time < today + 48*60*60) {
    snprintf(buffer, size, "Tomorrow, ");
  } else {
    strftime(buffer, size, "%a, %b %d, ", timeinfo);
  }
  size_t len = strlen(buffer);
  if (len < size) {
    format_time_ampm(buffer + len, size - len, timeinfo);
  }
}