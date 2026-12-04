'use strict';

// Shared v0.4.0 wire protocol constants (mirrored in app/src/c/core/protocol.h).
exports.SCHEMA_VERSION = '4';

exports.CFG_FLAG = {
    STT_READY: 1 << 0,
    QUIET_LISTEN: 1 << 1,
    CONFIRM_TRANSCRIPTS: 1 << 2,
    LOCATION_ENABLED: 1 << 3,
    CODEC_ULAW: 1 << 4
};

exports.QUIET_REQ = {
    PROBE: 0,
    START: 1,
    STOP: 2
};

exports.VOICE_CODEC = {
    ADPCM_8K: 8000,
    ULAW_8K: 8001
};

exports.CARD_TYPE = {
    WEATHER: 1,
    TIMER: 2,
    CLARIFY: 3
};

exports.SCHED_OP = {
    SET: 1,
    DELETE: 2,
    LIST: 3,
    CLEAR_KIND: 4
};

exports.SCHED_KIND = {
    ALARM: 1,
    TIMER: 2,
    REMINDER: 3
};
