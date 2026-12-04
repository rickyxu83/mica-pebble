/**
 * Copyright 2025 Google LLC
 * Modified in 2026 for Mica.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

exports.getSettings = function() {
    try {
        return JSON.parse(localStorage.getItem('clay-settings')) || {};
    } catch (e) {
        return {};
    }
}

exports.getSetting = function(key, defaultValue) {
    var settings = exports.getSettings();
    if (settings[key] !== undefined) {
        return settings[key];
    }
    return defaultValue;
}

exports.setSetting = function(key, value) {
    var settings = exports.getSettings();
    settings[key] = value;
    try {
        localStorage.setItem('clay-settings', JSON.stringify(settings));
    } catch (e) {
        // Best-effort persistence.
    }
}

exports.isLocationEnabled = function() {
    return !!exports.getSettings()['LOCATION_ENABLED'];
}

exports.RUNTIME_AUTOMATIC = 'automatic';
exports.RUNTIME_COMPANIONLESS = 'companionless';
exports.RUNTIME_ANDROID = 'android';

exports.getAssistantRuntime = function() {
    return exports.getSetting('ASSISTANT_RUNTIME', exports.RUNTIME_COMPANIONLESS);
}

exports.PROVIDER_GEMINI = 'gemini';
exports.PROVIDER_OPENAI = 'openai';
exports.PROVIDER_CLAUDE = 'claude';

exports.getProvider = function() {
    var provider = String(exports.getSetting('LLM_PROVIDER', exports.PROVIDER_GEMINI) || exports.PROVIDER_GEMINI);
    if ([exports.PROVIDER_GEMINI, exports.PROVIDER_OPENAI, exports.PROVIDER_CLAUDE].indexOf(provider) === -1) {
        return exports.PROVIDER_GEMINI;
    }
    return provider;
}

exports.getGeminiApiKey = function() {
    return String(exports.getSetting('GEMINI_API_KEY', '') || '').replace(/\s+/g, '');
}

exports.getOpenaiApiKey = function() {
    return String(exports.getSetting('OPENAI_API_KEY', '') || '').replace(/\s+/g, '');
}

var OPENAI_SERVICE_DEFAULTS = {
    deepseek: {base: 'https://api.deepseek.com/v1', model: 'deepseek-chat'},
    openai: {base: 'https://api.openai.com/v1', model: 'gpt-4o-mini'},
    kimi: {base: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k'},
    kimicoding: {base: 'https://api.kimi.com/coding/v1', model: 'kimi-for-coding'},
    qwen: {base: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus'},
    openrouter: {base: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini'}
};

exports.getOpenaiBaseUrl = function() {
    var explicit = String(exports.getSetting('OPENAI_BASE_URL', '') || '').replace(/^\s+|\s+$/g, '');
    if (explicit) {
        return explicit;
    }
    var service = String(exports.getSetting('OPENAI_SERVICE', '') || '');
    if (service && OPENAI_SERVICE_DEFAULTS[service]) {
        return OPENAI_SERVICE_DEFAULTS[service].base;
    }
    return '';
}

exports.getOpenaiModel = function() {
    var service = String(exports.getSetting('OPENAI_SERVICE', '') || '');
    var fallback = (service && OPENAI_SERVICE_DEFAULTS[service]) ? OPENAI_SERVICE_DEFAULTS[service].model : 'gpt-4o-mini';
    var model = String(exports.getSetting('OPENAI_MODEL', fallback) || fallback).replace(/\s+/g, '');
    return model || fallback;
}

exports.getClaudeApiKey = function() {
    return String(exports.getSetting('CLAUDE_API_KEY', '') || '').replace(/\s+/g, '');
}

exports.getClaudeModel = function() {
    var model = String(exports.getSetting('CLAUDE_MODEL', 'claude-sonnet-4-5') || 'claude-sonnet-4-5').replace(/\s+/g, '');
    return model || 'claude-sonnet-4-5';
}

exports.getGeminiModel = function() {
    var model = String(exports.getSetting('GEMINI_MODEL', 'gemini-3.1-flash-lite') || 'gemini-3.1-flash-lite').replace(/\s+/g, '');
    if (!model || model === 'gemini-3.5-flash') {
        return 'gemini-3.1-flash-lite';
    }
    return model;
}

exports.getGeminiMonthlyBudgetUsd = function() {
    return exports.getSetting('GEMINI_MONTHLY_BUDGET_USD', '10');
}

exports.getNominatimBaseUrl = function() {
    var value = String(exports.getSetting('NOMINATIM_BASE_URL', '') || '').replace(/\s+$/g, '').replace(/\/+$/g, '');
    return value || 'https://nominatim.openstreetmap.org';
}

exports.getStaticMapBaseUrl = function() {
    var value = String(exports.getSetting('STATIC_MAP_BASE_URL', '') || '').replace(/\s+$/g, '').replace(/\/+$/g, '');
    return value || 'https://staticmap.openstreetmap.de/staticmap.php';
}

exports.getUserProfileContext = function() {
    return String(exports.getSetting('USER_PROFILE_CONTEXT', '') || '')
        .replace(/[\r\n]+/g, ' ')
        .replace(/\s+/g, ' ')
        .replace(/^\s+|\s+$/g, '')
        .substring(0, 1200);
}

// STT provider presets (test27): choosing a preset in Settings fills the
// base URL / model fields; the fields stay authoritative at request time
// and a value the user typed themselves is never silently overwritten
// (the resolver only replaces empty values or known template values).
exports.STT_PRESETS = {
    siliconflow: {baseUrl: 'https://api.siliconflow.cn/v1', model: 'FunAudioLLM/SenseVoiceSmall'},
    groq: {baseUrl: 'https://api.groq.com/openai/v1', model: 'whisper-large-v3'},
    openai: {baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini-transcribe'},
    gemini: {baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-3.1-flash-lite'}
};

exports.getSttProvider = function() {
    var provider = String(exports.getSetting('STT_PROVIDER', 'custom') || 'custom');
    return exports.STT_PRESETS.hasOwnProperty(provider) ? provider : 'custom';
};

// Pure preset resolution, mirrored by the settings page (custom_config.js)
// and unit tested in test/test_stt_presets.js. Returns the effective
// {baseUrl, model} for a provider given the current field values. The API
// key is never an input or output: switching providers cannot touch it.
exports.resolveSttPreset = function(provider, baseUrl, model) {
    var preset = exports.STT_PRESETS[provider];
    if (!preset) {
        return {baseUrl: baseUrl || '', model: model || ''};
    }
    var knownBaseUrls = [
        '',
        'https://api.siliconflow.cn/v1',
        'https://api.groq.com/openai/v1',
        'https://api.openai.com/v1',
        'https://generativelanguage.googleapis.com/v1beta'
    ];
    var knownModels = [
        '',
        'whisper-1',
        'FunAudioLLM/SenseVoiceSmall',
        'whisper-large-v3',
        'whisper-large-v3-turbo',
        'gpt-4o-mini-transcribe',
        'gemini-3.1-flash-lite'
    ];
    return {
        baseUrl: knownBaseUrls.indexOf(baseUrl || '') >= 0 ? preset.baseUrl : baseUrl,
        model: knownModels.indexOf(model || '') >= 0 ? preset.model : model
    };
};

exports.getSttBaseUrl = function() {
    return String(exports.getSetting('STT_BASE_URL', '') || '').replace(/^\s+|\s+$/g, '');
}

exports.getSttApiKey = function() {
    var explicit = String(exports.getSetting('STT_API_KEY', '') || '').replace(/\s+/g, '');
    if (explicit) {
        return explicit;
    }
    // The Gemini STT preset reuses the chat Gemini key only when Gemini is
    // the active LLM provider; an explicit STT key always wins.
    if (exports.getSttProvider() === 'gemini' && exports.getProvider() === exports.PROVIDER_GEMINI) {
        return exports.getGeminiApiKey();
    }
    return '';
}

exports.getSttModel = function() {
    var model = String(exports.getSetting('STT_MODEL', 'whisper-1') || 'whisper-1').replace(/\s+/g, '');
    return model || 'whisper-1';
}

// Effective runtime STT config: empty fields fall back to the selected
// preset's defaults so a preset works even if the settings page never
// wrote them. Custom provider keeps the raw (possibly empty) fields.
exports.resolveSttRuntime = function() {
    var provider = exports.getSttProvider();
    var preset = exports.STT_PRESETS[provider];
    var baseUrl = exports.getSttBaseUrl();
    if (!baseUrl && preset) {
        baseUrl = preset.baseUrl;
    }
    var model = String(exports.getSetting('STT_MODEL', '') || '').replace(/\s+/g, '');
    if (!model) {
        model = preset ? preset.model : 'whisper-1';
    }
    return {
        provider: provider,
        baseUrl: baseUrl,
        model: model,
        apiKey: exports.getSttApiKey()
    };
}

exports.isSttConfigured = function() {
    var runtime = exports.resolveSttRuntime();
    return !!(runtime.baseUrl && runtime.apiKey);
}

exports.getTtsBaseUrl = function() {
    return String(exports.getSetting('TTS_BASE_URL', '') || '').replace(/^\s+|\s+$/g, '');
}

exports.getTtsApiKey = function() {
    var explicit = String(exports.getSetting('TTS_API_KEY', '') || '').replace(/\s+/g, '');
    return explicit || exports.getSttApiKey();
}

exports.getTtsModel = function() {
    var model = String(exports.getSetting('TTS_MODEL', 'tts-1') || 'tts-1').replace(/\s+/g, '');
    return model || 'tts-1';
}

exports.getTtsVoice = function() {
    var voice = String(exports.getSetting('TTS_VOICE', 'alloy') || 'alloy').replace(/\s+/g, '');
    return voice || 'alloy';
}

exports.isTtsConfigured = function() {
    return !!exports.getTtsBaseUrl();
}
