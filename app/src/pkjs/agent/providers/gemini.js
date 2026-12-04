'use strict';

var http = require('../../core/http');

function toGeminiContents(messages) {
    var out = [];
    for (var i = 0; i < messages.length; i++) {
        var m = messages[i];
        if (m.role === 'user') {
            out.push({ role: 'user', parts: [{ text: m.text }] });
        } else if (m.role === 'assistant') {
            var parts = [];
            if (m.text) parts.push({ text: m.text });
            if (Array.isArray(m.toolCalls)) {
                for (var c = 0; c < m.toolCalls.length; c++) {
                    parts.push({
                        functionCall: {
                            name: m.toolCalls[c].name,
                            args: m.toolCalls[c].args || {}
                        }
                    });
                }
            }
            if (parts.length > 0) out.push({ role: 'model', parts: parts });
        } else if (m.role === 'tool_results') {
            var rParts = [];
            for (var r = 0; r < m.results.length; r++) {
                rParts.push({
                    functionResponse: {
                        name: m.results[r].name,
                        response: { result: m.results[r].output }
                    }
                });
            }
            if (rParts.length > 0) out.push({ role: 'user', parts: rParts });
        }
    }
    return out;
}

function parseResponse(raw) {
    var json = JSON.parse(raw);
    var cand = json && json.candidates && json.candidates[0];
    var parts = cand && cand.content && cand.content.parts;
    var textParts = [];
    var toolCalls = [];
    if (Array.isArray(parts)) {
        for (var i = 0; i < parts.length; i++) {
            if (typeof parts[i].text === 'string' && parts[i].text) {
                textParts.push(parts[i].text);
            }
            if (parts[i].functionCall && parts[i].functionCall.name) {
                toolCalls.push({
                    id: 'g_' + i + '_' + Date.now(),
                    name: parts[i].functionCall.name,
                    args: parts[i].functionCall.args || {}
                });
            }
        }
    }
    return {
        text: textParts.join('\n'),
        toolCalls: toolCalls
    };
}

function generate(opts, callback) {
    var models = [opts.model];
    if (Array.isArray(opts.fallbackModels)) {
        for (var i = 0; i < opts.fallbackModels.length; i++) {
            if (models.indexOf(opts.fallbackModels[i]) < 0) {
                models.push(opts.fallbackModels[i]);
            }
        }
    }
    var idx = 0;

    function tryNext(lastErr) {
        if (idx >= models.length) {
            callback(lastErr || new Error('Gemini request failed'), null);
            return;
        }
        var model = models[idx++];
        var url = opts.baseUrl.replace(/\/+$/, '') + '/models/' + encodeURIComponent(model) + ':generateContent';
        var body = {
            systemInstruction: { parts: [{ text: opts.systemPrompt }] },
            contents: toGeminiContents(opts.messages),
            generationConfig: { maxOutputTokens: 2048 }
        };
        var tools = [];
        if (opts.enableSearchGrounding) {
            tools.push({ google_search: {} });
        }
        if (Array.isArray(opts.tools) && opts.tools.length > 0) {
            var decls = [];
            for (var t = 0; t < opts.tools.length; t++) {
                decls.push({
                    name: opts.tools[t].name,
                    description: opts.tools[t].description,
                    parameters: opts.tools[t].parameters
                });
            }
            tools.push({ function_declarations: decls });
        }
        if (tools.length > 0) {
            body.tools = tools;
        }

        http.request({
            method: 'POST',
            url: url,
            headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': opts.apiKey
            },
            body: JSON.stringify(body),
            timeoutMs: opts.timeoutMs || 45000,
            maxAttempts: 1,
            XMLHttpRequest: opts.XMLHttpRequest
        }, function(err, res) {
            if (err) {
                var retryable = err.kind === 'timeout' || err.kind === 'network' ||
                    err.status === 404 || err.status === 429 || err.status >= 500;
                if (retryable && idx < models.length) {
                    tryNext(err);
                    return;
                }
                callback(err, null);
                return;
            }
            try {
                var parsed = parseResponse(res.text);
                if (!parsed.text && parsed.toolCalls.length === 0 && idx < models.length) {
                    tryNext(new Error('empty_response'));
                    return;
                }
                callback(null, parsed);
            } catch (pErr) {
                callback(pErr, null);
            }
        });
    }

    tryNext(null);
}

exports.generate = generate;
