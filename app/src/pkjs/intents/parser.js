'use strict';

// Zero-LLM local intent parser: full Chinese coverage + compact high-frequency English
// short phrases + compound multi-action splitting.

var FIND_PHONE_UUID = '00000000-0000-0000-0001-000000000008';
var MUSIC_UUID = '00000000-0000-0000-0001-000000000003';

var CN_DIGITS = { '零': 0, '〇': 0, '一': 1, '二': 2, '两': 2, '俩': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 };
var CN_WEEKDAY = { '一': 0, '二': 1, '三': 2, '四': 3, '五': 4, '六': 5, '日': 6, '天': 6, '末': 6 };

function normalize(raw) {
    var s = String(raw || '').replace(/^\s+|\s+$/g, '');
    s = s.replace(/[０-９]/g, function(ch) { return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0); });
    s = s.replace(/[，。！？、；：""''（）【】《》,.!?;]/g, ' ');
    s = s.replace(/([\u4e00-\u9fa5])\s+([\u4e00-\u9fa50-9])/g, '$1$2');
    s = s.replace(/([0-9])\s+([\u4e00-\u9fa5])/g, '$1$2');
    return s.replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
}

function parseCnNumber(str) {
    if (!str) return null;
    if (/^\d+$/.test(str)) return parseInt(str, 10);
    if (str === '半') return 0.5;
    var total = 0;
    var cur = 0;
    for (var i = 0; i < str.length; i++) {
        var ch = str[i];
        if (CN_DIGITS[ch] !== undefined) {
            cur = CN_DIGITS[ch];
        } else if (ch === '十') {
            total += (cur === 0 ? 1 : cur) * 10;
            cur = 0;
        } else if (ch === '百') {
            total += (cur === 0 ? 1 : cur) * 100;
            cur = 0;
        } else {
            return null;
        }
    }
    return total + cur;
}

function parseDurationSeconds(text) {
    var total = 0;
    var matched = false;
    var m;

    // Chinese duration: X小时Y分Z秒 / 半小时 / X分半
    var cnHours = text.match(/([0-9一二两三四五六七八九十百半]+)\s*(?:个)?(?:小时|钟头)/);
    if (cnHours) {
        var h = parseCnNumber(cnHours[1]);
        if (h !== null && h > 0) { total += Math.round(h * 3600); matched = true; }
    }
    var cnMins = text.match(/([0-9一二两三四五六七八九十百半]+)\s*(?:分钟|分)(半)?/);
    if (cnMins) {
        var mn = parseCnNumber(cnMins[1]);
        if (mn !== null && mn > 0) {
            total += Math.round(mn * 60) + (cnMins[2] ? 30 : 0);
            matched = true;
        }
    }
    var cnSecs = text.match(/([0-9一二两三四五六七八九十百]+)\s*秒/);
    if (cnSecs) {
        var sc = parseCnNumber(cnSecs[1]);
        if (sc !== null && sc > 0) { total += sc; matched = true; }
    }

    // English duration: X hours Y min Z sec
    if (!matched) {
        var enRe = /(\d+)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/gi;
        while ((m = enRe.exec(text)) !== null) {
            var n = parseInt(m[1], 10);
            var u = m[2].toLowerCase()[0];
            if (u === 'h') total += n * 3600;
            else if (u === 'm') total += n * 60;
            else total += n;
            matched = true;
        }
    }
    return matched && total > 0 ? total : null;
}

function parseClock(text, now) {
    var base = now instanceof Date ? new Date(now.getTime()) : new Date();
    var repeatMask = 0;
    var dayOffset = 0;
    var dayExplicit = false;

    if (/每天|每日|every\s*day|daily/i.test(text)) {
        repeatMask = 0x7F;
    } else if (/工作日|weekdays?/i.test(text)) {
        repeatMask = 0x1F;
    } else {
        var wdRep = text.match(/每(?:周|星期|礼拜)([一二三四五六日天])/);
        if (wdRep && CN_WEEKDAY[wdRep[1]] !== undefined) {
            repeatMask = 1 << CN_WEEKDAY[wdRep[1]];
        }
    }

    if (/后天/.test(text)) { dayOffset = 2; dayExplicit = true; }
    else if (/明天|明早|明晚|tomorrow/i.test(text)) { dayOffset = 1; dayExplicit = true; }
    else if (/今天|今晚|今早|today|tonight/i.test(text)) { dayOffset = 0; dayExplicit = true; }

    var hour = null;
    var minute = 0;
    var ampm = '';

    // Chinese clock: (凌晨/早上/上午/中午/下午/晚上)? X点(半/一刻/三刻/Y分?)
    var cnClock = text.match(/(凌晨|早上|明早|今早|早晨|上午|中午|下午|傍晚|晚上|明晚|今晚|夜里)?([0-9一二两三四五六七八九十]+)\s*点(?:(半|一刻|三刻)|([0-9一二两三四五六七八九十]+)\s*分?)?/);
    if (cnClock) {
        ampm = cnClock[1] || '';
        hour = parseCnNumber(cnClock[2]);
        if (cnClock[3] === '半') minute = 30;
        else if (cnClock[3] === '一刻') minute = 15;
        else if (cnClock[3] === '三刻') minute = 45;
        else if (cnClock[4]) minute = parseCnNumber(cnClock[4]) || 0;
    }

    // Digital / English clock: HH:MM (am/pm)? or X am/pm
    if (hour === null) {
        var enClock = text.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i);
        if (enClock && (enClock[2] !== undefined || enClock[3] !== undefined)) {
            hour = parseInt(enClock[1], 10);
            minute = enClock[2] ? parseInt(enClock[2], 10) : 0;
            ampm = (enClock[3] || '').toLowerCase();
        }
    }
    if (hour === null || hour < 0 || hour > 24 || minute < 0 || minute > 59) {
        return null;
    }

    if (/下午|傍晚|晚上|明晚|今晚|夜里|pm|tonight/i.test(ampm)) {
        if (hour < 12) hour += 12;
    } else if (/中午/.test(ampm)) {
        if (hour >= 1 && hour <= 5) hour += 12;
    } else if (/凌晨|am/i.test(ampm)) {
        if (hour === 12) hour = 0;
    }

    var target = new Date(base.getTime());
    target.setDate(target.getDate() + dayOffset);
    target.setHours(hour, minute, 0, 0);
    if (!dayExplicit && target.getTime() <= base.getTime()) {
        target.setDate(target.getDate() + 1);
    }

    return {
        unixSeconds: Math.floor(target.getTime() / 1000),
        hour: hour,
        minute: minute,
        repeatMask: repeatMask,
        dayExplicit: dayExplicit
    };
}

function matchPlugin(text) {
    if (/找手机|手机在哪|让手机响|find\s+my\s+phone|ring\s+my\s+phone/i.test(text)) {
        return { kind: 'plugin', uuid: FIND_PHONE_UUID, action: 'ring', label: 'find_phone' };
    }
    if (/别响了|停止响铃|stop\s+ringing/i.test(text)) {
        return { kind: 'plugin', uuid: FIND_PHONE_UUID, action: 'stop', label: 'stop_phone' };
    }
    if (/下一首|切歌|换一首|next\s+(?:song|track)/i.test(text)) {
        return { kind: 'plugin', uuid: MUSIC_UUID, action: 'next_track', label: 'music_next' };
    }
    if (/上一首|prev(?:ious)?\s+(?:song|track)/i.test(text)) {
        return { kind: 'plugin', uuid: MUSIC_UUID, action: 'previous_track', label: 'music_prev' };
    }
    if (/暂停音乐|暂停播放|pause\s+music/i.test(text)) {
        return { kind: 'plugin', uuid: MUSIC_UUID, action: 'set_playing', params: { playing: false }, label: 'music_pause' };
    }
    if (/继续播放|播放音乐|play\s+music|resume\s+music/i.test(text)) {
        return { kind: 'plugin', uuid: MUSIC_UUID, action: 'set_playing', params: { playing: true }, label: 'music_play' };
    }
    return null;
}

function matchCancel(text, now) {
    if (!/(取消|删除|关掉|关闭|停掉|清空|cancel|delete|remove|stop|clear)/i.test(text)) {
        return null;
    }
    // Note: "提醒" cancellation can be handled cleanly too
    var targetKind = 'unknown';
    if (/番茄/.test(text) || /pomodoro/i.test(text)) targetKind = 'pomodoro';
    else if (/计时|倒计时|timer/i.test(text)) targetKind = 'timer';
    else if (/闹钟|alarm/i.test(text)) targetKind = 'alarm';
    else if (/提醒|reminder/i.test(text)) targetKind = 'reminder';
    else if (/全部|所有|all/i.test(text)) targetKind = 'all';
    else return null;

    var all = /全部|所有|all/i.test(text);
    var clock = parseClock(text, now);
    return {
        kind: 'cancel',
        target: targetKind,
        all: all || targetKind === 'all',
        clock: clock
    };
}

function matchList(text) {
    if (!/(查看|列出|有哪些|还有几个|几个|多少个|list|show|what|my)/i.test(text)) {
        return null;
    }
    var hasAlarm = /闹钟|alarms?/i.test(text);
    var hasTimer = /计时|倒计时|timers?/i.test(text);
    var hasRem = /提醒|reminders?/i.test(text);
    if (!hasAlarm && !hasTimer && !hasRem) return null;
    if (hasAlarm && !hasTimer && !hasRem) return { kind: 'list', target: 'alarm' };
    if (hasTimer && !hasAlarm && !hasRem) return { kind: 'list', target: 'timer' };
    if (hasRem && !hasAlarm && !hasTimer) return { kind: 'list', target: 'reminder' };
    return { kind: 'list', target: 'all' };
}

function matchPomodoro(text) {
    if (!/(番茄钟|番茄计时|专注计时|pomodoro)/i.test(text)) return null;
    if (/(什么是|怎么|原理|what\s+is|how)/i.test(text)) return null;
    var dur = parseDurationSeconds(text) || 25 * 60;
    return { kind: 'timer', seconds: dur, title: '番茄钟', pomodoro: true };
}

function matchDelayedReminder(text, now) {
    if (!/(提醒我|提醒一下|remind\s+me)/i.test(text)) return null;
    var dur = parseDurationSeconds(text);
    if (!dur) return null;
    // Delayed reminder ("X minutes later remind me Y") -> ringing local alarm
    var title = text
        .replace(/.*(?:提醒我|提醒一下|remind\s+me\s+(?:in\s+\d+\s*\w+\s+)?(?:to\s+)?)/i, '')
        .replace(/^\s+|\s+$/g, '');
    return {
        kind: 'alarm',
        unixSeconds: Math.floor((now.getTime() / 1000) + dur),
        repeatMask: 0,
        title: title || '提醒',
        delayedSeconds: dur
    };
}

function matchReminder(text, now) {
    if (!/(提醒我|提醒一下|remind\s+me|set\s+(?:a\s+)?reminder)/i.test(text)) return null;
    if (/(闹钟|起床|alarm|每天|工作日|每周)/i.test(text)) return null;
    var clock = parseClock(text, now);
    if (!clock || clock.repeatMask !== 0) return null;
    // Fix D-19: strip ALL time-of-day words globally so titles stay clean!
    var title = text
        .replace(/^.*(?:提醒我|提醒一下|remind\s+me\s+(?:to\s+)?|reminder\s+(?:to\s+|for\s+)?)/i, '')
        .replace(/(今天|明天|后天|明早|今早|明晚|今晚|凌晨|早上|早晨|上午|中午|下午|傍晚|晚上|夜里|tomorrow|today|tonight)/gi, '')
        .replace(/[0-9一二两三四五六七八九十]+\s*点(?:半|一刻|三刻|[0-9一二两三四五六七八九十]+\s*分?)?/g, '')
        .replace(/\b\d{1,2}(?::\d{2})?\s*(?:am|pm)?\b/gi, '')
        .replace(/\b(?:at|on)\b/gi, '')
        .replace(/\s+/g, ' ')
        .replace(/^\s+|\s+$/g, '');
    return {
        kind: 'reminder',
        unixSeconds: clock.unixSeconds,
        title: title || '提醒'
    };
}

function matchTimer(text) {
    if (!/(计时|倒计时|定时|timer|countdown)/i.test(text)) return null;
    var dur = parseDurationSeconds(text);
    if (!dur) return null;
    return { kind: 'timer', seconds: dur, title: '' };
}

function matchAlarm(text, now) {
    if (!/(闹钟|叫我|叫醒|起床|alarm|wake\s+me)/i.test(text)) return null;
    var clock = parseClock(text, now);
    if (!clock) return null;
    return {
        kind: 'alarm',
        unixSeconds: clock.unixSeconds,
        repeatMask: clock.repeatMask,
        title: ''
    };
}

function matchWeather(text) {
    var lower = text.toLowerCase();
    if (/^(?:what'?s\s+the\s+)?weather(?:\s+(?:today|tomorrow))?$/.test(lower)) {
        return { kind: 'weather', dayOffset: /tomorrow/.test(lower) ? 1 : 0 };
    }
    if (!/(天气|气温|温度|下雨|带伞|穿什么)/.test(text)) return null;
    var dayOffset = /后天/.test(text) ? 2 : (/明天/.test(text) ? 1 : 0);
    var residual = text.replace(/(今天|明天|后天|现在|当前|本地|这里|外面|的|天气|怎么样|如何|气温|温度|多少度|会不会|会|下雨|吗|需要|要|带伞|穿什么|查一下|看看|帮我|请问|一下|\s)/g, '');
    // Named city leaves residual chars -> falls through to AI get_weather
    if (residual.length > 0) return null;
    return { kind: 'weather', dayOffset: dayOffset };
}

function matchCoach(text) {
    if (/今日简报|健康简报|每日简报|daily\s+brief|health\s+brief/i.test(text)) {
        return { kind: 'coach', brief: true, prompt: text };
    }
    if (/(我的)?(步数|睡眠|睡得|心率|静息心率|运动|锻炼|走了多少)/.test(text) &&
        !/(正常值|标准是多少|什么是|原因)/.test(text)) {
        return { kind: 'coach', brief: false, prompt: text };
    }
    return null;
}

function parseSingle(text, now) {
    return matchPlugin(text) ||
        matchCancel(text, now) ||
        matchList(text) ||
        matchPomodoro(text) ||
        matchDelayedReminder(text, now) ||
        matchReminder(text, now) ||
        matchTimer(text) ||
        matchAlarm(text, now) ||
        matchWeather(text) ||
        matchCoach(text);
}

function splitClauses(raw) {
    var s = String(raw || '').replace(/^\s+|\s+$/g, '');
    if (!s) return [];
    // Split on punctuation or explicit multi-action conjunctions
    var parts = s
        .replace(/([，。！？；,;!?])+/g, '\n')
        .replace(/(然后再|然后|接着|并且|顺便|顺带|再帮我|再给我|并帮我|并给我|以及再|同时|\band\s+(?:then\s+)?(?:set|cancel|delete|start|remind))/gi, '\n$1')
        .replace(/\n(?:然后再|然后|接着|并且|顺便|顺带|再帮我|再给我|并帮我|并给我|以及再|同时|\band\s+(?:then\s+)?)/gi, '\n')
        .split('\n');
    var out = [];
    for (var i = 0; i < parts.length; i++) {
        var p = parts[i].replace(/^\s+|\s+$/g, '');
        if (p) out.push(p);
    }
    return out;
}

function parse(rawPrompt, now) {
    var clockNow = now instanceof Date ? now : new Date();
    var clauses = splitClauses(rawPrompt);
    if (clauses.length >= 2) {
        var intents = [];
        for (var i = 0; i < clauses.length; i++) {
            var sub = parseSingle(normalize(clauses[i]), clockNow);
            if (!sub || sub.kind === 'coach') {
                return null; // Let AI handle mixed/complex prompt cleanly
            }
            intents.push(sub);
        }
        return { kind: 'compound', intents: intents };
    }
    var norm = normalize(rawPrompt);
    if (!norm) return null;
    return parseSingle(norm, clockNow);
}

exports.normalize = normalize;
exports.parseDurationSeconds = parseDurationSeconds;
exports.parseClock = parseClock;
exports.splitClauses = splitClauses;
exports.parse = parse;
