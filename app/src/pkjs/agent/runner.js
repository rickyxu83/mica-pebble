'use strict';

var i18n = require('../core/i18n');
var transport = require('../core/transport');
var history = require('./history');
var formatting = require('./formatting');
var promptBuilder = require('./prompt');
var providers = require('./providers');
var watchTools = require('./tools/watch');
var weatherTools = require('./tools/weather');
var memoryTools = require('./tools/memory');
var clarifyTools = require('./tools/clarify');

var MAX_TOOL_ITERS = 3;

function sendFinalText(text, tx) {
    var clean = formatting.forWatch(text);
    var chunks = formatting.splitChunks(clean, 80);
    for (var i = 0; i < chunks.length; i++) {
        tx.send({ CHAT_CHUNK: chunks[i] });
    }
    tx.send({ CHAT_DONE: 1 });
    return clean;
}

function executeToolCall(call, opts, cb) {
    if (clarifyTools.execute(call, opts, cb)) return;
    if (weatherTools.execute(call, opts, cb)) return;
    if (memoryTools.execute(call, opts, cb)) return;
    if (watchTools.execute(call, opts, cb)) return;
    cb({ ok: false, error: 'unknown_tool:' + call.name });
}

function run(promptText, threadId, opts, onDone) {
    var tx = (opts && opts.transport) || transport;
    var providerMod = (opts && opts.providers) || providers;
    var tid = threadId || history.genThreadId();
    tx.send({ CHAT_THREAD_ID: tid });

    var messages = history.buildMessages(tid, promptText);
    var systemPrompt = promptBuilder.buildSystemPrompt(opts && opts.now);
    var allTools = []
        .concat(watchTools.DECLARATIONS)
        .concat(weatherTools.DECLARATIONS)
        .concat(clarifyTools.DECLARATIONS);
    if (memoryTools.shouldExpose(promptText)) {
        allTools = allTools.concat(memoryTools.DECLARATIONS);
    }

    var iter = 0;

    function step() {
        var allowTools = iter < MAX_TOOL_ITERS;
        providerMod.generate({
            systemPrompt: systemPrompt,
            messages: messages,
            tools: allowTools ? allTools : [],
            enableSearchGrounding: true,
            XMLHttpRequest: opts && opts.XMLHttpRequest
        }, function(err, res) {
            if (err) {
                var zh = i18n.isChinese();
                var errMsg = err.message === 'missing_api_key'
                    ? (zh ? '请先在手机 Mica 设置页填写 AI API 密钥。' : 'Please configure your AI API key in phone settings.')
                    : (zh ? ('AI 请求失败：' + (err.message || err.kind)) : ('AI error: ' + (err.message || err.kind)));
                sendFinalText(errMsg, tx);
                if (onDone) onDone(err, errMsg);
                return;
            }

            if (res.toolCalls && res.toolCalls.length > 0 && allowTools) {
                messages.push({ role: 'assistant', text: res.text || '', toolCalls: res.toolCalls });
                var results = [];
                var stoppedForUser = false;
                var idx = 0;

                var runNextTool = function() {
                    if (idx >= res.toolCalls.length) {
                        if (stoppedForUser) {
                            if (onDone) onDone(null, '');
                            return;
                        }
                        messages.push({ role: 'tool_results', results: results });
                        iter++;
                        step();
                        return;
                    }
                    var tc = res.toolCalls[idx++];
                    executeToolCall(tc, opts, function(output) {
                        if (output && output.stopForUser) {
                            stoppedForUser = true;
                        }
                        results.push({ id: tc.id, name: tc.name, output: output });
                        runNextTool();
                    });
                };
                runNextTool();
                return;
            }

            var finalText = sendFinalText(res.text || (i18n.isChinese() ? '（无回复）' : '(no reply)'), tx);
            history.appendTurn(tid, promptText, finalText);
            if (onDone) onDone(null, finalText);
        });
    }

    step();
}

exports.run = run;
