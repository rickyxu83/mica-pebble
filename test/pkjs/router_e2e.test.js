'use strict';

var assert = require('assert');
var store = require('../../app/src/pkjs/core/store');
var config = require('../../app/src/pkjs/core/config');
var protocol = require('../../app/src/pkjs/core/protocol');
var transport = require('../../app/src/pkjs/core/transport');
var router = require('../../app/src/pkjs/router/intent_router');
var timelineMirror = require('../../app/src/pkjs/services/timeline_mirror');

delete global.localStorage;
store._resetRamForTest();

// 1. Timeline mirror silently absorbs network/token errors without throwing or blocking
global.Pebble = {
    getTimelineToken: function(ok, err) { err('no_rebble_account'); }
};
timelineMirror.pushPin(10, 1800000000, 'Silent test');
timelineMirror.deletePin(10);
delete global.Pebble;

// 2. Coach intent collects watch health snapshot and hands off enriched prompt to AI runner
var sent = [];
var mockTx = { send: function(m) { sent.push(m); } };
var capturedPrompt = null;
var mockRpc = {
    fetchHealthSnapshot: function(cb) {
        cb(null, { steps: 6200, sleepMinutes: 450, restfulMinutes: 180, restingHr: 58, currentHr: 72, activeMinutes: 35, distanceMeters: 4200 });
    }
};
var mockProviders = {
    generate: function(opts, cb) {
        capturedPrompt = opts.messages[opts.messages.length - 1].text;
        cb(null, { text: '今日步数 6200，状态不错！', toolCalls: [] });
    }
};

config.update({ ui_lang: '1' });
router.handlePrompt('今日简报', '', {
    transport: mockTx,
    watchRpc: mockRpc,
    providers: mockProviders
}, function(err, out) {
    assert.strictEqual(err, null);
    assert.ok(capturedPrompt && capturedPrompt.indexOf('6200') >= 0, 'coach must inject watch health metrics');
    assert.strictEqual(out, '今日步数 6200，状态不错！');

    // 3. Clarify answer routes back to AI runner cleanly
    var clarifyCaptured = null;
    router.handleClarifyAnswer('alarm_day', '明天早上', 't123', {
        transport: mockTx,
        providers: {
            generate: function(opts, cb) {
                clarifyCaptured = opts.messages[opts.messages.length - 1].text;
                cb(null, { text: '好的，已按明天早上处理。', toolCalls: [] });
            }
        }
    }, function(cErr, cOut) {
        assert.strictEqual(cErr, null);
        assert.ok(clarifyCaptured.indexOf('alarm_day') >= 0 && clarifyCaptured.indexOf('明天早上') >= 0);
        assert.strictEqual(cOut, '好的，已按明天早上处理。');
        console.log('router_e2e.test.js passed');
    });
});
