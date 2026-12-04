#pragma once

#include <stdint.h>

// Shared v0.4.0 wire protocol constants (mirrored in app/src/pkjs/core/protocol.js).

// CFG_FLAGS bitmask
#define MICA_CFG_FLAG_STT_READY          (1U << 0)
#define MICA_CFG_FLAG_QUIET_LISTEN       (1U << 1)
#define MICA_CFG_FLAG_CONFIRM_TRANSCRIPTS (1U << 2)
#define MICA_CFG_FLAG_LOCATION_ENABLED   (1U << 3)
#define MICA_CFG_FLAG_CODEC_ULAW         (1U << 4)

// SYS_QUIET_REQ values
#define MICA_QUIET_REQ_PROBE   0U
#define MICA_QUIET_REQ_START   1U
#define MICA_QUIET_REQ_STOP    2U

// VOICE_START codec tags
#define MICA_VOICE_CODEC_ADPCM_8K  8000U
#define MICA_VOICE_CODEC_ULAW_8K   8001U

// CARD_TYPE values
#define MICA_CARD_WEATHER   1U
#define MICA_CARD_TIMER     2U
#define MICA_CARD_CLARIFY   3U

// SCHED_OP values
#define MICA_SCHED_OP_SET         1U
#define MICA_SCHED_OP_DELETE      2U
#define MICA_SCHED_OP_LIST        3U
#define MICA_SCHED_OP_CLEAR_KIND  4U

// SCHED_KIND values
#define MICA_SCHED_KIND_ALARM     1U
#define MICA_SCHED_KIND_TIMER     2U
#define MICA_SCHED_KIND_REMINDER  3U
