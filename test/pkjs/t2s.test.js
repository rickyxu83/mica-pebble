'use strict';

var assert = require('assert');
var t2s = require('../../app/src/pkjs/stt/t2s');
var intentParser = require('../../app/src/pkjs/intents/parser');

// 1. Structural integrity of the data-driven pair table
var tokens = t2s._PAIR_TOKENS;
var seen = {};
var simpSet = {};
for (var i = 0; i < tokens.length; i++) {
    var tok = tokens[i];
    assert.strictEqual(tok.length, 2, 'every pair token must be exactly 2 chars: ' + tok);
    var t = tok.charAt(0);
    var s = tok.charAt(1);
    assert.notStrictEqual(t, s, 'pair must map distinct chars: ' + tok);
    assert.ok(t.charCodeAt(0) >= 0x80, 'ASCII must never be a mapping key: ' + tok);
    assert.strictEqual(seen[t], undefined, 'duplicate key in table: ' + t);
    seen[t] = s;
    simpSet[s] = true;
}
var keys = Object.keys(seen);
for (var k = 0; k < keys.length; k++) {
    assert.strictEqual(simpSet[keys[k]], undefined, 'simplified char must not also be a key: ' + keys[k]);
}

// 2. All 16 mandatory real-device cases from RC4 brief
var mandatory = [
    ['驗證碼', '验证码'],
    ['鬧鐘', '闹钟'],
    ['點', '点'],
    ['設', '设'],
    ['錄', '录'],
    ['開', '开'],
    ['關', '关'],
    ['麼', '么'],
    ['這', '这'],
    ['們', '们'],
    ['還', '还'],
    ['來', '来'],
    ['時間', '时间'],
    ['帶傘', '带伞'],
    ['請', '请'],
    ['點點欄目', '点点栏目']
];
for (var m = 0; m < mandatory.length; m++) {
    var src = mandatory[m][0];
    var exp = mandatory[m][1];
    assert.strictEqual(t2s.toSimplified(src), exp, 'failed on: ' + src);
    assert.strictEqual(t2s.toSimplified(exp), exp, 'must be idempotent on: ' + exp);
}

// 3. Full sentences, ASCII, digits, and punctuation must remain intact
var asciiMixed = 'Set timer 5m! 驗證碼 384920, 12345678? OK (test_01) [a-z]';
assert.strictEqual(
    t2s.toSimplified(asciiMixed),
    'Set timer 5m! 验证码 384920, 12345678? OK (test_01) [a-z]'
);
assert.strictEqual(
    t2s.toSimplified('請不吝點讚訂閱轉發打賞支持明鏡與點點欄目'),
    '请不吝点赞订阅转发打赏支持明镜与点点栏目'
);

// 4. Verify Traditional voice command matches local intent parser after T2S
var tradCmd = '設置明天晚上十點鬧鐘';
var simpCmd = t2s.toSimplified(tradCmd);
assert.strictEqual(simpCmd, '设置明天晚上十点闹钟');
var parsed = intentParser.parse(simpCmd, new Date(2026, 11, 5, 10, 0, 0));
assert.ok(parsed && parsed.kind === 'alarm', 'simplified alarm command must match local intent');

console.log('t2s.test.js passed (' + keys.length + ' pairs)');
