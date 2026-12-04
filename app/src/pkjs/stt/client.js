'use strict';

var config = require('../core/config');
var i18n = require('../core/i18n');
var http = require('../core/http');
var forensic = require('./forensic');

function utf8Bytes(str) {
    var out = [];
    for (var i = 0; i < str.length; i++) {
        var c = str.charCodeAt(i);
        if (c < 0x80) {
            out.push(c);
        } else if (c < 0x800) {
            out.push(0xC0 | (c >> 6), 0x80 | (c & 0x3F));
        } else if (c >= 0xD800 && c <= 0xDBFF && i + 1 < str.length) {
            var next = str.charCodeAt(++i);
            var cp = ((c - 0xD800) << 10) + (next - 0xDC00) + 0x10000;
            out.push(0xF0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3F), 0x80 | ((cp >> 6) & 0x3F), 0x80 | (cp & 0x3F));
        } else {
            out.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 0x3F), 0x80 | (c & 0x3F));
        }
    }
    return new Uint8Array(out);
}

function concatUint8(arrays) {
    var total = 0;
    for (var i = 0; i < arrays.length; i++) total += arrays[i].length;
    var out = new Uint8Array(total);
    var offset = 0;
    for (var j = 0; j < arrays.length; j++) {
        out.set(arrays[j], offset);
        offset += arrays[j].length;
    }
    return out;
}

function buildMultipart(fields, fileName, fileMime, fileBytes) {
    var boundary = '----MicaSttBoundary7MA4YWxkTrZu0gW';
    var parts = [];
    var keys = Object.keys(fields);
    for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        var v = fields[k];
        if (v === undefined || v === null || v === '') continue;
        parts.push(utf8Bytes('--' + boundary + '\r\nContent-Disposition: form-data; name="' + k + '"\r\n\r\n' + v + '\r\n'));
    }
    parts.push(utf8Bytes('--' + boundary + '\r\nContent-Disposition: form-data; name="file"; filename="' + fileName + '"\r\nContent-Type: ' + fileMime + '\r\n\r\n'));
    parts.push(fileBytes);
    parts.push(utf8Bytes('\r\n--' + boundary + '--\r\n'));
    return {
        boundary: boundary,
        body: concatUint8(parts)
    };
}

function resolveLanguage(sttCfg) {
    var mode = String(sttCfg.language || 'ui').toLowerCase();
    if (mode === 'auto') {
        return '';
    }
    if (mode !== 'ui' && /^[a-z]{2,3}$/.test(mode)) {
        return mode;
    }
    return i18n.primaryLanguage();
}

function resolveWhisperUrl(baseUrl) {
    var clean = String(baseUrl || '').replace(/\/+$/, '');
    if (/\/audio\/transcriptions$/i.test(clean)) {
        return clean;
    }
    return clean + '/audio/transcriptions';
}

function parseWhisperText(rawText) {
    try {
        var json = JSON.parse(rawText);
        if (json && typeof json.text === 'string') {
            return json.text.replace(/^\s+|\s+$/g, '');
        }
    } catch (e) {}
    return String(rawText || '').replace(/^\s+|\s+$/g, '');
}

function parseGeminiText(rawText) {
    try {
        var json = JSON.parse(rawText);
        var cands = json && json.candidates;
        if (Array.isArray(cands) && cands.length > 0) {
            var parts = cands[0].content && cands[0].content.parts;
            if (Array.isArray(parts)) {
                var out = [];
                for (var i = 0; i < parts.length; i++) {
                    if (typeof parts[i].text === 'string') out.push(parts[i].text);
                }
                return out.join('').replace(/^\s+|\s+$/g, '');
            }
        }
    } catch (e) {}
    return '';
}

/**
 * Uploads clean WAV bytes to the active STT provider.
 * Policy:
 *   - Explicit `language` (unless user picked 'auto').
 *   - `prompt` is EMPTY by default (sent ONLY if user manually filled `stt_prompt`).
 *   - `temperature = 0` to suppress stochastic hallucination.
 *   - Provider-tiered timeout (15s Groq/OpenAI, 28s SiliconFlow/custom, 20s Gemini) + 1 retry.
 */
function transcribe(wavBytes, opts, callback) {
    var stt = config.resolveStt();
    var lang = resolveLanguage(stt);
    var prompt = stt.prompt || '';
    var maxAttempts = (opts && opts.maxAttempts) || 2;
    var xhrOverride = opts && opts.XMLHttpRequest;

    if (stt.transport === 'gemini') {
        var gUrl = stt.baseUrl.replace(/\/+$/, '') + '/models/' + encodeURIComponent(stt.model) + ':generateContent';
        var instr = lang
            ? ('Transcribe this audio verbatim in ' + lang + '. Return only the spoken words without commentary.')
            : 'Transcribe this audio verbatim. Return only the spoken words without commentary.';
        if (prompt) {
            instr += ' Domain hints: ' + prompt;
        }
        var gBody = JSON.stringify({
            contents: [{
                role: 'user',
                parts: [
                    { text: instr },
                    { inline_data: { mime_type: 'audio/wav', data: forensic.base64Encode(wavBytes) } }
                ]
            }],
            generationConfig: { temperature: 0 }
        });
        return http.request({
            method: 'POST',
            url: gUrl,
            headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': stt.apiKey
            },
            body: gBody,
            timeoutMs: stt.timeoutMs,
            maxAttempts: maxAttempts,
            XMLHttpRequest: xhrOverride
        }, function(err, res) {
            if (err) {
                callback(err, null, { provider: stt.provider, model: stt.model, lang: lang, promptLen: prompt.length });
                return;
            }
            callback(null, parseGeminiText(res.text), {
                provider: stt.provider,
                model: stt.model,
                lang: lang,
                promptLen: prompt.length,
                httpStatus: res.status,
                httpMs: res.elapsedMs
            });
        });
    }

    var fields = {
        model: stt.model,
        temperature: '0'
    };
    if (lang) {
        fields.language = lang;
    }
    if (prompt) {
        fields.prompt = prompt;
    }
    var mp = buildMultipart(fields, 'audio.wav', 'audio/wav', wavBytes);
    var headers = {
        'Content-Type': 'multipart/form-data; boundary=' + mp.boundary
    };
    if (stt.apiKey) {
        headers.Authorization = 'Bearer ' + stt.apiKey;
    }

    return http.request({
        method: 'POST',
        url: resolveWhisperUrl(stt.baseUrl),
        headers: headers,
        body: mp.body.buffer.slice(mp.body.byteOffset, mp.body.byteOffset + mp.body.byteLength),
        timeoutMs: stt.timeoutMs,
        maxAttempts: maxAttempts,
        XMLHttpRequest: xhrOverride
    }, function(err, res) {
        if (err) {
            callback(err, null, {
                provider: stt.provider,
                model: stt.model,
                lang: lang,
                promptLen: prompt.length,
                httpStatus: err.status || 0,
                httpMs: err.elapsedMs || 0
            });
            return;
        }
        callback(null, parseWhisperText(res.text), {
            provider: stt.provider,
            model: stt.model,
            lang: lang,
            promptLen: prompt.length,
            httpStatus: res.status,
            httpMs: res.elapsedMs
        });
    });
}

exports.resolveLanguage = resolveLanguage;
exports.buildMultipart = buildMultipart;
exports.transcribe = transcribe;
