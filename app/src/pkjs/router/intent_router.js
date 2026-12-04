'use strict';

var intentExecutor = require('../intents/executor');
var agentRunner = require('../agent/runner');
var t2s = require('../stt/t2s');

function handlePrompt(prompt, threadId, opts, onDone) {
    // Normalize Traditional -> Simplified before BOTH local intent matching and AI channel
    // (covers watch-mic STT, Pebble System Dictation, and direct prompt calls).
    var cleanPrompt = t2s.toSimplified(prompt);
    var handled = intentExecutor.tryHandle(cleanPrompt, opts, function(coachEnrichedPrompt) {
        agentRunner.run(coachEnrichedPrompt, threadId, opts, onDone);
    });
    if (!handled) {
        agentRunner.run(cleanPrompt, threadId, opts, onDone);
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
