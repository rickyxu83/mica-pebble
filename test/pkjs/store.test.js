'use strict';

var assert = require('assert');
var store = require('../../app/src/pkjs/core/store');
var protocol = require('../../app/src/pkjs/core/protocol');

function createMockLocalStorage(initial) {
    var map = Object.assign({}, initial || {});
    return {
        get length() { return Object.keys(map).length; },
        key: function(i) { return Object.keys(map)[i] || null; },
        getItem: function(k) { return Object.prototype.hasOwnProperty.call(map, k) ? map[k] : null; },
        setItem: function(k, v) { map[k] = String(v); },
        removeItem: function(k) { delete map[k]; },
        _dump: function() { return Object.assign({}, map); }
    };
}

// 1. Purge legacy keys on first launch while preserving mica.* keys
global.localStorage = createMockLocalStorage({
    'clay-settings': '{"LLM_PROVIDER":"gemini"}',
    'oldLon': '116.4',
    'oldLat': '39.9',
    'legacy_reminders': '[]',
    'mica.keep': '"ok"'
});
store._resetRamForTest();

var purged = store.purgeLegacyIfNeeded();
assert.strictEqual(purged, 4, 'should purge all 4 non-mica. keys');
assert.strictEqual(store.getRaw(store.SCHEMA_KEY), protocol.SCHEMA_VERSION);
assert.strictEqual(store.getJson('mica.keep', null), 'ok');
assert.strictEqual(global.localStorage.getItem('oldLon'), null);
assert.strictEqual(global.localStorage.getItem('clay-settings'), null);

// Second call is a no-op (even if Clay later creates clay-settings)
global.localStorage.setItem('clay-settings', '{"ui_lang":"1"}');
assert.strictEqual(store.purgeLegacyIfNeeded(), 0);
assert.strictEqual(global.localStorage.getItem('clay-settings'), '{"ui_lang":"1"}');

// 2. Privacy-mode throwing localStorage falls back cleanly to RAM
global.localStorage = {
    get length() { throw new Error('SecurityError'); },
    getItem: function() { throw new Error('SecurityError'); },
    setItem: function() { throw new Error('QuotaExceeded'); },
    removeItem: function() { throw new Error('SecurityError'); }
};
store._resetRamForTest();
assert.strictEqual(store.setJson('mica.test', {a: 1}), true);
assert.deepStrictEqual(store.getJson('mica.test', null), {a: 1});
store.remove('mica.test');
assert.strictEqual(store.getJson('mica.test', 'fallback'), 'fallback');

console.log('store.test.js passed');
