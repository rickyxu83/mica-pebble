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

        // 4. Traditional Chinese prompt is converted to Simplified BEFORE both local intent and AI channel
        var tradLocalHandled = false;
        router.handlePrompt('設置五分鐘計時器', 't124', {
            transport: mockTx,
            providers: {
                generate: function() {
                    throw new Error('Traditional local timer command must hit local intent after T2S, not AI');
                }
            }
        }, function(tErr, tOut) {
            assert.strictEqual(tErr, null);
            assert.strictEqual(tOut, 'local');
            tradLocalHandled = true;
        });
        assert.strictEqual(tradLocalHandled, true);

        var aiPromptCaptured = null;
        router.handlePrompt('請解釋一下什麼是量子計算？', 't125', {
            transport: mockTx,
            providers: {
                generate: function(opts, cb) {
                    aiPromptCaptured = opts.messages[opts.messages.length - 1].text;
                    cb(null, { text: '好的', toolCalls: [] });
                }
            }
        }, function(aErr) {
            assert.strictEqual(aErr, null);
            assert.strictEqual(aiPromptCaptured, '请解释一下什么是量子计算？');

            // 5. Daily brief with NO AI key & empty health snapshot returns friendly missing-key reply
            var briefSent = [];
            config.update({ ui_lang: '1', llm_provider: 'gemini', llm_gemini_key: '' });
            router.handlePrompt('今日简报', 't126', {
                transport: { send: function(m) { briefSent.push(m); } },
                watchRpc: {
                    fetchHealthSnapshot: function(cb) { cb(new Error('timeout'), null); }
                }
            }, function(bErr, bOut) {
                assert.ok(bErr && bErr.message === 'missing_api_key');
                assert.strictEqual(bOut, '请先在手机 Mica 设置页填写 AI API 密钥。');
                assert.ok(briefSent.some(function(m) { return m.CHAT_CHUNK && m.CHAT_CHUNK.indexOf('AI API 密钥') >= 0; }));
                assert.ok(briefSent.some(function(m) { return m.CHAT_DONE === 1; }));

                // Also verify cloud OpenAI preset (DeepSeek) with empty key returns friendly missing_api_key
                config.update({ llm_provider: 'openai', llm_openai_service: 'deepseek', llm_openai_key: '' });
                router.handlePrompt('今日简报', 't127', {
                    transport: { send: function() {} },
                    watchRpc: { fetchHealthSnapshot: function(cb) { cb(null, null); } }
                }, function(dErr, dOut) {
                    assert.ok(dErr && dErr.message === 'missing_api_key');
                    assert.strictEqual(dOut, '请先在手机 Mica 设置页填写 AI API 密钥。');
                    console.log('router_e2e.test.js passed');
                });
            });
        });
    });
});
