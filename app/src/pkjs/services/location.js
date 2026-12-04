'use strict';

var store = require('../core/store');
var config = require('../core/config');

var STORE_KEY = 'mica.location';
var MAX_AGE_MS = 30 * 60 * 1000;
var MAX_ACCURACY_M = 25000;

function isEnabled() {
    var v = config.get('location_enabled', true);
    return v === true || v === 1 || v === '1' || v === 'true';
}

function clear() {
    store.remove(STORE_KEY);
}

function getFresh() {
    if (!isEnabled()) return null;
    var loc = store.getJson(STORE_KEY, null);
    if (!loc || typeof loc.lat !== 'number' || typeof loc.lon !== 'number') return null;
    if (loc.at && (Date.now() - loc.at) > MAX_AGE_MS) return null;
    if (typeof loc.accuracy === 'number' && loc.accuracy > MAX_ACCURACY_M) return null;
    return loc;
}

function setForTest(lat, lon, accuracy) {
    store.setJson(STORE_KEY, {
        lat: lat,
        lon: lon,
        accuracy: typeof accuracy === 'number' ? accuracy : 50,
        at: Date.now()
    });
}

function update(cb) {
    if (!isEnabled()) {
        clear();
        if (cb) cb(null);
        return;
    }
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
        if (cb) cb(getFresh());
        return;
    }
    try {
        navigator.geolocation.getCurrentPosition(
            function(pos) {
                var loc = {
                    lat: pos.coords.latitude,
                    lon: pos.coords.longitude,
                    accuracy: pos.coords.accuracy || 0,
                    at: Date.now()
                };
                store.setJson(STORE_KEY, loc);
                if (cb) cb(loc);
            },
            function() {
                if (cb) cb(getFresh());
            },
            { timeout: 10000, maximumAge: 300000 }
        );
    } catch (e) {
        if (cb) cb(getFresh());
    }
}

function promptSentence() {
    var loc = getFresh();
    if (!loc) return '';
    return 'Approximate user location: latitude ' + loc.lat.toFixed(4) +
        ', longitude ' + loc.lon.toFixed(4) + '.';
}

exports.STORE_KEY = STORE_KEY;
exports.isEnabled = isEnabled;
exports.clear = clear;
exports.getFresh = getFresh;
exports.setForTest = setForTest;
exports.update = update;
exports.promptSentence = promptSentence;
