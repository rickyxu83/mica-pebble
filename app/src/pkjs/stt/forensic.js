'use strict';

var config = require('../core/config');
var diagnostics = require('../core/diagnostics');
var http = require('../core/http');
var store = require('../core/store');

var MAX_RING = 3;
var MAX_CLAY_WAV_BYTES = 128000; // ~8.0 s @ 8kHz mono WAV safely fits localStorage + Clay data URI (LAN upload has no cap)
var LATEST_KEY = 'mica.forensic.latest';
var HISTORY_KEY = 'mica.forensic.history';
var B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

var s_ring = [];
var s_loaded = false;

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

function ensureLoaded() {
    if (s_loaded) {
        return;
    }
    s_loaded = true;
    var hist = store.getJson(HISTORY_KEY, null);
    var latest = store.getJson(LATEST_KEY, null);
    var rebuilt = [];
    if (Array.isArray(hist)) {
        for (var i = 0; i < hist.length; i++) {
            if (hist[i] && typeof hist[i] === 'object') {
                rebuilt.push({
                    meta: hist[i],
                    wavBytesLen: 0,
                    wavBase64: ''
                });
            }
        }
    }
    if (latest && latest.meta) {
        var matched = false;
        for (var j = rebuilt.length - 1; j >= 0; j--) {
            if (rebuilt[j].meta.round === latest.meta.round &&
                rebuilt[j].meta.ts === latest.meta.ts) {
                rebuilt[j] = {
                    meta: latest.meta,
                    wavBytesLen: latest.wavBytesLen || 0,
                    wavBase64: latest.wavBase64 || ''
                };
                matched = true;
                break;
            }
        }
        if (!matched) {
            rebuilt.push({
                meta: latest.meta,
                wavBytesLen: latest.wavBytesLen || 0,
                wavBase64: latest.wavBase64 || ''
            });
        }
    }
    if (rebuilt.length > MAX_RING) {
        rebuilt = rebuilt.slice(rebuilt.length - MAX_RING);
    }
    s_ring = rebuilt;
}

function persistRing() {
    if (s_ring.length === 0) {
        store.remove(LATEST_KEY);
        store.remove(HISTORY_KEY);
        return;
    }
    var history = [];
    for (var i = 0; i < s_ring.length; i++) {
        history.push(s_ring[i].meta);
    }
    store.setJson(HISTORY_KEY, history);

    var latest = s_ring[s_ring.length - 1];
    var full = {
        meta: latest.meta,
        wavBytesLen: latest.wavBytesLen || 0,
        wavBase64: latest.wavBase64 || ''
    };
    store.setJson(LATEST_KEY, full);
    // Verify storage accepted full WAV (in case tight WebView localStorage quota threw);
    // if rejected, persist metadata-only so the round summary still survives PKJS restarts.
    if (full.wavBase64 && typeof localStorage !== 'undefined' && localStorage !== null) {
        try {
            var storedRaw = localStorage.getItem(LATEST_KEY);
            if (!storedRaw || storedRaw.indexOf(full.wavBase64.slice(0, 16)) < 0) {
                store.setJson(LATEST_KEY, {
                    meta: latest.meta,
                    wavBytesLen: latest.wavBytesLen || 0,
                    wavBase64: ''
                });
            }
        } catch (e) {
            // Best effort.
        }
    }
}

function capture(wavBytes, meta, opts) {
    if (!isEnabled() || !wavBytes) {
        return null;
    }
    ensureLoaded();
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
    persistRing();

    diagnostics.record('stt_forensic',
        'r=' + meta.round + ' wavMs=' + meta.wavMs + ' ratio=' + meta.ratio +
        ' miss=' + (meta.missingSeqs ? meta.missingSeqs.length : 0) +
        ' rms=' + meta.rmsDb + ' peak=' + meta.peak + ' clip=' + meta.clippedSamples +
        ' snr=' + (meta.snrDb || 0) + ' sp=' + (meta.speechPct || 0) + '%');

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
    ensureLoaded();
    for (var i = s_ring.length - 1; i >= 0; i--) {
        if (s_ring[i].meta && s_ring[i].meta.round === roundId) {
            var keys = Object.keys(patch || {});
            for (var k = 0; k < keys.length; k++) {
                s_ring[i].meta[keys[k]] = patch[keys[k]];
            }
            persistRing();
            return s_ring[i];
        }
    }
    return null;
}

function getClayPayload() {
    ensureLoaded();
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
    s_loaded = true;
    store.remove(LATEST_KEY);
    store.remove(HISTORY_KEY);
}

function _resetRamForTest() {
    s_ring = [];
    s_loaded = false;
}

exports.MAX_RING = MAX_RING;
exports.LATEST_KEY = LATEST_KEY;
exports.HISTORY_KEY = HISTORY_KEY;
exports.base64Encode = base64Encode;
exports.isEnabled = isEnabled;
exports.capture = capture;
exports.updateLatestResult = updateLatestResult;
exports.getClayPayload = getClayPayload;
exports.clear = clear;
exports._resetRamForTest = _resetRamForTest;
