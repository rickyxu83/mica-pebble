'use strict';

var protocol = require('../core/protocol');
var i18n = require('../core/i18n');
var transport = require('../core/transport');
var watchRpc = require('../services/watch_rpc');
var weather = require('../services/weather');
var parser = require('./parser');

function pad2(n) { return (n < 10 ? '0' : '') + n; }

function formatHm(unixSec) {
    var d = new Date(unixSec * 1000);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

function formatDuration(sec, zh) {
    var h = Math.floor(sec / 3600);
    var m = Math.floor((sec % 3600) / 60);
    var s = sec % 60;
    if (zh) {
        var p = '';
        if (h) p += h + '小时';
        if (m) p += m + '分钟';
        if (s || !p) p += s + '秒';
        return p;
    }
    var parts = [];
    if (h) parts.push(h + 'h');
    if (m) parts.push(m + 'm');
    if (s || parts.length === 0) parts.push(s + 's');
    return parts.join(' ');
}

function sendChatReply(text) {
    var str = String(text || '');
    var pos = 0;
    while (pos < str.length) {
        var end = Math.min(str.length, pos + 80);
        // Surrogate-pair safe split
        if (end < str.length) {
            var code = str.charCodeAt(end - 1);
            if (code >= 0xD800 && code <= 0xDBFF) end--;
        }
        transport.send({ CHAT_CHUNK: str.slice(pos, end) });
        pos = end;
    }
    transport.send({ CHAT_DONE: 1 });
}

function executeSingle(intent, opts, cb) {
    var zh = i18n.isChinese();
    var rpc = (opts && opts.watchRpc) || watchRpc;
    var weatherSvc = (opts && opts.weather) || weather;

    if (intent.kind === 'plugin') {
        if (typeof Pebble !== 'undefined' && typeof Pebble.invokeAction === 'function') {
            Pebble.invokeAction(intent.uuid, intent.action, intent.params || {}, function() {
                cb(zh ? '已执行。' : 'Done.');
            }, function() {
                cb(zh ? '插件调用失败。' : 'Plugin action failed.');
            });
        } else {
            cb(zh ? '当前设备不支持该系统插件。' : 'System plugin unavailable.');
        }
        return;
    }

    if (intent.kind === 'timer') {
        var targetTs = Math.floor(Date.now() / 1000) + intent.seconds;
        rpc.setSchedule(protocol.SCHED_KIND.TIMER, targetTs, 0, intent.title || '', function(err, res) {
            if (err || !res || !res.ok) {
                cb(zh ? '设置计时器失败。' : 'Failed to set timer.');
                return;
            }
            var label = formatDuration(intent.seconds, zh);
            cb(zh ? ('已开始 ' + (intent.title ? intent.title + ' ' : '') + label + ' 计时。')
                  : ('Timer set for ' + label + '.'));
        });
        return;
    }

    if (intent.kind === 'alarm') {
        rpc.setSchedule(protocol.SCHED_KIND.ALARM, intent.unixSeconds, intent.repeatMask || 0, intent.title || '', function(err, res) {
            if (err || !res || !res.ok) {
                cb(zh ? '设置闹钟失败。' : 'Failed to set alarm.');
                return;
            }
            var hm = formatHm(intent.unixSeconds);
            cb(zh ? ('已设置 ' + hm + ' 闹钟' + (intent.title ? '（' + intent.title + '）' : '') + '。')
                  : ('Alarm set for ' + hm + '.'));
        });
        return;
    }

    if (intent.kind === 'reminder') {
        rpc.setSchedule(protocol.SCHED_KIND.REMINDER, intent.unixSeconds, 0, intent.title || '提醒', function(err, res) {
            if (err || !res || !res.ok) {
                cb(zh ? '创建提醒失败。' : 'Failed to set reminder.');
                return;
            }
            var hm = formatHm(intent.unixSeconds);
            cb(zh ? ('已记录提醒：' + hm + ' ' + intent.title + '。')
                  : ('Reminder saved: ' + hm + ' ' + intent.title + '.'));
        });
        return;
    }

    if (intent.kind === 'list') {
        var kMap = { alarm: protocol.SCHED_KIND.ALARM, timer: protocol.SCHED_KIND.TIMER, reminder: protocol.SCHED_KIND.REMINDER, all: 0 };
        rpc.listSchedules(kMap[intent.target] || 0, function(err, items) {
            if (err) { cb(zh ? '读取列表失败。' : 'Failed to list items.'); return; }
            if (!items || items.length === 0) {
                cb(zh ? '当前没有相关安排。' : 'No scheduled items.');
                return;
            }
            var lines = [];
            for (var i = 0; i < items.length; i++) {
                var it = items[i];
                var tag = it.kind === 1 ? (zh ? '闹钟' : 'Alarm')
                        : it.kind === 2 ? (zh ? '计时' : 'Timer')
                        : (zh ? '提醒' : 'Rem');
                lines.push('- ' + tag + ' ' + formatHm(it.targetTime) + (it.title ? ' ' + it.title : ''));
            }
            cb(lines.join('\n'));
        });
        return;
    }

    if (intent.kind === 'cancel') {
        var schedKind = intent.target === 'alarm' ? protocol.SCHED_KIND.ALARM
                      : (intent.target === 'timer' || intent.target === 'pomodoro') ? protocol.SCHED_KIND.TIMER
                      : intent.target === 'reminder' ? protocol.SCHED_KIND.REMINDER
                      : 0;
        if (intent.all || !intent.clock) {
            rpc.clearSchedules(schedKind, function(err, count) {
                if (err) { cb(zh ? '取消失败。' : 'Cancel failed.'); return; }
                cb(count > 0
                    ? (zh ? ('已取消 ' + count + ' 项安排。') : ('Cancelled ' + count + ' item(s).'))
                    : (zh ? '没有找到可取消的安排。' : 'Nothing to cancel.'));
            });
            return;
        }
        // Try exact timestamp first, then fuzzy HH:MM fallback (same-day preferred, cross-day if !dayExplicit)
        rpc.deleteSchedule(schedKind, intent.clock.unixSeconds, function(err, res) {
            if (!err && res && res.ok) {
                cb(zh ? ('已取消 ' + formatHm(intent.clock.unixSeconds) + ' 的安排。')
                      : ('Cancelled ' + formatHm(intent.clock.unixSeconds) + '.'));
                return;
            }
            rpc.listSchedules(schedKind, function(lErr, items) {
                if (lErr || !items || items.length === 0) {
                    cb(zh ? '没有找到要取消的安排。' : 'No matching item found.');
                    return;
                }
                var targetDate = new Date(intent.clock.unixSeconds * 1000);
                var sameDay = null;
                var anyDay = null;
                for (var i = 0; i < items.length; i++) {
                    var d = new Date(items[i].targetTime * 1000);
                    if (d.getHours() === intent.clock.hour && d.getMinutes() === intent.clock.minute) {
                        if (d.getFullYear() === targetDate.getFullYear() &&
                            d.getMonth() === targetDate.getMonth() &&
                            d.getDate() === targetDate.getDate()) {
                            sameDay = items[i];
                            break;
                        }
                        if (!anyDay) anyDay = items[i];
                    }
                }
                var chosen = sameDay || (!intent.clock.dayExplicit ? anyDay : null);
                if (!chosen) {
                    cb(zh ? '没有找到要取消的安排。' : 'No matching item found.');
                    return;
                }
                rpc.deleteSchedule(schedKind, chosen.id, function(dErr, dRes) {
                    if (!dErr && dRes && dRes.ok) {
                        cb(zh ? ('已取消 ' + formatHm(chosen.targetTime) + ' 的安排。')
                              : ('Cancelled ' + formatHm(chosen.targetTime) + '.'));
                    } else {
                        cb(zh ? '取消失败。' : 'Cancel failed.');
                    }
                });
            });
        });
        return;
    }

    if (intent.kind === 'weather') {
        weatherSvc.getLocalWeather(intent.dayOffset, opts, function(err, res) {
            if (err || !res) {
                cb(zh ? '无法获取本地天气，请确认已开启定位权限。' : 'Weather unavailable (check location).');
                return;
            }
            cb(res.text);
        });
        return;
    }

    cb(zh ? '暂未支持的本地指令。' : 'Unsupported local intent.');
}

function formatHealthBlock(snap, zh) {
    if (!snap) return '';
    var lines = [];
    if (snap.steps >= 0) lines.push((zh ? '今日步数: ' : 'Steps today: ') + snap.steps);
    if (snap.sleepMinutes >= 0) lines.push((zh ? '睡眠: ' : 'Sleep: ') + Math.floor(snap.sleepMinutes / 60) + 'h' + (snap.sleepMinutes % 60) + 'm');
    if (snap.restingHr > 0) lines.push((zh ? '静息心率: ' : 'Resting HR: ') + snap.restingHr + ' bpm');
    if (snap.currentHr > 0) lines.push((zh ? '当前心率: ' : 'Current HR: ') + snap.currentHr + ' bpm');
    if (snap.activeMinutes >= 0) lines.push((zh ? '活跃分钟: ' : 'Active min: ') + snap.activeMinutes);
    return lines.join('\n');
}

/**
 * Tries to execute a prompt locally. Returns true if handled locally (or delegated
 * to coach handoff); returns false when the prompt should go directly to the LLM.
 */
function tryHandle(prompt, opts, onCoachPrompt) {
    var parsed = parser.parse(prompt, opts && opts.now);
    if (!parsed) {
        return false;
    }
    var sendFn = (opts && opts.sendReply) || sendChatReply;

    if (parsed.kind === 'coach') {
        var rpc = (opts && opts.watchRpc) || watchRpc;
        var zh = i18n.isChinese();
        rpc.fetchHealthSnapshot(function(err, snap) {
            var block = (!err && snap) ? formatHealthBlock(snap, zh) : '';
            var enriched = parsed.brief
                ? ((zh ? '请生成简洁的今日简报（天气/日程/健康建议）。\n' : 'Generate a concise daily brief.\n') +
                   (block ? ('[手表健康数据]\n' + block) : (zh ? '[手表健康数据暂不可用]' : '[Watch health data unavailable]')))
                : (parsed.prompt + (block ? ('\n[手表健康数据]\n' + block) : ''));
            if (onCoachPrompt) {
                onCoachPrompt(enriched);
            } else {
                sendFn(block || (zh ? '今日简报将在 Phase 3 接入 AI 生成。' : 'Daily brief AI ready in Phase 3.'));
            }
        });
        return 'coach';
    }

    if (parsed.kind === 'compound') {
        var results = [];
        var idx = 0;
        var next = function() {
            if (idx >= parsed.intents.length) {
                var lines = [];
                for (var i = 0; i < results.length; i++) {
                    lines.push((i + 1) + '. ' + results[i]);
                }
                sendFn(lines.join('\n'));
                return;
            }
            var cur = parsed.intents[idx++];
            executeSingle(cur, opts, function(msg) {
                results.push(msg);
                next();
            });
        };
        next();
        return true;
    }

    executeSingle(parsed, opts, sendFn);
    return true;
}

exports.formatHealthBlock = formatHealthBlock;
exports.sendChatReply = sendChatReply;
exports.tryHandle = tryHandle;
