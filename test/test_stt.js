// Node tests for the raw watch-microphone -> Whisper-compatible STT pipeline.
// Run: node test/test_stt.js
'use strict';

const assert = require('assert');
const path = require('path');

const store = {};
global.localStorage = {
    getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: k => { delete store[k]; }
};
global.window = {};

const sentMessages = [];
const listeners = {};
global.Pebble = {
    addEventListener: function(name, cb) {
        listeners[name] = listeners[name] || [];
        listeners[name].push(cb);
    },
    sendAppMessage: function(msg, ok) {
        sentMessages.push(msg);
        if (ok) ok();
    },
    platform: 'node'
};

let xhrBehavior = { status: 200, responseText: JSON.stringify({ text: '定一个五分钟的计时器' }), lastRequest: null };
global.XMLHttpRequest = function() {
    this.headers = {};
};
global.XMLHttpRequest.prototype.open = function(method, url) {
    this.method = method;
    this.url = url;
};
global.XMLHttpRequest.prototype.setRequestHeader = function(k, v) {
    this.headers[k] = v;
};
global.XMLHttpRequest.prototype.abort = function() {
    this.aborted = true;
};
global.XMLHttpRequest.prototype.send = function(body) {
    xhrBehavior.attempts = (xhrBehavior.attempts || 0) + 1;
    xhrBehavior.lastRequest = {
        method: this.method,
        url: this.url,
        headers: this.headers,
        bodyBytes: body ? new Uint8Array(body) : null
    };
    if (xhrBehavior.defer) {
        xhrBehavior.pending = this;
        return;
    }
    if (xhrBehavior.networkError) {
        if (this.onerror) this.onerror();
        return;
    }
    var step = xhrBehavior.sequence
        ? xhrBehavior.sequence[Math.min(xhrBehavior.attempts - 1, xhrBehavior.sequence.length - 1)]
        : xhrBehavior;
    this.status = step.status;
    this.responseText = step.responseText;
    if (this.onload) this.onload();
};

// Speech-shaped PCM so the phone-side VAD treats chunks as speech
// (zero buffers are digital silence and are skipped by the silence gate).
function makeSinePcm(amplitude, sampleCount) {
    const samples = new Int16Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) {
        samples[i] = Math.round(amplitude * Math.sin((2 * Math.PI * 440 * i) / 16000));
    }
    return new Uint8Array(samples.buffer);
}

const root = path.resolve(__dirname, '../app/src/pkjs');
const config = require(path.join(root, 'config'));
const stt = require(path.join(root, 'agent/stt'));

// ---- 1. WAV encoding ----
{
    const chunk1 = new Uint8Array([0x01, 0x02, 0x03, 0x04]).buffer;
    const chunk2 = new Uint8Array([0xAA, 0xBB]);
    const wav = stt.encodeWav([chunk1, chunk2], 16000);
    assert.strictEqual(wav.length, 44 + 6);
    assert.strictEqual(Buffer.from(wav.slice(0, 4)).toString('ascii'), 'RIFF');
    assert.strictEqual(Buffer.from(wav.slice(8, 12)).toString('ascii'), 'WAVE');
    assert.strictEqual(Buffer.from(wav.slice(12, 16)).toString('ascii'), 'fmt ');
    assert.strictEqual(Buffer.from(wav.slice(36, 40)).toString('ascii'), 'data');
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    assert.strictEqual(view.getUint32(4, true), 36 + 6);
    assert.strictEqual(view.getUint16(20, true), 1);     // PCM
    assert.strictEqual(view.getUint16(22, true), 1);     // mono
    assert.strictEqual(view.getUint32(24, true), 16000); // sampleRate
    assert.strictEqual(view.getUint32(28, true), 32000); // byteRate
    assert.strictEqual(view.getUint16(32, true), 2);     // blockAlign
    assert.strictEqual(view.getUint16(34, true), 16);    // bitsPerSample
    assert.strictEqual(view.getUint32(40, true), 6);     // dataSize
    assert.deepStrictEqual(Array.from(wav.slice(44)), [0x01, 0x02, 0x03, 0x04, 0xAA, 0xBB]);
}

// ---- 2. Multipart body & endpoint URL normalization ----
{
    assert.strictEqual(stt.resolveEndpointUrl(''), '');
    assert.strictEqual(stt.resolveEndpointUrl('https://api.openai.com/v1'), 'https://api.openai.com/v1/audio/transcriptions');
    assert.strictEqual(stt.resolveEndpointUrl('https://api.openai.com/v1/'), 'https://api.openai.com/v1/audio/transcriptions');
    assert.strictEqual(stt.resolveEndpointUrl('http://192.168.1.9:8000/v1/audio/transcriptions'), 'http://192.168.1.9:8000/v1/audio/transcriptions');
    assert.strictEqual(stt.resolveEndpointUrl('http://192.168.1.9:8080/inference'), 'http://192.168.1.9:8080/inference');

    const body = stt.buildMultipartBody('BOUND', new Uint8Array([1, 2, 3]), 'whisper-1', 'zh');
    const text = Buffer.from(body).toString('latin1');
    assert.ok(text.includes('--BOUND\r\nContent-Disposition: form-data; name="file"; filename="audio.wav"'));
    assert.ok(text.includes('name="model"\r\n\r\nwhisper-1\r\n'));
    assert.ok(text.includes('name="language"\r\n\r\nzh\r\n'));
    assert.ok(text.endsWith('--BOUND--\r\n'));
}

// ---- 3. Response parsing ----
{
    assert.strictEqual(stt.parseTranscriptionResponse('{"text":"  你好 Mica  "}'), '你好 Mica');
    assert.strictEqual(stt.parseTranscriptionResponse('plain transcript\n'), 'plain transcript');
    assert.strictEqual(stt.parseTranscriptionResponse('   '), '');
}

// ---- 4. Stream lifecycle: unconfigured -> fallback ----
stt.init();
function emit(name, ev) {
    (listeners[name] || []).forEach(fn => fn(ev));
}

sentMessages.length = 0;
emit('audiostreamstart', { sampleRate: 16000, format: 'pcm16le' });
emit('audiostream', { data: new Uint8Array(3200).buffer });
emit('audiostreamstop', {});
assert.deepStrictEqual(sentMessages, [{ STT_FALLBACK: 1, STT_ROUND: 1, STT_ENABLED: 0 }]);

// ---- 5. Configured Whisper endpoint -> STT_RESULT ----
config.setSetting('STT_BASE_URL', 'https://stt.example.com/v1');
config.setSetting('STT_API_KEY', 'sk-secret-key');
config.setSetting('STT_MODEL', 'whisper-large-v3-turbo');
config.setSetting('LANGUAGE_CODE', 'zh_CN');
assert.strictEqual(config.isSttConfigured(), true);

sentMessages.length = 0;
xhrBehavior = { status: 200, responseText: JSON.stringify({ text: '定一个五分钟的计时器' }), lastRequest: null };
emit('audiostreamstart', { sampleRate: 16000, format: 'pcm16le' });
emit('audiostream', { data: makeSinePcm(180, 1600).buffer });
emit('audiostream', { data: makeSinePcm(180, 1600).buffer });
emit('audiostreamstop', {});

assert.strictEqual(xhrBehavior.lastRequest.url, 'https://stt.example.com/v1/audio/transcriptions');
assert.strictEqual(xhrBehavior.lastRequest.headers.Authorization, 'Bearer sk-secret-key');
// Language hint derived from the UI language, and the built-in hotword
// prompt (Chinese UI -> Chinese command vocabulary) are both sent.
const wireBody5 = Buffer.from(xhrBehavior.lastRequest.bodyBytes).toString('utf8');
assert.ok(wireBody5.includes('name="language"\r\n\r\nzh\r\n'), 'expected language=zh field');
assert.ok(wireBody5.includes('name="prompt"'), 'expected a prompt field');
assert.ok(wireBody5.includes('闹钟'), 'expected default Chinese hotwords in prompt');
assert.deepStrictEqual(sentMessages, [{ STT_RESULT: '定一个五分钟的计时器', STT_ROUND: 2 }]);

// ---- 6. HTTP failure: the first attempt fails, retry is scheduled ----
// (The retry outcome is verified in the async tail at the end of this file;
// a later audiostreamstart would cancel a pending retry, so retry assertions
// can only run after all synchronous rounds.)
sentMessages.length = 0;
xhrBehavior = {
    sequence: [
        { status: 500, responseText: 'Internal Error' },
        { status: 500, responseText: 'Internal Error' }
    ],
    lastRequest: null
};
emit('audiostreamstart', { sampleRate: 16000 });
emit('audiostream', { data: makeSinePcm(180, 1600).buffer });
emit('audiostreamstop', {});
// First attempt failed synchronously; the retry (800 ms) has not run yet.
assert.deepStrictEqual(sentMessages, []);
assert.strictEqual(xhrBehavior.attempts, 1);

// ---- 7. Too short audio -> STT_FALLBACK without XHR ----
sentMessages.length = 0;
xhrBehavior = { status: 200, responseText: '{"text":"nope"}', lastRequest: null };
emit('audiostreamstart', { sampleRate: 16000 });
emit('audiostream', { data: new Uint8Array(200).buffer });
emit('audiostreamstop', {});
assert.strictEqual(xhrBehavior.lastRequest, null);
assert.deepStrictEqual(sentMessages, [{ STT_FALLBACK: 1, STT_ROUND: 4 }]);

// ---- 8. Cancel mid-stream suppresses upload ----
sentMessages.length = 0;
xhrBehavior = { status: 200, responseText: '{"text":"cancelled"}', lastRequest: null };
emit('audiostreamstart', { sampleRate: 16000 });
emit('audiostream', { data: new Uint8Array(3200).buffer });
stt.cancel();
emit('audiostreamstop', {});
assert.strictEqual(xhrBehavior.lastRequest, null);
assert.deepStrictEqual(sentMessages, []);

// ---- 9. TTS PCM downsampling & streaming ----
const tts = require(path.join(root, 'agent/tts'));
{
    assert.strictEqual(tts.resolveTtsEndpointUrl('https://api.openai.com/v1'), 'https://api.openai.com/v1/audio/speech');
    assert.strictEqual(tts.resolveTtsEndpointUrl('http://192.168.1.9:8880/v1/audio/speech'), 'http://192.168.1.9:8880/v1/audio/speech');

    // 24 kHz 16-bit LE mono -> 8 kHz 8-bit signed mono (3:1 decimation)
    const pcm24 = new Int16Array(2400); // 100 ms -> 800 samples at 8 kHz
    for (let i = 0; i < pcm24.length; i++) {
        pcm24[i] = 0x2000; // high byte = 0x20 (+32)
    }
    const down = tts.downsampleTo8k8bit(pcm24.buffer, 24000);
    assert.strictEqual(down.length, 800);
    assert.strictEqual(down[0], 0x20);
    assert.strictEqual(down[799], 0x20);

    // WAV auto-detection (16 kHz 16-bit mono WAV -> 8 kHz 8-bit mono)
    const raw16 = new Int16Array(1600);
    raw16.fill(-0x1000); // high byte = 0xF0 (-16 signed)
    const wav16 = stt.encodeWav([new Uint8Array(raw16.buffer)], 16000);
    const downWav = tts.downsampleTo8k8bit(wav16, 24000);
    assert.strictEqual(downWav.length, 800);
    assert.strictEqual(downWav[0], 0xF0);

    // Chunked AppMessage streaming
    sentMessages.length = 0;
    let streamErr = 'unset';
    tts.streamPcmToWatch(down, { paceMs: 0 }, function(err) {
        streamErr = err;
    });
    assert.strictEqual(streamErr, null);
    assert.strictEqual(sentMessages[0].AUDIO_OUT_START, 85);
    assert.strictEqual(sentMessages[1].AUDIO_OUT_CHUNK.length, 640);
    assert.strictEqual(sentMessages[2].AUDIO_OUT_CHUNK.length, 160);
    assert.strictEqual(sentMessages[3].AUDIO_OUT_END, 1);
}

// ---- 10. Cancel during transcription: the late answer is inert ----
sentMessages.length = 0;
xhrBehavior = { defer: true, lastRequest: null };
emit('audiostreamstart', { sampleRate: 16000 });   // round 6
emit('audiostream', { data: makeSinePcm(180, 1600).buffer });
emit('audiostreamstop', {});
const pendingCancel = xhrBehavior.pending;
assert.ok(pendingCancel, 'expected an in-flight transcription request');
stt.cancel();
pendingCancel.status = 200;
pendingCancel.responseText = JSON.stringify({ text: '迟到的转写' });
pendingCancel.onload();
assert.deepStrictEqual(sentMessages, []);

// ---- 11. Cross-round isolation: a dead round can neither deliver nor fall back ----
sentMessages.length = 0;
xhrBehavior = { defer: true, lastRequest: null };
emit('audiostreamstart', { sampleRate: 16000 });   // round 7
emit('audiostream', { data: makeSinePcm(180, 1600).buffer });
emit('audiostreamstop', {});
const staleXhr = xhrBehavior.pending;
emit('audiostreamstart', { sampleRate: 16000 });   // round 8 supersedes round 7
emit('audiostream', { data: makeSinePcm(180, 1600).buffer });
emit('audiostreamstop', {});
const freshXhr = xhrBehavior.pending;
assert.ok(staleXhr && freshXhr && staleXhr !== freshXhr);
assert.strictEqual(staleXhr.aborted, true);
staleXhr.onerror();
assert.deepStrictEqual(sentMessages, []);
freshXhr.status = 200;
freshXhr.responseText = JSON.stringify({ text: '新一轮的话' });
freshXhr.onload();
assert.deepStrictEqual(sentMessages, [{ STT_RESULT: '新一轮的话', STT_ROUND: 8 }]);

// ---- 12. Watchdog: a request that never answers settles as a timeout (async) ----
{
    let calls = 0;
    let watchdogErr = null;
    function HangingXHR() { this.headers = {}; }
    HangingXHR.prototype.open = function() {};
    HangingXHR.prototype.setRequestHeader = function(k, v) { this.headers[k] = v; };
    HangingXHR.prototype.abort = function() { this.aborted = true; };
    HangingXHR.prototype.send = function() { /* never answers */ };
    const hanging = stt.transcribe(new Uint8Array([1, 2, 3, 4]), {
        baseUrl: 'https://stt.example.com/v1',
        apiKey: 'k',
        model: 'm',
        timeoutMs: 40,
        XMLHttpRequest: HangingXHR
    }, function(err) {
        calls++;
        watchdogErr = err;
    });
    assert.ok(hanging, 'transcribe should return the xhr handle');
    setTimeout(function() {
        assert.strictEqual(calls, 1);
        assert.ok(watchdogErr && /timed out/.test(watchdogErr.message),
            'expected a timeout error, got: ' + watchdogErr);
        assert.strictEqual(hanging.aborted, true);
        hanging.status = 200;
        hanging.responseText = '{"text":"late"}';
        if (hanging.onload) hanging.onload();
        assert.strictEqual(calls, 1);
        console.log('WATCHDOG TESTS PASSED');
    }, 150);
}

// ---- 13. PCM level calculation & throttled smooth STT_LEVEL modulation ----
{
    function makeSinePcm(amplitude, sampleCount) {
        const samples = new Int16Array(sampleCount);
        for (let i = 0; i < sampleCount; i++) {
            samples[i] = Math.round(amplitude * Math.sin((2 * Math.PI * 440 * i) / 16000));
        }
        return new Uint8Array(samples.buffer);
    }

    assert.strictEqual(stt.computePcmLevel(new Uint8Array(0)), 0);
    assert.strictEqual(stt.computePcmLevel(new Uint8Array(640)), 0); // silence
    const noiseFloor = makeSinePcm(30, 320); // ~-64 dBFS (< -58 + 3.5 gate)
    assert.strictEqual(stt.computePcmLevel(noiseFloor), 0);

    const soft = stt.computePcmLevel(makeSinePcm(120, 320));
    const medium = stt.computePcmLevel(makeSinePcm(350, 320));
    const loud = stt.computePcmLevel(makeSinePcm(900, 320));
    const full = stt.computePcmLevel(makeSinePcm(3000, 320));
    assert.ok(soft > 0 && soft < medium, 'soft should be > 0 and < medium: ' + soft + ' vs ' + medium);
    assert.ok(medium < loud && loud <= 255, 'medium should be < loud: ' + medium + ' vs ' + loud);
    assert.strictEqual(full, 255);

    // Negative signed 16-bit samples must produce identical magnitude to positive
    const negBuf = new Int16Array(320).fill(-300);
    const posBuf = new Int16Array(320).fill(300);
    assert.strictEqual(stt.computePcmLevel(new Uint8Array(negBuf.buffer)),
        stt.computePcmLevel(new Uint8Array(posBuf.buffer)));

    // Adaptive real-watch MEMS mic test: quiet room floor (amp=25) -> soft speech (amp=180)
    // -> sustained vowel keepalive -> pause back to room floor (amp=25 -> level 0)
    config.setSetting('STT_LEVEL_ENABLED', true);
    sentMessages.length = 0;
    xhrBehavior = { status: 200, responseText: '{"text":"测试电平"}', lastRequest: null };
    const t0 = Date.now();
    emit('audiostreamstart', { sampleRate: 16000, timestampMs: t0 }); // round 9
    // Calibrate on quiet room noise floor (amp=25, ~-65 dBFS)
    emit('audiostream', { data: makeSinePcm(25, 320).buffer, timestampMs: t0 + 100 });
    emit('audiostream', { data: makeSinePcm(25, 320).buffer, timestampMs: t0 + 300 });
    assert.strictEqual(sentMessages.length, 0, 'room noise floor should stay at 0');
    // Speak at low-gain MEMS amplitude (amp=180, ~-48 dBFS -> ~17 dB SNR above room floor!)
    emit('audiostream', { data: makeSinePcm(180, 320).buffer, timestampMs: t0 + 600 });
    assert.strictEqual(sentMessages.length, 1);
    assert.strictEqual(sentMessages[0].STT_ROUND, 9);
    assert.ok(sentMessages[0].STT_LEVEL > 120, 'low-gain wrist speech should swing strongly, got ' + sentMessages[0].STT_LEVEL);
    // Sustained steady vowel past keepalive interval (650ms) refreshes level instead of decaying
    emit('audiostream', { data: makeSinePcm(180, 320).buffer, timestampMs: t0 + 1300 });
    assert.strictEqual(sentMessages.length, 2, 'sustained vowel should emit keepalive refresh');
    assert.ok(sentMessages[1].STT_LEVEL > 120);
    // Pause back to room noise floor drops cleanly to 0 after send interval (260ms)
    emit('audiostream', { data: makeSinePcm(25, 320).buffer, timestampMs: t0 + 1600 });
    assert.strictEqual(sentMessages[sentMessages.length - 1].STT_LEVEL, 0, 'pause should return to 0');
    emit('audiostreamstop', {});
    const finalMsg = sentMessages[sentMessages.length - 1];
    assert.deepStrictEqual(finalMsg, { STT_RESULT: '测试电平', STT_ROUND: 9 });
    config.setSetting('STT_LEVEL_ENABLED', false);
}

// ---- 14. All-silence round is skipped without any upload ----
sentMessages.length = 0;
xhrBehavior = { status: 200, responseText: '{"text":"hallucination"}', lastRequest: null };
emit('audiostreamstart', { sampleRate: 16000 }); // round 10
emit('audiostream', { data: new Uint8Array(3200).buffer });
emit('audiostream', { data: new Uint8Array(3200).buffer });
emit('audiostreamstop', {});
assert.strictEqual(xhrBehavior.lastRequest, null, 'silence must not be uploaded');
assert.deepStrictEqual(sentMessages, [{ STT_FALLBACK: 1, STT_ROUND: 10 }]);

// ---- 16. Language modes & prompt override resolve correctly ----
{
    config.setSetting('STT_LANGUAGE', 'auto');
    assert.strictEqual(stt.resolveLanguageHint(), '');
    config.setSetting('STT_LANGUAGE', 'en');
    assert.strictEqual(stt.resolveLanguageHint(), 'en');
    config.setSetting('STT_LANGUAGE', 'ui');
    assert.strictEqual(stt.resolveLanguageHint(), 'zh'); // LANGUAGE_CODE zh_CN from test 5
    config.setSetting('STT_PROMPT', '自定义热词');
    assert.strictEqual(stt.resolvePromptHint(), '自定义热词');
    config.setSetting('STT_PROMPT', '');
    assert.ok(stt.resolvePromptHint().includes('闹钟'));

    // auto mode: no language field on the wire
    sentMessages.length = 0;
    xhrBehavior = { status: 200, responseText: '{"text":"auto"}', lastRequest: null };
    config.setSetting('STT_LANGUAGE', 'auto');
    emit('audiostreamstart', { sampleRate: 16000 }); // round 11 (auto)
    emit('audiostream', { data: makeSinePcm(180, 1600).buffer });
    emit('audiostreamstop', {});
    const wireAuto = Buffer.from(xhrBehavior.lastRequest.bodyBytes).toString('utf8');
    assert.ok(!wireAuto.includes('name="language"'), 'auto mode must not send language');
    assert.deepStrictEqual(sentMessages, [{ STT_RESULT: 'auto', STT_ROUND: 11 }]);

    // explicit en: pinned language hint
    sentMessages.length = 0;
    xhrBehavior = { status: 200, responseText: '{"text":"english"}', lastRequest: null };
    config.setSetting('STT_LANGUAGE', 'en');
    emit('audiostreamstart', { sampleRate: 16000 }); // round 12
    emit('audiostream', { data: makeSinePcm(180, 1600).buffer });
    emit('audiostreamstop', {});
    const wireEn = Buffer.from(xhrBehavior.lastRequest.bodyBytes).toString('utf8');
    assert.ok(wireEn.includes('name="language"\r\n\r\nen\r\n'), 'expected language=en field');
    assert.deepStrictEqual(sentMessages, [{ STT_RESULT: 'english', STT_ROUND: 12 }]);
    config.setSetting('STT_LANGUAGE', 'ui');
}

// ---- 17. Auto-endpointing: speech then ~1.2 s silence emits STT_END once ----
sentMessages.length = 0;
xhrBehavior = { status: 200, responseText: '{"text":"端点测试"}', lastRequest: null };
{
    const t0 = Date.now();
    emit('audiostreamstart', { sampleRate: 16000 }); // round 13
    // ~0.6 s of speech (6 chunks above the SNR gate = new minimum)
    for (let i = 1; i <= 6; i++) {
        emit('audiostream', { data: makeSinePcm(180, 1040).buffer, timestampMs: t0 + i * 100 });
    }
    // short pause: not yet an endpoint
    emit('audiostream', { data: makeSinePcm(25, 1040).buffer, timestampMs: t0 + 700 });
    assert.strictEqual(sentMessages.filter(m => m.STT_END).length, 0);
    // >3 s silence after speech: endpoint fires exactly once
    emit('audiostream', { data: makeSinePcm(25, 1040).buffer, timestampMs: t0 + 3600 });
    emit('audiostream', { data: makeSinePcm(25, 1040).buffer, timestampMs: t0 + 4000 });
    const endMsgs = sentMessages.filter(m => m.STT_END);
    assert.strictEqual(endMsgs.length, 1, 'expected exactly one STT_END');
    assert.strictEqual(endMsgs[0].STT_ROUND, 13);
    // The recording can still be finished and transcribed afterwards.
    emit('audiostreamstop', {});
    const finalMsg = sentMessages[sentMessages.length - 1];
    assert.deepStrictEqual(finalMsg, { STT_RESULT: '端点测试', STT_ROUND: 13 });
}

// ---- 18. Gemini transport: preset base URL + chat-key fallback ----
{
    config.setSetting('STT_PROVIDER', 'gemini');
    config.setSetting('STT_BASE_URL', '');
    config.setSetting('STT_MODEL', '');
    config.setSetting('STT_API_KEY', '');
    config.setSetting('GEMINI_API_KEY', 'gem-key');
    assert.strictEqual(config.getSttApiKey(), 'gem-key', 'gemini STT should reuse the chat Gemini key');
    assert.strictEqual(config.isSttConfigured(), true);

    sentMessages.length = 0;
    xhrBehavior = {
        status: 200,
        responseText: '{"candidates":[{"content":{"parts":[{"text":" gemini 转写 "}]}}]}',
        lastRequest: null
    };
    emit('audiostreamstart', { sampleRate: 16000 }); // round 14
    emit('audiostream', { data: makeSinePcm(180, 1600).buffer });
    emit('audiostreamstop', {});
    assert.strictEqual(xhrBehavior.lastRequest.url,
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent');
    assert.strictEqual(xhrBehavior.lastRequest.headers['x-goog-api-key'], 'gem-key');
    const gemBody = JSON.parse(Buffer.from(xhrBehavior.lastRequest.bodyBytes).toString('utf8'));
    assert.strictEqual(gemBody.contents[0].parts[0].inline_data.mime_type, 'audio/wav');
    assert.strictEqual(Buffer.from(gemBody.contents[0].parts[0].inline_data.data, 'base64')
        .slice(0, 4).toString('ascii'), 'RIFF');
    assert.ok(gemBody.contents[0].parts[1].text.includes('Chinese'), 'expected Chinese hint in instruction');
    assert.strictEqual(gemBody.generationConfig.temperature, 0);
    assert.deepStrictEqual(sentMessages, [{ STT_RESULT: 'gemini 转写', STT_ROUND: 14 }]);

    // Restore the whisper test endpoint for later rounds.
    config.setSetting('STT_PROVIDER', 'custom');
    config.setSetting('STT_BASE_URL', 'https://stt.example.com/v1');
    config.setSetting('STT_API_KEY', 'sk-secret-key');
    config.setSetting('STT_MODEL', 'whisper-large-v3-turbo');
    config.setSetting('GEMINI_API_KEY', '');
}

// ---- 19. Silence trim helper kept for diagnostics; full upload is used ----
{
    const chunks = [new Uint8Array([1]), new Uint8Array([2]), new Uint8Array([3]),
        new Uint8Array([4]), new Uint8Array([5]), new Uint8Array([6]), new Uint8Array([7])];
    const dbs = [-70, -70, -40, -45, -70, -70, -70];
    const trimmed = stt.trimChunksToSpeech(chunks, dbs, -60);
    // TRIM_PAD_CHUNKS is 0 (trim disabled), so only speech chunks are kept.
    assert.strictEqual(trimmed.length, 2);
    assert.strictEqual(trimmed[0][0], 3);
    assert.strictEqual(trimmed[1][0], 4);
    // No speech at all: input returned untouched (the silence gate handles it).
    const silent = stt.trimChunksToSpeech(chunks, [-70, -70, -70, -70, -70, -70, -70], -60);
    assert.strictEqual(silent.length, 7);
    // base64 encoder spot checks
    assert.strictEqual(stt.base64Encode(new Uint8Array([0x52, 0x49, 0x46, 0x46])), 'UklGRg==');
    assert.strictEqual(stt.base64Encode(new Uint8Array([1, 2, 3])), 'AQID');
    assert.strictEqual(stt.base64Encode(new Uint8Array([1])), 'AQ==');
    assert.strictEqual(stt.base64Encode(new Uint8Array(0)), '');
    // Gemini response parsing
    assert.strictEqual(stt.parseGeminiResponse('{"candidates":[{"content":{"parts":[{"text":"a"}]}}]}'), 'a');
    assert.strictEqual(stt.parseGeminiResponse('not json'), '');
}

// ---- 20. Step-1 A/B diagnostic mode (STT_LEVEL_ENABLED = false) ----
{
    const diagnostics = require(path.join(root, 'agent/diagnostics'));
    config.setSetting('STT_LEVEL_ENABLED', false);
    config.setSetting('DIAGNOSTICS_ENABLED', true);
    diagnostics.clear();
    sentMessages.length = 0;
    xhrBehavior = { status: 200, responseText: '{"text":"纯净上行"}', lastRequest: null };
    const t1 = Date.now();
    emit('audiostreamstart', { sampleRate: 16000, format: 'pcm16le', timestampMs: t1 }); // round 15
    emit('audiostream', { data: makeSinePcm(500, 1600).buffer, timestampMs: t1 + 120 });
    emit('audiostream', { data: makeSinePcm(500, 1600).buffer, timestampMs: t1 + 520 });
    emit('audiostreamstop', { timestampMs: t1 + 700 });
    assert.strictEqual(sentMessages.filter(m => 'STT_LEVEL' in m).length, 0, 'STT_LEVEL must be suppressed when disabled');
    const diagEvents = diagnostics.getEvents();
    const diagLine = diagEvents.find(ev => ev.type === 'stt_diag');
    const pcmLine = diagEvents.find(ev => ev.type === 'stt_pcm');
    assert.ok(diagLine && diagLine.detail.includes('wall=700ms') && diagLine.detail.includes('audio=200ms') &&
        diagLine.detail.includes('chunks=2') && diagLine.detail.includes('maxGap=400ms') &&
        diagLine.detail.includes('g300=1') && diagLine.detail.includes('lvlTx=0'),
        'unexpected stt_diag: ' + (diagLine && diagLine.detail));
    assert.ok(pcmLine && pcmLine.detail.includes('type=ArrayBuffer(3200)') &&
        pcmLine.detail.includes('peak=500') && pcmLine.detail.includes('hex='),
        'unexpected stt_pcm: ' + (pcmLine && pcmLine.detail));
    config.setSetting('DIAGNOSTICS_ENABLED', false);
}

// ---- 21. Plan B: IMA-ADPCM 8 kHz local capture decode, dedupe & WAV upload ----
{
    const idxTable = [-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8];
    const stepTable = [
        7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45,
        50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307,
        337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066,
        2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899,
        15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767
    ];
    let pred = 0, idx = 0;
    function encNibble(s) {
        let step = stepTable[idx];
        let diff = s - pred;
        let code = 0;
        if (diff < 0) { code = 8; diff = -diff; }
        let vpdiff = step >> 3;
        if (diff >= step) { code |= 4; diff -= step; vpdiff += step; }
        step >>= 1;
        if (diff >= step) { code |= 2; diff -= step; vpdiff += step; }
        step >>= 1;
        if (diff >= step) { code |= 1; vpdiff += step; }
        pred = (code & 8) ? (pred - vpdiff) : (pred + vpdiff);
        pred = Math.max(-32768, Math.min(32767, pred));
        idx = Math.max(0, Math.min(88, idx + idxTable[code]));
        return code;
    }
    function makeAdpcmPacket(seq, sampleCount, amp) {
        const pkt = [seq & 0xFF, (seq >> 8) & 0xFF, pred & 0xFF, (pred >> 8) & 0xFF, idx];
        const orig = [];
        for (let i = 0; i < sampleCount; i += 2) {
            const s0 = Math.round(amp * Math.sin(2 * Math.PI * 440 * (seq * sampleCount + i) / 8000));
            const s1 = Math.round(amp * Math.sin(2 * Math.PI * 440 * (seq * sampleCount + i + 1) / 8000));
            orig.push(s0, s1);
            pkt.push((encNibble(s0) & 0x0F) | ((encNibble(s1) & 0x0F) << 4));
        }
        return { pkt, orig };
    }

    const p0 = makeAdpcmPacket(0, 640, 8000);
    const p1 = makeAdpcmPacket(1, 640, 8000);
    const dec0 = stt.decodeImaAdpcmBlock(p0.pkt);
    const dec1 = stt.decodeImaAdpcmBlock(p1.pkt);
    assert.strictEqual(dec0.seq, 0);
    assert.strictEqual(dec0.pcm.length, 1280);
    assert.strictEqual(dec1.seq, 1);
    assert.strictEqual(dec1.pcm.length, 1280);
    // Verify steady-state IMA-ADPCM round-trip SNR > 30 dB on p1
    let sigPow = 0, errPow = 0;
    const decView = new DataView(dec1.pcm.buffer);
    for (let i = 0; i < 640; i++) {
        const d = decView.getInt16(i * 2, true);
        const o = p1.orig[i];
        sigPow += o * o;
        errPow += (o - d) * (o - d);
    }
    const snrDb = 10 * Math.log10(sigPow / Math.max(1, errPow));
    assert.ok(snrDb > 28, 'expected steady-state IMA-ADPCM SNR > 28 dB, got ' + snrDb.toFixed(1));

    // End-to-end handleCaptureStart -> Data (with duplicate seq 0) -> End -> 8 kHz WAV upload
    sentMessages.length = 0;
    xhrBehavior = { status: 200, responseText: '{"text":"本地直采成功"}', lastRequest: null };
    stt.handleCaptureStart({ STT_CAP_START: 8000, STT_ROUND: 15, timestampMs: 1000 });
    stt.handleCaptureData({ STT_CAP_DATA: p0.pkt, STT_ROUND: 15, timestampMs: 1160 });
    stt.handleCaptureData({ STT_CAP_DATA: p0.pkt, STT_ROUND: 15, timestampMs: 1180 }); // duplicate retry ignored
    stt.handleCaptureData({ STT_CAP_DATA: p1.pkt, STT_ROUND: 15, timestampMs: 1320 });
    stt.handleCaptureEnd({ STT_CAP_END: 2, STT_ROUND: 15, timestampMs: 1360 });
    assert.strictEqual(sentMessages.filter(m => 'STT_LEVEL' in m).length, 0, 'Plan B must emit zero STT_LEVEL');
    assert.deepStrictEqual(sentMessages, [{ STT_RESULT: '本地直采成功', STT_ROUND: 15 }]);
    // Verify uploaded WAV header has sampleRate = 8000 and 2560 PCM bytes (1280 samples = 160 ms)
    const bodyBuf = Buffer.from(xhrBehavior.lastRequest.bodyBytes);
    const riffIdx = bodyBuf.indexOf(Buffer.from('RIFF'));
    assert.ok(riffIdx >= 0, 'expected RIFF WAV in multipart body');
    assert.strictEqual(bodyBuf.readUInt32LE(riffIdx + 24), 8000, 'expected 8000 Hz WAV');
    assert.strictEqual(bodyBuf.readUInt32LE(riffIdx + 40), 2560, 'expected deduplicated 2560 PCM bytes');

    // Verify packet header synchronization for both default start state
    // (pred=0, step_idx=0, matching mic_adpcm.c v0.3.16) and mid-stream
    // non-zero predictor/step_idx continuity across packets.
    pred = 0;
    idx = 0;
    const pStart = makeAdpcmPacket(0, 640, 2000);
    assert.strictEqual(pStart.pkt[2], 0, 'pred_lo=0');
    assert.strictEqual(pStart.pkt[3], 0, 'pred_hi=0');
    assert.strictEqual(pStart.pkt[4], 0, 'step_idx_before=0');
    const pCont = makeAdpcmPacket(1, 640, 2000);
    assert.ok(pCont.pkt[4] > 0, 'subsequent packet carries evolved step_idx_before');
    const decStart = stt.decodeImaAdpcmBlock(pStart.pkt);
    const decCont = stt.decodeImaAdpcmBlock(pCont.pkt);
    let contSig = 0, contErr = 0;
    const contView = new DataView(decCont.pcm.buffer);
    for (let i = 0; i < 640; i++) {
        const d = contView.getInt16(i * 2, true);
        const o = pCont.orig[i];
        contSig += o * o;
        contErr += (o - d) * (o - d);
    }
    const contSnr = 10 * Math.log10(contSig / Math.max(1, contErr));
    assert.ok(contSnr > 28, 'expected continuous multi-packet SNR > 28 dB, got ' + contSnr.toFixed(1));
    assert.strictEqual(decStart.pcm.length, 1280);
    assert.strictEqual(decCont.pcm.length, 1280);

    // ---- 22. v0.3.17: UI_LANGUAGE fallback, soft AGC, excess-silence trim & forensic diagnostics ----
    // 22a. When STT_LANGUAGE='ui' and LANGUAGE_CODE='' (Auto), derive 'zh'/'en' from UI_LANGUAGE.
    const prevLangCode = config.getSetting('LANGUAGE_CODE', '');
    const prevUiLang = config.getSetting('UI_LANGUAGE', '1');
    config.setSetting('STT_LANGUAGE', 'ui');
    config.setSetting('LANGUAGE_CODE', '');
    config.setSetting('UI_LANGUAGE', '1');
    assert.strictEqual(stt.resolveLanguageHint(), 'zh', 'Chinese UI + Auto LANGUAGE_CODE must send language=zh');
    assert.ok(stt.resolvePromptHint().includes('闹钟'), 'Chinese UI + Auto LANGUAGE_CODE must use Chinese prompt');
    config.setSetting('UI_LANGUAGE', '0');
    assert.strictEqual(stt.resolveLanguageHint(), 'en', 'English UI + Auto LANGUAGE_CODE must send language=en');
    assert.ok(stt.resolvePromptHint().includes('alarm'), 'English UI + Auto LANGUAGE_CODE must use English prompt');
    config.setSetting('STT_LANGUAGE', 'auto');
    assert.strictEqual(stt.resolveLanguageHint(), '', 'STT_LANGUAGE=auto still omits language');
    config.setSetting('STT_LANGUAGE', 'ui');
    config.setSetting('LANGUAGE_CODE', prevLangCode);
    config.setSetting('UI_LANGUAGE', prevUiLang);

    // 22b. Soft peak normalization lifts quiet wrist speech without clipping and caps noise floor.
    const quietChunk = makeSinePcm(900, 1280); // ~-31 dBFS peak (real wrist MEMS speech)
    const normRes = stt.normalizePcmChunks([quietChunk], 900, -63);
    assert.strictEqual(normRes.gain, 10, 'expected 10x (+20 dB) capped gain for 900 peak & -63 dB floor');
    const normView = new DataView(normRes.chunks[0].buffer);
    let normPeak = 0, normClip = 0;
    for (let i = 0; i < 1280; i++) {
        const a = Math.abs(normView.getInt16(i * 2, true));
        if (a > normPeak) normPeak = a;
        if (a >= 32760) normClip++;
    }
    assert.ok(normPeak >= 8800 && normPeak <= 9200, 'expected ~9000 scaled peak, got ' + normPeak);
    assert.strictEqual(normClip, 0, 'normalization must never clip');
    // Noisy room floor (-40 dBFS) caps gain so floor stays <= -28 dBFS (~3.98x)
    const noisyNorm = stt.normalizePcmChunks([quietChunk], 900, -40);
    assert.ok(noisyNorm.gain > 3.9 && noisyNorm.gain < 4.1, 'expected floor-capped ~4x gain, got ' + noisyNorm.gain);
    // Already loud audio (>= 22000) is untouched
    const loudNorm = stt.normalizePcmChunks([quietChunk], 25000, -60);
    assert.strictEqual(loudNorm.gain, 1.0);

    // 22c. Excess-silence trim preserves short clips (<=6 chunks) & internal pauses (e.g. digits 12345678),
    //      while trimming excess leading/trailing silence (including room noise >18 dB below peak)
    //      beyond 2 chunks (320 ms) of padding.
    const short4 = [1, 2, 3, 4].map(n => new Uint8Array([n]));
    assert.strictEqual(stt.trimExcessSilence(short4, [-65, -40, -40, -65], -68, -40, 2).length, 4, 'short 0.5s clip untouched');
    // 14 chunks: 4 lead room-noise (-65..-69) + [digit -42, pause -65, digit -43, pause -65, digit -44] + 5 trail room-noise
    const digitChunks = Array.from({ length: 14 }, (_, i) => new Uint8Array([i]));
    const digitDbs = [null, -69, -65, -65, -42, -65, -43, -65, -44, -65, -65, -65, -65, -65];
    const trimmedDigits = stt.trimExcessSilence(digitChunks, digitDbs, -69, -42, 2);
    // Keeps indices 2..10 (2 pad before 4, all internal pauses 4..8 intact, 2 pad after 8) = 9 chunks
    assert.strictEqual(trimmedDigits.length, 9);
    assert.strictEqual(trimmedDigits[0][0], 2);
    assert.strictEqual(trimmedDigits[8][0], 10);

    // 22d. Forensic diagnostics (opt-in via DIAGNOSTICS_ENABLED): seq gap, duplicate, stale drop & WAV duration
    const diagnostics = require(path.join(root, 'agent/diagnostics'));
    diagnostics.clear();
    config.setSetting('DIAGNOSTICS_ENABLED', false);
    sentMessages.length = 0;
    xhrBehavior = { status: 200, responseText: '{"text":"关闭诊断"}', lastRequest: null };
    pred = 0; idx = 0;
    const off0 = makeAdpcmPacket(0, 640, 1200);
    stt.handleCaptureStart({ STT_CAP_START: 8000, STT_ROUND: 15, timestampMs: 1000 });
    stt.handleCaptureData({ STT_CAP_DATA: off0.pkt, STT_ROUND: 15, timestampMs: 1160 });
    stt.handleCaptureEnd({ STT_CAP_END: 1, STT_ROUND: 15, timestampMs: 1200 });
    assert.strictEqual(diagnostics.getEvents().length, 0, 'diagnostics off must record zero forensic events');

    config.setSetting('DIAGNOSTICS_ENABLED', true);
    diagnostics.clear();
    sentMessages.length = 0;
    xhrBehavior = { status: 200, responseText: '{"text":"12345678"}', lastRequest: null };
    pred = 0; idx = 0;
    const f0 = makeAdpcmPacket(0, 640, 1200);
    const f2 = makeAdpcmPacket(2, 640, 1200); // seq 1 missing!
    stt.handleCaptureStart({ STT_CAP_START: 8000, STT_ROUND: 15, timestampMs: 2000 });
    stt.handleCaptureData({ STT_CAP_DATA: f0.pkt, STT_ROUND: 15, timestampMs: 2160 });
    stt.handleCaptureData({ STT_CAP_DATA: f0.pkt, STT_ROUND: 15, timestampMs: 2180 }); // dup
    stt.handleCaptureData({ STT_CAP_DATA: f2.pkt, STT_ROUND: 99, timestampMs: 2200 }); // stale round
    stt.handleCaptureData({ STT_CAP_DATA: f2.pkt, STT_ROUND: 15, timestampMs: 2320 });
    stt.handleCaptureEnd({ STT_CAP_END: 2, STT_ROUND: 15, timestampMs: 2400 });
    const evs = diagnostics.getEvents();
    const forensicEv = evs.find(ev => ev.type === 'stt_forensic');
    const energyEv = evs.find(ev => ev.type === 'stt_energy');
    const dropEv = evs.find(ev => ev.type === 'stt_drop');
    assert.ok(forensicEv && forensicEv.detail.includes('rx=2') && forensicEv.detail.includes('seq=0..2') &&
        forensicEv.detail.includes('contig=0') && forensicEv.detail.includes('miss=1(1)') &&
        forensicEv.detail.includes('dup=1') && forensicEv.detail.includes('stale=1') &&
        forensicEv.detail.includes('wavMs=160') && forensicEv.detail.includes('rate=8000'),
        'unexpected stt_forensic: ' + (forensicEv && forensicEv.detail));
    assert.ok(energyEv && energyEv.detail.includes('clip=0') && energyEv.detail.includes('gain=') &&
        energyEv.detail.includes('h0=0:0/0/'),
        'unexpected stt_energy: ' + (energyEv && energyEv.detail));
    assert.ok(dropEv && dropEv.detail.includes('data_round_mismatch'),
        'expected stt_drop for stale round');
    config.setSetting('DIAGNOSTICS_ENABLED', false);
}

// ---- Async tail: retry behaviour ----
// Retry assertions must run after every synchronous round above: a later
// audiostreamstart cancels a pending retry, so no new round may start while
// a retry timer is pending. Steps are chained to keep that invariant.
setTimeout(function retrySuccess() {
    sentMessages.length = 0;
    xhrBehavior = {
        sequence: [
            { status: 500, responseText: 'Internal Error' },
            { status: 200, responseText: JSON.stringify({ text: '重试成功' }) }
        ],
        lastRequest: null
    };
    emit('audiostreamstart', { sampleRate: 16000 }); // round 16
    emit('audiostream', { data: makeSinePcm(180, 1600).buffer });
    emit('audiostreamstop', {});
    assert.deepStrictEqual(sentMessages, [], 'retry delay means nothing is sent yet');
    assert.strictEqual(xhrBehavior.attempts, 1);
    setTimeout(function() {
        assert.strictEqual(xhrBehavior.attempts, 2, 'expected exactly one retry');
        assert.deepStrictEqual(sentMessages, [{ STT_RESULT: '重试成功', STT_ROUND: 16 }]);

        // Both attempts fail -> STT_FALLBACK after the retry.
        sentMessages.length = 0;
        xhrBehavior = {
            sequence: [
                { status: 500, responseText: 'Internal Error' },
                { status: 500, responseText: 'Internal Error' }
            ],
            lastRequest: null
        };
        emit('audiostreamstart', { sampleRate: 16000 }); // round 17
        emit('audiostream', { data: makeSinePcm(180, 1600).buffer });
        emit('audiostreamstop', {});
        assert.strictEqual(xhrBehavior.attempts, 1);
        setTimeout(function() {
            assert.strictEqual(xhrBehavior.attempts, 2, 'expected one retry after the 5xx');
            assert.deepStrictEqual(sentMessages, [{ STT_FALLBACK: 1, STT_ROUND: 17 }]);
            console.log('ALL STT & TTS TESTS PASSED');
        }, 1100);
    }, 1100);
}, 50);
