'use strict';

var config = require('../../core/config');
var presets = require('../../core/presets');
var diagnostics = require('../../core/diagnostics');
var gemini = require('./gemini');
var openai = require('./openai');
var anthropic = require('./anthropic');

function generate(opts, callback) {
    var llm = config.resolveLlm();
    var allowBlankKey = (llm.provider === 'openai') &&
        presets.getOpenAiService(llm.service).requiresCustomEndpoint;
    if (!llm.apiKey && !allowBlankKey) {
        callback(new Error('missing_api_key'), null);
        return;
    }
    var reqOpts = {
        baseUrl: llm.baseUrl,
        model: llm.model,
        fallbackModels: llm.fallbackModels,
        apiKey: llm.apiKey,
        timeoutMs: llm.timeoutMs,
        systemPrompt: opts.systemPrompt,
        messages: opts.messages,
        tools: opts.tools,
        enableSearchGrounding: llm.provider === 'gemini' && !!opts.enableSearchGrounding,
        XMLHttpRequest: opts.XMLHttpRequest
    };

    var impl = llm.provider === 'openai' ? openai : (llm.provider === 'claude' ? anthropic : gemini);
    impl.generate(reqOpts, function(err, res) {
        if (err) {
            diagnostics.record('llm_err', llm.provider + ':' + llm.model + ' ' + (err.message || err.kind));
        }
        callback(err, res);
    });
}

function ping(opts, callback) {
    var started = Date.now();
    var llm = config.resolveLlm();
    generate({
        systemPrompt: 'Reply with OK only.',
        messages: [{ role: 'user', text: 'ping' }],
        tools: [],
        enableSearchGrounding: false,
        XMLHttpRequest: opts && opts.XMLHttpRequest
    }, function(err, res) {
        var ms = Date.now() - started;
        if (err) {
            callback(err, { provider: llm.provider, model: llm.model, ms: ms });
            return;
        }
        callback(null, { provider: llm.provider, model: llm.model, ms: ms, text: (res && res.text) || 'OK' });
    });
}

exports.generate = generate;
exports.ping = ping;
