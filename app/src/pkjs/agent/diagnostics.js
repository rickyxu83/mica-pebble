/**
 * Copyright 2026 Mica contributors.
 * Licensed under the Apache License, Version 2.0.
 *
 * Diagnostics: a small localStorage-backed event log that records what the
 * assistant pipeline actually did (prompts, tool exposure decisions, tool
 * calls and results, watch replies, provider errors, exceptions) so a
 * failure can be diagnosed after the fact from the settings page.
 *
 * Everything here is best-effort: every storage access is guarded and this
 * module must never throw into app code. No API keys or credentials are
 * ever recorded.
 */

var config = require('../config');

var STORAGE_KEY = 'mica_diagnostics_events';
var MAX_EVENTS = 120;
var MAX_DETAIL_LENGTH = 300;

// In-memory fallback: some WebView environments (notably iOS Pebble app
// privacy mode) disable localStorage entirely. Keep events in RAM so the
// settings page can still show them during the same PKJS session.
var s_memoryEvents = [];

// Collection is opt-in: events are recorded only while the user has the
// Diagnostics log toggle (DIAGNOSTICS_ENABLED) on in settings. Default off.
function isEnabled() {
    try {
        return !!config.getSetting('DIAGNOSTICS_ENABLED', false);
    } catch (e) {
        return false;
    }
}

exports.isEnabled = isEnabled;

function loadEvents() {
    try {
        var raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) {
            return [];
        }
        var parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
            s_memoryEvents = parsed;
            return parsed;
        }
        return [];
    } catch (e) {
        return s_memoryEvents;
    }
}

function saveEvents(events) {
    s_memoryEvents = events;
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(events));
    } catch (e) {
        // Diagnostics must never break the app.
    }
}

function truncate(text, maxLength) {
    if (text.length <= maxLength) {
        return text;
    }
    return text.substring(0, maxLength - 3) + '...';
}

function pad2(number) {
    return (number < 10 ? '0' : '') + number;
}

function formatClock(timestamp) {
    var date = new Date(timestamp);
    return pad2(date.getHours()) + ':' + pad2(date.getMinutes()) + ':' + pad2(date.getSeconds());
}

// Record one event. type is a short tag ('prompt', 'tools', 'tool_call',
// 'tool_result', 'alarm_result', 'reminder_result', 'timeline',
// 'provider_error', 'exception', ...); detail is a short human-readable
// string. Never pass API keys or credentials.
exports.record = function(type, detail) {
    if (!isEnabled()) {
        return;
    }
    try {
        var events = loadEvents();
        events.push({
            ts: Date.now(),
            type: String(type || 'event'),
            detail: truncate(detail === undefined || detail === null ? '' : String(detail), MAX_DETAIL_LENGTH)
        });
        while (events.length > MAX_EVENTS) {
            events.shift();
        }
        saveEvents(events);
    } catch (e) {
        // Diagnostics must never break the app.
    }
};

exports.getEvents = function() {
    return loadEvents();
};

exports.clear = function() {
    s_memoryEvents = [];
    try {
        localStorage.removeItem(STORAGE_KEY);
    } catch (e) {
        // Diagnostics must never break the app.
    }
};

// Plain-text report for the settings page. Events are oldest first; each
// dictation session is preceded by a separator so the most recent session
// (at the end) is easy to find and read.
exports.formatReport = function(maxChars) {
    var header = [];
    header.push('Mica diagnostics 诊断日志');
    header.push('生成时间 Generated: ' + new Date().toString());
    try {
        var packageJson = require('package.json');
        if (packageJson && packageJson.version) {
            header.push('应用版本 App version: ' + packageJson.version);
        }
    } catch (e) {
        // Version is nice to have, not essential.
    }
    var events = loadEvents();
    if (events.length === 0) {
        header.push('');
        header.push('暂无诊断事件记录。No diagnostics events recorded.');
        return header.join('\n');
    }
    header.push('事件 Events: ' + events.length + '（最早在前，最新会话在最后；oldest first, most recent session last）');
    var eventLines = [];
    events.forEach(function(event) {
        if (event.type === 'session_start') {
            eventLines.push('--- 新会话 new session ---');
        }
        eventLines.push('[' + formatClock(event.ts) + '] ' + event.type + ': ' + event.detail);
    });
    var full = header.concat(eventLines).join('\n');
    if (maxChars && maxChars > 0 && full.length > maxChars) {
        // Keep the header plus the most recent tail of event lines so Clay's
        // data URL stays well below mobile WebView limits.
        var headerText = header.join('\n') + '\n...(older events truncated)...\n';
        var budget = Math.max(200, maxChars - headerText.length);
        var tail = [];
        var used = 0;
        for (var i = eventLines.length - 1; i >= 0; i--) {
            var lineLen = eventLines[i].length + 1;
            if (used + lineLen > budget && tail.length > 0) {
                break;
            }
            tail.unshift(eventLines[i]);
            used += lineLen;
        }
        return headerText + tail.join('\n');
    }
    return full;
};
