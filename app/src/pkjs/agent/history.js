'use strict';

var store = require('../core/store');

var INDEX_KEY = 'mica.history.index';
var THREAD_PREFIX = 'mica.history.t.';
var MAX_THREADS = 20;
var MAX_TURNS = 6;

function genThreadId() {
    return 't' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);
}

function getTurns(threadId) {
    if (!threadId) return [];
    var arr = store.getJson(THREAD_PREFIX + threadId, []);
    return Array.isArray(arr) ? arr : [];
}

function appendTurn(threadId, userText, assistantText) {
    if (!threadId) return;
    var ids = store.getJson(INDEX_KEY, []);
    if (!Array.isArray(ids)) ids = [];
    var idx = ids.indexOf(threadId);
    if (idx >= 0) ids.splice(idx, 1);
    ids.push(threadId);
    while (ids.length > MAX_THREADS) {
        var evicted = ids.shift();
        store.remove(THREAD_PREFIX + evicted);
    }
    store.setJson(INDEX_KEY, ids);

    var turns = getTurns(threadId);
    turns.push({ u: String(userText || ''), a: String(assistantText || '') });
    if (turns.length > MAX_TURNS) {
        turns = turns.slice(turns.length - MAX_TURNS);
    }
    store.setJson(THREAD_PREFIX + threadId, turns);
}

function buildMessages(threadId, currentPrompt) {
    var turns = getTurns(threadId);
    var msgs = [];
    for (var i = 0; i < turns.length; i++) {
        if (turns[i].u) msgs.push({ role: 'user', text: turns[i].u });
        if (turns[i].a) msgs.push({ role: 'assistant', text: turns[i].a });
    }
    msgs.push({ role: 'user', text: String(currentPrompt || '') });
    return msgs;
}

exports.genThreadId = genThreadId;
exports.getTurns = getTurns;
exports.appendTurn = appendTurn;
exports.buildMessages = buildMessages;
