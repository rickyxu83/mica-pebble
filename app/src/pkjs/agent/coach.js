/**
 * Copyright 2026 for Mica.
 *
 * AI coach: asks the watch for a snapshot of its LOCAL health data
 * (HealthService on the watch: today's steps, last night's sleep, heart
 * rate, activity, recent workouts), then hands the AI the user's question
 * plus that snapshot as context. The watch has no HRV or SpO2, and the
 * snapshot never pretends otherwise: missing metrics are omitted, and the
 * injected instructions tell the model to say so instead of inventing
 * numbers.
 *
 * Prompt language follows the UI language setting (UI_LANGUAGE:
 * '0' = English, anything else = Chinese), the same idiom index.js
 * uses: an English UI gets an English brief, data block and honesty
 * note instead of the previously hardcoded Chinese ones.
 */

'use strict';

var config = require('../config');

var HEALTH_TIMEOUT_MS = 3000;

var KEYS = ['HEALTH_STEPS_TODAY', 'HEALTH_SLEEP_MINUTES', 'HEALTH_SLEEP_RESTFUL_MINUTES',
    'HEALTH_RESTING_HR', 'HEALTH_CURRENT_HR', 'HEALTH_ACTIVE_MINUTES_TODAY',
    'HEALTH_DISTANCE_TODAY', 'HEALTH_WORKOUT_COUNT_7D',
    'HEALTH_LAST_WORKOUT_AGO_MINUTES', 'HEALTH_LAST_WORKOUT_DURATION_MINUTES'];

function isChinese() {
    return String(config.getSetting('UI_LANGUAGE', '1')) !== '0';
}

// session.enqueue a HEALTH_REQUEST and wait for the watch's answer.
// callback(data|null): data maps the HEALTH_* keys to numbers, with -1 for
// "metric unavailable on the watch"; null when the watch never answered.
function requestHealth(session, callback) {
    var finished = false;
    var timer = setTimeout(function() {
        finish(null);
    }, HEALTH_TIMEOUT_MS);
    function finish(data) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        Pebble.removeEventListener('appmessage', onMessage);
        callback(data);
    }
    function onMessage(event) {
        var payload = event && event.payload;
        if (!payload || !('HEALTH_STEPS_TODAY' in payload)) {
            return;
        }
        var data = {};
        KEYS.forEach(function(key) {
            var value = payload[key];
            data[key] = (typeof value === 'number') ? value : -1;
        });
        finish(data);
    }
    Pebble.addEventListener('appmessage', onMessage);
    session.enqueue({HEALTH_REQUEST: 1});
}

function formatDuration(minutes, zh) {
    if (minutes >= 90) {
        var h = Math.floor(minutes / 60);
        var m = minutes % 60;
        if (zh) {
            return m > 0 ? h + ' 小时 ' + m + ' 分钟' : h + ' 小时';
        }
        return m > 0 ? h + ' h ' + m + ' min' : h + ' h';
    }
    return zh ? minutes + ' 分钟' : minutes + ' min';
}

// The human-readable snapshot block, or '' when the watch reported
// nothing usable at all.
function formatDataBlock(data) {
    if (!data) return '';
    var zh = isChinese();
    var lines = [];
    if (data.HEALTH_STEPS_TODAY >= 0) {
        lines.push(zh ? '今日步数：' + data.HEALTH_STEPS_TODAY :
            'Steps today: ' + data.HEALTH_STEPS_TODAY);
    }
    if (data.HEALTH_SLEEP_MINUTES >= 0) {
        var sleep = (zh ? '昨晚睡眠：' : 'Sleep last night: ') +
            formatDuration(data.HEALTH_SLEEP_MINUTES, zh);
        if (data.HEALTH_SLEEP_RESTFUL_MINUTES >= 0) {
            sleep += zh ? '（深睡 ' + formatDuration(data.HEALTH_SLEEP_RESTFUL_MINUTES, zh) + '）' :
                ' (deep sleep ' + formatDuration(data.HEALTH_SLEEP_RESTFUL_MINUTES, zh) + ')';
        }
        lines.push(sleep);
    }
    if (data.HEALTH_RESTING_HR > 0) {
        lines.push(zh ? '睡眠期最低心率：' + data.HEALTH_RESTING_HR + ' bpm（手表没有独立的静息心率指标，用睡眠期最低值近似）' :
            'Lowest heart rate during sleep: ' + data.HEALTH_RESTING_HR + ' bpm (the watch has no dedicated resting heart rate metric, so the sleep minimum is used as an approximation)');
    }
    if (data.HEALTH_CURRENT_HR > 0) {
        lines.push(zh ? '当前心率：' + data.HEALTH_CURRENT_HR + ' bpm' :
            'Current heart rate: ' + data.HEALTH_CURRENT_HR + ' bpm');
    }
    var activity = [];
    if (data.HEALTH_ACTIVE_MINUTES_TODAY >= 0) {
        activity.push(zh ? '活动 ' + data.HEALTH_ACTIVE_MINUTES_TODAY + ' 分钟' :
            'active ' + data.HEALTH_ACTIVE_MINUTES_TODAY + ' min');
    }
    if (data.HEALTH_DISTANCE_TODAY >= 0) {
        activity.push(zh ? '步行 ' + (data.HEALTH_DISTANCE_TODAY / 1000).toFixed(1) + ' 公里' :
            'walking ' + (data.HEALTH_DISTANCE_TODAY / 1000).toFixed(1) + ' km');
    }
    if (activity.length) {
        lines.push(zh ? '今日活动：' + activity.join('，') :
            'Activity today: ' + activity.join(', '));
    }
    if (data.HEALTH_WORKOUT_COUNT_7D >= 0) {
        var workout = (zh ? '近 7 天锻炼：' : 'Workouts in the last 7 days: ') +
            data.HEALTH_WORKOUT_COUNT_7D + (zh ? ' 次' : '');
        if (data.HEALTH_LAST_WORKOUT_AGO_MINUTES >= 0 && data.HEALTH_LAST_WORKOUT_DURATION_MINUTES > 0) {
            var ago = data.HEALTH_LAST_WORKOUT_AGO_MINUTES;
            var agoText = ago >= 1440 ? Math.round(ago / 1440) + (zh ? ' 天前' : ' d ago') :
                (ago >= 60 ? Math.round(ago / 60) + (zh ? ' 小时前' : ' h ago') :
                    ago + (zh ? ' 分钟前' : ' min ago'));
            workout += zh ? '，最近一次在' + agoText + '，时长 ' + data.HEALTH_LAST_WORKOUT_DURATION_MINUTES + ' 分钟' :
                ', most recent ' + agoText + ', duration ' + formatDuration(data.HEALTH_LAST_WORKOUT_DURATION_MINUTES, zh);
        }
        lines.push(workout);
    }
    if (!lines.length) {
        return '';
    }
    return (zh ? '[手表本地健康数据]\n' : '[Local health data from the watch]\n') + lines.join('\n');
}

var HONESTY_ZH = '只依据上面给出的数据回答；数据里没有的指标（例如 HRV、血氧）手表测不到，直接说明，不要编造数字。';
var HONESTY_EN = 'Answer only from the data given above. If a metric is not in the data (for example HRV or blood oxygen), the watch cannot measure it — say so plainly instead of inventing numbers.';

function honesty(zh) {
    return zh ? HONESTY_ZH : HONESTY_EN;
}

function buildBriefPrompt(data) {
    var zh = isChinese();
    var intro = zh ?
        '请以健康教练的口吻，用中文给我一份简短的今日健康简报：一句话总结状态，再给 2 到 3 条具体、可执行的建议。' :
        'Act as a health coach and give me a brief health briefing for today in English: one sentence summarizing my status, then 2 to 3 specific, actionable suggestions.';
    return intro + '\n\n' + formatDataBlock(data) + '\n\n' + honesty(zh);
}

function buildQuestionPrompt(question, data) {
    return question + '\n\n' + formatDataBlock(data) + '\n\n' + honesty(isChinese());
}

exports.requestHealth = requestHealth;
exports.formatDataBlock = formatDataBlock;
exports.buildBriefPrompt = buildBriefPrompt;
exports.buildQuestionPrompt = buildQuestionPrompt;
