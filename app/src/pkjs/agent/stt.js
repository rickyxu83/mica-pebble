/**
 * Copyright 2026 Mica contributors.
 * Licensed under the Apache License, Version 2.0.
 *
 * Raw watch-microphone audio pipeline (SDK 4.44+):
 * Receives 16 kHz 16-bit mono signed little-endian PCM chunks from
 * Pebble `audiostreamstart` / `audiostream` / `audiostreamstop` events,
 * wraps them in a WAV container, and POSTs them to a user-configured
 * transcription endpoint:
 *
 *   - Whisper-compatible `/audio/transcriptions` (OpenAI, Groq,
 *     SiliconFlow SenseVoice, LAN Faster-Whisper, ...) via multipart.
 *   - Google Gemini `generateContent` with inline base64 audio, reusing
 *     the chat Gemini key when no dedicated STT key is set.
 *
 * Quality of life built in:
 *   - A prompt/hotword hint (configurable, defaults to the local-intent
 *     vocabulary) is sent to Whisper-compatible endpoints, and folded
 *     into the Gemini instruction, to bias recognition towards the
 *     assistant's command words.
 *   - Energy-based VAD: a round with no speech at all skips the upload
 *     (no Whisper hallucinations on silence) and leading/trailing
 *     silence chunks are trimmed before encoding.
 *   - Auto-endpointing: after speech followed by ~1.2 s of silence the
 *     phone sends STT_END so the watch finishes recording early.
 *   - One automatic retry on network errors / timeouts / HTTP 5xx
 *     before falling back to system Dictation.
 *
 * Keys stay on the phone; on any failure or empty transcript, notifies
 * the watch with `STT_FALLBACK: 1` so it falls back to system Dictation.
 */

'use strict';

var config = require('../config');
var diagnostics = require('./diagnostics');
var messageQueue = require('../lib/message_queue').Queue;

var DEFAULT_SAMPLE_RATE = 16000;
var MAX_AUDIO_BYTES = 16000 * 2 * 16; // 16 s of 16 kHz 16-bit mono PCM (~512 KB)
var MIN_AUDIO_BYTES = 1600;           // 50 ms minimum
// Per-attempt ceiling. Two attempts (initial + one retry at
// RETRY_DELAY_MS) always settle well inside the watch's 30 s backstop.
var REQUEST_TIMEOUT_MS = 12000;
var RETRY_DELAY_MS = 800;
var MAX_RESULT_CHARS = 480;
var LEVEL_SEND_INTERVAL_MS = 260;
var LEVEL_KEEPALIVE_MS = 650;
var LEVEL_MIN_DELTA = 18;
var LEVEL_INFLIGHT_TIMEOUT_MS = 500;
var LEVEL_DIGITAL_SILENCE_RMS = 0.0002; // ~-74 dBFS (<7 LSBs of 16-bit PCM)
var LEVEL_DEFAULT_FLOOR_DB = -58;
var LEVEL_SNR_GATE_DB = 3.0;
var LEVEL_SNR_SPAN_DB = 20.0;
// VAD / auto-endpointing: only after this much speech (6 chunks ~390 ms)
// does a trailing silence of ENDPOINT_SILENCE_MS end the round early. Both
// thresholds are deliberately conservative so natural pauses inside a
// sentence never cut the utterance short. When disabled the user finishes
// with a tap or the 15 s cap instead.
var ENDPOINT_MIN_SPEECH_CHUNKS = 6;
var ENDPOINT_SILENCE_MS = 3000;
// Excess dead-silence trimmer: keeps >= 2 chunks (~320 ms @ 8 kHz ADPCM) of
// padding before the first speech chunk and after the last speech chunk, and
// NEVER trims internal pauses (e.g. between digits "1 2 3 4 5 6 7 8") or short
// recordings (<= 6 chunks). Kept alongside legacy trimChunksToSpeech for tests.
var TRIM_PAD_CHUNKS = 0;
var TRIM_GATE_SLACK_DB = 1.5;
var EXCESS_SILENCE_PAD_CHUNKS = 2;
var EXCESS_SILENCE_MIN_CHUNKS = 7;
// Phone-side linear AGC before WAV upload: Pebble wrist MEMS speech often sits
// at -35..-42 dBFS RMS even after watch-side +12 dB preamp; monotone/paused
// short utterances ("测试测试", "12345678") can fall under Whisper's VAD /
// no_speech_prob floor. Soft peak normalization lifts quiet speech into the
// -20..-14 dBFS sweet spot with zero clipping and a hard noise-floor ceiling.
var NORM_TARGET_PEAK = 22000;
var NORM_MIN_PEAK = 80;
var NORM_MAX_GAIN = 10.0;
var NORM_MAX_FLOOR_DB = -28.0;
var GEMINI_DEFAULT_MODEL = 'gemini-3.1-flash-lite';

var DEFAULT_PROMPT_ZH = '普通话语音转写，含数字、时间与常用指令：闹钟、计时器、倒计时、番茄钟、找手机、切歌、暂停、天气、今日简报、提醒。';
var DEFAULT_PROMPT_EN = 'Voice transcription including numbers, times, and commands: alarm, timer, countdown, pomodoro, find my phone, next track, pause, weather, daily brief, reminder.';
var LANGUAGE_NAMES = {
    zh: 'Chinese', en: 'English', ja: 'Japanese', ko: 'Korean',
    yue: 'Cantonese', de: 'German', fr: 'French', es: 'Spanish'
};
var B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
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

var s_attached = false;
var s_activeXhr = null;
var s_retryTimer = null;
var s_levelInFlight = false;
var s_levelInFlightSince = 0;
var s_round = 0;      // Increments on every audiostreamstart; echoed to the
                      // watch in STT_RESULT / STT_FALLBACK / STT_END so it
                      // can drop messages that belong to a dead round.
var s_generation = 0; // Increments on every stream start and every cancel;
                      // transcription callbacks captured by an older
                      // generation are inert.
var s_state = {
    active: false,
    ignored: false,
    cancelled: false,
    sampleRate: DEFAULT_SAMPLE_RATE,
    chunks: [],
    chunkDb: [],
    totalBytes: 0,
    noiseFloorDb: null,
    speechPeakDb: null,
    windowSumSq: 0,
    windowSamples: 0,
    lastLevelSent: 0,
    lastLevelSentAt: 0,
    speechChunks: 0,
    lastSpeechMs: 0,
    endpointSent: false,
    // Step-1 diagnostic telemetry (timing, chunk shape, PCM health)
    startMs: 0,
    firstChunkMs: 0,
    lastChunkMs: 0,
    minChunkB: 0,
    maxChunkB: 0,
    maxGapMs: 0,
    gapOver300: 0,
    dataKind: '',
    peakSample: 0,
    maxChunkDb: null,
    minChunkDb: null,
    zeroSamples: 0,
    totalSamples: 0,
    firstBytesHex: '',
    levelPacketsSent: 0,
    captureMode: 'stream',
    capExpectedSeq: 0,
    capFirstSeq: -1,
    capLastSeq: -1,
    capMissing: 0,
    capMissingList: [],
    capDupes: 0,
    capOutOfOrder: 0,
    capDecodeFail: 0,
    capStaleDrops: 0,
    capFirstHdr: '',
    capLastHdr: '',
    clippedSamples: 0,
    chunkSpeechFlags: []
};

function isLevelTelemetryEnabled() {
    try {
        return !!config.getSetting('STT_LEVEL_ENABLED', true);
    } catch (e) {
        return true;
    }
}

function describeAudioData(data) {
    if (!data) {
        return 'null';
    }
    if (typeof Uint8Array !== 'undefined' && data instanceof Uint8Array) {
        return 'Uint8Array(' + data.length + ')';
    }
    if (typeof Int16Array !== 'undefined' && data instanceof Int16Array) {
        return 'Int16Array(' + data.length + ')';
    }
    if (typeof ArrayBuffer !== 'undefined') {
        if (data instanceof ArrayBuffer) {
            return 'ArrayBuffer(' + data.byteLength + ')';
        }
        if (ArrayBuffer.isView && ArrayBuffer.isView(data)) {
            var cname = data.constructor && data.constructor.name ? data.constructor.name : 'View';
            return cname + '(' + data.byteLength + 'B)';
        }
    }
    if (Array.isArray(data)) {
        var lo = Infinity;
        var hi = -Infinity;
        var limit = data.length < 64 ? data.length : 64;
        for (var i = 0; i < limit; i++) {
            var v = data[i];
            if (v < lo) lo = v;
            if (v > hi) hi = v;
        }
        return 'Array(' + data.length + ',' + lo + '..' + hi + ')';
    }
    return typeof data;
}

function bytesToHex(bytes, maxLen) {
    if (!bytes || bytes.length === 0) {
        return '-';
    }
    var n = bytes.length < maxLen ? bytes.length : maxLen;
    var out = [];
    for (var i = 0; i < n; i++) {
        var h = bytes[i].toString(16);
        out.push(h.length < 2 ? '0' + h : h);
    }
    return out.join('');
}

function utf8Bytes(str) {
    var out = [];
    for (var i = 0; i < str.length; i++) {
        var code = str.charCodeAt(i);
        if (code < 0x80) {
            out.push(code);
        } else if (code < 0x800) {
            out.push(0xC0 | (code >> 6));
            out.push(0x80 | (code & 0x3F));
        } else if (code >= 0xD800 && code <= 0xDBFF && i + 1 < str.length) {
            var next = str.charCodeAt(++i);
            var cp = ((code - 0xD800) << 10) + (next - 0xDC00) + 0x10000;
            out.push(0xF0 | (cp >> 18));
            out.push(0x80 | ((cp >> 12) & 0x3F));
            out.push(0x80 | ((cp >> 6) & 0x3F));
            out.push(0x80 | (cp & 0x3F));
        } else {
            out.push(0xE0 | (code >> 12));
            out.push(0x80 | ((code >> 6) & 0x3F));
            out.push(0x80 | (code & 0x3F));
        }
    }
    return new Uint8Array(out);
}

function toUint8Array(data) {
    if (!data) {
        return null;
    }
    if (data instanceof Uint8Array) {
        return data;
    }
    if (typeof ArrayBuffer !== 'undefined') {
        if (data instanceof ArrayBuffer) {
            return new Uint8Array(data);
        }
        if (ArrayBuffer.isView && ArrayBuffer.isView(data)) {
            return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        }
    }
    if (Array.isArray(data)) {
        return new Uint8Array(data);
    }
    return null;
}

function base64Encode(bytes) {
    var out = [];
    var i = 0;
    var length = bytes.length;
    for (; i + 2 < length; i += 3) {
        var n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
        out.push(B64_CHARS[(n >> 18) & 63], B64_CHARS[(n >> 12) & 63],
            B64_CHARS[(n >> 6) & 63], B64_CHARS[n & 63]);
    }
    var remaining = length - i;
    if (remaining === 1) {
        var n1 = bytes[i] << 16;
        out.push(B64_CHARS[(n1 >> 18) & 63], B64_CHARS[(n1 >> 12) & 63], '=', '=');
    } else if (remaining === 2) {
        var n2 = (bytes[i] << 16) | (bytes[i + 1] << 8);
        out.push(B64_CHARS[(n2 >> 18) & 63], B64_CHARS[(n2 >> 12) & 63],
            B64_CHARS[(n2 >> 6) & 63], '=');
    }
    return out.join('');
}

function writeAscii(view, offset, str) {
    for (var i = 0; i < str.length; i++) {
        view[offset + i] = str.charCodeAt(i) & 0xFF;
    }
}

function writeUint32LE(view, offset, value) {
    view[offset] = value & 0xFF;
    view[offset + 1] = (value >>> 8) & 0xFF;
    view[offset + 2] = (value >>> 16) & 0xFF;
    view[offset + 3] = (value >>> 24) & 0xFF;
}

function writeUint16LE(view, offset, value) {
    view[offset] = value & 0xFF;
    view[offset + 1] = (value >>> 8) & 0xFF;
}

/**
 * Wraps an array of 16-bit signed LE mono PCM byte chunks in a RIFF/WAVE header.
 */
function encodeWav(chunks, sampleRate) {
    var rate = sampleRate || DEFAULT_SAMPLE_RATE;
    var numChannels = 1;
    var bitsPerSample = 16;
    var normalized = [];
    var dataLength = 0;
    for (var i = 0; i < (chunks ? chunks.length : 0); i++) {
        var bytes = toUint8Array(chunks[i]);
        if (bytes && bytes.length > 0) {
            normalized.push(bytes);
            dataLength += bytes.length;
        }
    }
    var wav = new Uint8Array(44 + dataLength);
    var byteRate = rate * numChannels * (bitsPerSample / 8);
    var blockAlign = numChannels * (bitsPerSample / 8);

    writeAscii(wav, 0, 'RIFF');
    writeUint32LE(wav, 4, 36 + dataLength);
    writeAscii(wav, 8, 'WAVE');
    writeAscii(wav, 12, 'fmt ');
    writeUint32LE(wav, 16, 16);            // PCM fmt chunk size
    writeUint16LE(wav, 20, 1);             // AudioFormat = PCM
    writeUint16LE(wav, 22, numChannels);
    writeUint32LE(wav, 24, rate);
    writeUint32LE(wav, 28, byteRate);
    writeUint16LE(wav, 32, blockAlign);
    writeUint16LE(wav, 34, bitsPerSample);
    writeAscii(wav, 36, 'data');
    writeUint32LE(wav, 40, dataLength);

    var pos = 44;
    for (var j = 0; j < normalized.length; j++) {
        wav.set(normalized[j], pos);
        pos += normalized[j].length;
    }
    return wav;
}

/**
 * Builds a raw multipart/form-data Uint8Array payload without browser FormData/Blob.
 */
function buildMultipartBody(boundary, wavBytes, model, language, prompt) {
    var parts = [];
    function pushText(text) {
        parts.push(utf8Bytes(text));
    }
    function pushField(name, value) {
        pushText('--' + boundary + '\r\n');
        pushText('Content-Disposition: form-data; name="' + name + '"\r\n\r\n');
        pushText(String(value) + '\r\n');
    }

    pushText('--' + boundary + '\r\n');
    pushText('Content-Disposition: form-data; name="file"; filename="audio.wav"\r\n');
    pushText('Content-Type: audio/wav\r\n\r\n');
    parts.push(wavBytes);
    pushText('\r\n');

    if (model) {
        pushField('model', model);
    }
    if (language) {
        pushField('language', language);
    }
    if (prompt) {
        // Whisper-family endpoints use the prompt as a hotword/context
        // hint; servers that do not declare the field simply ignore it.
        pushField('prompt', prompt);
    }

    pushText('--' + boundary + '--\r\n');

    var totalLength = 0;
    for (var i = 0; i < parts.length; i++) {
        totalLength += parts[i].length;
    }
    var result = new Uint8Array(totalLength);
    var offset = 0;
    for (var j = 0; j < parts.length; j++) {
        result.set(parts[j], offset);
        offset += parts[j].length;
    }
    return result;
}

function resolveEndpointUrl(baseUrl) {
    var trimmed = String(baseUrl || '').replace(/^\s+|\s+$/g, '').replace(/\/+$/, '');
    if (!trimmed) {
        return '';
    }
    if (/\/(audio\/transcriptions|transcriptions|inference)$/.test(trimmed)) {
        return trimmed;
    }
    return trimmed + '/audio/transcriptions';
}

/**
 * Language hint for STT. STT_LANGUAGE setting modes:
 *   'auto'      - no hint, let the server detect (default for multi-language users)
 *   ISO code    - forced hint (e.g. 'zh', 'en')
 *   'ui'/empty  - derive from the app's UI language (legacy behaviour)
 */
function resolveUiPrimaryLanguage() {
    var code = String(config.getSetting('LANGUAGE_CODE', '') || '').replace(/^\s+|\s+$/g, '');
    if (code) {
        var primary = code.split(/[-_]/)[0].toLowerCase();
        if (/^[a-z]{2,3}$/.test(primary)) {
            return primary;
        }
    }
    // When AI reply language (LANGUAGE_CODE) is Auto ('') or unset, derive
    // from the watch UI language toggle (UI_LANGUAGE: '1'=zh default, '0'=en)
    // so Chinese users always get an explicit 'zh' hint when STT_LANGUAGE='ui'.
    var uiLang = String(config.getSetting('UI_LANGUAGE', '1'));
    return uiLang === '0' ? 'en' : 'zh';
}

function resolveLanguageHint() {
    var mode = String(config.getSetting('STT_LANGUAGE', 'ui') || 'ui')
        .replace(/^\s+|\s+$/g, '').toLowerCase();
    if (mode === 'auto') {
        return '';
    }
    if (/^[a-z]{2,3}$/.test(mode) && mode !== 'ui') {
        return mode;
    }
    return resolveUiPrimaryLanguage();
}

/**
 * Prompt/hotword hint: the user's explicit STT_PROMPT override wins;
 * otherwise a built-in vocabulary of the assistant's local-intent
 * command words in the UI language. Empty when neither applies.
 */
function resolvePromptHint() {
    var explicit = String(config.getSetting('STT_PROMPT', '') || '')
        .replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
    if (explicit) {
        return explicit.substring(0, 300);
    }
    var primary = resolveUiPrimaryLanguage();
    return primary === 'zh' ? DEFAULT_PROMPT_ZH : DEFAULT_PROMPT_EN;
}

function parseTranscriptionResponse(responseText) {
    var raw = String(responseText || '').replace(/^\s+|\s+$/g, '');
    if (!raw) {
        return '';
    }
    try {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed.text === 'string') {
            return parsed.text.replace(/^\s+|\s+$/g, '');
        }
        return '';
    } catch (e) {
        return raw;
    }
}

function parseGeminiResponse(responseText) {
    var parsed;
    try {
        parsed = JSON.parse(String(responseText || ''));
    } catch (e) {
        return '';
    }
    if (!parsed || !parsed.candidates) {
        return '';
    }
    var texts = [];
    for (var c = 0; c < parsed.candidates.length; c++) {
        var content = parsed.candidates[c] && parsed.candidates[c].content;
        var parts = content && content.parts;
        for (var p = 0; p < (parts ? parts.length : 0); p++) {
            if (typeof parts[p].text === 'string') {
                texts.push(parts[p].text);
            }
        }
    }
    return texts.join(' ').replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
}

function buildGeminiInstruction(language, prompt) {
    var text = 'Transcribe the spoken audio in this file verbatim. ' +
        'Output only the transcription text, with no commentary, labels or formatting.';
    if (language && LANGUAGE_NAMES[language]) {
        text += ' The audio is most likely in ' + LANGUAGE_NAMES[language] + '.';
    }
    if (prompt) {
        text += ' Likely vocabulary: ' + prompt + '.';
    }
    return text;
}

function resolveXhrCtor(options) {
    return options.XMLHttpRequest ||
        (typeof XMLHttpRequest !== 'undefined' ? XMLHttpRequest : null);
}

function issueRequest(xhr, opts) {
    // Shared wire logic for both transports: open, headers, JSON/multipart
    // payload, settle-once callback and the JS-side watchdog (xhr.timeout
    // is not guaranteed to fire in the PebbleKit JS runtime, and a stalled
    // connection may never produce any XHR event at all).
    var settled = false;
    var watchdog = null;
    var timeoutMs = opts.timeoutMs || REQUEST_TIMEOUT_MS;
    function finish(err, text) {
        if (settled) {
            return;
        }
        settled = true;
        if (watchdog !== null) {
            clearTimeout(watchdog);
            watchdog = null;
        }
        if (s_activeXhr === xhr) {
            s_activeXhr = null;
        }
        opts.onSettle(err, text);
    }

    xhr.open('POST', opts.url, true);
    xhr.timeout = timeoutMs;
    var headers = opts.headers || {};
    for (var name in headers) {
        if (headers.hasOwnProperty(name)) {
            xhr.setRequestHeader(name, headers[name]);
        }
    }
    xhr.onload = function() {
        if (xhr.status >= 200 && xhr.status < 300) {
            var text = opts.parseResponse(xhr.responseText);
            if (!text) {
                finish(new Error('Empty STT transcription'));
                return;
            }
            finish(null, text);
        } else {
            var err = new Error('STT HTTP ' + xhr.status);
            err.status = xhr.status;
            finish(err);
        }
    };
    xhr.onerror = function() {
        finish(new Error('STT network error'));
    };
    xhr.ontimeout = function() {
        finish(new Error('STT request timed out'));
    };
    xhr.onabort = function() {
        finish(new Error('STT request aborted'));
    };

    if (typeof setTimeout === 'function' && typeof clearTimeout === 'function') {
        watchdog = setTimeout(function() {
            watchdog = null;
            finish(new Error('STT request timed out'));
            try {
                xhr.abort();
            } catch (err) {
                // Ignore abort errors.
            }
        }, timeoutMs);
    }
    xhr.send(opts.payload);
}

function transcribeWhisper(wavBytes, options, callback) {
    var endpoint = resolveEndpointUrl(options.baseUrl);
    if (!endpoint) {
        callback(new Error('STT endpoint not configured'));
        return null;
    }
    var XhrCtor = resolveXhrCtor(options);
    if (!XhrCtor) {
        callback(new Error('XMLHttpRequest unavailable'));
        return null;
    }

    var boundary = '----MicaSttBoundary' + String(Date.now()) + String(Math.floor(Math.random() * 100000));
    var body = buildMultipartBody(boundary, wavBytes, options.model, options.language, options.prompt);

    var xhr = new XhrCtor();
    var headers = {'Content-Type': 'multipart/form-data; boundary=' + boundary};
    if (options.apiKey) {
        headers.Authorization = 'Bearer ' + options.apiKey;
    }
    var payloadBuffer = body.buffer;
    if (body.byteOffset !== 0 || body.byteLength !== body.buffer.byteLength) {
        payloadBuffer = body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength);
    }
    issueRequest(xhr, {
        url: endpoint,
        headers: headers,
        payload: payloadBuffer,
        timeoutMs: options.timeoutMs,
        parseResponse: parseTranscriptionResponse,
        onSettle: callback
    });
    return xhr;
}

function transcribeGemini(wavBytes, options, callback) {
    var baseUrl = String(options.baseUrl || '').replace(/^\s+|\s+$/g, '').replace(/\/+$/, '');
    if (!baseUrl) {
        callback(new Error('STT endpoint not configured'));
        return null;
    }
    var XhrCtor = resolveXhrCtor(options);
    if (!XhrCtor) {
        callback(new Error('XMLHttpRequest unavailable'));
        return null;
    }
    var model = options.model || GEMINI_DEFAULT_MODEL;
    var payload = utf8Bytes(JSON.stringify({
        contents: [{
            parts: [
                {inline_data: {mime_type: 'audio/wav', data: base64Encode(wavBytes)}},
                {text: buildGeminiInstruction(options.language, options.prompt)}
            ]
        }],
        generationConfig: {temperature: 0}
    }));
    var headers = {'Content-Type': 'application/json'};
    if (options.apiKey) {
        headers['x-goog-api-key'] = options.apiKey;
    }
    var xhr = new XhrCtor();
    issueRequest(xhr, {
        url: baseUrl + '/models/' + model + ':generateContent',
        headers: headers,
        payload: payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength),
        timeoutMs: options.timeoutMs,
        parseResponse: parseGeminiResponse,
        onSettle: callback
    });
    return xhr;
}

function isRetryable(err) {
    if (!err) {
        return false;
    }
    if (/aborted/i.test(err.message || '')) {
        return false;
    }
    // Network errors / timeouts (no status) and server errors are worth
    // one retry; 4xx (auth, bad request) fails deterministically.
    return err.status === undefined || err.status >= 500;
}

/**
 * Transcribes WAV bytes via the configured provider. Retries once
 * (options.maxAttempts) on retryable failures. Returns the first attempt's
 * XHR handle; s_activeXhr always tracks the currently in-flight attempt.
 */
function transcribe(wavBytes, options, callback) {
    options = options || {};
    var runtime = config.resolveSttRuntime();
    var provider = options.provider !== undefined ? options.provider : runtime.provider;
    var merged = {
        baseUrl: options.baseUrl !== undefined ? options.baseUrl : runtime.baseUrl,
        apiKey: options.apiKey !== undefined ? options.apiKey : runtime.apiKey,
        model: options.model !== undefined ? options.model : runtime.model,
        language: options.language !== undefined ? options.language : resolveLanguageHint(),
        prompt: options.prompt !== undefined ? options.prompt : resolvePromptHint(),
        timeoutMs: options.timeoutMs,
        XMLHttpRequest: options.XMLHttpRequest
    };
    diagnostics.record('stt_config',
        'provider=' + provider +
        ' host=' + (merged.baseUrl ? merged.baseUrl.replace(/^https?:\/\//, '').replace(/\/.*/, '') : '(none)') +
        ' model=' + (merged.model || '(none)') +
        ' key=' + (merged.apiKey ? 'yes' : 'no') +
        ' lang=' + (merged.language || 'auto') +
        ' promptLen=' + (merged.prompt ? merged.prompt.length : 0));
    var maxAttempts = options.maxAttempts || 1;
    var attempt = 0;
    var handle = null;

    function startAttempt() {
        attempt++;
        var transport = provider === 'gemini' ? transcribeGemini : transcribeWhisper;
        var xhr = transport(wavBytes, merged, function(err, text) {
            if (err && attempt < maxAttempts && isRetryable(err)) {
                diagnostics.record('stt_retry', err.message + ' (attempt ' + attempt + ')');
                if (typeof setTimeout === 'function') {
                    s_retryTimer = setTimeout(function() {
                        s_retryTimer = null;
                        handle = startAttempt();
                    }, RETRY_DELAY_MS);
                    return;
                }
            }
            callback(err, text);
        });
        if (xhr) {
            s_activeXhr = xhr;
        }
        return xhr;
    }

    handle = startAttempt();
    return handle;
}

function accumulatePcmEnergy(data) {
    var view = toUint8Array(data);
    if (!view || view.length < 2) {
        return {sumSq: 0, samples: 0, peak: 0, zeros: 0, clipped: 0};
    }
    var sampleCount = Math.floor(view.length / 2);
    var sumSq = 0;
    var peak = 0;
    var zeros = 0;
    var clipped = 0;
    for (var i = 0; i + 1 < view.length; i += 2) {
        var sample = view[i] | (view[i + 1] << 8);
        if (sample >= 0x8000) {
            sample -= 0x10000;
        }
        if (sample === 0) {
            zeros++;
        } else {
            var mag = sample < 0 ? -sample : sample;
            if (mag > peak) {
                peak = mag;
            }
            if (mag >= 32760) {
                clipped++;
            }
        }
        sumSq += sample * sample;
    }
    return {sumSq: sumSq, samples: sampleCount, peak: peak, zeros: zeros, clipped: clipped};
}

/**
 * Computes normalized RMS (0..1) of 16-bit signed LE mono PCM bytes.
 */
function computePcmRms(data) {
    var stats = accumulatePcmEnergy(data);
    if (stats.samples <= 0) {
        return 0;
    }
    return Math.sqrt(stats.sumSq / stats.samples) / 32768;
}

function rmsToDb(rms) {
    if (rms <= LEVEL_DIGITAL_SILENCE_RMS) {
        return null;
    }
    return 20 * Math.log(rms) / Math.LN10;
}

function mapRmsToLevel(rms, floorDb, spanDb) {
    if (rms <= LEVEL_DIGITAL_SILENCE_RMS) {
        return 0;
    }
    var db = 20 * Math.log(rms) / Math.LN10;
    var baseFloor = typeof floorDb === 'number' ? floorDb : LEVEL_DEFAULT_FLOOR_DB;
    var span = typeof spanDb === 'number' && spanDb > LEVEL_SNR_GATE_DB ? spanDb : LEVEL_SNR_SPAN_DB;
    var snrDb = db - baseFloor;
    if (snrDb <= LEVEL_SNR_GATE_DB) {
        return 0;
    }
    var normalized = (snrDb - LEVEL_SNR_GATE_DB) / (span - LEVEL_SNR_GATE_DB);
    if (normalized <= 0) {
        return 0;
    }
    if (normalized >= 1) {
        return 255;
    }
    return Math.round(normalized * 255);
}

/**
 * Maps a 16-bit signed LE mono PCM chunk to a perceptual 0..255 loudness
 * level above the given ambient noise floor (dBFS).
 */
function computePcmLevel(data, floorDb) {
    return mapRmsToLevel(computePcmRms(data), floorDb, LEVEL_SNR_SPAN_DB);
}

/**
 * Drops leading/trailing chunks below the speech gate (adaptive noise
 * floor + SNR gate - slack), keeping TRIM_PAD_CHUNKS of padding on each
 * side so word onsets and releases survive. chunkDb holds per-chunk dBFS
 * (null = digital silence). Returns the input untouched when no speech is
 * found. Never produces fewer chunks than the MIN_AUDIO_BYTES floor.
 */
function trimExcessSilence(chunks, chunkDb, floorDb, maxChunkDb, padChunks) {
    var pad = typeof padChunks === 'number' && padChunks >= 0 ? padChunks : EXCESS_SILENCE_PAD_CHUNKS;
    if (!chunks || chunks.length < EXCESS_SILENCE_MIN_CHUNKS || !chunkDb || chunkDb.length !== chunks.length) {
        return chunks || [];
    }
    var baseFloor = typeof floorDb === 'number' ? floorDb : LEVEL_DEFAULT_FLOOR_DB;
    var gate = baseFloor + LEVEL_SNR_GATE_DB;
    if (typeof maxChunkDb === 'number' && (maxChunkDb - 18.0) > gate) {
        gate = maxChunkDb - 18.0;
    }
    var first = -1;
    var last = -1;
    for (var i = 0; i < chunkDb.length; i++) {
        var db = chunkDb[i];
        if (typeof db === 'number' && db > gate) {
            if (first < 0) first = i;
            last = i;
        }
    }
    if (first < 0) {
        return chunks;
    }
    var start = Math.max(0, first - pad);
    var end = Math.min(chunks.length, last + pad + 1);
    if (start === 0 && end === chunks.length) {
        return chunks;
    }
    return chunks.slice(start, end);
}

function normalizePcmChunks(chunks, peakSample, noiseFloorDb) {
    if (!chunks || chunks.length === 0 || !peakSample || peakSample < NORM_MIN_PEAK || peakSample >= NORM_TARGET_PEAK) {
        return {chunks: chunks || [], gain: 1.0};
    }
    var gain = NORM_TARGET_PEAK / peakSample;
    if (gain > NORM_MAX_GAIN) {
        gain = NORM_MAX_GAIN;
    }
    if (typeof noiseFloorDb === 'number') {
        var maxFloorGain = Math.pow(10, (NORM_MAX_FLOOR_DB - noiseFloorDb) / 20);
        if (maxFloorGain < 1.0) {
            maxFloorGain = 1.0;
        }
        if (gain > maxFloorGain) {
            gain = maxFloorGain;
        }
    }
    if (gain < 1.15) {
        return {chunks: chunks, gain: 1.0};
    }
    var scaledChunks = [];
    for (var c = 0; c < chunks.length; c++) {
        var src = toUint8Array(chunks[c]);
        if (!src || src.length === 0) {
            continue;
        }
        var dst = new Uint8Array(src.length);
        for (var i = 0; i + 1 < src.length; i += 2) {
            var s = src[i] | (src[i + 1] << 8);
            if (s >= 0x8000) {
                s -= 0x10000;
            }
            var out = Math.round(s * gain);
            if (out > 32767) out = 32767;
            else if (out < -32768) out = -32768;
            var u = out < 0 ? (out + 0x10000) : out;
            dst[i] = u & 0xFF;
            dst[i + 1] = (u >> 8) & 0xFF;
        }
        scaledChunks.push(dst);
    }
    return {chunks: scaledChunks, gain: gain};
}

function trimChunksToSpeech(chunks, chunkDb, floorDb) {
    var threshold = (typeof floorDb === 'number' ? floorDb : LEVEL_DEFAULT_FLOOR_DB) +
        LEVEL_SNR_GATE_DB - TRIM_GATE_SLACK_DB;
    var first = -1;
    var last = -1;
    for (var i = 0; i < chunks.length; i++) {
        var db = chunkDb ? chunkDb[i] : null;
        if (typeof db === 'number' && db > threshold) {
            if (first < 0) {
                first = i;
            }
            last = i;
        }
    }
    if (first < 0) {
        return chunks;
    }
    var start = Math.max(0, first - TRIM_PAD_CHUNKS);
    var end = Math.min(chunks.length, last + TRIM_PAD_CHUNKS + 1);
    if (start === 0 && end === chunks.length) {
        return chunks;
    }
    return chunks.slice(start, end);
}

/**
 * Accumulates true RMS energy across the current 65ms window and emits
 * proportional 0..255 levels relative to the room's adaptive noise floor
 * and dynamic speech ceiling (preventing spike clipping and keeping soft,
 * normal, and loud syllables clearly distinct). VAD bookkeeping lives in
 * handleStreamData (per chunk) so it does not depend on this window's
 * emission cadence.
 */
function feedPcmLevelWindow(data, nowMs) {
    var stats = accumulatePcmEnergy(data);
    s_state.windowSumSq += stats.sumSq;
    s_state.windowSamples += stats.samples;

    var now = typeof nowMs === 'number' ? nowMs : Date.now();
    var elapsed = now - s_state.lastLevelSentAt;
    if (elapsed < LEVEL_SEND_INTERVAL_MS || s_state.windowSamples <= 0) {
        return false;
    }
    var rms = Math.sqrt(s_state.windowSumSq / s_state.windowSamples) / 32768;
    s_state.windowSumSq = 0;
    s_state.windowSamples = 0;

    var quantized = 0;
    if (rms > LEVEL_DIGITAL_SILENCE_RMS) {
        var db = 20 * Math.log(rms) / Math.LN10;
        if (s_state.noiseFloorDb === null) {
            var initFloor = db < -56 ? db : -56;
            if (initFloor < -72) {
                initFloor = -72;
            }
            s_state.noiseFloorDb = initFloor;
            s_state.speechPeakDb = initFloor + LEVEL_SNR_SPAN_DB;
        } else {
            if (db < s_state.noiseFloorDb) {
                s_state.noiseFloorDb = s_state.noiseFloorDb + (db - s_state.noiseFloorDb) * 0.35;
            } else if (db < s_state.noiseFloorDb + 5) {
                s_state.noiseFloorDb += 0.06;
            }
            var minPeak = s_state.noiseFloorDb + LEVEL_SNR_SPAN_DB;
            if (s_state.speechPeakDb === null || s_state.speechPeakDb < minPeak) {
                s_state.speechPeakDb = minPeak;
            }
            if (db > s_state.speechPeakDb) {
                s_state.speechPeakDb = s_state.speechPeakDb + (db - s_state.speechPeakDb) * 0.45;
            } else {
                s_state.speechPeakDb = Math.max(minPeak, s_state.speechPeakDb - 0.12);
            }
        }
        quantized = mapRmsToLevel(rms, s_state.noiseFloorDb, s_state.speechPeakDb - s_state.noiseFloorDb);
    }

    if (!isLevelTelemetryEnabled()) {
        return false;
    }
    if (s_levelInFlight && (now - s_levelInFlightSince >= LEVEL_INFLIGHT_TIMEOUT_MS)) {
        // Recover automatically if a BLE ACK callback was dropped while audio streamed.
        s_levelInFlight = false;
    }
    var changed = Math.abs(quantized - s_state.lastLevelSent) >= LEVEL_MIN_DELTA ||
        (quantized === 0 && s_state.lastLevelSent > 0);
    // Keep sending active non-zero levels at LEVEL_KEEPALIVE_MS so sustained
    // vowels never trigger the watch-side silence decay timer.
    var keepalive = quantized > 0 && elapsed >= LEVEL_KEEPALIVE_MS;
    if ((!changed && !keepalive) || s_levelInFlight) {
        return false;
    }
    if (typeof Pebble === 'undefined' || typeof Pebble.sendAppMessage !== 'function') {
        return false;
    }
    s_state.lastLevelSent = quantized;
    s_state.lastLevelSentAt = now;
    s_state.levelPacketsSent++;
    s_levelInFlight = true;
    s_levelInFlightSince = now;
    var round = s_round;
    try {
        Pebble.sendAppMessage(
            {STT_LEVEL: quantized, STT_ROUND: round},
            function() { s_levelInFlight = false; },
            function() { s_levelInFlight = false; }
        );
    } catch (err) {
        s_levelInFlight = false;
        return false;
    }
    return true;
}

function resetState() {
    s_state.active = false;
    s_state.ignored = false;
    s_state.cancelled = false;
    s_state.sampleRate = DEFAULT_SAMPLE_RATE;
    s_state.chunks = [];
    s_state.chunkDb = [];
    s_state.totalBytes = 0;
    s_state.noiseFloorDb = null;
    s_state.speechPeakDb = null;
    s_state.windowSumSq = 0;
    s_state.windowSamples = 0;
    s_state.lastLevelSent = 0;
    s_state.lastLevelSentAt = 0;
    s_state.speechChunks = 0;
    s_state.lastSpeechMs = 0;
    s_state.endpointSent = false;
    s_state.startMs = 0;
    s_state.firstChunkMs = 0;
    s_state.lastChunkMs = 0;
    s_state.minChunkB = 0;
    s_state.maxChunkB = 0;
    s_state.maxGapMs = 0;
    s_state.gapOver300 = 0;
    s_state.dataKind = '';
    s_state.peakSample = 0;
    s_state.maxChunkDb = null;
    s_state.minChunkDb = null;
    s_state.zeroSamples = 0;
    s_state.totalSamples = 0;
    s_state.firstBytesHex = '';
    s_state.levelPacketsSent = 0;
    s_state.captureMode = 'stream';
    s_state.capExpectedSeq = 0;
    s_state.capFirstSeq = -1;
    s_state.capLastSeq = -1;
    s_state.capMissing = 0;
    s_state.capMissingList = [];
    s_state.capDupes = 0;
    s_state.capOutOfOrder = 0;
    s_state.capDecodeFail = 0;
    s_state.capStaleDrops = 0;
    s_state.capFirstHdr = '';
    s_state.capLastHdr = '';
    s_state.clippedSamples = 0;
    s_state.chunkSpeechFlags = [];
    s_levelInFlight = false;
    s_levelInFlightSince = 0;
}

function clearRetryTimer() {
    if (s_retryTimer !== null && typeof clearTimeout === 'function') {
        clearTimeout(s_retryTimer);
    }
    s_retryTimer = null;
}

function sendFallback(round, sttDisabled) {
    var msg = {STT_FALLBACK: 1, STT_ROUND: round};
    if (sttDisabled) {
        msg.STT_ENABLED = 0;
    }
    messageQueue.enqueue(msg);
}

function handleStreamStart(e) {
    // A new round invalidates every callback captured by earlier rounds
    // BEFORE the old request is aborted: abort may deliver its callback
    // synchronously or much later, and either way it must be inert.
    s_round++;
    s_generation++;
    clearRetryTimer();
    if (s_activeXhr) {
        try {
            s_activeXhr.abort();
        } catch (err) {
            // Ignore abort errors.
        }
        s_activeXhr = null;
    }
    resetState();
    var startNow = e && typeof e.timestampMs === 'number' ? e.timestampMs : Date.now();
    s_state.active = true;
    s_state.startMs = startNow;
    s_state.lastLevelSentAt = startNow;
    s_state.sampleRate = (e && e.sampleRate) ? e.sampleRate : DEFAULT_SAMPLE_RATE;
    if (!config.isSttConfigured()) {
        s_state.ignored = true;
        diagnostics.record('stt_fallback', 'not configured');
        sendFallback(s_round, true);
        return;
    }
    diagnostics.record('stt_start',
        'rate=' + s_state.sampleRate +
        ' fmt=' + (e && e.format ? e.format : '?') +
        ' lvlTx=' + (isLevelTelemetryEnabled() ? 'on' : 'off'));
}

function handleStreamData(e) {
    if (!s_state.active || s_state.ignored || s_state.cancelled) {
        return;
    }
    var rawData = e && e.data;
    if (!s_state.dataKind && rawData) {
        s_state.dataKind = describeAudioData(rawData);
    }
    var bytes = toUint8Array(rawData);
    if (!bytes || bytes.length === 0) {
        return;
    }
    var remaining = MAX_AUDIO_BYTES - s_state.totalBytes;
    if (remaining <= 0) {
        return;
    }
    if (bytes.length > remaining) {
        bytes = bytes.subarray(0, remaining);
    }
    // Copy chunk bytes so recycled buffers cannot overwrite earlier audio.
    var copy = new Uint8Array(bytes.length);
    copy.set(bytes);
    s_state.chunks.push(copy);
    s_state.totalBytes += copy.length;

    var nowMs = e && typeof e.timestampMs === 'number' ? e.timestampMs : Date.now();
    if (s_state.firstChunkMs === 0) {
        s_state.firstChunkMs = nowMs;
        s_state.minChunkB = copy.length;
        s_state.maxChunkB = copy.length;
    } else {
        if (copy.length < s_state.minChunkB) s_state.minChunkB = copy.length;
        if (copy.length > s_state.maxChunkB) s_state.maxChunkB = copy.length;
        var gap = nowMs - s_state.lastChunkMs;
        if (gap > s_state.maxGapMs) s_state.maxGapMs = gap;
        if (gap >= 300) s_state.gapOver300++;
    }
    s_state.lastChunkMs = nowMs;

    // Per-chunk loudness & PCM health stats.
    var stats = accumulatePcmEnergy(copy);
    var rms = stats.samples > 0 ? Math.sqrt(stats.sumSq / stats.samples) / 32768 : 0;
    var db = rmsToDb(rms);
    s_state.chunkDb.push(db);
    s_state.totalSamples += stats.samples;
    s_state.zeroSamples += stats.zeros;
    s_state.clippedSamples += stats.clipped;
    if (stats.peak > s_state.peakSample) {
        s_state.peakSample = stats.peak;
    }
    if (!s_state.firstBytesHex || (s_state.firstBytesHex.indexOf('00000000') === 0 && stats.peak > 0)) {
        s_state.firstBytesHex = bytesToHex(copy, 12);
    }
    if (typeof db === 'number') {
        if (s_state.maxChunkDb === null || db > s_state.maxChunkDb) s_state.maxChunkDb = db;
        if (s_state.minChunkDb === null || db < s_state.minChunkDb) s_state.minChunkDb = db;
    }

    var floorDb = typeof s_state.noiseFloorDb === 'number' ?
        s_state.noiseFloorDb : LEVEL_DEFAULT_FLOOR_DB;
    var isSpeech = (db !== null && db > floorDb + LEVEL_SNR_GATE_DB);
    s_state.chunkSpeechFlags.push(isSpeech ? 1 : 0);
    if (isSpeech) {
        s_state.speechChunks++;
        s_state.lastSpeechMs = nowMs;
    } else if (!s_state.endpointSent &&
        s_state.speechChunks >= ENDPOINT_MIN_SPEECH_CHUNKS &&
        s_state.lastSpeechMs > 0 &&
        nowMs - s_state.lastSpeechMs >= ENDPOINT_SILENCE_MS) {
        // Speech has stopped for a while: ask the watch to finish recording
        // now instead of waiting for a tap or the 15 s cap.
        s_state.endpointSent = true;
        diagnostics.record('stt_endpoint', 'round ' + s_round);
        if (typeof Pebble !== 'undefined' && typeof Pebble.sendAppMessage === 'function') {
            try {
                Pebble.sendAppMessage({STT_END: 1, STT_ROUND: s_round}, function() {}, function() {});
            } catch (err) {
                // Best effort only; the user can still finish manually.
            }
        }
    }
    feedPcmLevelWindow(copy, nowMs);
}

function decodeImaAdpcmBlock(packetBytes) {
    var view = toUint8Array(packetBytes);
    if (!view || view.length < 6) {
        return null;
    }
    var seq = view[0] | (view[1] << 8);
    var pred = view[2] | (view[3] << 8);
    if (pred >= 0x8000) {
        pred -= 0x10000;
    }
    var idx = view[4];
    if (idx < 0) idx = 0;
    if (idx > 88) idx = 88;

    var adpcmLen = view.length - 5;
    var pcm = new Uint8Array(adpcmLen * 4);
    var outPos = 0;

    function decodeNibble(code) {
        var step = IMA_STEP_TABLE[idx];
        var vpdiff = step >> 3;
        if (code & 4) vpdiff += step;
        if (code & 2) vpdiff += (step >> 1);
        if (code & 1) vpdiff += (step >> 2);
        if (code & 8) {
            pred -= vpdiff;
        } else {
            pred += vpdiff;
        }
        if (pred > 32767) pred = 32767;
        else if (pred < -32768) pred = -32768;
        idx += IMA_INDEX_TABLE[code];
        if (idx < 0) idx = 0;
        else if (idx > 88) idx = 88;
        var u = pred < 0 ? (pred + 0x10000) : pred;
        pcm[outPos++] = u & 0xFF;
        pcm[outPos++] = (u >> 8) & 0xFF;
    }

    var predInit = pred;
    var idxInit = idx;
    for (var i = 5; i < view.length; i++) {
        var b = view[i];
        decodeNibble(b & 0x0F);
        decodeNibble((b >> 4) & 0x0F);
    }
    return {seq: seq, pred: predInit, idx: idxInit, rawLen: view.length, pcm: pcm};
}

function readUint32LE(view, offset) {
    return ((view[offset] | (view[offset + 1] << 8) | (view[offset + 2] << 16) | (view[offset + 3] << 24)) >>> 0);
}

function formatChunkDbSummary(chunkDb) {
    if (!chunkDb || chunkDb.length === 0) {
        return '';
    }
    var limit = chunkDb.length > 24 ? 24 : chunkDb.length;
    var out = [];
    for (var i = 0; i < limit; i++) {
        out.push(typeof chunkDb[i] === 'number' ? String(Math.round(chunkDb[i])) : 's');
    }
    if (chunkDb.length > limit) {
        out.push('+' + (chunkDb.length - limit));
    }
    return out.join(',');
}

function finishActiveRound(stopNow, capMeta) {
    var chunks = s_state.chunks;
    var totalBytes = s_state.totalBytes;
    var sampleRate = s_state.sampleRate;
    var ignored = s_state.ignored;
    var cancelled = s_state.cancelled;
    var speechChunks = s_state.speechChunks;
    var noiseFloorDb = s_state.noiseFloorDb;
    var startMs = s_state.startMs;
    var firstChunkMs = s_state.firstChunkMs;
    var lastChunkMs = s_state.lastChunkMs;
    var minChunkB = s_state.minChunkB;
    var maxChunkB = s_state.maxChunkB;
    var maxGapMs = s_state.maxGapMs;
    var gapOver300 = s_state.gapOver300;
    var dataKind = s_state.dataKind;
    var peakSample = s_state.peakSample;
    var maxChunkDb = s_state.maxChunkDb;
    var minChunkDb = s_state.minChunkDb;
    var zeroSamples = s_state.zeroSamples;
    var totalSamples = s_state.totalSamples;
    var firstBytesHex = s_state.firstBytesHex;
    var levelPacketsSent = s_state.levelPacketsSent;
    var captureMode = s_state.captureMode;
    var capFirstSeq = s_state.capFirstSeq;
    var capLastSeq = s_state.capLastSeq;
    var capMissing = s_state.capMissing;
    var capMissingList = s_state.capMissingList;
    var capDupes = s_state.capDupes;
    var capOutOfOrder = s_state.capOutOfOrder;
    var capDecodeFail = s_state.capDecodeFail;
    var capStaleDrops = s_state.capStaleDrops;
    var capFirstHdr = s_state.capFirstHdr;
    var capLastHdr = s_state.capLastHdr;
    var clippedSamples = s_state.clippedSamples;
    var chunkDb = s_state.chunkDb;
    var chunkSpeechFlags = s_state.chunkSpeechFlags;
    var round = s_round;
    var generation = s_generation;
    resetState();

    if (ignored || cancelled) {
        return;
    }
    var durationMs = Math.round((totalBytes / (sampleRate * 2)) * 1000);
    var wallMs = startMs > 0 ? Math.max(0, stopNow - startMs) : 0;
    var firstDelayMs = firstChunkMs > 0 ? Math.max(0, firstChunkMs - startMs) : -1;
    var spanMs = (firstChunkMs > 0 && lastChunkMs >= firstChunkMs) ? (lastChunkMs - firstChunkMs) : 0;
    var tailGapMs = lastChunkMs > 0 ? Math.max(0, stopNow - lastChunkMs) : -1;
    var zeroPct = totalSamples > 0 ? Math.round((zeroSamples * 100) / totalSamples) : 0;
    var maxDbStr = typeof maxChunkDb === 'number' ? maxChunkDb.toFixed(1) : 'sil';
    var minDbStr = typeof minChunkDb === 'number' ? minChunkDb.toFixed(1) : 'sil';
    var floorStr = typeof noiseFloorDb === 'number' ? noiseFloorDb.toFixed(1) : 'n/a';
    var expectedChunks = (capMeta && capMeta.expected !== undefined) ? capMeta.expected : chunks.length;
    var diagTail = captureMode === 'adpcm'
        ? (' mode=adpcm exp=' + expectedChunks +
           ' miss=' + capMissing + ' dup=' + capDupes)
        : (' lvlTx=' + levelPacketsSent);
    diagnostics.record('stt_diag',
        'wall=' + wallMs + 'ms audio=' + durationMs + 'ms' +
        ' chunks=' + chunks.length + ' (' + minChunkB + '-' + maxChunkB + 'B)' +
        ' first=' + firstDelayMs + 'ms span=' + spanMs + 'ms tail=' + tailGapMs + 'ms' +
        ' maxGap=' + maxGapMs + 'ms g300=' + gapOver300 + diagTail);
    diagnostics.record('stt_pcm',
        'type=' + (dataKind || 'none') +
        ' peak=' + peakSample +
        ' maxDb=' + maxDbStr + ' minDb=' + minDbStr + ' floor=' + floorStr +
        ' zero=' + zeroPct + '% hex=' + (firstBytesHex || '-'));

    function recordForensic(wavBytes, trimMeta, normGain) {
        if (!diagnostics.isEnabled()) {
            return;
        }
        var wavB = wavBytes ? wavBytes.length : 0;
        var wavRate = (wavBytes && wavBytes.length >= 44) ? readUint32LE(wavBytes, 24) : sampleRate;
        var wavDataB = (wavBytes && wavBytes.length >= 44) ? readUint32LE(wavBytes, 40) : 0;
        var wavMs = wavRate > 0 ? Math.round((wavDataB / (wavRate * 2)) * 1000) : 0;
        var ratioStr = wallMs > 0 ? (durationMs / wallMs).toFixed(2) : 'n/a';
        var seqRange = capFirstSeq >= 0 ? (capFirstSeq + '..' + capLastSeq) : 'none';
        var seqContig = captureMode === 'adpcm'
            ? (capFirstSeq === 0 && capMissing === 0 && capOutOfOrder === 0 && chunks.length === (capLastSeq + 1) ? 1 : 0)
            : 1;
        var missStr = capMissingList.length > 0 ? (capMissing + '(' + capMissingList.join(',') + ')') : String(capMissing);
        diagnostics.record('stt_forensic',
            'r=' + round + ' mode=' + captureMode +
            ' rx=' + chunks.length + ' exp=' + expectedChunks +
            ' seq=' + seqRange + ' contig=' + seqContig +
            ' miss=' + missStr + ' dup=' + capDupes + ' ooo=' + capOutOfOrder +
            ' decFail=' + capDecodeFail + ' stale=' + capStaleDrops +
            ' pcmB=' + totalBytes + ' pcmMs=' + durationMs +
            ' wavB=' + wavB + ' wavMs=' + wavMs + ' rate=' + wavRate + ' a/w=' + ratioStr);

        // Compute leading/trailing silence & speech duration from per-chunk VAD flags.
        var firstSp = -1;
        var lastSp = -1;
        var leadSilB = 0;
        var trailSilB = 0;
        var speechB = 0;
        for (var ci = 0; ci < chunks.length; ci++) {
            var cLen = chunks[ci] ? chunks[ci].length : 0;
            if (chunkSpeechFlags[ci]) {
                if (firstSp < 0) firstSp = ci;
                lastSp = ci;
                speechB += cLen;
            }
        }
        if (firstSp >= 0) {
            for (var li = 0; li < firstSp; li++) leadSilB += chunks[li] ? chunks[li].length : 0;
            for (var ti = lastSp + 1; ti < chunks.length; ti++) trailSilB += chunks[ti] ? chunks[ti].length : 0;
        } else {
            leadSilB = totalBytes;
        }
        var bytesPerMs = (sampleRate * 2) / 1000;
        var speechMs = bytesPerMs > 0 ? Math.round(speechB / bytesPerMs) : 0;
        var leadSilMs = bytesPerMs > 0 ? Math.round(leadSilB / bytesPerMs) : 0;
        var trailSilMs = bytesPerMs > 0 ? Math.round(trailSilB / bytesPerMs) : 0;
        var trimStr = trimMeta ? (' trim=' + trimMeta.kept + '/' + trimMeta.orig) : '';
        var gainStr = typeof normGain === 'number' ? (' gain=' + normGain.toFixed(1) + 'x') : '';
        diagnostics.record('stt_energy',
            'sp=' + speechChunks + '/' + chunks.length + '(' + speechMs + 'ms)' +
            ' leadSil=' + leadSilMs + 'ms trailSil=' + trailSilMs + 'ms' +
            ' clip=' + clippedSamples + trimStr + gainStr +
            (capFirstHdr ? (' h0=' + capFirstHdr + ' hN=' + capLastHdr) : '') +
            ' db=[' + formatChunkDbSummary(chunkDb) + ']');
    }

    var minBytes = Math.round(sampleRate * 2 * 0.05); // 50 ms minimum (800B @ 8kHz, 1600B @ 16kHz)
    if (totalBytes < minBytes) {
        recordForensic(null, null, 1.0);
        diagnostics.record('stt_fallback', 'too short: ' + totalBytes + 'B');
        sendFallback(round);
        return;
    }
    // Silence gate: no chunk ever crossed the SNR gate, so uploading
    // would only pay for a Whisper hallucination on room noise.
    if (speechChunks === 0) {
        recordForensic(null, null, 1.0);
        diagnostics.record('stt_fallback', 'no speech detected');
        sendFallback(round);
        return;
    }
    // Trim only excess dead silence (>320 ms beyond speech bounds) while
    // preserving all internal pauses (e.g. digits "12345678") and short clips,
    // then apply soft non-clipping peak normalization so quiet monotone wrist
    // speech sits squarely inside Whisper/VAD's optimal loudness range.
    var uploadChunks = trimExcessSilence(chunks, chunkDb, noiseFloorDb, maxChunkDb, EXCESS_SILENCE_PAD_CHUNKS);
    var trimMeta = {kept: uploadChunks.length, orig: chunks.length};
    var normRes = normalizePcmChunks(uploadChunks, peakSample, noiseFloorDb);
    var wavBytes = encodeWav(normRes.chunks, sampleRate);
    recordForensic(wavBytes, trimMeta, normRes.gain);
    diagnostics.record('stt_upload', wavBytes.length + 'B duration=' + durationMs + 'ms speechChunks=' + speechChunks);
    s_activeXhr = transcribe(wavBytes, {maxAttempts: 2}, function(err, text) {
        if (generation !== s_generation) {
            // The user cancelled, or a newer round started, while this
            // request was in flight. Its transcript/fallback belongs to a
            // dead round and must not reach the watch.
            diagnostics.record('stt_stale', 'round ' + round);
            return;
        }
        if (s_state.cancelled) {
            return;
        }
        if (err || !text) {
            diagnostics.record('stt_error', err ? err.message : 'empty');
            sendFallback(round);
            return;
        }
        var clean = String(text).replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '').substring(0, MAX_RESULT_CHARS);
        if (!clean) {
            diagnostics.record('stt_error', 'blank after trim');
            sendFallback(round);
            return;
        }
        diagnostics.record('stt_ok', clean.substring(0, 80));
        messageQueue.enqueue({STT_RESULT: clean, STT_ROUND: round});
    });
}

function handleStreamStop(e) {
    if (!s_state.active || s_state.captureMode !== 'stream') {
        return;
    }
    var stopNow = e && typeof e.timestampMs === 'number' ? e.timestampMs : Date.now();
    finishActiveRound(stopNow, null);
}

function handleCaptureStart(payload) {
    var reqRound = payload && typeof payload.STT_ROUND === 'number' ? payload.STT_ROUND : (s_round + 1);
    s_round = reqRound;
    s_generation++;
    clearRetryTimer();
    if (s_activeXhr) {
        try {
            s_activeXhr.abort();
        } catch (err) {
            // Ignore abort errors.
        }
        s_activeXhr = null;
    }
    resetState();
    var startNow = payload && typeof payload.timestampMs === 'number' ? payload.timestampMs : Date.now();
    s_state.active = true;
    s_state.captureMode = 'adpcm';
    s_state.startMs = startNow;
    s_state.lastLevelSentAt = startNow;
    s_state.sampleRate = (payload && typeof payload.STT_CAP_START === 'number' && payload.STT_CAP_START >= 8000)
        ? payload.STT_CAP_START : 8000;
    if (!config.isSttConfigured()) {
        s_state.ignored = true;
        diagnostics.record('stt_fallback', 'not configured');
        sendFallback(s_round, true);
        return;
    }
    diagnostics.record('stt_start', 'mode=adpcm rate=' + s_state.sampleRate + ' round=' + s_round);
}

function handleCaptureData(payload) {
    if (!s_state.active || s_state.ignored || s_state.cancelled || s_state.captureMode !== 'adpcm') {
        if (!s_state.ignored && !s_state.cancelled) {
            diagnostics.record('stt_drop', 'data_inactive active=' + (s_state.active ? 1 : 0) +
                ' mode=' + s_state.captureMode + ' rxRound=' + (payload ? payload.STT_ROUND : '?') +
                ' curRound=' + s_round);
        }
        return;
    }
    if (payload && typeof payload.STT_ROUND === 'number' && payload.STT_ROUND !== s_round) {
        s_state.capStaleDrops++;
        diagnostics.record('stt_drop', 'data_round_mismatch rxRound=' + payload.STT_ROUND + ' curRound=' + s_round);
        return;
    }
    var rawData = payload && payload.STT_CAP_DATA;
    if (!s_state.dataKind && rawData) {
        s_state.dataKind = 'adpcm/' + describeAudioData(rawData);
    }
    var decoded = decodeImaAdpcmBlock(rawData);
    if (!decoded || !decoded.pcm || decoded.pcm.length === 0) {
        s_state.capDecodeFail++;
        return;
    }
    if (decoded.seq < s_state.capExpectedSeq) {
        if (decoded.seq === s_state.capLastSeq) {
            s_state.capDupes++;
        } else {
            s_state.capOutOfOrder++;
        }
        return;
    }
    if (decoded.seq > s_state.capExpectedSeq) {
        var gapStart = s_state.capExpectedSeq;
        var gapEnd = decoded.seq - 1;
        s_state.capMissing += (decoded.seq - s_state.capExpectedSeq);
        if (s_state.capMissingList.length < 8) {
            s_state.capMissingList.push(gapStart === gapEnd ? String(gapStart) : (gapStart + '-' + gapEnd));
        }
    }
    if (s_state.capFirstSeq < 0) {
        s_state.capFirstSeq = decoded.seq;
        s_state.capFirstHdr = decoded.seq + ':' + decoded.pred + '/' + decoded.idx + '/' + decoded.rawLen + 'B';
    }
    s_state.capLastSeq = decoded.seq;
    s_state.capLastHdr = decoded.seq + ':' + decoded.pred + '/' + decoded.idx + '/' + decoded.rawLen + 'B';
    s_state.capExpectedSeq = decoded.seq + 1;

    var pcm = decoded.pcm;
    var remaining = MAX_AUDIO_BYTES - s_state.totalBytes;
    if (remaining <= 0) {
        return;
    }
    if (pcm.length > remaining) {
        pcm = pcm.subarray(0, remaining);
    }
    s_state.chunks.push(pcm);
    s_state.totalBytes += pcm.length;

    var nowMs = payload && typeof payload.timestampMs === 'number' ? payload.timestampMs : Date.now();
    if (s_state.firstChunkMs === 0) {
        s_state.firstChunkMs = nowMs;
        s_state.minChunkB = pcm.length;
        s_state.maxChunkB = pcm.length;
    } else {
        if (pcm.length < s_state.minChunkB) s_state.minChunkB = pcm.length;
        if (pcm.length > s_state.maxChunkB) s_state.maxChunkB = pcm.length;
        var gap = nowMs - s_state.lastChunkMs;
        if (gap > s_state.maxGapMs) s_state.maxGapMs = gap;
        if (gap >= 300) s_state.gapOver300++;
    }
    s_state.lastChunkMs = nowMs;

    var stats = accumulatePcmEnergy(pcm);
    var rms = stats.samples > 0 ? Math.sqrt(stats.sumSq / stats.samples) / 32768 : 0;
    var db = rmsToDb(rms);
    s_state.chunkDb.push(db);
    s_state.totalSamples += stats.samples;
    s_state.zeroSamples += stats.zeros;
    s_state.clippedSamples += stats.clipped;
    if (stats.peak > s_state.peakSample) {
        s_state.peakSample = stats.peak;
    }
    if (!s_state.firstBytesHex || (s_state.firstBytesHex.indexOf('00000000') === 0 && stats.peak > 0)) {
        s_state.firstBytesHex = bytesToHex(pcm, 12);
    }
    if (typeof db === 'number') {
        if (s_state.maxChunkDb === null || db > s_state.maxChunkDb) s_state.maxChunkDb = db;
        if (s_state.minChunkDb === null || db < s_state.minChunkDb) s_state.minChunkDb = db;
        if (s_state.noiseFloorDb === null) {
            s_state.noiseFloorDb = db < -56 ? Math.max(-72, db) : -56;
        } else if (db < s_state.noiseFloorDb) {
            s_state.noiseFloorDb = s_state.noiseFloorDb + (db - s_state.noiseFloorDb) * 0.35;
        }
    }
    var floorDb = typeof s_state.noiseFloorDb === 'number' ? s_state.noiseFloorDb : LEVEL_DEFAULT_FLOOR_DB;
    var isSpeech = (db !== null && db > floorDb + LEVEL_SNR_GATE_DB);
    s_state.chunkSpeechFlags.push(isSpeech ? 1 : 0);
    if (isSpeech) {
        s_state.speechChunks++;
        s_state.lastSpeechMs = nowMs;
    }
}

function handleCaptureEnd(payload) {
    if (!s_state.active || s_state.captureMode !== 'adpcm') {
        if (!s_state.ignored && !s_state.cancelled) {
            diagnostics.record('stt_drop', 'end_inactive active=' + (s_state.active ? 1 : 0) +
                ' mode=' + s_state.captureMode + ' rxRound=' + (payload ? payload.STT_ROUND : '?') +
                ' curRound=' + s_round);
        }
        return;
    }
    if (payload && typeof payload.STT_ROUND === 'number' && payload.STT_ROUND !== s_round) {
        diagnostics.record('stt_drop', 'end_round_mismatch rxRound=' + payload.STT_ROUND + ' curRound=' + s_round);
        return;
    }
    var stopNow = payload && typeof payload.timestampMs === 'number' ? payload.timestampMs : Date.now();
    var expected = payload && typeof payload.STT_CAP_END === 'number' ? payload.STT_CAP_END : s_state.chunks.length;
    finishActiveRound(stopNow, {expected: expected});
}

function cancel() {
    // Invalidate any in-flight transcription callback even if abort()
    // delivers it after a later round has already reset the state.
    s_generation++;
    clearRetryTimer();
    s_state.cancelled = true;
    s_state.chunks = [];
    s_state.chunkDb = [];
    s_state.totalBytes = 0;
    s_state.noiseFloorDb = null;
    s_state.speechPeakDb = null;
    s_state.windowSumSq = 0;
    s_state.windowSamples = 0;
    s_state.lastLevelSent = 0;
    s_state.speechChunks = 0;
    s_state.lastSpeechMs = 0;
    s_state.endpointSent = false;
    s_levelInFlight = false;
    s_levelInFlightSince = 0;
    if (s_activeXhr) {
        try {
            s_activeXhr.abort();
        } catch (err) {
            // Ignore abort errors.
        }
        s_activeXhr = null;
    }
}

function init(pebbleObj) {
    var target = pebbleObj || (typeof Pebble !== 'undefined' ? Pebble : null);
    if (!target || typeof target.addEventListener !== 'function') {
        return;
    }
    if (s_attached && !pebbleObj) {
        return;
    }
    if (!pebbleObj) {
        s_attached = true;
    }
    target.addEventListener('audiostreamstart', handleStreamStart);
    target.addEventListener('audiostream', handleStreamData);
    target.addEventListener('audiostreamstop', handleStreamStop);
}

exports.init = init;
exports.cancel = cancel;
exports.encodeWav = encodeWav;
exports.buildMultipartBody = buildMultipartBody;
exports.resolveEndpointUrl = resolveEndpointUrl;
exports.resolveLanguageHint = resolveLanguageHint;
exports.resolvePromptHint = resolvePromptHint;
exports.parseTranscriptionResponse = parseTranscriptionResponse;
exports.parseGeminiResponse = parseGeminiResponse;
exports.base64Encode = base64Encode;
exports.trimChunksToSpeech = trimChunksToSpeech;
exports.trimExcessSilence = trimExcessSilence;
exports.normalizePcmChunks = normalizePcmChunks;
exports.transcribe = transcribe;
exports.computePcmLevel = computePcmLevel;
exports.decodeImaAdpcmBlock = decodeImaAdpcmBlock;
exports.handleCaptureStart = handleCaptureStart;
exports.handleCaptureData = handleCaptureData;
exports.handleCaptureEnd = handleCaptureEnd;
exports._handleStreamStart = handleStreamStart;
exports._handleStreamData = handleStreamData;
exports._handleStreamStop = handleStreamStop;
