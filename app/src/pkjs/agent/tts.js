/**
 * Copyright 2026 Mica contributors.
 * Licensed under the Apache License, Version 2.0.
 *
 * Experimental phone-side TTS -> Watch Speaker PCM output (SDK 4.44+):
 * Fetches short confirmation speech from an OpenAI-compatible /v1/audio/speech
 * endpoint (raw PCM or WAV), downsamples to 8 kHz 8-bit signed mono PCM, and
 * streams chunks via AppMessage (AUDIO_OUT_START / AUDIO_OUT_CHUNK / AUDIO_OUT_END).
 * Watch side respects speaker_is_muted().
 */

'use strict';

var config = require('../config');
var diagnostics = require('./diagnostics');

var TARGET_RATE = 8000;
var DEFAULT_PCM_RATE = 24000; // OpenAI /v1/audio/speech response_format:"pcm" is 24kHz 16-bit LE mono
var MAX_OUTPUT_BYTES = TARGET_RATE * 3; // Cap at 3s (24 KB) for short confirmations
var CHUNK_BYTES = 640; // 80 ms of 8 kHz 8-bit PCM per AppMessage
var CHUNK_PACE_MS = 25;
var REQUEST_TIMEOUT_MS = 12000;

var s_activeXhr = null;
var s_streamSeq = 0;

function resolveTtsEndpointUrl(baseUrl) {
    var trimmed = String(baseUrl || '').replace(/^\s+|\s+$/g, '').replace(/\/+$/, '');
    if (!trimmed) {
        return '';
    }
    if (/\/(audio\/speech|speech)$/.test(trimmed)) {
        return trimmed;
    }
    return trimmed + '/audio/speech';
}

function readUint16LE(bytes, off) {
    return bytes[off] | (bytes[off + 1] << 8);
}

function readUint32LE(bytes, off) {
    return (bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16) | (bytes[off + 3] << 24)) >>> 0;
}

/**
 * Converts raw 16-bit signed LE PCM (default 24 kHz mono) or RIFF/WAVE bytes
 * into 8 kHz 8-bit signed mono PCM (stored as unsigned byte values 0..255 for AppMessage).
 */
function downsampleTo8k8bit(inputBuffer, defaultSampleRate) {
    var bytes = inputBuffer instanceof Uint8Array
        ? inputBuffer
        : new Uint8Array(inputBuffer || new ArrayBuffer(0));
    if (bytes.length < 2) {
        return new Uint8Array(0);
    }

    var srcRate = defaultSampleRate || DEFAULT_PCM_RATE;
    var channels = 1;
    var bitsPerSample = 16;
    var dataOffset = 0;
    var dataLength = bytes.length;

    // Auto-detect WAV header if server returned WAV despite requesting PCM.
    if (bytes.length >= 44 &&
        bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
        bytes[8] === 0x57 && bytes[9] === 0x41 && bytes[10] === 0x56 && bytes[11] === 0x45) {
        var pos = 12;
        while (pos + 8 <= bytes.length) {
            var id = String.fromCharCode(bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]);
            var sz = readUint32LE(bytes, pos + 4);
            if (id === 'fmt ' && pos + 24 <= bytes.length) {
                channels = readUint16LE(bytes, pos + 10) || 1;
                srcRate = readUint32LE(bytes, pos + 12) || srcRate;
                bitsPerSample = readUint16LE(bytes, pos + 22) || 16;
            } else if (id === 'data') {
                dataOffset = pos + 8;
                dataLength = Math.min(sz, bytes.length - dataOffset);
                break;
            }
            pos += 8 + sz + (sz & 1);
        }
    }

    var bytesPerSample = bitsPerSample === 8 ? 1 : 2;
    var frameStride = bytesPerSample * channels;
    var totalSrcFrames = Math.floor(dataLength / frameStride);
    if (totalSrcFrames <= 0) {
        return new Uint8Array(0);
    }

    var ratio = srcRate / TARGET_RATE;
    var outFrames = Math.min(MAX_OUTPUT_BYTES, Math.max(1, Math.floor(totalSrcFrames / ratio)));
    var out = new Uint8Array(outFrames);

    for (var i = 0; i < outFrames; i++) {
        var srcIndex = Math.min(totalSrcFrames - 1, Math.floor(i * ratio));
        var bytePos = dataOffset + srcIndex * frameStride;
        var sample8;
        if (bitsPerSample === 8) {
            // WAV 8-bit PCM is unsigned [0,255]; convert to signed [-128,127].
            sample8 = (bytes[bytePos] - 128) & 0xFF;
        } else {
            // 16-bit signed LE: high byte IS signed 8-bit sample.
            sample8 = bytes[bytePos + 1] & 0xFF;
        }
        out[i] = sample8;
    }
    return out;
}

function streamPcmToWatch(pcm8k8bit, options, callback) {
    options = options || {};
    var pebbleObj = options.pebble || (typeof Pebble !== 'undefined' ? Pebble : null);
    if (!pebbleObj || typeof pebbleObj.sendAppMessage !== 'function') {
        if (callback) callback(new Error('Pebble.sendAppMessage unavailable'));
        return;
    }
    if (!pcm8k8bit || pcm8k8bit.length === 0) {
        if (callback) callback(new Error('Empty PCM buffer'));
        return;
    }

    var seq = ++s_streamSeq;
    var offset = 0;
    var paceMs = options.paceMs !== undefined ? options.paceMs : CHUNK_PACE_MS;

    function finish(err) {
        if (callback) {
            var cb = callback;
            callback = null;
            cb(err || null);
        }
    }

    function sendNextChunk() {
        if (seq !== s_streamSeq) {
            finish(new Error('Superseded'));
            return;
        }
        if (offset >= pcm8k8bit.length) {
            pebbleObj.sendAppMessage({AUDIO_OUT_END: 1}, function() {
                finish(null);
            }, function() {
                finish(new Error('AUDIO_OUT_END failed'));
            });
            return;
        }
        var end = Math.min(offset + CHUNK_BYTES, pcm8k8bit.length);
        var slice = [];
        for (var i = offset; i < end; i++) {
            slice.push(pcm8k8bit[i]);
        }
        offset = end;
        pebbleObj.sendAppMessage({AUDIO_OUT_CHUNK: slice}, function() {
            if (paceMs > 0) {
                setTimeout(sendNextChunk, paceMs);
            } else {
                sendNextChunk();
            }
        }, function() {
            pebbleObj.sendAppMessage({AUDIO_OUT_END: 1});
            finish(new Error('AUDIO_OUT_CHUNK failed'));
        });
    }

    pebbleObj.sendAppMessage({AUDIO_OUT_START: options.volume || 85}, sendNextChunk, function() {
        finish(new Error('AUDIO_OUT_START failed'));
    });
}

function speakConfirmation(text, options, callback) {
    if (typeof options === 'function') {
        callback = options;
        options = {};
    }
    options = options || {};
    var endpoint = resolveTtsEndpointUrl(options.baseUrl !== undefined ? options.baseUrl : config.getTtsBaseUrl());
    if (!endpoint || !text) {
        if (callback) callback(null, false);
        return;
    }
    var XhrCtor = options.XMLHttpRequest || (typeof XMLHttpRequest !== 'undefined' ? XMLHttpRequest : null);
    if (!XhrCtor) {
        if (callback) callback(new Error('XMLHttpRequest unavailable'), false);
        return;
    }

    if (s_activeXhr) {
        try {
            s_activeXhr.abort();
        } catch (e) {
            // Ignore abort errors.
        }
        s_activeXhr = null;
    }

    var apiKey = options.apiKey !== undefined ? options.apiKey : config.getTtsApiKey();
    var model = options.model !== undefined ? options.model : config.getTtsModel();
    var voice = options.voice !== undefined ? options.voice : config.getTtsVoice();
    var shortText = String(text).replace(/[\r\n]+/g, ' ').substring(0, 80);

    var xhr = new XhrCtor();
    s_activeXhr = xhr;
    xhr.open('POST', endpoint, true);
    xhr.responseType = 'arraybuffer';
    xhr.timeout = options.timeoutMs || REQUEST_TIMEOUT_MS;
    xhr.setRequestHeader('Content-Type', 'application/json');
    if (apiKey) {
        xhr.setRequestHeader('Authorization', 'Bearer ' + apiKey);
    }
    xhr.onload = function() {
        if (s_activeXhr === xhr) {
            s_activeXhr = null;
        }
        if (xhr.status >= 200 && xhr.status < 300 && xhr.response) {
            var pcm = downsampleTo8k8bit(xhr.response, options.sourceSampleRate || DEFAULT_PCM_RATE);
            if (pcm.length === 0) {
                if (callback) callback(new Error('Empty TTS audio'), false);
                return;
            }
            diagnostics.record('tts_stream', pcm.length + 'B');
            streamPcmToWatch(pcm, options, function(err) {
                if (err) {
                    diagnostics.record('tts_error', err.message);
                }
                if (callback) callback(err, !err);
            });
        } else {
            var err = new Error('TTS HTTP ' + xhr.status);
            diagnostics.record('tts_error', err.message);
            if (callback) callback(err, false);
        }
    };
    xhr.onerror = function() {
        if (s_activeXhr === xhr) {
            s_activeXhr = null;
        }
        diagnostics.record('tts_error', 'network error');
        if (callback) callback(new Error('TTS network error'), false);
    };
    xhr.ontimeout = function() {
        if (s_activeXhr === xhr) {
            s_activeXhr = null;
        }
        diagnostics.record('tts_error', 'timeout');
        if (callback) callback(new Error('TTS timeout'), false);
    };
    xhr.send(JSON.stringify({
        model: model,
        voice: voice,
        input: shortText,
        response_format: 'pcm'
    }));
}

exports.resolveTtsEndpointUrl = resolveTtsEndpointUrl;
exports.downsampleTo8k8bit = downsampleTo8k8bit;
exports.streamPcmToWatch = streamPcmToWatch;
exports.speakConfirmation = speakConfirmation;
