'use strict';

var protocol = require('../../core/protocol');
var config = require('../../core/config');
var transport = require('../../core/transport');
var watchRpc = require('../../services/watch_rpc');

var DECLARATIONS = [
    {
        name: 'set_alarm',
        description: 'Set an alarm on the user watch at a specific ISO timestamp or unix seconds, optionally repeating on weekdays.',
        parameters: {
            type: 'object',
            properties: {
                time_iso: { type: 'string', description: 'Local ISO-8601 datetime, e.g. 2026-12-05T07:30:00' },
                repeat_mask: { type: 'integer', description: 'Bitmask bit0=Mon..bit6=Sun (127=daily, 31=weekdays, 0=once)' },
                title: { type: 'string', description: 'Short label' }
            },
            required: ['time_iso']
        }
    },
    {
        name: 'list_alarms',
        description: 'List all active alarms on the watch.',
        parameters: { type: 'object', properties: {} }
    },
    {
        name: 'delete_alarm',
        description: 'Delete an alarm by id or unix timestamp.',
        parameters: {
            type: 'object',
            properties: { id_or_unix: { type: 'integer' } },
            required: ['id_or_unix']
        }
    },
    {
        name: 'set_timer',
        description: 'Start a countdown timer on the watch.',
        parameters: {
            type: 'object',
            properties: {
                duration_seconds: { type: 'integer', description: 'Duration in seconds' },
                title: { type: 'string', description: 'Short label' }
            },
            required: ['duration_seconds']
        }
    },
    {
        name: 'list_timers',
        description: 'List active timers on the watch.',
        parameters: { type: 'object', properties: {} }
    },
    {
        name: 'delete_timer',
        description: 'Delete a timer by id or unix timestamp.',
        parameters: {
            type: 'object',
            properties: { id_or_unix: { type: 'integer' } },
            required: ['id_or_unix']
        }
    },
    {
        name: 'set_reminder',
        description: 'Create a scheduled reminder stored locally on the watch (and silently mirrored to Timeline).',
        parameters: {
            type: 'object',
            properties: {
                time_iso: { type: 'string', description: 'Local ISO-8601 datetime' },
                title: { type: 'string', description: 'Reminder text' }
            },
            required: ['time_iso', 'title']
        }
    },
    {
        name: 'list_reminders',
        description: 'List active local reminders.',
        parameters: { type: 'object', properties: {} }
    },
    {
        name: 'delete_reminder',
        description: 'Delete a reminder by id.',
        parameters: {
            type: 'object',
            properties: { id: { type: 'integer' } },
            required: ['id']
        }
    },
    {
        name: 'update_watch_settings',
        description: 'Update user settings such as unit_pref, reply_lang, backlight_mode, or quiet_listen.',
        parameters: {
            type: 'object',
            properties: {
                unit_pref: { type: 'string' },
                reply_lang: { type: 'string' },
                backlight_mode: { type: 'string' },
                quiet_listen: { type: 'boolean' }
            }
        }
    }
];

function parseIsoToUnix(iso) {
    var ms = Date.parse(String(iso || ''));
    return isNaN(ms) ? null : Math.floor(ms / 1000);
}

function execute(call, opts, cb) {
    var rpc = (opts && opts.watchRpc) || watchRpc;
    var tx = (opts && opts.transport) || transport;
    var args = call.args || {};

    if (call.name === 'set_alarm') {
        var ts = parseIsoToUnix(args.time_iso);
        if (!ts) { cb({ ok: false, error: 'invalid_time_iso' }); return true; }
        rpc.setSchedule(protocol.SCHED_KIND.ALARM, ts, args.repeat_mask || 0, args.title || '', function(err, res) {
            if (!err && res && res.ok) {
                var d = new Date(ts * 1000);
                var hm = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
                tx.send({ CHAT_STATUS: '✓ ' + hm + (args.title ? ' ' + args.title : '') });
            }
            cb(err ? { ok: false, error: err.message } : res);
        });
        return true;
    }

    if (call.name === 'list_alarms') {
        rpc.listSchedules(protocol.SCHED_KIND.ALARM, function(err, items) {
            cb(err ? { ok: false, error: err.message } : { ok: true, alarms: items });
        });
        return true;
    }

    if (call.name === 'delete_alarm') {
        rpc.deleteSchedule(protocol.SCHED_KIND.ALARM, args.id_or_unix || 0, function(err, res) {
            cb(err ? { ok: false, error: err.message } : res);
        });
        return true;
    }

    if (call.name === 'set_timer') {
        var dur = parseInt(args.duration_seconds, 10);
        if (!dur || dur <= 0) { cb({ ok: false, error: 'invalid_duration' }); return true; }
        var target = Math.floor(Date.now() / 1000) + dur;
        rpc.setSchedule(protocol.SCHED_KIND.TIMER, target, 0, args.title || '', function(err, res) {
            if (!err && res && res.ok) {
                tx.send({
                    CARD_TYPE: protocol.CARD_TYPE.TIMER,
                    CARD_DATA: target + '|' + String(args.title || '')
                });
            }
            cb(err ? { ok: false, error: err.message } : res);
        });
        return true;
    }

    if (call.name === 'list_timers') {
        rpc.listSchedules(protocol.SCHED_KIND.TIMER, function(err, items) {
            cb(err ? { ok: false, error: err.message } : { ok: true, timers: items });
        });
        return true;
    }

    if (call.name === 'delete_timer') {
        rpc.deleteSchedule(protocol.SCHED_KIND.TIMER, args.id_or_unix || 0, function(err, res) {
            cb(err ? { ok: false, error: err.message } : res);
        });
        return true;
    }

    if (call.name === 'set_reminder') {
        var rts = parseIsoToUnix(args.time_iso);
        if (!rts) { cb({ ok: false, error: 'invalid_time_iso' }); return true; }
        rpc.setSchedule(protocol.SCHED_KIND.REMINDER, rts, 0, args.title || 'Reminder', function(err, res) {
            if (!err && res && res.ok) {
                tx.send({ CHAT_STATUS: '✓ ' + String(args.title || 'Reminder').substring(0, 24) });
            }
            cb(err ? { ok: false, error: err.message } : res);
        });
        return true;
    }

    if (call.name === 'list_reminders') {
        rpc.listSchedules(protocol.SCHED_KIND.REMINDER, function(err, items) {
            cb(err ? { ok: false, error: err.message } : { ok: true, reminders: items });
        });
        return true;
    }

    if (call.name === 'delete_reminder') {
        rpc.deleteSchedule(protocol.SCHED_KIND.REMINDER, args.id || 0, function(err, res) {
            cb(err ? { ok: false, error: err.message } : res);
        });
        return true;
    }

    if (call.name === 'update_watch_settings') {
        var patch = {};
        if (args.unit_pref !== undefined) patch.unit_pref = String(args.unit_pref);
        if (args.reply_lang !== undefined) patch.reply_lang = String(args.reply_lang);
        if (args.backlight_mode !== undefined) patch.backlight_mode = String(args.backlight_mode);
        if (args.quiet_listen !== undefined) patch.quiet_listen = !!args.quiet_listen;
        config.update(patch);
        tx.send(config.buildWatchSyncPayload(false));
        tx.send({ CHAT_STATUS: '✓ Settings updated' });
        cb({ ok: true, updated: Object.keys(patch) });
        return true;
    }

    return false;
}

exports.DECLARATIONS = DECLARATIONS;
exports.execute = execute;
