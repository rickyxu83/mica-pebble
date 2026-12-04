'use strict';

var presets = require('./presets');

var ANTHROPIC_VERSION = '2023-06-01';

function trimStr(s) {
    return String(s === undefined || s === null ? '' : s).replace(/^\s+|\s+$/g, '');
}

/**
 * Builds the HTTP GET request descriptor for fetching available LLM models.
 * Supports:
 *   - openai (OpenAI-compatible presets, custom Base URL, local Ollama/LM Studio without key)
 *   - gemini (Google Gemini v1beta/models with ?key= query param)
 *   - claude (Anthropic v1/models with x-api-key + anthropic-version headers)
 */
function buildModelListRequest(opts) {
    var provider = trimStr(opts && opts.provider).toLowerCase() || 'gemini';
    var apiKey = trimStr(opts && opts.apiKey);
    var baseUrl = trimStr(opts && opts.baseUrl);
    var openaiMap = (opts && opts.openaiPresets) || presets.OPENAI_SERVICES;

    if (provider === 'gemini') {
        if (!apiKey) {
            return { error: 'missing_key' };
        }
        var gBase = trimStr((opts && opts.geminiBaseUrl) || presets.LLM_DEFAULTS.gemini.baseUrl).replace(/\/+$/, '');
        return {
            error: null,
            provider: 'gemini',
            method: 'GET',
            url: gBase + '/models?key=' + encodeURIComponent(apiKey) + '&pageSize=100',
            headers: {}
        };
    }

    if (provider === 'claude') {
        if (!apiKey) {
            return { error: 'missing_key' };
        }
        var cBase = trimStr((opts && opts.claudeBaseUrl) || presets.LLM_DEFAULTS.claude.baseUrl)
            .replace(/\/+$/, '')
            .replace(/\/messages$/i, '');
        return {
            error: null,
            provider: 'claude',
            method: 'GET',
            url: cBase + '/models',
            headers: {
                'x-api-key': apiKey,
                'anthropic-version': ANTHROPIC_VERSION,
                'anthropic-dangerous-direct-browser-access': 'true'
            }
        };
    }

    // OpenAI-compatible (preset, custom, or local Ollama/LM Studio)
    var svcKey = trimStr(opts && opts.openaiService).toLowerCase() || 'deepseek';
    var svc = openaiMap[svcKey] || openaiMap.custom || { baseUrl: '', requiresCustomEndpoint: true };
    var allowBlankKey = !!svc.requiresCustomEndpoint;
    if (!apiKey && !allowBlankKey) {
        return { error: 'missing_key' };
    }
    var effectiveBase = baseUrl || trimStr(svc.baseUrl);
    if (!effectiveBase) {
        return { error: 'missing_base_url' };
    }
    var cleanBase = effectiveBase.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
    var url = /\/models$/i.test(cleanBase) ? cleanBase : (cleanBase + '/models');
    var headers = {};
    if (apiKey) {
        headers.Authorization = 'Bearer ' + apiKey;
    }
    return {
        error: null,
        provider: 'openai',
        method: 'GET',
        url: url,
        headers: headers
    };
}

/**
 * Parses model IDs from provider responses:
 *   - openai: { data: [{ id }] }
 *   - gemini: { models: [{ name, supportedGenerationMethods }] } (generateContent only, strips "models/")
 *   - claude: { data: [{ id }] }
 */
function parseModelListResponse(provider, rawText) {
    var prov = trimStr(provider).toLowerCase() || 'openai';
    var json;
    try {
        json = JSON.parse(String(rawText || ''));
    } catch (e) {
        return { error: 'invalid_json', models: [] };
    }
    if (!json || typeof json !== 'object') {
        return { error: 'invalid_json', models: [] };
    }

    var models = [];
    var seen = {};
    function pushUnique(id) {
        var clean = trimStr(id);
        if (!clean || seen[clean]) return;
        seen[clean] = true;
        models.push(clean);
    }

    if (prov === 'gemini') {
        if (!Array.isArray(json.models)) {
            return { error: 'unexpected_schema', models: [] };
        }
        for (var i = 0; i < json.models.length; i++) {
            var gm = json.models[i];
            if (!gm || typeof gm.name !== 'string') continue;
            var methods = gm.supportedGenerationMethods;
            if (!Array.isArray(methods) || methods.indexOf('generateContent') < 0) continue;
            pushUnique(gm.name.replace(/^models\//, ''));
        }
    } else {
        // OpenAI-compatible & Anthropic Claude both return { data: [{ id, ... }] }
        if (!Array.isArray(json.data)) {
            return { error: 'unexpected_schema', models: [] };
        }
        for (var j = 0; j < json.data.length; j++) {
            var item = json.data[j];
            if (item && typeof item.id === 'string') {
                pushUnique(item.id);
            }
        }
    }

    if (models.length === 0) {
        return { error: 'empty_list', models: [] };
    }
    return { error: null, models: models };
}

exports.ANTHROPIC_VERSION = ANTHROPIC_VERSION;
exports.buildModelListRequest = buildModelListRequest;
exports.parseModelListResponse = parseModelListResponse;
