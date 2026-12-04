'use strict';

var assert = require('assert');
var store = require('../../app/src/pkjs/core/store');
var config = require('../../app/src/pkjs/core/config');
var diagnostics = require('../../app/src/pkjs/core/diagnostics');
var i18n = require('../../app/src/pkjs/core/i18n');

delete global.localStorage;
store._resetRamForTest();
diagnostics._resetForTest();

// Disabled by default -> drops events silently
assert.strictEqual(diagnostics.isEnabled(), false);
assert.strictEqual(diagnostics.record('test', 'ignored'), false);
assert.strictEqual(diagnostics.getEvents().length, 0);

// Enabled -> caps at MAX_EVENTS (120) and truncates report cleanly
config.update({ diag_enabled: true });
for (var i = 0; i < 150; i++) {
    assert.strictEqual(diagnostics.record('ev', 'msg-' + i), true);
}
var evs = diagnostics.getEvents();
assert.strictEqual(evs.length, diagnostics.MAX_EVENTS);
assert.strictEqual(evs[0].d, 'msg-30');
assert.strictEqual(evs[evs.length - 1].d, 'msg-149');

var shortReport = diagnostics.formatReport(120);
assert.ok(shortReport.length <= 120);
assert.ok(shortReport.indexOf('...\n') === 0);

// i18n checks
config.update({ ui_lang: '1', reply_lang: '' });
assert.strictEqual(i18n.isChinese(), true);
assert.strictEqual(i18n.primaryLanguage(), 'zh');

config.update({ ui_lang: '0', reply_lang: '' });
assert.strictEqual(i18n.isChinese(), false);
assert.strictEqual(i18n.primaryLanguage(), 'en');

config.update({ ui_lang: '1', reply_lang: 'ja_JP' });
assert.strictEqual(i18n.primaryLanguage(), 'ja');

console.log('diagnostics_i18n.test.js passed');
