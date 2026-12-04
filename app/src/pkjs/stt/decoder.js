'use strict';

var protocol = require('../core/protocol');

var HDR_BYTES = 6;

var IMA_INDEX_TABLE = [
    -1, -1, -1, -1, 2, 4, 6, 8,
    -1, -1, -1, -1, 2, 4, 6, 8
];

var IMA_STEP_TABLE = [
    7, 8, 9, 10, 11, 12, 13, 14, 16, 17,
    19, 21, 23, 25, 28, 31, 34, 37, 41, 45,
    50, 55, 60, 66, 73, 80, 88, 97, 107, 118,
    130, 143, 157, 173, 190, 209, 230, 253, 279, 307,
    337, 371, 408, 449, 494, 544, 598, 658, 724, 796,
    876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066,
    2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358,
    5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899,
    15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767
];

function toUint8Array(raw) {
    if (!raw) return null;
    if (raw instanceof Uint8Array) return raw;
    if (Array.isArray(raw)) return new Uint8Array(raw);
    if (raw.buffer && typeof raw.byteLength === 'number') {
        return new Uint8Array(raw.buffer, raw.byteOffset || 0, raw.byteLength);
    }
    return null;
}

function crc8(bytes, start, len, init) {
    var crc = init || 0;
    for (var i = 0; i < len; i++) {
        crc ^= bytes[start + i];
        for (var b = 0; b < 8; b++) {
            crc = (crc & 0x80) ? (((crc << 1) ^ 0x07) & 0xFF) : ((crc << 1) & 0xFF);
        }
    }
    return crc;
}

function verifyPacketCrc(view) {
    var c = crc8(view, 0, 5, 0);
    c = crc8(view, HDR_BYTES, view.length - HDR_BYTES, c);
    return c === view[5];
}

function decodeUlawByte(u) {
    var inv = (~u) & 0xFF;
    var sign = inv & 0x80;
    var exp = (inv >> 4) & 0x07;
    var mant = inv & 0x0F;
    var mag = (((mant << 3) + 0x84) << exp) - 0x84;
    return sign ? -mag : mag;
}

/**
 * Decodes one 6-byte-header wire chunk from `mic_capture_tx.c`.
 * Returns { seq, pred, idx, crcOk, samples: Int16Array } or null if malformed.
 */
function decodePacket(rawBytes, codecTag) {
    var view = toUint8Array(rawBytes);
    if (!view || view.length <= HDR_BYTES) {
        return null;
    }
    var seq = view[0] | (view[1] << 8);
    var pred = view[2] | (view[3] << 8);
    if (pred >= 0x8000) pred -= 0x10000;
    var idx = view[4];
    if (idx > 88) idx = 88;
    var crcOk = verifyPacketCrc(view);
    if (!crcOk) {
        return { seq: seq, pred: pred, idx: idx, crcOk: false, samples: null };
    }

    var payloadLen = view.length - HDR_BYTES;
    if (codecTag === protocol.VOICE_CODEC.ULAW_8K) {
        var outU = new Int16Array(payloadLen);
        for (var u = 0; u < payloadLen; u++) {
            outU[u] = decodeUlawByte(view[HDR_BYTES + u]);
        }
        return { seq: seq, pred: 0, idx: 0, crcOk: true, samples: outU };
    }

    // Default: 4-bit IMA-ADPCM (2 samples per byte, low nibble first)
    var outA = new Int16Array(payloadLen * 2);
    var outPos = 0;
    var curPred = pred;
    var curIdx = idx;

    function stepNibble(n) {
        var step = IMA_STEP_TABLE[curIdx];
        var diff = step >> 3;
        if (n & 4) diff += step;
        if (n & 2) diff += (step >> 1);
        if (n & 1) diff += (step >> 2);
        curPred = (n & 8) ? (curPred - diff) : (curPred + diff);
        if (curPred > 32767) curPred = 32767;
        else if (curPred < -32768) curPred = -32768;
        curIdx += IMA_INDEX_TABLE[n & 0x0F];
        if (curIdx < 0) curIdx = 0;
        else if (curIdx > 88) curIdx = 88;
        outA[outPos++] = curPred;
    }

    for (var i = HDR_BYTES; i < view.length; i++) {
        var b = view[i];
        stepNibble(b & 0x0F);
        stepNibble((b >> 4) & 0x0F);
    }
    return { seq: seq, pred: pred, idx: idx, crcOk: true, samples: outA };
}

exports.HDR_BYTES = HDR_BYTES;
exports.crc8 = crc8;
exports.decodeUlawByte = decodeUlawByte;
exports.decodePacket = decodePacket;
