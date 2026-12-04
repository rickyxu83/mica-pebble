#pragma once

#ifdef MICA_HOST_TEST
#include <stdio.h>
#define APP_LOG_LEVEL_ERROR 1
#define APP_LOG_LEVEL_WARNING 50
#define APP_LOG_LEVEL_INFO 100
#define APP_LOG_LEVEL_DEBUG 200
#ifndef MICA_LOG_LEVEL
#define MICA_LOG_LEVEL APP_LOG_LEVEL_WARNING
#endif
#define MICA_LOG_EMIT(lvl, tag, fmt, ...) \
  do { \
    if ((lvl) <= MICA_LOG_LEVEL) { \
      fprintf(stderr, "[%s] " fmt "\n", (tag), ##__VA_ARGS__); \
    } \
  } while (0)
#else
#include <pebble.h>
#ifndef MICA_LOG_LEVEL
#define MICA_LOG_LEVEL APP_LOG_LEVEL_INFO
#endif
#define MICA_LOG_EMIT(lvl, tag, fmt, ...) \
  do { \
    if ((lvl) <= MICA_LOG_LEVEL) { \
      app_log((lvl), __FILE_NAME__, __LINE__, "[" tag "] " fmt, ##__VA_ARGS__); \
    } \
  } while (0)
#endif

#define MICA_LOG_E(tag, fmt, ...) MICA_LOG_EMIT(APP_LOG_LEVEL_ERROR, tag, fmt, ##__VA_ARGS__)
#define MICA_LOG_W(tag, fmt, ...) MICA_LOG_EMIT(APP_LOG_LEVEL_WARNING, tag, fmt, ##__VA_ARGS__)
#define MICA_LOG_I(tag, fmt, ...) MICA_LOG_EMIT(APP_LOG_LEVEL_INFO, tag, fmt, ##__VA_ARGS__)
#define MICA_LOG_D(tag, fmt, ...) MICA_LOG_EMIT(APP_LOG_LEVEL_DEBUG, tag, fmt, ##__VA_ARGS__)
