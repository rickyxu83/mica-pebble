'use strict';

var intentExecutor = require('../intents/executor');
var agentRunner = require('../agent/runner');

function handlePrompt(prompt, threadId, opts, onDone) {
    var handled = intentExecutor.tryHandle(prompt, opts, function(coachEnrichedPrompt) {
        agentRunner.run(coachEnrichedPrompt, threadId, opts, onDone);
    });
    if (!handled) {
        agentRunner.run(prompt, threadId, opts, onDone);
    } else if (handled !== 'coach' && onDone) {
        onDone(null, 'local');
    }
}

function handleClarifyAnswer(context, answer, threadId, opts, onDone) {
    var prompt = 'Clarification answer for [' + String(context || '') + ']: ' + String(answer || '');
    agentRunner.run(prompt, threadId, opts, onDone);
}

exports.handlePrompt = handlePrompt;
exports.handleClarifyAnswer = handleClarifyAnswer;
