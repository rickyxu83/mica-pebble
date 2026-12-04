'use strict';

var config = require('../core/config');
var diagnostics = require('../core/diagnostics');
var http = require('../core/http');

var MAX_RING = 3;
var MAX_CLAY_WAV_BYTES = 180000; // ~11 s @ 8kHz mono WAV safely fits Clay userData
var B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

var s_ring = [];

function base64Encode(bytes) {
    var out = '';
    var len = bytes.length;
    for (var i = 0; i < len; i += 3) {
        var b0 = bytes[i];
        var b1 = (i + 1 < len) ? bytes[i + 1] : 0;
        var b2 = (i + 2 < len) ? bytes[i + 2] : 0;
        var trip = (b0 << 16) | (b1 << 8) | b2;
        out += B64_CHARS[(trip >> 18) & 63];
        out += B64_CHARS[(trip >> 12) & 63];
        out += (i + 1 < len) ? B64_CHARS[(trip >> 6) & 63] : '=';
        out += (i + 2 < len) ? B64_CHARS[trip & 63] : '=';
    }
    return out;
}

function utf8ToBytes(str) {
    var bytes = [];
    for (var i = 0; i < str.length; i++) {
        var c = str.charCodeAt(i);
        if (c < 0x80) {
            bytes.push(c);
        } else if (c < 0x800) {
            bytes.push(0xC0 | (c >> 6), 0x80 | (c & 0x3F));
        } else {
            bytes.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 0x3F), 0x80 | (c & 0x3F));
        }
    }
    return new Uint8Array(bytes);
}

function isEnabled() {
    var v = config.get('forensic_enabled', false);
    return v === true || v === 1 || v === '1' || v === 'true';
}

function getUploadUrl() {
    return String(config.get('forensic_upload_url', '') || '').replace(/^\s+|\s+$/g, '');
}

function capture(wavBytes, meta, opts) {
    if (!isEnabled() || !wavBytes) {
        return null;
    }
    var b64 = wavBytes.length <= MAX_CLAY_WAV_BYTES ? base64Encode(wavBytes) : '';
    var record = {
        meta: Object.assign({}, meta),
        wavBytesLen: wavBytes.length,
        wavBase64: b64
    };
    s_ring.push(record);
    if (s_ring.length > MAX_RING) {
        s_ring.shift();
    }
    diagnostics.record('stt_forensic',
        'r=' + meta.round + ' wavMs=' + meta.wavMs + ' ratio=' + meta.ratio +
        ' miss=' + (meta.missingSeqs ? meta.missingSeqs.length : 0) +
        ' rms=' + meta.rmsDb + ' peak=' + meta.peak + ' clip=' + meta.clippedSamples);

    var uploadUrl = getUploadUrl();
    if (uploadUrl) {
        var metaHeader = base64Encode(utf8ToBytes(JSON.stringify(record.meta)));
        http.request({
            method: 'POST',
            url: uploadUrl,
            headers: {
                'Content-Type': 'audio/wav',
                'X-Mica-Meta': metaHeader
            },
            body: wavBytes.buffer.slice(wavBytes.byteOffset, wavBytes.byteOffset + wavBytes.byteLength),
            timeoutMs: 8000,
            maxAttempts: 1,
            XMLHttpRequest: opts && opts.XMLHttpRequest
        }, function(err) {
            if (err) {
                diagnostics.record('forensic_tx_err', String(err.message || err.kind));
            } else {
                diagnostics.record('forensic_tx_ok', 'r=' + meta.round);
            }
        });
    }
    return record;
}

function updateLatestResult(roundId, patch) {
    for (var i = s_ring.length - 1; i >= 0; i--) {
        if (s_ring[i].meta && s_ring[i].meta.round === roundId) {
            var keys = Object.keys(patch || {});
            for (var k = 0; k < keys.length; k++) {
                s_ring[i].meta[keys[k]] = patch[keys[k]];
            }
            return s_ring[i];
        }
    }
    return null;
}

function getClayPayload() {
    if (s_ring.length === 0) {
        return { count: 0, latest: null, history: [] };
    }
    var latest = s_ring[s_ring.length - 1];
    var history = [];
    for (var i = 0; i < s_ring.length; i++) {
        history.push(s_ring[i].meta);
    }
    return {
        count: s_ring.length,
        latest: {
            meta: latest.meta,
            wavBytesLen: latest.wavBytesLen,
            wavBase64: latest.wavBase64
        },
        history: history
    };
}

function clear() {
    s_ring = [];
}

exports.MAX_RING = MAX_RING;
exports.base64Encode = base64Encode;
exports.isEnabled = isEnabled;
exports.capture = capture;
exports.updateLatestResult = updateLatestResult;
exports.getClayPayload = getClayPayload;
exports.clear = clear;
