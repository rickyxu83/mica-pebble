'use strict';

var store = require('./store');
var config = require('./config');

var STORAGE_KEY = 'mica.diag';
var MAX_EVENTS = 120;
var MAX_DETAIL_LEN = 300;
var s_events = null;

function isEnabled() {
    var val = config.get('diag_enabled', false);
    return val === true || val === 1 || val === '1' || val === 'true';
}

function load() {
    if (s_events !== null) {
        return s_events;
    }
    var arr = store.getJson(STORAGE_KEY, []);
    s_events = Array.isArray(arr) ? arr.slice(-MAX_EVENTS) : [];
    return s_events;
}

function save() {
    if (s_events === null) {
        return;
    }
    store.setJson(STORAGE_KEY, s_events);
}

function record(kind, detail) {
    if (!isEnabled()) {
        return false;
    }
    var events = load();
    var text = detail === undefined || detail === null ? '' : String(detail);
    if (text.length > MAX_DETAIL_LEN) {
        text = text.substring(0, MAX_DETAIL_LEN - 3) + '...';
    }
    events.push({
        t: Date.now(),
        k: String(kind || 'info'),
        d: text
    });
    if (events.length > MAX_EVENTS) {
        events.splice(0, events.length - MAX_EVENTS);
    }
    save();
    return true;
}

function getEvents() {
    return load().slice();
}

function clear() {
    s_events = [];
    store.remove(STORAGE_KEY);
}

function formatReport(maxChars) {
    var limit = typeof maxChars === 'number' && maxChars > 0 ? maxChars : 4500;
    var events = load();
    if (events.length === 0) {
        return '(no diagnostic events)';
    }
    var lines = [];
    for (var i = 0; i < events.length; i++) {
        var ev = events[i];
        var d = new Date(ev.t);
        var hh = ('0' + d.getHours()).slice(-2);
        var mm = ('0' + d.getMinutes()).slice(-2);
        var ss = ('0' + d.getSeconds()).slice(-2);
        lines.push(hh + ':' + mm + ':' + ss + ' [' + ev.k + '] ' + ev.d);
    }
    var joined = lines.join('\n');
    if (joined.length <= limit) {
        return joined;
    }
    return '...\n' + joined.slice(joined.length - (limit - 4));
}

function _resetForTest() {
    s_events = null;
}

exports.STORAGE_KEY = STORAGE_KEY;
exports.MAX_EVENTS = MAX_EVENTS;
exports.isEnabled = isEnabled;
exports.record = record;
exports.getEvents = getEvents;
exports.clear = clear;
exports.formatReport = formatReport;
exports._resetForTest = _resetForTest;
