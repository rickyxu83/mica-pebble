'use strict';

var assert = require('assert');
var store = require('../../app/src/pkjs/core/store');
var config = require('../../app/src/pkjs/core/config');
var protocol = require('../../app/src/pkjs/core/protocol');
var transport = require('../../app/src/pkjs/core/transport');
var decoder = require('../../app/src/pkjs/stt/decoder');
var assemblerMod = require('../../app/src/pkjs/stt/assembler');
var forensic = require('../../app/src/pkjs/stt/forensic');
var sttPipeline = require('../../app/src/pkjs/stt/pipeline');

var memStorage = {};
global.localStorage = {
    getItem: function(k) { return Object.prototype.hasOwnProperty.call(memStorage, k) ? memStorage[k] : null; },
    setItem: function(k, v) { memStorage[k] = String(v); },
    removeItem: function(k) { delete memStorage[k]; }
};
store._resetRamForTest();

function makeUlawPacket(seq, sampleCount, valByte) {
    var buf = new Uint8Array(6 + sampleCount);
    buf[0] = seq & 0xFF;
    buf[1] = (seq >> 8) & 0xFF;
    buf[2] = 0; buf[3] = 0; buf[4] = 0;
    for (var i = 0; i < sampleCount; i++) buf[6 + i] = valByte;
    var c = decoder.crc8(buf, 0, 5, 0);
    buf[5] = decoder.crc8(buf, 6, sampleCount, c);
    return buf;
}

// 1. CRC verification rejects corrupted packet
var good = makeUlawPacket(0, 320, 0xFF);
var decGood = decoder.decodePacket(good, protocol.VOICE_CODEC.ULAW_8K);
assert.strictEqual(decGood.crcOk, true);
assert.strictEqual(decGood.samples.length, 320);

var bad = new Uint8Array(good);
bad[20] ^= 0x01;
var decBad = decoder.decodePacket(bad, protocol.VOICE_CODEC.ULAW_8K);
assert.strictEqual(decBad.crcOk, false);
assert.strictEqual(decBad.samples, null);

// 2. Assembler fills exact silence on seq gap (NEVER stitches out of time) & flags ble_drop above 15%
var asm = assemblerMod.createAssembler(1, protocol.VOICE_CODEC.ULAW_8K, Date.now() - 400);
asm.addDecoded(decoder.decodePacket(makeUlawPacket(0, 320, 0x80), protocol.VOICE_CODEC.ULAW_8K));
// Skip seq 1 intentionally -> 1 missing out of 3 (33% > 15%)
asm.addDecoded(decoder.decodePacket(makeUlawPacket(2, 320, 0x80), protocol.VOICE_CODEC.ULAW_8K));
var finGap = asm.finalize(3, 0, Date.now());
assert.deepStrictEqual(finGap.meta.missingSeqs, [1]);
assert.strictEqual(finGap.meta.totalSamples, 960, 'must pad missing seq with exact 320 zero samples');
assert.strictEqual(finGap.rejectReason, 'ble_drop');
assert.strictEqual(finGap.wavBytes.length, 44 + 960 * 2);

// 3. Full pipeline + forensic capture + LAN POST + temperature=0 & empty default prompt
var sentToWatch = [];
var mockPebble = {
    addEventListener: function() {},
    sendAppMessage: function(payload, ok) {
        sentToWatch.push(payload);
        setTimeout(ok, 1);
    }
};
transport._resetForTest(mockPebble);
transport.init(mockPebble);
forensic.clear();
sttPipeline._resetForTest();

config.update({
    ui_lang: '1',
    reply_lang: '',
    stt_provider: 'groq',
    stt_api_key: 'gsk-live-test',
    stt_prompt: '',
    forensic_enabled: true,
    forensic_upload_url: 'http://192.168.1.99:8787/mica-wav'
});

var uploadedUrls = [];
var sttMultipartBody = null;
function FakeXhr() {
    var self = this;
    this.headers = {};
    this.open = function(m, u) { self.method = m; self.url = u; };
    this.setRequestHeader = function(k, v) { self.headers[k] = v; };
    this.abort = function() {};
    this.send = function(body) {
        uploadedUrls.push(self.url);
        if (self.url.indexOf('transcriptions') >= 0) {
            sttMultipartBody = Buffer.from(body).toString('utf8');
            setTimeout(function() {
                self.status = 200;
                self.responseText = JSON.stringify({ text: '测试测试' });
                self.onload();
            }, 5);
        } else {
            // LAN forensic receiver
            assert.strictEqual(self.headers['Content-Type'], 'audio/wav');
            assert.ok(self.headers['X-Mica-Meta']);
            setTimeout(function() {
                self.status = 200;
                self.responseText = '{"ok":true}';
                self.onload();
            }, 5);
        }
    };
}

var opts = { XMLHttpRequest: FakeXhr, tailGraceMs: 20 };
sttPipeline.handleMessage({ VOICE_START: protocol.VOICE_CODEC.ULAW_8K, VOICE_ROUND: 7 }, opts);
for (var s = 0; s < 4; s++) {
    sttPipeline.handleMessage({
        VOICE_CHUNK: makeUlawPacket(s, 320, 0x90),
        VOICE_ROUND: 7
    }, opts);
}
sttPipeline.handleMessage({ VOICE_END: 4, VOICE_ROUND: 7 }, opts);

setTimeout(function() {
    // Verify watch received exact transcript for round 7
    var reply = sentToWatch.find(function(m) { return m.VOICE_TEXT !== undefined; });
    assert.ok(reply, 'expected VOICE_TEXT sent to watch');
    assert.strictEqual(reply.VOICE_ROUND, 7);
    assert.strictEqual(reply.VOICE_TEXT, '测试测试');

    // Verify temperature=0, language=zh, and NO default prompt in multipart
    assert.ok(sttMultipartBody.indexOf('name="temperature"\r\n\r\n0') >= 0);
    assert.ok(sttMultipartBody.indexOf('name="language"\r\n\r\nzh') >= 0);
    assert.strictEqual(sttMultipartBody.indexOf('name="prompt"'), -1, 'default prompt must be omitted');

    // Verify forensic ring holds bit-identical WAV + transcript metadata + LAN upload fired
    var fp = forensic.getClayPayload();
    assert.strictEqual(fp.count, 1);
    assert.strictEqual(fp.latest.meta.round, 7);
    assert.strictEqual(fp.latest.meta.transcript, '测试测试');
    assert.strictEqual(typeof fp.latest.meta.speechPct, 'number');
    assert.ok(fp.latest.wavBase64.length > 100);
    assert.ok(uploadedUrls.some(function(u) { return u.indexOf('8787/mica-wav') >= 0; }));

    // Simulate iOS Pebble App restarting PKJS when user opens Settings:
    // RAM wiped, forensic.getClayPayload() must transparently reload latest WAV + transcript from localStorage!
    var savedB64 = fp.latest.wavBase64;
    forensic._resetRamForTest();
    store._resetRamForTest();
    var reloaded = forensic.getClayPayload();
    assert.strictEqual(reloaded.count, 1);
    assert.strictEqual(reloaded.latest.meta.round, 7);
    assert.strictEqual(reloaded.latest.meta.transcript, '测试测试');
    assert.strictEqual(reloaded.latest.wavBase64, savedB64, 'WAV must survive PKJS restart');
    console.log('stt_pipeline.test.js passed');
}, 60);
