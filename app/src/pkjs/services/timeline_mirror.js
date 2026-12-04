'use strict';

// Best-effort silent mirror to Rebble Timeline API.
// Local watch schedule is ALWAYS the Source of Truth; Timeline failures NEVER
// block execution and NEVER surface errors to the user.

var diagnostics = require('../core/diagnostics');
var http = require('../core/http');

var TIMELINE_BASE = 'https://timeline-api.rebble.io/v1/user/pins/';

function pinIdFor(localId) {
    return 'mica-rem-' + String(localId);
}

function getToken(cb) {
    if (typeof Pebble === 'undefined' || typeof Pebble.getTimelineToken !== 'function') {
        cb(null);
        return;
    }
    try {
        Pebble.getTimelineToken(
            function(token) { cb(token || null); },
            function() { cb(null); }
        );
    } catch (e) {
        cb(null);
    }
}

function pushPin(localId, unixSeconds, title, opts) {
    getToken(function(token) {
        if (!token) {
            diagnostics.record('tl_skip', 'no_token id=' + localId);
            return;
        }
        var id = pinIdFor(localId);
        var iso = new Date(unixSeconds * 1000).toISOString();
        var pin = {
            id: id,
            time: iso,
            layout: {
                type: 'genericPin',
                title: title || 'Reminder',
                tinyIcon: 'system://images/NOTIFICATION_REMINDER'
            },
            reminders: [{
                time: iso,
                layout: {
                    type: 'genericReminder',
                    title: title || 'Reminder',
                    tinyIcon: 'system://images/NOTIFICATION_REMINDER'
                }
            }]
        };
        http.request({
            method: 'PUT',
            url: TIMELINE_BASE + encodeURIComponent(id),
            headers: {
                'Content-Type': 'application/json',
                'X-User-Token': token
            },
            body: JSON.stringify(pin),
            timeoutMs: 10000,
            maxAttempts: 1,
            XMLHttpRequest: opts && opts.XMLHttpRequest
        }, function(err) {
            if (err) {
                diagnostics.record('tl_mirror_err', 'put id=' + id + ' ' + (err.message || err.kind));
            } else {
                diagnostics.record('tl_mirror_ok', 'put id=' + id);
            }
        });
    });
}

function deletePin(localId, opts) {
    getToken(function(token) {
        if (!token) return;
        var id = pinIdFor(localId);
        http.request({
            method: 'DELETE',
            url: TIMELINE_BASE + encodeURIComponent(id),
            headers: { 'X-User-Token': token },
            timeoutMs: 10000,
            maxAttempts: 1,
            XMLHttpRequest: opts && opts.XMLHttpRequest
        }, function(err) {
            if (err) {
                diagnostics.record('tl_mirror_err', 'del id=' + id + ' ' + (err.message || err.kind));
            } else {
                diagnostics.record('tl_mirror_ok', 'del id=' + id);
            }
        });
    });
}

exports.pinIdFor = pinIdFor;
exports.pushPin = pushPin;
exports.deletePin = deletePin;
