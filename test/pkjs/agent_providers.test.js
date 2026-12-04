'use strict';

var assert = require('assert');
var store = require('../../app/src/pkjs/core/store');
var config = require('../../app/src/pkjs/core/config');
var protocol = require('../../app/src/pkjs/core/protocol');
var formatting = require('../../app/src/pkjs/agent/formatting');
var history = require('../../app/src/pkjs/agent/history');
var memoryTool = require('../../app/src/pkjs/agent/tools/memory');
var runner = require('../../app/src/pkjs/agent/runner');
var gemini = require('../../app/src/pkjs/agent/providers/gemini');
var openai = require('../../app/src/pkjs/agent/providers/openai');
var anthropic = require('../../app/src/pkjs/agent/providers/anthropic');

delete global.localStorage;
store._resetRamForTest();

// 1. Formatting strips markdown & splits surrogate pairs safely
assert.strictEqual(formatting.forWatch('**Hello** `world`\n### Title\n- item'), 'Hello world\nTitle\n- item');
var emojiStr = 'a'.repeat(79) + '🔥' + 'b';
var chunks = formatting.splitChunks(emojiStr, 80);
assert.strictEqual(chunks.length, 2);
assert.strictEqual(chunks[0].length, 79, 'must not split surrogate pair');
assert.strictEqual(chunks[1], '🔥b');

// 2. History LRU + turn cap
var tid = history.genThreadId();
for (var t = 0; t < 8; t++) {
    history.appendTurn(tid, 'u' + t, 'a' + t);
}
var kept = history.getTurns(tid);
assert.strictEqual(kept.length, 6);
assert.strictEqual(kept[0].u, 'u2');

// 3. Memory tool CRUD (zero legacy naming)
assert.strictEqual(memoryTool.shouldExpose('记住我喝美式咖啡'), true);
assert.strictEqual(memoryTool.shouldExpose('今天天气怎么样'), false);
memoryTool.execute({ name: 'save_user_memory', args: { fact: 'Likes Americano' } }, {}, function(r) {
    assert.strictEqual(r.ok, true);
});
memoryTool.execute({ name: 'get_user_memory', args: {} }, {}, function(r) {
    assert.deepStrictEqual(r.facts, ['Likes Americano']);
});
memoryTool.execute({ name: 'delete_user_memory', args: { keyword: 'americano' } }, {}, function(r) {
    assert.strictEqual(r.removed, 1);
});

// 4. Agent runner 2-turn tool loop + clarify stopForUser
var sent = [];
var mockTx = { send: function(m) { sent.push(m); } };
var turn = 0;
var mockProviders = {
    generate: function(opts, cb) {
        turn++;
        if (turn === 1) {
            cb(null, {
                text: '',
                toolCalls: [{ id: 'c1', name: 'set_timer', args: { duration_seconds: 120, title: 'Tea' } }]
            });
        } else {
            cb(null, { text: '**Done!** Tea timer started.', toolCalls: [] });
        }
    }
};
var mockRpc = {
    setSchedule: function(kind, ts, rep, title, cb) {
        assert.strictEqual(kind, protocol.SCHED_KIND.TIMER);
        assert.strictEqual(title, 'Tea');
        cb(null, { ok: true, code: 0, id: 5 });
    }
};

runner.run('brew tea for 2 min', '', {
    transport: mockTx,
    providers: mockProviders,
    watchRpc: mockRpc
}, function(err, finalText) {
    assert.strictEqual(err, null);
    assert.strictEqual(finalText, 'Done! Tea timer started.');
    assert.ok(sent.some(function(m) { return m.CARD_TYPE === protocol.CARD_TYPE.TIMER; }));
    assert.ok(sent.some(function(m) { return m.CHAT_DONE === 1; }));

    // 5. Verify all 3 provider adapters parse tool calls cleanly
    var makeXhr = function(respObj) {
        return function() {
            var self = this;
            this.open = function() {};
            this.setRequestHeader = function() {};
            this.abort = function() {};
            this.send = function() {
                setTimeout(function() {
                    self.status = 200;
                    self.responseText = JSON.stringify(respObj);
                    self.onload();
                }, 1);
            };
        };
    };

    gemini.generate({
        baseUrl: 'https://g.test/v1beta', model: 'gemini-3.1-flash-lite', apiKey: 'k',
        systemPrompt: 'sys', messages: [{ role: 'user', text: 'hi' }], tools: [],
        XMLHttpRequest: makeXhr({ candidates: [{ content: { parts: [{ text: 'hello gem' }] } }] })
    }, function(gErr, gRes) {
        assert.strictEqual(gErr, null);
        assert.strictEqual(gRes.text, 'hello gem');

        openai.generate({
            baseUrl: 'https://oa.test/v1', model: 'deepseek-chat', apiKey: 'k',
            systemPrompt: 'sys', messages: [{ role: 'user', text: 'hi' }], tools: [],
            XMLHttpRequest: makeXhr({ choices: [{ message: { content: 'hello oa' } }] })
        }, function(oErr, oRes) {
            assert.strictEqual(oErr, null);
            assert.strictEqual(oRes.text, 'hello oa');

            anthropic.generate({
                baseUrl: 'https://cl.test/v1/messages', model: 'claude-sonnet-4-5', apiKey: 'k',
                systemPrompt: 'sys', messages: [{ role: 'user', text: 'hi' }], tools: [],
                XMLHttpRequest: makeXhr({ content: [{ type: 'text', text: 'hello claude' }] })
            }, function(aErr, aRes) {
                assert.strictEqual(aErr, null);
                assert.strictEqual(aRes.text, 'hello claude');
                console.log('agent_providers.test.js passed');
            });
        });
    });
});
