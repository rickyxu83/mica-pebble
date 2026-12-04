'use strict';

var protocol = require('./protocol');

var SCHEMA_KEY = 'mica.schema_ver';
var s_ram = {};

function getBackend() {
    try {
        if (typeof localStorage !== 'undefined' && localStorage !== null) {
            return localStorage;
        }
    } catch (e) {
        // Privacy-mode WebViews may throw on localStorage access.
    }
    return null;
}

function getRaw(key) {
    var ls = getBackend();
    if (ls) {
        try {
            var val = ls.getItem(key);
            if (val !== null && val !== undefined) {
                s_ram[key] = val;
                return val;
            }
        } catch (e) {
            // Fall through to RAM cache.
        }
    }
    return Object.prototype.hasOwnProperty.call(s_ram, key) ? s_ram[key] : null;
}

function setRaw(key, value) {
    var str = String(value);
    s_ram[key] = str;
    var ls = getBackend();
    if (ls) {
        try {
            ls.setItem(key, str);
        } catch (e) {
            // Keep RAM mirror intact if storage quota or privacy mode rejects writes.
        }
    }
}

function remove(key) {
    delete s_ram[key];
    var ls = getBackend();
    if (ls) {
        try {
            ls.removeItem(key);
        } catch (e) {
            // Ignore.
        }
    }
}

function getJson(key, fallback) {
    var raw = getRaw(key);
    if (raw === null) {
        return fallback;
    }
    try {
        var parsed = JSON.parse(raw);
        return parsed === null || parsed === undefined ? fallback : parsed;
    } catch (e) {
        return fallback;
    }
}

function setJson(key, value) {
    try {
        setRaw(key, JSON.stringify(value));
        return true;
    } catch (e) {
        return false;
    }
}

/**
 * First-launch cleanup for in-place upgrades under the preserved Store UUID:
 * deletes every legacy key outside the clean `mica.` namespace once, then stamps
 * `mica.schema_ver = '4'`.
 */
function purgeLegacyIfNeeded() {
    if (getRaw(SCHEMA_KEY) === protocol.SCHEMA_VERSION) {
        return 0;
    }
    var removed = 0;
    var ls = getBackend();
    if (ls) {
        try {
            var keys = [];
            for (var i = 0; i < ls.length; i++) {
                var k = ls.key(i);
                if (typeof k === 'string' && k.indexOf('mica.') !== 0) {
                    keys.push(k);
                }
            }
            for (var j = 0; j < keys.length; j++) {
                ls.removeItem(keys[j]);
                delete s_ram[keys[j]];
                removed++;
            }
        } catch (e) {
            // Best-effort cleanup.
        }
    }
    var ramKeys = Object.keys(s_ram);
    for (var r = 0; r < ramKeys.length; r++) {
        if (ramKeys[r].indexOf('mica.') !== 0) {
            delete s_ram[ramKeys[r]];
        }
    }
    setRaw(SCHEMA_KEY, protocol.SCHEMA_VERSION);
    return removed;
}

function _resetRamForTest() {
    s_ram = {};
}

exports.SCHEMA_KEY = SCHEMA_KEY;
exports.getRaw = getRaw;
exports.setRaw = setRaw;
exports.remove = remove;
exports.getJson = getJson;
exports.setJson = setJson;
exports.purgeLegacyIfNeeded = purgeLegacyIfNeeded;
exports._resetRamForTest = _resetRamForTest;
