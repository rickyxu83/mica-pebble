'use strict';

function forWatch(text) {
    var s = String(text || '');
    s = s.replace(/```[\s\S]*?```/g, function(block) {
        return block.replace(/```[^\n]*\n?/g, '').replace(/```/g, '');
    });
    s = s.replace(/\*\*([^*]+)\*\*/g, '$1');
    s = s.replace(/__([^_]+)__/g, '$1');
    s = s.replace(/\*([^*\n]+)\*/g, '$1');
    s = s.replace(/`([^`]+)`/g, '$1');
    s = s.replace(/^#{1,6}\s+/gm, '');
    s = s.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
    s = s.replace(/\u202F/g, ' ');
    s = s.replace(/\n{3,}/g, '\n\n');
    return s.replace(/^\s+|\s+$/g, '');
}

function splitChunks(text, maxChars) {
    var limit = typeof maxChars === 'number' && maxChars > 0 ? maxChars : 80;
    var str = String(text || '');
    var out = [];
    var pos = 0;
    while (pos < str.length) {
        var end = Math.min(str.length, pos + limit);
        if (end < str.length) {
            var code = str.charCodeAt(end - 1);
            if (code >= 0xD800 && code <= 0xDBFF) {
                end--;
            }
        }
        out.push(str.slice(pos, end));
        pos = end;
    }
    return out;
}

exports.forWatch = forWatch;
exports.splitChunks = splitChunks;
