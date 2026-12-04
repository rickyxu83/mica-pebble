'use strict';

var protocol = require('../core/protocol');
var transport = require('../core/transport');
var timelineMirror = require('./timeline_mirror');

function parseScheduleList(rawMeta) {
    var items = [];
    if (!rawMeta) return items;
    var lines = String(rawMeta).split('\n');
    for (var i = 0; i < lines.length; i++) {
        var line = lines[i];
        if (!line) continue;
        var parts = line.split(',');
        if (parts.length < 4) continue;
        items.push({
            id: parseInt(parts[0], 10) || 0,
            kind: parseInt(parts[1], 10) || 0,
            targetTime: parseInt(parts[2], 10) || 0,
            repeatMask: parseInt(parts[3], 10) || 0,
            title: parts.slice(4).join(',')
        });
    }
    return items;
}

function setSchedule(kind, unixSeconds, repeatMask, title, cb) {
    var cleanTitle = String(title || '').replace(/[\r\n|,]/g, ' ').substring(0, 30);
    var meta = Math.floor(unixSeconds) + '|' + (repeatMask || 0) + '|' + cleanTitle;
    transport.rpc({
        SCHED_OP: protocol.SCHED_OP.SET,
        SCHED_KIND: kind,
        SCHED_META: meta
    }, 'SCHED_RESULT', 3000, function(err, data) {
        if (err) { cb(err, null); return; }
        var rc = data.SCHED_RESULT;
        if (rc !== 0) {
            cb(null, { ok: false, code: rc, id: 0 });
            return;
        }
        var id = data.SCHED_ID || 0;
        // Dual-write: local watch schedule succeeded -> mirror to Timeline silently!
        if (kind === protocol.SCHED_KIND.REMINDER && id > 0) {
            timelineMirror.pushPin(id, Math.floor(unixSeconds), cleanTitle);
        }
        cb(null, { ok: true, code: 0, id: id });
    });
}

function deleteSchedule(kind, idOrTime, cb) {
    transport.rpc({
        SCHED_OP: protocol.SCHED_OP.DELETE,
        SCHED_KIND: kind,
        SCHED_ID: Math.floor(idOrTime)
    }, 'SCHED_RESULT', 3000, function(err, data) {
        if (err) { cb(err, null); return; }
        var ok = data.SCHED_RESULT === 0;
        if (ok && kind === protocol.SCHED_KIND.REMINDER) {
            timelineMirror.deletePin(data.SCHED_ID || Math.floor(idOrTime));
        }
        cb(null, { ok: ok, code: data.SCHED_RESULT });
    });
}

function listSchedules(kind, cb) {
    transport.rpc({
        SCHED_OP: protocol.SCHED_OP.LIST,
        SCHED_KIND: kind || 0
    }, 'SCHED_RESULT', 3000, function(err, data) {
        if (err) { cb(err, []); return; }
        cb(null, parseScheduleList(data.SCHED_META || ''));
    });
}

function clearSchedules(kind, cb) {
    transport.rpc({
        SCHED_OP: protocol.SCHED_OP.CLEAR_KIND,
        SCHED_KIND: kind || 0
    }, 'SCHED_RESULT', 3000, function(err, data) {
        if (err) { cb(err, 0); return; }
        cb(null, data.SCHED_RESULT || 0);
    });
}

function fetchHealthSnapshot(cb) {
    transport.rpc({ HEALTH_REQ: 1 }, 'HEALTH_DATA', 3500, function(err, data) {
        if (err || !data || !data.HEALTH_DATA) {
            cb(err || new Error('no_health_data'), null);
            return;
        }
        var vals = String(data.HEALTH_DATA).split(',').map(function(x) {
            var n = parseInt(x, 10);
            return isNaN(n) ? -1 : n;
        });
        cb(null, {
            steps: vals[0],
            sleepMinutes: vals[1],
            restfulMinutes: vals[2],
            restingHr: vals[3],
            currentHr: vals[4],
            activeMinutes: vals[5],
            distanceMeters: vals[6]
        });
    });
}

exports.parseScheduleList = parseScheduleList;
exports.setSchedule = setSchedule;
exports.deleteSchedule = deleteSchedule;
exports.listSchedules = listSchedules;
exports.clearSchedules = clearSchedules;
exports.fetchHealthSnapshot = fetchHealthSnapshot;
