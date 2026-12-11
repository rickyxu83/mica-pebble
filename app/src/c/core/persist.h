#pragma once

#include <stdint.h>

// v0.4.0 persistence keyspace starts at 100 so it never collides with v0.3.x
// keys (1..23) when upgrading in-place under the preserved Pebble Store UUID.
#define MICA_PERSIST_KEY_SCHEMA     100U
#define MICA_PERSIST_KEY_SETTINGS   101U
#define MICA_PERSIST_KEY_SCHEDULES  102U // Four <=256 B chunks occupy keys 102..105

#define MICA_LEGACY_KEY_MIN         1U
#define MICA_LEGACY_KEY_MAX         23U

#define MICA_SCHEMA_VERSION         4U
#define MICA_PERSIST_MAGIC          0x4D494341U /* "MICA" */
#define MICA_SETTINGS_VER           3U
#define MICA_SETTINGS_V2_VER        2U
#define MICA_SETTINGS_V1_VER        1U
#define MICA_SCHEDULES_VER          1U

static inline uint32_t mica_fnv1a_32(const void *data, uint32_t len) {
  const uint8_t *p = (const uint8_t *)data;
  uint32_t h = 2166136261U;
  for (uint32_t i = 0; i < len; ++i) {
    h ^= (uint32_t)p[i];
    h *= 16777619U;
  }
  return h;
}
