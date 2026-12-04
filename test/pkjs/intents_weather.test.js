'use strict';

var assert = require('assert');
var store = require('../../app/src/pkjs/core/store');
var config = require('../../app/src/pkjs/core/config');
var protocol = require('../../app/src/pkjs/core/protocol');
var parser = require('../../app/src/pkjs/intents/parser');
var executor = require('../../app/src/pkjs/intents/executor');
var weather = require('../../app/src/pkjs/services/weather');

delete global.localStorage;
store._resetRamForTest();

var now = new Date(2026, 11, 4, 21, 0, 0); // 2026-12-04 21:00

// 1. Chinese compound alarm cancel + set
var cmp = parser.parse('取消明早十点闹钟，设置今天晚上十点闹钟', now);
assert.strictEqual(cmp.kind, 'compound');
assert.strictEqual(cmp.intents.length, 2);
assert.strictEqual(cmp.intents[0].kind, 'cancel');
assert.strictEqual(cmp.intents[0].target, 'alarm');
assert.strictEqual(cmp.intents[0].clock.hour, 10);
assert.strictEqual(cmp.intents[1].kind, 'alarm');
assert.strictEqual(cmp.intents[1].unixSeconds, Math.floor(new Date(2026, 11, 4, 22, 0, 0).getTime() / 1000));

// 2. D-19 fix: reminder strips ALL time-of-day words globally ("明天" AND "下午")
var rem = parser.parse('明天下午3点提醒我开会', now);
assert.strictEqual(rem.kind, 'reminder');
assert.strictEqual(rem.title, '开会');

// 3. Compact English short phrases
var enTimer = parser.parse('set timer for 5 minutes', now);
assert.strictEqual(enTimer.kind, 'timer');
assert.strictEqual(enTimer.seconds, 300);

var enAlarm = parser.parse('set alarm for 7:30 am', now);
assert.strictEqual(enAlarm.kind, 'alarm');

var enCancel = parser.parse('cancel all timers', now);
assert.strictEqual(enCancel.kind, 'cancel');
assert.strictEqual(enCancel.target, 'timer');
assert.strictEqual(enCancel.all, true);

var enWeather = parser.parse('weather tomorrow', now);
assert.strictEqual(enWeather.kind, 'weather');
assert.strictEqual(enWeather.dayOffset, 1);

var enBrief = parser.parse('daily brief', now);
assert.strictEqual(enBrief.kind, 'coach');
assert.strictEqual(enBrief.brief, true);

// Named city weather falls through to AI
assert.strictEqual(parser.parse('北京明天天气怎么样', now), null);

// 4. Compound execution with fuzzy HH:MM cancel fallback + independent step isolation
var fakeItems = [
    { id: 42, kind: protocol.SCHED_KIND.ALARM, targetTime: Math.floor(new Date(2026, 11, 5, 10, 0, 17).getTime() / 1000), repeatMask: 0, title: '' }
];
var deletedIds = [];
var addedItems = [];
var mockRpc = {
    deleteSchedule: function(kind, idOrTs, cb) {
        if (idOrTs === 42) {
            deletedIds.push(42);
            cb(null, { ok: true, code: 0 });
        } else {
            cb(null, { ok: false, code: -4 });
        }
    },
    listSchedules: function(kind, cb) { cb(null, fakeItems); },
    setSchedule: function(kind, ts, rep, title, cb) {
        addedItems.push({ kind: kind, ts: ts });
        cb(null, { ok: true, code: 0, id: 99 });
    }
};

var replyText = null;
var handled = executor.tryHandle('取消明早十点闹钟，设置今天晚上十点闹钟', {
    now: now,
    watchRpc: mockRpc,
    sendReply: function(t) { replyText = t; }
});
assert.strictEqual(handled, true);
assert.deepStrictEqual(deletedIds, [42], 'fuzzy HH:MM fallback should find id 42');
assert.strictEqual(addedItems.length, 1);
assert.ok(replyText.indexOf('1. ') === 0 && replyText.indexOf('2. ') > 0);

// 5. Weather report formatting
var sampleWeather = {
    current: { temperature_2m: 18.4, apparent_temperature: 17.1, weather_code: 2, wind_speed_10m: 12 },
    daily: {
        weather_code: [2, 61, 0],
        temperature_2m_max: [21, 16, 22],
        temperature_2m_min: [11, 9, 12],
        precipitation_probability_max: [10, 80, 0]
    }
};
config.update({ ui_lang: '1' });
var rZh = weather.formatReport(sampleWeather, weather.resolveUnit(), 0);
assert.ok(rZh.indexOf('多云') >= 0 && rZh.indexOf('18°C') >= 0);

config.update({ ui_lang: '0' });
var rEn = weather.formatReport(sampleWeather, weather.resolveUnit(), 1);
assert.ok(rEn.indexOf('Tomorrow') >= 0 && rEn.indexOf('80%') >= 0);

console.log('intents_weather.test.js passed');
