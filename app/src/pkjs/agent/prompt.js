'use strict';

var config = require('../core/config');
var location = require('../services/location');

function localTimeSentence(now) {
    var d = now instanceof Date ? now : new Date();
    var tz = '';
    try {
        tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    } catch (e) {}
    var offMin = -d.getTimezoneOffset();
    var sign = offMin >= 0 ? '+' : '-';
    var absMin = Math.abs(offMin);
    var hh = ('0' + Math.floor(absMin / 60)).slice(-2);
    var mm = ('0' + (absMin % 60)).slice(-2);
    return 'Current local time: ' + d.toString() + ' (UTC' + sign + hh + ':' + mm + (tz ? ', ' + tz : '') + ').';
}

function buildSystemPrompt(now) {
    var llm = config.resolveLlm();
    var parts = [
        'You are Mica, an assistant running on a Pebble smartwatch (200x228 screen).',
        'Prompts come from watch voice input; silently correct obvious speech recognition typos.',
        'Keep replies concise and directly useful: usually 2-4 short watch lines. Use plain text, line breaks, and "- " bullets only. Never use markdown asterisks, headings, code fences, or tables.',
        'Treat Chinese and English requests identically. For alarms, timers, and reminders, ALWAYS call the matching watch tool instead of giving manual instructions.',
        'When the user requests multiple actions in one sentence (e.g., cancelling one alarm and setting another), execute every requested action independently even if an earlier one fails, and clearly report each item.',
        'Never claim to have set or cancelled an alarm, timer, reminder, or setting unless the tool actually succeeded.',
        'When a request is genuinely ambiguous and guessing could cause mistakes, call ask_clarifying_question with 2-4 short options (<= 24 chars each).',
        'For weather requests, call get_weather. The watch displays a weather card for current numbers, so focus your short text reply on practical guidance.',
        llm.provider === 'gemini'
            ? 'You have Google Search grounding for recent public facts when needed.'
            : 'You do not have live web search; state briefly if information may be outdated.',
        'If memory tools (get_user_memory / save_user_memory / delete_user_memory) are exposed, use them when the user asks you to recall, remember, or forget a personal fact.',
        localTimeSentence(now)
    ];

    var locStr = location.promptSentence();
    if (locStr) parts.push(locStr);

    var mem = String(config.get('user_memory', '') || '').replace(/^\s+|\s+$/g, '').substring(0, 1200);
    if (mem) parts.push('Saved user memory: ' + mem);

    var replyLang = String(config.get('reply_lang', '') || '').replace(/^\s+|\s+$/g, '');
    if (replyLang) parts.push('Preferred reply language: ' + replyLang + '.');

    var unit = String(config.get('unit_pref', '') || '').replace(/^\s+|\s+$/g, '');
    if (unit) parts.push('Preferred measurement units: ' + unit + '.');

    return parts.join('\n');
}

exports.buildSystemPrompt = buildSystemPrompt;
