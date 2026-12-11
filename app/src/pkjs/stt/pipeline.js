'use strict';

var config = require('../core/config');
var diagnostics = require('../core/diagnostics');
var i18n = require('../core/i18n');
var transport = require('../core/transport');
var decoder = require('./decoder');
var assemblerMod = require('./assembler');
var forensic = require('./forensic');
var client = require('./client');
var t2s = require('./t2s');

var TAIL_GRACE_MS = 400;
var STT_RESULT_TIMEOUT_MS = 10000;

var s_active = null;      // { round, codec, asm, endPending, expectedChunks, watchDropped, graceTimer }
var s_activeReq = null;
var s_resultTimer = null;
var s_generation = 0;

function clearGrace() {
    if (s_active && s_active.graceTimer) {
        clearTimeout(s_active.graceTimer);
        s_active.graceTimer = null;
    }
}

function abortActiveUpload() {
    s_generation++;
    if (s_resultTimer) {
        clearTimeout(s_resultTimer);
        s_resultTimer = null;
    }
    if (s_activeReq && typeof s_activeReq.abort === 'function') {
        s_activeReq.abort();
    }
    s_activeReq = null;
}

function timeoutUpload(ctx, gen) {
    if (gen !== s_generation) return;
    // Invalidate the callback generation BEFORE aborting: a late XHR/onload must
    // not execute a transcript after the watch has already returned to idle.
    s_generation++;
    if (s_resultTimer) {
        clearTimeout(s_resultTimer);
        s_resultTimer = null;
    }
    if (s_activeReq && typeof s_activeReq.abort === 'function') {
        s_activeReq.abort();
    }
    s_activeReq = null;
    forensic.updateLatestResult(ctx.round, {
        provider: ctx.provider,
        model: ctx.model,
        error: 'timeout'
    });
    diagnostics.record('stt_timeout', 'r=' + ctx.round + ' ms=' + ctx.resultTimeoutMs);
    sendError(ctx.round, '识别超时 · 请重试', 'STT TIMEOUT · RETRY');
}

function sendError(roundId, zhMsg, enMsg) {
    transport.send({
        VOICE_ROUND: roundId,
        VOICE_ERROR: i18n.isChinese() ? zhMsg : enMsg
    });
}

function finalizeNow(opts) {
    if (!s_active) return;
    clearGrace();
    var ctx = s_active;
    s_active = null;

    var result = ctx.asm.finalize(ctx.expectedChunks, ctx.watchDropped, Date.now());
    forensic.capture(result.wavBytes, result.meta, opts);

    if (result.rejectReason === 'ble_drop') {
        diagnostics.record('stt_reject', 'ble_drop r=' + ctx.round + ' miss=' + result.totalMissing);
        sendError(ctx.round, '蓝牙丢包 · 请重试', 'BLE DROP · RETRY');
        return;
    }
    if (result.rejectReason === 'too_short') {
        diagnostics.record('stt_reject', 'too_short r=' + ctx.round + ' ms=' + result.meta.wavMs);
        transport.send({ VOICE_ROUND: ctx.round, VOICE_FALLBACK: 1 });
        return;
    }
    if (!config.isSttReady()) {
        transport.send({ VOICE_ROUND: ctx.round, VOICE_FALLBACK: 1 });
        return;
    }

    var gen = ++s_generation;
    ctx.provider = config.resolveStt().provider;
    ctx.model = config.resolveStt().model;
    var resultTimeoutMs = opts && typeof opts.resultTimeoutMs === 'number'
        ? opts.resultTimeoutMs : STT_RESULT_TIMEOUT_MS;
    ctx.resultTimeoutMs = resultTimeoutMs;
    diagnostics.record('stt_upload', 'r=' + ctx.round + ' wav=' + result.wavBytes.length + 'B ms=' + result.meta.wavMs);
    s_resultTimer = setTimeout(function() {
        timeoutUpload(ctx, gen);
    }, resultTimeoutMs);
    s_activeReq = client.transcribe(result.wavBytes, {
        maxAttempts: 1,
        timeoutMs: resultTimeoutMs,
        XMLHttpRequest: opts && opts.XMLHttpRequest
    }, function(err, text, info) {
        if (gen !== s_generation) {
            return;
        }
        if (s_resultTimer) {
            clearTimeout(s_resultTimer);
            s_resultTimer = null;
        }
        s_activeReq = null;
        if (err) {
            if (err.kind === 'timeout') {
                timeoutUpload(ctx, gen);
                return;
            }
            forensic.updateLatestResult(ctx.round, {
                provider: info.provider,
                model: info.model,
                lang: info.lang,
                promptLen: info.promptLen,
                httpStatus: info.httpStatus || 0,
                httpMs: info.httpMs || 0,
                error: err.message || err.kind
            });
            diagnostics.record('stt_err', 'r=' + ctx.round + ' ' + (err.message || err.kind));
            sendError(ctx.round, '转写失败 · 请重试', 'STT FAILED · RETRY');
            return;
        }
        var cleanText = t2s.toSimplified(text);
        forensic.updateLatestResult(ctx.round, {
            provider: info.provider,
            model: info.model,
            lang: info.lang,
            promptLen: info.promptLen,
            httpStatus: info.httpStatus,
            httpMs: info.httpMs,
            transcript: cleanText
        });
        diagnostics.record('stt_ok', 'r=' + ctx.round + ' ms=' + info.httpMs + ' len=' + cleanText.length);
        transport.send({
            VOICE_ROUND: ctx.round,
            VOICE_TEXT: cleanText
        });
    });
}

function handleMessage(data, opts) {
    if (data.VOICE_START !== undefined) {
        clearGrace();
        abortActiveUpload();
        var round = typeof data.VOICE_ROUND === 'number' ? data.VOICE_ROUND : 0;
        var codec = data.VOICE_START;
        s_active = {
            round: round,
            codec: codec,
            asm: assemblerMod.createAssembler(round, codec, Date.now()),
            endPending: false,
            expectedChunks: 0,
            watchDropped: 0,
            graceTimer: null
        };
        diagnostics.record('stt_start', 'r=' + round + ' codec=' + codec);
        return true;
    }

    if (data.VOICE_CHUNK !== undefined) {
        if (!s_active) return true;
        if (typeof data.VOICE_ROUND === 'number' && data.VOICE_ROUND !== s_active.round) {
            return true;
        }
        var pkt = decoder.decodePacket(data.VOICE_CHUNK, s_active.codec);
        s_active.asm.addDecoded(pkt);
        if (s_active.endPending && s_active.asm.receivedCount() >= s_active.expectedChunks) {
            finalizeNow(opts);
        }
        return true;
    }

    if (data.VOICE_END !== undefined) {
        if (!s_active) return true;
        if (typeof data.VOICE_ROUND === 'number' && data.VOICE_ROUND !== s_active.round) {
            return true;
        }
        var packed = data.VOICE_END >>> 0;
        s_active.expectedChunks = packed & 0xFFFF;
        s_active.watchDropped = (packed >>> 16) & 0xFFFF;
        s_active.endPending = true;

        if (s_active.asm.receivedCount() >= s_active.expectedChunks) {
            finalizeNow(opts);
        } else {
            clearGrace();
            s_active.graceTimer = setTimeout(function() {
                finalizeNow(opts);
            }, (opts && typeof opts.tailGraceMs === 'number') ? opts.tailGraceMs : TAIL_GRACE_MS);
        }
        return true;
    }

    if (data.VOICE_CANCEL !== undefined) {
        clearGrace();
        s_active = null;
        abortActiveUpload();
        diagnostics.record('stt_cancel', 'r=' + (data.VOICE_ROUND || 0));
        return true;
    }

    return false;
}

function _resetForTest() {
    clearGrace();
    s_active = null;
    abortActiveUpload();
}

exports.handleMessage = handleMessage;
exports._resetForTest = _resetForTest;
exports.STT_RESULT_TIMEOUT_MS = STT_RESULT_TIMEOUT_MS;
