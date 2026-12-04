'use strict';

var protocol = require('../../core/protocol');
var transport = require('../../core/transport');

var DECLARATIONS = [
    {
        name: 'ask_clarifying_question',
        description: 'Show a 2-4 option quick picker on the watch when the request is ambiguous.',
        parameters: {
            type: 'object',
            properties: {
                question: { type: 'string', description: 'Short question (<=80 chars)' },
                options: {
                    type: 'array',
                    items: { type: 'string' },
                    description: '2 to 4 concise options (<=24 chars each)'
                },
                context: { type: 'string', description: 'Short context token returned with user selection' }
            },
            required: ['question', 'options']
        }
    }
];

function execute(call, opts, cb) {
    if (call.name !== 'ask_clarifying_question') return false;
    var tx = (opts && opts.transport) || transport;
    var args = call.args || {};
    var q = String(args.question || '?').replace(/[\r\n]+/g, ' ').substring(0, 96);
    var rawOpts = Array.isArray(args.options) ? args.options : [];
    var cleanOpts = [];
    for (var i = 0; i < rawOpts.length && cleanOpts.length < 4; i++) {
        var o = String(rawOpts[i] || '').replace(/[\r\n]+/g, ' ').substring(0, 28);
        if (o) cleanOpts.push(o);
    }
    if (cleanOpts.length < 2) {
        cb({ ok: false, error: 'need_at_least_2_options' });
        return true;
    }
    var ctx = String(args.context || q).replace(/[\r\n]+/g, ' ').substring(0, 120);
    tx.send({
        CARD_TYPE: protocol.CARD_TYPE.CLARIFY,
        CARD_DATA: [q].concat(cleanOpts).join('\n'),
        CARD_CLARIFY_CTX: ctx
    });
    tx.send({ CHAT_DONE: 1 });
    cb({ ok: true, stopForUser: true });
    return true;
}

exports.DECLARATIONS = DECLARATIONS;
exports.execute = execute;
