'use strict';

var assert = require('assert');
var store = require('../../app/src/pkjs/core/store');
var config = require('../../app/src/pkjs/core/config');
var protocol = require('../../app/src/pkjs/core/protocol');
var transport = require('../../app/src/pkjs/core/transport');
var decoder = require('../../app/src/pkjs/stt/decoder');
var pipeline = require('../../app/src/pkjs/stt/pipeline');

var mem = {};
global.localStorage = {
    getItem: function(k) { return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null; },
    setItem: function(k, v) { mem[k] = String(v); },
    removeItem: function(k) { delete mem[k]; }
};
store._resetRamForTest();

function packet(seq) {
    var buf = new Uint8Array(326);
    buf[0] = seq & 255; buf[1] = seq >> 8;
    for (var i = 6; i < 326; i++) buf[i] = 0x90;
    var c = decoder.crc8(buf, 0, 5, 0);
    buf[5] = decoder.crc8(buf, 6, 320, c);
    return buf;
}

function feedRound(round, opts) {
    pipeline.handleMessage({ VOICE_START: protocol.VOICE_CODEC.ULAW_8K, VOICE_ROUND: round }, opts);
    for (var i = 0; i < 2; i++) {
        pipeline.handleMessage({ VOICE_CHUNK: packet(i), VOICE_ROUND: round }, opts);
    }
    pipeline.handleMessage({ VOICE_END: 2, VOICE_ROUND: round }, opts);
}

var sent = [];
var mockPebble = {
    addEventListener: function() {},
    sendAppMessage: function(payload, ok) {
        sent.push(payload);
        if (ok) setTimeout(ok, 1);
    }
};

function resetChannel() {
    sent = [];
    transport._resetForTest(mockPebble);
    transport.init(mockPebble);
    pipeline._resetForTest();
}

assert.strictEqual(pipeline.STT_RESULT_TIMEOUT_MS, 10000);
resetChannel();
config.update({
    stt_provider: 'system',
    stt_api_key: 'must-not-be-used',
    stt_base_url: 'https://must-not-be-used.test/v1'
});
var systemXhrCount = 0;
function SystemForbiddenXhr() { systemXhrCount++; }
feedRound(90, { XMLHttpRequest: SystemForbiddenXhr, resultTimeoutMs: 30 });
setTimeout(function() {
    assert.strictEqual(systemXhrCount, 0, 'system provider must not construct any cloud XHR');
    assert.ok(sent.some(function(m) { return m.VOICE_FALLBACK === 1 && m.VOICE_ROUND === 90; }));

    // Hung request: one attempt only, explicit timeout, abort, and late-result drop.
    resetChannel();
    config.update({ stt_provider: 'groq', stt_api_key: 'gsk-test', stt_base_url: '' });
    var uploadCount = 0;
    var hung = null;
    function HungXhr() {
        var self = this;
        hung = self;
        this.aborted = false;
        this.open = function() {};
        this.setRequestHeader = function() {};
        this.send = function() { uploadCount++; };
        this.abort = function() { self.aborted = true; };
    }
    feedRound(91, { XMLHttpRequest: HungXhr, resultTimeoutMs: 30 });
    setTimeout(function() {
        assert.strictEqual(uploadCount, 1, 'timeout path must not retry or switch providers');
        assert.strictEqual(hung.aborted, true);
        var timeoutMsg = sent.find(function(m) { return m.VOICE_ERROR !== undefined; });
        assert.ok(timeoutMsg, 'watch must receive an explicit timeout');
        assert.strictEqual(timeoutMsg.VOICE_ERROR, '识别超时 · 请重试');
        assert.strictEqual(timeoutMsg.VOICE_ROUND, 91);
        assert.ok(!sent.some(function(m) { return m.VOICE_TEXT !== undefined; }));

        // A maliciously late onload must be inert after timeout/abort.
        hung.status = 200;
        hung.responseText = JSON.stringify({ text: '設置十分鐘計時器' });
        hung.onload();
        setTimeout(function() {
            assert.ok(!sent.some(function(m) { return m.VOICE_TEXT !== undefined; }),
                'late transcript must never reach the watch/intents');

            // Normal response inside the deadline still works and passes T2S.
            resetChannel();
            function SlowXhr() {
                var self = this;
                this.open = function() {};
                this.setRequestHeader = function() {};
                this.abort = function() {};
                this.send = function() {
                    setTimeout(function() {
                        self.status = 200;
                        self.responseText = JSON.stringify({ text: '設置五分鐘計時器' });
                        self.onload();
                    }, 5);
                };
            }
            feedRound(92, { XMLHttpRequest: SlowXhr, resultTimeoutMs: 40 });
            setTimeout(function() {
                var ok = sent.find(function(m) { return m.VOICE_TEXT !== undefined; });
                assert.ok(ok, 'response inside deadline must be accepted');
                assert.strictEqual(ok.VOICE_TEXT, '设置五分钟计时器');
                assert.strictEqual(ok.VOICE_ROUND, 92);
                console.log('stt_timeout.test.js passed (system zero-XHR + 10s policy + abort + late drop + normal response)');
            }, 70);
        }, 30);
    }, 70);
}, 30);
