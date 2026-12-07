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

function resetPhase() {
    store._resetRamForTest();
    quiet._resetForTest();
}

// 1. Normal dictation: start saves original state & enables DND Hide; stop restores it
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

        // 2. Startup self-check: leftover archive from a crashed session is
        //    restored immediately and the key is cleared
        resetPhase();
        store.setJson(quiet.STORE_KEY, { dndManuallyEnabled: false, dndShowNotifications: 'Show' });
        quiet.startupRestore(function() {
            assert.strictEqual(calls.length, 3);
            assert.strictEqual(calls[2].dndManuallyEnabled, false);
            assert.strictEqual(calls[2].dndShowNotifications, 'Show');
            assert.strictEqual(store.getJson(quiet.STORE_KEY, null), null);

            // 3. Startup self-check: no archive -> quiet time untouched
            resetPhase();
            quiet.startupRestore(function() {
                assert.strictEqual(calls.length, 3);

                // 4. start() with a stale archive: restores first, then saves
                //    the freshly-read (clean) state and engages as usual
                resetPhase();
                store.setJson(quiet.STORE_KEY, { dndManuallyEnabled: true, dndShowNotifications: 'Hide' });
                quiet.start(function() {
                    assert.strictEqual(calls.length, 5);
                    // First call restores the stale archive, second engages DND
                    assert.strictEqual(calls[3].dndManuallyEnabled, true);
                    assert.strictEqual(calls[3].dndShowNotifications, 'Hide');
                    assert.strictEqual(calls[4].dndManuallyEnabled, true);
                    assert.strictEqual(calls[4].dndShowNotifications, 'Hide');
                    // Fresh archive holds the state read AFTER the restore, so a
                    // Mica-engaged state is never persisted as "original"
                    assert.deepStrictEqual(store.getJson(quiet.STORE_KEY, null), {
                        dndManuallyEnabled: false,
                        dndShowNotifications: 'Show'
                    });

                    quiet.stop(function() {
                        assert.strictEqual(calls.length, 6);
                        assert.strictEqual(calls[5].dndManuallyEnabled, false);
                        assert.strictEqual(calls[5].dndShowNotifications, 'Show');
                        assert.strictEqual(store.getJson(quiet.STORE_KEY, null), null);

                        // 5. Crash recovery: leaked store entry is restored on stop()
                        resetPhase();
                        store.setJson(quiet.STORE_KEY, { dndManuallyEnabled: false, dndShowNotifications: 'Show' });
                        quiet.stop(function() {
                            assert.strictEqual(calls.length, 7);
                            assert.strictEqual(store.getJson(quiet.STORE_KEY, null), null);
                            delete global.Pebble;
                            console.log('quiet.test.js passed');
                        });
                    });
                });
            });
        });
    });
});
