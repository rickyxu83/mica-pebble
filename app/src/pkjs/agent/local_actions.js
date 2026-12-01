/**
 * Copyright 2026 for Mica.
 *
 * Executor for the local intent layer (see local_intents.js). tryHandle()
 * is called from index.js for every incoming PROMPT: when the intent
 * matcher hits, the request is executed locally and answered with a short
 * templated reply through the normal conversation frames, and tryHandle
 * returns true so the AI session is never started. On a miss it returns
 * false and nothing changes.
 *
 * Reply language follows the UI language setting (UI_LANGUAGE:
 * '0' = English, anything else = Chinese), the same idiom index.js
 * and coach.js use.
 */

'use strict';

var config = require('../config');
var actions = require('../actions');
var Session = require('../session').Session;
var localHistory = require('./local_history');
var localIntents = require('./local_intents');
var localWeather = require('./local_weather');
var coach = require('./coach');
var diagnostics = require('./diagnostics');
var tts = require('./tts');

var PLUGIN_TIMEOUT_MS = 6000;

function isChinese() {
    return String(config.getSetting('UI_LANGUAGE', '1')) !== '0';
}

// The pomodoro intent carries the internal name '番茄钟' regardless of
// the dictation language; only its display form is localised.
function displayName(name) {
    if (name === '番茄钟') {
        return isChinese() ? '番茄钟' : 'Pomodoro';
    }
    return name;
}

// ---------------------------------------------------------------------------
// Reply plumbing: same frame protocol the AI path uses (companionless.js).
// ---------------------------------------------------------------------------

function reply(session, userText, text) {
    var threadId = localHistory.ensureThreadId(session);
    var i = 0;
    while (i < text.length) {
        var end = Math.min(i + 80, text.length);
        if (end < text.length) {
            var code = text.charCodeAt(end - 1);
            if (code >= 0xD800 && code <= 0xDBFF) {
                end--;
            }
        }
        if (end <= i) {
            end = Math.min(i + 2, text.length);
        }
        var chunk = text.substring(i, end);
        if (chunk.length > 0) {
            session.enqueue({CHAT: chunk});
        }
        i = end;
    }
    localHistory.recordTurn(threadId, userText, text);
    session.handleMessage({data: 'd'});
    session.handleClose({code: 1000, reason: '', wasClean: true});
}

// Runs one entry of the actions chain (alarms etc.) with a ws-shaped shim,
// exactly like watch_tools.callAction does for AI tool calls.
function callAction(session, action, callback) {
    var ws = {
        send: function(resultString) {
            try {
                callback(JSON.parse(resultString));
            } catch (e) {
                callback({error: e.message});
            }
        }
    };
    actions.handleAction(session, ws, JSON.stringify(action));
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

function pad2(n) {
    return (n < 10 ? '0' : '') + n;
}

function plural(n, one, many) {
    return n + ' ' + (n === 1 ? one : many);
}

function humanDuration(seconds) {
    var zh = isChinese();
    if (seconds < 60) {
        return zh ? seconds + ' 秒' : plural(seconds, 'second', 'seconds');
    }
    var minutes = Math.round(seconds / 60);
    if (minutes < 60) {
        return zh ? minutes + ' 分钟' : plural(minutes, 'minute', 'minutes');
    }
    var h = Math.floor(minutes / 60);
    var m = minutes % 60;
    if (zh) {
        return m > 0 ? h + ' 小时 ' + m + ' 分钟' : h + ' 小时';
    }
    return m > 0 ? plural(h, 'hour', 'hours') + ' ' + plural(m, 'minute', 'minutes') :
        plural(h, 'hour', 'hours');
}

var MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatClock(date, now) {
    var dayMs = 24 * 60 * 60 * 1000;
    var startOf = function(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
    var days = Math.round((startOf(date) - startOf(now)) / dayMs);
    var label;
    if (isChinese()) {
        if (days === 0) label = '今天';
        else if (days === 1) label = '明天';
        else if (days === 2) label = '后天';
        else label = (date.getMonth() + 1) + '月' + date.getDate() + '日';
    } else {
        if (days === 0) label = 'Today';
        else if (days === 1) label = 'Tomorrow';
        else if (days === 2) label = 'Day after tomorrow';
        else label = MONTH_NAMES[date.getMonth()] + ' ' + date.getDate();
    }
    return label + ' ' + pad2(date.getHours()) + ':' + pad2(date.getMinutes());
}

var WEEKDAY_NAMES = ['一', '二', '三', '四', '五', '六', '日'];
var WEEKDAY_NAMES_EN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function repeatText(repeat) {
    if (!repeat) return '';
    var zh = isChinese();
    if (repeat === localIntents.REPEAT_DAILY) return zh ? '，每天重复' : ', repeats daily';
    if (repeat === localIntents.REPEAT_WEEKDAYS) return zh ? '，工作日重复' : ', repeats on weekdays';
    var days = [];
    for (var i = 0; i < 7; i++) {
        if (repeat & (1 << i)) days.push(zh ? '周' + WEEKDAY_NAMES[i] : WEEKDAY_NAMES_EN[i]);
    }
    if (!days.length) return '';
    return zh ? '，每' + days.join('、') + '重复' : ', repeats on ' + days.join(', ');
}

function alarmErrorText(result) {
    var message = (result && result.error) || '';
    var zh = isChinese();
    if (/past/.test(message)) return zh ? '这个时间已经过了，换一个未来的时间吧。' : 'That time has already passed — pick a future time.';
    if (/limit of eight|already reached/.test(message)) return zh ? '闹钟和计时器加起来最多 8 个，已经满了，先取消几个吧。' : 'Alarms and timers share a limit of 8, and it is full. Cancel a few first.';
    if (/already scheduled/.test(message)) return zh ? '那个时间已经有一个安排了。' : 'Something is already scheduled at that time.';
    if (/Timed out/.test(message)) return zh ? '手表没有回应，请再试一次。' : 'The watch did not respond. Please try again.';
    if (/no alarm set|No .* were set/.test(message)) return zh ? '没有找到要取消的安排。' : 'No matching alarm or timer was found to cancel.';
    return zh ? '没成功：' + (message || '未知错误') : 'That did not work: ' + (message || 'unknown error');
}

// ---------------------------------------------------------------------------
// Timers and alarms (watch wakeups via the existing actions chain)
// ---------------------------------------------------------------------------

function doTimer(session, userText, intent) {
    callAction(session, {
        action: 'set_alarm', isTimer: true, duration: intent.seconds,
        name: intent.name || null, cancel: false
    }, function(result) {
        if (result && result.status === 'ok') {
            var zh = isChinese();
            var confirmMsg;
            if (intent.name === '番茄钟') {
                confirmMsg = zh ? '番茄钟已开始：专注 ' + humanDuration(intent.seconds) + '，到点手表会震动。' :
                    'Pomodoro started: focus for ' + humanDuration(intent.seconds) + '. The watch will vibrate when time is up.';
                reply(session, userText, confirmMsg);
                tts.speakConfirmation(zh ? '番茄钟已开始，' + humanDuration(intent.seconds) :
                    'Pomodoro started, ' + humanDuration(intent.seconds));
            } else {
                confirmMsg = zh ? '计时器已开始：' + humanDuration(intent.seconds) + '，到点手表会震动提醒。' :
                    'Timer started: ' + humanDuration(intent.seconds) + '. The watch will vibrate when time is up.';
                reply(session, userText, confirmMsg);
                tts.speakConfirmation(zh ? '计时器已开始，' + humanDuration(intent.seconds) :
                    'Timer started, ' + humanDuration(intent.seconds));
            }
        } else {
            reply(session, userText, alarmErrorText(result));
        }
    });
}

function doAlarm(session, userText, intent) {
    var action = {
        action: 'set_alarm', isTimer: false, time: intent.at.toISOString(),
        name: intent.name || null, cancel: false
    };
    if (intent.repeat) {
        action.repeat = intent.repeat;
    }
    callAction(session, action, function(result) {
        if (result && result.status === 'ok') {
            var zh = isChinese();
            var when = formatClock(intent.at, new Date());
            if (intent.delayedSeconds) {
                reply(session, userText, zh ? '好，' + humanDuration(intent.delayedSeconds) + '后提醒你' +
                    (intent.name ? '：' + intent.name : '') + '（' + when + '）。' :
                    'OK, reminding you in ' + humanDuration(intent.delayedSeconds) +
                    (intent.name ? ': ' + intent.name : '') + ' (' + when + ').');
                tts.speakConfirmation(zh ? '已设置' + humanDuration(intent.delayedSeconds) + '后的提醒' :
                    'Reminder set for ' + humanDuration(intent.delayedSeconds) + ' from now');
            } else {
                reply(session, userText, zh ? '闹钟已定：' + when + repeatText(intent.repeat) +
                    (intent.name ? '，' + intent.name : '') + '。' :
                    'Alarm set: ' + when + repeatText(intent.repeat) +
                    (intent.name ? ', ' + intent.name : '') + '.');
                tts.speakConfirmation(zh ? '闹钟已定，' + when : 'Alarm set, ' + when);
            }
        } else {
            reply(session, userText, alarmErrorText(result));
        }
    });
}

// One-shot reminders go through the same set_reminder action the AI
// tool uses: stored on the phone and inserted as a Timeline pin; the
// watch just records that a reminder was set. No wakeup alarm is created.
function doReminder(session, userText, intent) {
    var zh = isChinese();
    var title = intent.title || (zh ? '提醒' : 'Reminder');
    callAction(session, {
        action: 'set_reminder', time: intent.at.toISOString(),
        what: title
    }, function(result) {
        if (result && (result.status === 'ok' || result.warning)) {
            var when = formatClock(intent.at, new Date());
            reply(session, userText, zh ? '提醒已设：' + when + '，' + title +
                '。到时会出现在手表时间线里。' :
                'Reminder set: ' + when + ', ' + title + '. It will show up in the watch Timeline.');
            tts.speakConfirmation(zh ? '提醒已设，' + when : 'Reminder set, ' + when);
        } else {
            reply(session, userText, zh ? '提醒没设上：' + ((result && result.error) || '未知错误') :
                'Could not set the reminder: ' + ((result && result.error) || 'unknown error'));
        }
    });
}

function getList(session, isTimer, callback) {
    callAction(session, {action: 'get_alarm', isTimer: isTimer}, function(result) {
        if (result && result.status === 'ok') {
            callback(null, (isTimer ? result.timers : result.alarms) || []);
        } else {
            callback(result);
        }
    });
}

function cancelOne(session, isTimer, timeIso, callback) {
    var action = {action: 'set_alarm', isTimer: isTimer, cancel: true};
    if (timeIso) {
        action.time = timeIso;
    }
    callAction(session, action, callback);
}

function cancelJobsSequentially(session, jobs, callback) {
    var idx = 0;
    var ok = 0;
    function next() {
        if (idx >= jobs.length) {
            callback(ok);
            return;
        }
        var job = jobs[idx++];
        cancelOne(session, job.isTimer, job.time, function(result) {
            if (result && result.status === 'ok') {
                ok++;
            }
            next();
        });
    }
    next();
}

function cancelKind(session, userText, isTimer) {
    getList(session, isTimer, function(err, list) {
        if (err) {
            reply(session, userText, alarmErrorText(err));
            return;
        }
        if (!list.length) {
            reply(session, userText, isChinese() ?
                (isTimer ? '现在没有计时器。' : '现在没有闹钟。') :
                (isTimer ? 'No timers right now.' : 'No alarms right now.'));
            return;
        }
        var jobs = list.map(function(entry) {
            return {isTimer: isTimer, time: entry.expirationTimeForDeletingAndWidgets || entry.time};
        });
        cancelJobsSequentially(session, jobs, function(ok) {
            reply(session, userText, isChinese() ?
                '已取消全部 ' + ok + ' 个' + (isTimer ? '计时器' : '闹钟') + '。' :
                'Cancelled all ' + ok + (isTimer ? ' timers.' : ' alarms.'));
        });
    });
}

function doCancel(session, userText, intent) {
    if (intent.target === 'all') {
        cancelAll(session, userText);
        return;
    }
    if (intent.target === 'timers' || intent.target === 'alarms') {
        cancelKind(session, userText, intent.target === 'timers');
        return;
    }
    var isTimer = intent.target === 'timer';
    if (intent.name) {
        // Named cancel (e.g. 番茄钟): find it in the list, cancel by time.
        getList(session, isTimer, function(err, list) {
            if (err) {
                reply(session, userText, alarmErrorText(err));
                return;
            }
            var found = null;
            list.forEach(function(entry) {
                if (entry.name === intent.name) found = entry;
            });
            if (!found) {
                reply(session, userText, isChinese() ? '现在没有' + intent.name + '在跑。' :
                    'No ' + displayName(intent.name) + ' is running right now.');
                return;
            }
            cancelOne(session, isTimer, found.expirationTimeForDeletingAndWidgets || found.time, function(result) {
                if (result && result.status === 'ok') {
                    reply(session, userText, isChinese() ? '已取消' + intent.name + '。' :
                        'Cancelled ' + displayName(intent.name) + '.');
                } else {
                    reply(session, userText, alarmErrorText(result));
                }
            });
        });
        return;
    }
    if (intent.at) {
        cancelOne(session, isTimer, intent.at.toISOString(), function(result) {
            if (result && result.status === 'ok') {
                reply(session, userText, isChinese() ? '已取消' + formatClock(intent.at, new Date()) + '的闹钟。' :
                    'Cancelled the alarm set for ' + formatClock(intent.at, new Date()) + '.');
            } else {
                reply(session, userText, alarmErrorText(result));
            }
        });
        return;
    }
    // No qualifier: the watch cancels the earliest one of this kind.
    cancelOne(session, isTimer, null, function(result) {
        if (result && result.status === 'ok') {
            reply(session, userText, isChinese() ?
                (isTimer ? '已取消最近的一个计时器。' : '已取消最近的一个闹钟。') :
                (isTimer ? 'Cancelled the most recent timer.' : 'Cancelled the most recent alarm.'));
        } else {
            reply(session, userText, alarmErrorText(result));
        }
    });
}

function cancelAll(session, userText) {
    getList(session, false, function(errA, alarms) {
        getList(session, true, function(errT, timers) {
            if (errA || errT) {
                reply(session, userText, isChinese() ? '读取列表失败，请再试一次。' :
                    'Could not read the lists. Please try again.');
                return;
            }
            var jobs = [];
            (alarms || []).forEach(function(a) { jobs.push({isTimer: false, time: a.time}); });
            (timers || []).forEach(function(t) { jobs.push({isTimer: true, time: t.expirationTimeForDeletingAndWidgets}); });
            if (!jobs.length) {
                reply(session, userText, isChinese() ? '现在没有闹钟或计时器。' :
                    'No alarms or timers right now.');
                return;
            }
            cancelJobsSequentially(session, jobs, function(ok) {
                reply(session, userText, isChinese() ? '已取消全部 ' + ok + ' 个闹钟和计时器。' :
                    'Cancelled all ' + ok + ' alarms and timers.');
            });
        });
    });
}

function doList(session, userText, intent) {
    var wantAlarms = intent.target === 'alarm' || intent.target === 'both';
    var wantTimers = intent.target === 'timer' || intent.target === 'both';
    var zh = isChinese();
    var parts = [];
    // Serialize watch queries so get_alarm appmessage listeners never collide.
    function fetchTimers() {
        if (!wantTimers) {
            reply(session, userText, parts.length ? parts.join('\n') : (zh ? '现在什么都没有。' : 'Nothing scheduled right now.'));
            return;
        }
        getList(session, true, function(err, timers) {
            if (err) {
                parts.push(zh ? '计时器列表读取失败。' : 'Could not read the timer list.');
            } else if (!timers.length) {
                parts.push(zh ? '没有计时器。' : 'No timers.');
            } else {
                var lines = timers.map(function(t) {
                    return zh ? '· 还剩 ' + t.formattedTimeLeft + (t.name ? ' ' + t.name : '') :
                        '· ' + t.formattedTimeLeft + ' left' + (t.name ? ' ' + displayName(t.name) : '');
                });
                parts.push(zh ? '计时器 ' + timers.length + ' 个：\n' + lines.join('\n') :
                    'Timers (' + timers.length + '):\n' + lines.join('\n'));
            }
            reply(session, userText, parts.length ? parts.join('\n') : (zh ? '现在什么都没有。' : 'Nothing scheduled right now.'));
        });
    }
    if (wantAlarms) {
        getList(session, false, function(err, alarms) {
            if (err) {
                parts.push(zh ? '闹钟列表读取失败。' : 'Could not read the alarm list.');
            } else if (!alarms.length) {
                parts.push(zh ? '没有闹钟。' : 'No alarms.');
            } else {
                var lines = alarms.map(function(a) {
                    var d = new Date(a.time);
                    return '· ' + formatClock(d, new Date()) + (a.name ? ' ' + (zh ? a.name : displayName(a.name)) : '');
                });
                parts.push(zh ? '闹钟 ' + alarms.length + ' 个：\n' + lines.join('\n') :
                    'Alarms (' + alarms.length + '):\n' + lines.join('\n'));
            }
            fetchTimers();
        });
    } else {
        fetchTimers();
    }
}

// ---------------------------------------------------------------------------
// Phone-app plugins (find my phone, music) via Pebble.invokeAction
// ---------------------------------------------------------------------------

function ensurePeriod(text) {
    return /[。！？.!?]$/.test(text) ? text : (text + (isChinese() ? '。' : '.'));
}

function doPlugin(session, userText, intent) {
    if (typeof Pebble === 'undefined' || !Pebble.invokeAction) {
        reply(session, userText, intent.failText + (isChinese() ? '（手机应用不支持插件调用）' : ' (the phone app does not support plugin calls)'));
        return;
    }
    var finished = false;
    var timer = setTimeout(function() {
        if (!finished) {
            finished = true;
            reply(session, userText, intent.failText + (isChinese() ? '（超时）' : ' (timed out)'));
        }
    }, PLUGIN_TIMEOUT_MS);
    function onResult(res) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        if (res && res.ok) {
            reply(session, userText, ensurePeriod(intent.doneText));
        } else {
            reply(session, userText, ensurePeriod(intent.failText));
        }
    }
    function onError() {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        reply(session, userText, ensurePeriod(intent.failText));
    }
    var call = {plugin: intent.plugin, action: intent.action};
    if (intent.args) {
        call.args = intent.args;
    }
    var promise;
    try {
        promise = Pebble.invokeAction(call);
    } catch (e) {
        onError();
        return;
    }
    if (promise && typeof promise.then === 'function') {
        promise.then(onResult, onError);
    } else {
        onResult(promise);
    }
}

// ---------------------------------------------------------------------------
// Coach: health snapshot from the watch, then a normal AI session whose
// prompt carries the data as context.
// ---------------------------------------------------------------------------

function doCoach(session, userText, intent) {
    coach.requestHealth(session, function(data) {
        var block = coach.formatDataBlock(data);
        if (!block) {
            reply(session, userText, isChinese() ? '手表暂时读不到健康数据（可能还没同步或没有可穿戴数据），稍后再试一次。' :
                'The watch cannot read health data right now (it may not have synced yet, or there is no wearable data). Try again in a bit.');
            return;
        }
        session.prompt = intent.brief ?
            coach.buildBriefPrompt(data) :
            coach.buildQuestionPrompt(userText, data);
        session.run();
    });
}

// ---------------------------------------------------------------------------

function execute(session, userText, intent) {
    switch (intent.kind) {
    case 'timer':
        doTimer(session, userText, intent);
        return;
    case 'alarm':
        doAlarm(session, userText, intent);
        return;
    case 'reminder':
        doReminder(session, userText, intent);
        return;
    case 'cancel':
        doCancel(session, userText, intent);
        return;
    case 'list':
        doList(session, userText, intent);
        return;
    case 'plugin':
        doPlugin(session, userText, intent);
        return;
    case 'weather':
        localWeather.getReport(intent.dayOffset, intent.rainOnly, function(text) {
            reply(session, userText, text);
        });
        return;
    case 'coach':
        doCoach(session, userText, intent);
        return;
    }
}

// data is the raw AppMessage payload carrying PROMPT. Returns true when
// the prompt was handled locally.
exports.tryHandle = function(data) {
    var intent = localIntents.match(data.PROMPT, Date.now());
    if (!intent) {
        return false;
    }
    diagnostics.record('local_intent', intent.kind + ' <- ' + String(data.PROMPT).substring(0, 60));
    var session = new Session(data.PROMPT, data.THREAD_ID, data.ANDROID_REQUEST_ID, data.PROMPT_CONTEXT);
    try {
        execute(session, data.PROMPT, intent);
    } catch (e) {
        diagnostics.record('exception', 'local_actions: ' + (e && e.message ? e.message : e));
        reply(session, data.PROMPT, isChinese() ? '本地处理出了点问题，请再说一次。' :
            'Something went wrong handling that locally. Please say it again.');
    }
    return true;
};

exports.formatClock = formatClock;
exports.humanDuration = humanDuration;
exports.repeatText = repeatText;
