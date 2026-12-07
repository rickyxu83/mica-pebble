'use strict';

var store = require('../core/store');
var diagnostics = require('../core/diagnostics');

var PLUGIN_UUID = '00000000-0000-0000-0001-000000000006';
var STORE_KEY = 'mica.quiet';
var SAFETY_MS = 90000;
var RETRY_MS = 30000;
var MAX_RETRIES = 5;

var s_active = false;
var s_starting = false;
var s_stopAfterStart = false;
var s_safetyTimer = null;
var s_retryTimer = null;
var s_retryCount = 0;

function hasPluginApi() {
    return typeof Pebble !== 'undefined' &&
        typeof Pebble.subscribeToSource === 'function' &&
        typeof Pebble.invokeAction === 'function';
}

function clearTimers() {
    if (s_safetyTimer) { clearTimeout(s_safetyTimer); s_safetyTimer = null; }
    if (s_retryTimer) { clearTimeout(s_retryTimer); s_retryTimer = null; }
}

function invokeQuiet(enabled, showNotifs, cb) {
    if (!hasPluginApi()) {
        if (cb) cb(null);
        return;
    }
    var settled = false;
    var timer = setTimeout(function() {
        if (settled) return;
        settled = true;
        if (cb) cb(new Error('quiet_invoke_timeout'));
    }, 2000);
    try {
        Pebble.invokeAction(PLUGIN_UUID, 'setQuietTime', {
            dndManuallyEnabled: !!enabled,
            dndShowNotifications: showNotifs
        }, function() {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (cb) cb(null);
        }, function(err) {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (cb) cb(err || new Error('quiet_invoke_failed'));
        });
    } catch (e) {
        if (!settled) {
            settled = true;
            clearTimeout(timer);
            if (cb) cb(e);
        }
    }
}

function readCurrentState(cb) {
    if (!hasPluginApi()) {
        cb(null, null);
        return;
    }
    var settled = false;
    var sub = null;
    var timer = setTimeout(function() {
        if (settled) return;
        settled = true;
        if (sub && typeof sub.unsubscribe === 'function') {
            try { sub.unsubscribe(); } catch (e) {}
        }
        cb(new Error('quiet_read_timeout'), null);
    }, 1500);
    try {
        sub = Pebble.subscribeToSource(PLUGIN_UUID, 'quietTime', function(state) {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (sub && typeof sub.unsubscribe === 'function') {
                try { sub.unsubscribe(); } catch (e) {}
            }
            cb(null, state || {});
        });
    } catch (e) {
        if (!settled) {
            settled = true;
            clearTimeout(timer);
            cb(e, null);
        }
    }
}

function restoreFromStore(cb) {
    var saved = store.getJson(STORE_KEY, null);
    if (!saved) {
        s_active = false;
        s_retryCount = 0;
        if (cb) cb();
        return;
    }
    invokeQuiet(saved.dndManuallyEnabled, saved.dndShowNotifications, function(err) {
        if (!err) {
            store.remove(STORE_KEY);
            s_active = false;
            s_retryCount = 0;
            diagnostics.record('quiet', 'restored');
            if (cb) cb();
            return;
        }
        s_retryCount++;
        diagnostics.record('quiet_err', 'restore fail #' + s_retryCount);
        if (s_retryCount <= MAX_RETRIES) {
            s_retryTimer = setTimeout(function() {
                s_retryTimer = null;
                restoreFromStore();
            }, RETRY_MS);
        }
        if (cb) cb();
    });
}

function engage(cb) {
    readCurrentState(function(readErr, state) {
        if (readErr || !state) {
            s_starting = false;
            if (cb) cb();
            return;
        }
        if (!store.getJson(STORE_KEY, null)) {
            store.setJson(STORE_KEY, {
                dndManuallyEnabled: !!state.dndManuallyEnabled,
                dndShowNotifications: state.dndShowNotifications || 'Show'
            });
        }
        invokeQuiet(true, 'Hide', function(err) {
            s_starting = false;
            if (!err) {
                s_active = true;
                diagnostics.record('quiet', 'engaged');
                clearTimers();
                s_safetyTimer = setTimeout(function() {
                    s_safetyTimer = null;
                    stop();
                }, SAFETY_MS);
            }
            if (s_stopAfterStart) {
                s_stopAfterStart = false;
                stop(cb);
                return;
            }
            if (cb) cb();
        });
    });
}

function start(cb) {
    if (!hasPluginApi()) {
        if (cb) cb();
        return;
    }
    if (s_active) {
        if (cb) cb();
        return;
    }
    s_starting = true;
    s_stopAfterStart = false;
    // Stale archive from a crashed/killed previous session: restore the user's
    // original state first so we never save a Mica-engaged DND state as the
    // "original" one, then read the (clean) current state and proceed.
    if (store.getJson(STORE_KEY, null)) {
        diagnostics.record('quiet', 'stale archive, restore first');
        restoreFromStore(function() {
            engage(cb);
        });
        return;
    }
    engage(cb);
}

function stop(cb) {
    clearTimers();
    if (s_starting) {
        s_stopAfterStart = true;
        if (cb) cb();
        return;
    }
    restoreFromStore(cb);
}

// Startup self-check: if a previous pkjs session died mid-dictation, its saved
// pre-dictation quiet state is still in the store. Restore it immediately and
// clear the key instead of waiting for the next dictation to end.
function startupRestore(cb) {
    if (!hasPluginApi()) {
        // Without the plugin we cannot restore; keep the archive so a later
        // launch can still recover it.
        if (cb) cb();
        return;
    }
    if (!store.getJson(STORE_KEY, null)) {
        if (cb) cb();
        return;
    }
    diagnostics.record('quiet', 'startup restore');
    restoreFromStore(cb);
}

function _resetForTest() {
    clearTimers();
    s_active = false;
    s_starting = false;
    s_stopAfterStart = false;
    s_retryCount = 0;
}

exports.STORE_KEY = STORE_KEY;
exports.start = start;
exports.stop = stop;
exports.startupRestore = startupRestore;
exports._resetForTest = _resetForTest;
