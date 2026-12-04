'use strict';

var assert = require('assert');
var store = require('../../app/src/pkjs/core/store');
var quiet = require('../../app/src/pkjs/services/quiet');

delete global.localStorage;
store._resetRamForTest();
quiet._resetForTest();

var calls = [];
global.Pebble = {
    subscribeToSource: function(uuid, src, cb) {
        setTimeout(function() {
            cb({ dndManuallyEnabled: false, dndShowNotifications: 'Show' });
        }, 5);
        return { unsubscribe: function() {} };
    },
    invokeAction: function(uuid, action, params, ok) {
        calls.push(params);
        setTimeout(ok, 5);
    }
};

// 1. Start saves original state & enables DND Hide; stop restores original state
quiet.start(function() {
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].dndManuallyEnabled, true);
    assert.strictEqual(calls[0].dndShowNotifications, 'Hide');
    assert.deepStrictEqual(store.getJson(quiet.STORE_KEY, null), {
        dndManuallyEnabled: false,
        dndShowNotifications: 'Show'
    });

    quiet.stop(function() {
        assert.strictEqual(calls.length, 2);
        assert.strictEqual(calls[1].dndManuallyEnabled, false);
        assert.strictEqual(calls[1].dndShowNotifications, 'Show');
        assert.strictEqual(store.getJson(quiet.STORE_KEY, null), null);

        // 2. Crash recovery: leaked store entry is restored on stop()
        store.setJson(quiet.STORE_KEY, { dndManuallyEnabled: false, dndShowNotifications: 'Show' });
        quiet._resetForTest();
        quiet.stop(function() {
            assert.strictEqual(calls.length, 3);
            assert.strictEqual(store.getJson(quiet.STORE_KEY, null), null);
            delete global.Pebble;
            console.log('quiet.test.js passed');
        });
    });
});
