'use strict';

var http = require('../../core/http');

function toOpenAiMessages(systemPrompt, messages) {
    var out = [{ role: 'system', content: systemPrompt }];
    for (var i = 0; i < messages.length; i++) {
        var m = messages[i];
        if (m.role === 'user') {
            out.push({ role: 'user', content: m.text });
        } else if (m.role === 'assistant') {
            var msg = { role: 'assistant', content: m.text || null };
            if (Array.isArray(m.toolCalls) && m.toolCalls.length > 0) {
                msg.tool_calls = m.toolCalls.map(function(tc) {
                    return {
                        id: tc.id,
                        type: 'function',
                        function: {
                            name: tc.name,
                            arguments: JSON.stringify(tc.args || {})
                        }
                    };
                });
            }
            out.push(msg);
        } else if (m.role === 'tool_results') {
            for (var r = 0; r < m.results.length; r++) {
                out.push({
                    role: 'tool',
                    tool_call_id: m.results[r].id,
                    content: typeof m.results[r].output === 'string'
                        ? m.results[r].output
                        : JSON.stringify(m.results[r].output)
                });
            }
        }
    }
    return out;
}

function generate(opts, callback) {
    var base = String(opts.baseUrl || '').replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
    var url = base + '/chat/completions';
    var body = {
        model: opts.model,
        messages: toOpenAiMessages(opts.systemPrompt, opts.messages)
    };
    if (/^(o1|o3|o4|gpt-5)/i.test(opts.model || '')) {
        body.max_completion_tokens = 2048;
    } else {
        body.max_tokens = 2048;
    }
    if (Array.isArray(opts.tools) && opts.tools.length > 0) {
        body.tools = opts.tools.map(function(t) {
            return {
                type: 'function',
                function: {
                    name: t.name,
                    description: t.description,
                    parameters: t.parameters
                }
            };
        });
        body.tool_choice = 'auto';
    }

    var headers = { 'Content-Type': 'application/json' };
    if (opts.apiKey) headers.Authorization = 'Bearer ' + opts.apiKey;

    http.request({
        method: 'POST',
        url: url,
        headers: headers,
        body: JSON.stringify(body),
        timeoutMs: opts.timeoutMs || 60000,
        maxAttempts: 2,
        XMLHttpRequest: opts.XMLHttpRequest
    }, function(err, res) {
        if (err) { callback(err, null); return; }
        try {
            var json = JSON.parse(res.text);
            var choice = json && json.choices && json.choices[0];
            var msg = choice && choice.message;
            var toolCalls = [];
            if (msg && Array.isArray(msg.tool_calls)) {
                for (var i = 0; i < msg.tool_calls.length; i++) {
                    var tc = msg.tool_calls[i];
                    var parsedArgs = {};
                    try { parsedArgs = JSON.parse(tc.function.arguments || '{}'); } catch (e) {}
                    toolCalls.push({
                        id: tc.id || ('oa_' + i),
                        name: tc.function.name,
                        args: parsedArgs
                    });
                }
            }
            callback(null, {
                text: (msg && typeof msg.content === 'string') ? msg.content : '',
                toolCalls: toolCalls
            });
        } catch (pErr) {
            callback(pErr, null);
        }
    });
}

exports.generate = generate;
