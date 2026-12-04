'use strict';

var config = require('../../core/config');

var MAX_FACT_LEN = 180;
var MAX_TOTAL_LEN = 1200;

var DECLARATIONS = [
    {
        name: 'get_user_memory',
        description: 'Read saved durable facts about the user.',
        parameters: { type: 'object', properties: {} }
    },
    {
        name: 'save_user_memory',
        description: 'Remember a durable personal fact about the user.',
        parameters: {
            type: 'object',
            properties: { fact: { type: 'string', description: 'Concise personal fact (<=180 chars)' } },
            required: ['fact']
        }
    },
    {
        name: 'delete_user_memory',
        description: 'Forget saved user memory entries matching a keyword.',
        parameters: {
            type: 'object',
            properties: { keyword: { type: 'string' } },
            required: ['keyword']
        }
    }
];

function shouldExpose(prompt) {
    return /(记住|记一下|别忘了我|你记得|忘掉|忘记|删掉记忆|remember|forget|my profile|what do you know about me)/i.test(String(prompt || ''));
}

function getFacts() {
    var raw = String(config.get('user_memory', '') || '');
    return raw.split(';').map(function(s) {
        return s.replace(/^\s+|\s+$/g, '');
    }).filter(Boolean);
}

function saveFacts(facts) {
    var joined = facts.join('; ').substring(0, MAX_TOTAL_LEN);
    config.update({ user_memory: joined });
    return joined;
}

function execute(call, opts, cb) {
    var args = call.args || {};
    if (call.name === 'get_user_memory') {
        cb({ ok: true, facts: getFacts() });
        return true;
    }
    if (call.name === 'save_user_memory') {
        var fact = String(args.fact || '').replace(/[;\r\n]+/g, ' ').replace(/^\s+|\s+$/g, '').substring(0, MAX_FACT_LEN);
        if (!fact) { cb({ ok: false, error: 'empty_fact' }); return true; }
        var facts = getFacts();
        if (facts.indexOf(fact) < 0) facts.push(fact);
        while (facts.join('; ').length > MAX_TOTAL_LEN && facts.length > 1) {
            facts.shift();
        }
        saveFacts(facts);
        cb({ ok: true, saved: fact, count: facts.length });
        return true;
    }
    if (call.name === 'delete_user_memory') {
        var kw = String(args.keyword || '').toLowerCase();
        var cur = getFacts();
        var kept = cur.filter(function(f) { return f.toLowerCase().indexOf(kw) < 0; });
        saveFacts(kept);
        cb({ ok: true, removed: cur.length - kept.length, remaining: kept.length });
        return true;
    }
    return false;
}

exports.DECLARATIONS = DECLARATIONS;
exports.shouldExpose = shouldExpose;
exports.execute = execute;
