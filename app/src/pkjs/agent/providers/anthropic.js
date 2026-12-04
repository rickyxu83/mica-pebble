'use strict';

var http = require('../../core/http');

function toClaudeMessages(messages) {
    var out = [];
    for (var i = 0; i < messages.length; i++) {
        var m = messages[i];
        if (m.role === 'user') {
            out.push({ role: 'user', content: m.text });
        } else if (m.role === 'assistant') {
            var blocks = [];
            if (m.text) blocks.push({ type: 'text', text: m.text });
            if (Array.isArray(m.toolCalls)) {
                for (var c = 0; c < m.toolCalls.length; c++) {
                    blocks.push({
                        type: 'tool_use',
                        id: m.toolCalls[c].id,
                        name: m.toolCalls[c].name,
                        input: m.toolCalls[c].args || {}
                    });
                }
            }
            out.push({ role: 'assistant', content: blocks });
        } else if (m.role === 'tool_results') {
            var rBlocks = [];
            for (var r = 0; r < m.results.length; r++) {
                rBlocks.push({
                    type: 'tool_result',
                    tool_use_id: m.results[r].id,
                    content: typeof m.results[r].output === 'string'
                        ? m.results[r].output
                        : JSON.stringify(m.results[r].output)
                });
            }
            out.push({ role: 'user', content: rBlocks });
        }
    }
    return out;
}

function generate(opts, callback) {
    var body = {
        model: opts.model,
        max_tokens: 2048,
        system: opts.systemPrompt,
        messages: toClaudeMessages(opts.messages)
    };
    if (Array.isArray(opts.tools) && opts.tools.length > 0) {
        body.tools = opts.tools.map(function(t) {
            return {
                name: t.name,
                description: t.description,
                input_schema: t.parameters
            };
        });
    }
    http.request({
        method: 'POST',
        url: opts.baseUrl,
        headers: {
            'Content-Type': 'application/json',
            'x-api-key': opts.apiKey,
            'anthropic-version': '2023-06-01',
            'anthropic-dangerous-direct-browser-access': 'true'
        },
        body: JSON.stringify(body),
        timeoutMs: opts.timeoutMs || 60000,
        maxAttempts: 2,
        XMLHttpRequest: opts.XMLHttpRequest
    }, function(err, res) {
        if (err) { callback(err, null); return; }
        try {
            var json = JSON.parse(res.text);
            var textParts = [];
            var toolCalls = [];
            if (Array.isArray(json.content)) {
                for (var i = 0; i < json.content.length; i++) {
                    var blk = json.content[i];
                    if (blk.type === 'text' && blk.text) textParts.push(blk.text);
                    if (blk.type === 'tool_use') {
                        toolCalls.push({
                            id: blk.id,
                            name: blk.name,
                            args: blk.input || {}
                        });
                    }
                }
            }
            callback(null, { text: textParts.join('\n'), toolCalls: toolCalls });
        } catch (pErr) {
            callback(pErr, null);
        }
    });
}

exports.generate = generate;
