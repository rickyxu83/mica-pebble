/**
 * Copyright 2025 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 */

var messageKeys = require('message_keys');
var osmMapTool = require('./osm_map_tool');
var weatherTool = require('./weather_tool');

function schema(properties, required) {
    return {
        type: 'object',
        properties: properties,
        required: required || []
    };
}

function stringSchema(description) {
    return {
        type: 'string',
        description: description
    };
}

function arraySchema(description) {
    return {
        type: 'array',
        description: description,
        items: {type: 'string'}
    };
}

exports.getDeclarations = function() {
    var optionMax = getPickerOptionMaxChars();
    return [{
        type: 'function',
        name: 'ask_clarifying_question',
        description: 'Ask the user one short clarifying question with 2-4 selectable options when guessing would risk doing the wrong thing. Each option label must be ' + optionMax + ' characters or fewer.',
        parameters: schema({
            question: stringSchema('Short watch-sized question.'),
            options: arraySchema('Two to four short answer option labels, each ' + optionMax + ' characters or fewer.'),
            context: stringSchema('The original user request or enough hidden context to continue after the user chooses.')
        }, ['question', 'options'])
    }].concat(osmMapTool.getDeclarations()).concat(weatherTool.getDeclarations());
};

exports.execute = function(session, call, callback) {
    if (weatherTool.execute(session, call, callback)) {
        return true;
    }
    if (osmMapTool.execute(session, call, callback)) {
        return true;
    }
    if (call.name !== 'ask_clarifying_question') {
        return false;
    }
    var args = call.arguments || {};
    if (typeof args === 'string') {
        try {
            args = JSON.parse(args);
        } catch (e) {
            args = {};
        }
    }
    var options = Array.isArray(args.options) ? args.options.slice(0, 4) : [];
    options = options.filter(function(option) {
        return String(option || '').trim().length > 0;
    }).map(function(option) {
        return shortPickerLabel(option, getPickerOptionMaxChars());
    });
    if (options.length < 2) {
        options = ['Yes', 'No'];
    }
    exports.sendClarification(session, {
        question: args.question,
        context: args.context,
        options: options
    });
    callback({
        stop_for_user: true,
        summary: 'Asked the user a clarifying question.'
    });
    return true;
};

function truncateUtf8Bytes(str, maxBytes) {
    var s = String(str || '');
    var bytes = 0;
    var out = '';
    for (var i = 0; i < s.length; i++) {
        var code = s.charCodeAt(i);
        var charBytes;
        var chunk = s[i];
        if (code < 0x80) {
            charBytes = 1;
        } else if (code < 0x800) {
            charBytes = 2;
        } else if (code >= 0xD800 && code <= 0xDBFF && i + 1 < s.length) {
            charBytes = 4;
            chunk = s.substring(i, i + 2);
            i++;
        } else {
            charBytes = 3;
        }
        if (bytes + charBytes > maxBytes) {
            break;
        }
        bytes += charBytes;
        out += chunk;
    }
    return out;
}

exports.sendClarification = function(session, card) {
    card = card || {};
    var optionMax = getPickerOptionMaxChars(session && session.promptContext);
    var options = Array.isArray(card.options) ? card.options.slice(0, 4) : [];
    options = options.filter(function(option) {
        return String(option || '').trim().length > 0;
    }).map(function(option) {
        return shortPickerLabel(option, optionMax);
    });
    if (options.length < 2) {
        options = ['Yes', 'No'];
    }
    // Budget UTF-8 bytes to stay safely inside the watch's 1024-byte AppMessage inbox.
    var message = {
        CLARIFY_WIDGET: 1,
        CLARIFY_QUESTION: truncateUtf8Bytes(card.question || 'Which option?', 180),
        CLARIFY_CONTEXT: truncateUtf8Bytes(card.context || (session && session.prompt) || '', 280),
        CLARIFY_OPTION_COUNT: options.length
    };
    for (var i = 0; i < options.length; i++) {
        message[messageKeys.CLARIFY_OPTION_0 + i] = truncateUtf8Bytes(options[i], 96);
    }
    session.enqueue(message);
    session.enqueue({CHAT_DONE: true});
};

function getPickerOptionMaxChars(promptContext) {
    if (promptContext) {
        var m = /(?:^|;)opt=(\d+)/.exec(String(promptContext));
        if (m) {
            var parsed = parseInt(m[1], 10);
            if (parsed >= 8 && parsed <= 64) {
                return parsed;
            }
        }
    }
    var platform = '';
    try {
        if (typeof Pebble !== 'undefined' && Pebble.getActiveWatchInfo) {
            var info = Pebble.getActiveWatchInfo();
            platform = (info && info.platform) || '';
        }
    } catch (e) {
        platform = '';
    }
    if (platform === 'emery' || platform === 'gabbro') {
        return 28;
    }
    if (platform === 'basalt') {
        return 20;
    }
    return 18;
}

function shortPickerLabel(option, maxChars) {
    var label = String(option || '').split('|')[0].trim();
    maxChars = Math.max(8, Math.min(64, maxChars || 18));
    if (label.length <= maxChars) {
        return label;
    }
    return label.substring(0, Math.max(0, maxChars - 3)).replace(/\s+$/, '') + '...';
}
