'use strict';

var store = require('./store');
var presets = require('./presets');
var protocol = require('./protocol');

var CLAY_KEY = 'clay-settings';

var DEFAULTS = {
    ui_lang: '1',
    llm_provider: 'gemini',
    llm_openai_service: 'deepseek',
    llm_gemini_key: '',
    llm_gemini_model: presets.LLM_DEFAULTS.gemini.model,
    llm_openai_key: '',
    llm_openai_base_url: '',
    llm_openai_model: presets.OPENAI_SERVICES.deepseek.model,
    llm_claude_key: '',
    llm_claude_base_url: '',
    llm_claude_model: presets.LLM_DEFAULTS.claude.model,
    stt_provider: 'siliconflow',
    stt_api_key: '',
    stt_base_url: '',
    stt_model: '',
    stt_language: 'ui',
    stt_prompt: '',
    stt_codec_ulaw: false,
    backlight_mode: '1',
    backlight_color: '3',
    theme_color: '1',
    idle_exit_sec: '30',
    quick_launch: '1',
    alarm_vibe: '5',
    timer_vibe: '5',
    confirm_transcripts: false,
    quiet_listen: true,
    location_enabled: true,
    reply_lang: 'zh_CN',
    unit_pref: '',
    user_memory: '',
    diag_enabled: false,
    forensic_enabled: false,
    forensic_upload_url: ''
};

function trimStr(val) {
    return String(val === undefined || val === null ? '' : val).replace(/^\s+|\s+$/g, '');
}

function asBool(val, fallback) {
    if (typeof val === 'boolean') return val;
    if (typeof val === 'number') return val !== 0;
    if (typeof val === 'string') {
        if (val === 'true' || val === '1') return true;
        if (val === 'false' || val === '0' || val === '') return false;
    }
    return !!fallback;
}

function asInt(val, fallback) {
    var n = parseInt(val, 10);
    return isNaN(n) ? fallback : n;
}

function getAll() {
    var saved = store.getJson(CLAY_KEY, {});
    var merged = {};
    var keys = Object.keys(DEFAULTS);
    for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        merged[k] = Object.prototype.hasOwnProperty.call(saved, k) && saved[k] !== undefined
            ? saved[k]
            : DEFAULTS[k];
    }
    return merged;
}

function get(key, fallback) {
    var all = getAll();
    if (Object.prototype.hasOwnProperty.call(all, key)) {
        return all[key];
    }
    return fallback;
}

function update(patch) {
    var current = store.getJson(CLAY_KEY, {});
    var keys = Object.keys(patch || {});
    for (var i = 0; i < keys.length; i++) {
        current[keys[i]] = patch[keys[i]];
    }
    store.setJson(CLAY_KEY, current);
    return getAll();
}

function resolveLlm() {
    var c = getAll();
    var provider = trimStr(c.llm_provider).toLowerCase() || 'gemini';
    if (provider === 'openai') {
        var svcName = trimStr(c.llm_openai_service).toLowerCase() || 'deepseek';
        var svc = presets.getOpenAiService(svcName);
        var baseUrl = trimStr(c.llm_openai_base_url) || svc.baseUrl;
        var model = trimStr(c.llm_openai_model) || svc.model;
        return {
            provider: 'openai',
            service: svcName,
            baseUrl: baseUrl,
            model: model,
            apiKey: trimStr(c.llm_openai_key),
            timeoutMs: presets.LLM_DEFAULTS.openai.timeoutMs
        };
    }
    if (provider === 'claude') {
        return {
            provider: 'claude',
            baseUrl: trimStr(c.llm_claude_base_url) || presets.LLM_DEFAULTS.claude.baseUrl,
            model: trimStr(c.llm_claude_model) || presets.LLM_DEFAULTS.claude.model,
            apiKey: trimStr(c.llm_claude_key),
            timeoutMs: presets.LLM_DEFAULTS.claude.timeoutMs
        };
    }
    return {
        provider: 'gemini',
        baseUrl: presets.LLM_DEFAULTS.gemini.baseUrl,
        model: trimStr(c.llm_gemini_model) || presets.LLM_DEFAULTS.gemini.model,
        fallbackModels: presets.LLM_DEFAULTS.gemini.fallbackModels,
        apiKey: trimStr(c.llm_gemini_key),
        timeoutMs: presets.LLM_DEFAULTS.gemini.timeoutMs
    };
}

function resolveStt() {
    var c = getAll();
    var provider = trimStr(c.stt_provider).toLowerCase() || 'siliconflow';
    var preset = presets.getSttService(provider);
    var baseUrl = provider === 'custom' ? trimStr(c.stt_base_url) : (trimStr(c.stt_base_url) || preset.baseUrl);
    var model = trimStr(c.stt_model) || preset.model;
    var apiKey = trimStr(c.stt_api_key);
    if (provider === 'gemini' && !apiKey && trimStr(c.llm_provider).toLowerCase() === 'gemini') {
        apiKey = trimStr(c.llm_gemini_key);
    }
    return {
        provider: provider,
        transport: preset.transport,
        baseUrl: baseUrl,
        model: model,
        apiKey: apiKey,
        language: trimStr(c.stt_language).toLowerCase() || 'ui',
        prompt: trimStr(c.stt_prompt).substring(0, 300),
        timeoutMs: preset.timeoutMs
    };
}

function isSttReady() {
    var stt = resolveStt();
    if (!stt.baseUrl) {
        return false;
    }
    if (stt.provider === 'custom') {
        return true;
    }
    return stt.apiKey.length > 0;
}

function buildWatchSyncPayload(applyPreview) {
    var c = getAll();
    var flags = 0;
    if (isSttReady()) flags |= protocol.CFG_FLAG.STT_READY;
    if (asBool(c.quiet_listen, true)) flags |= protocol.CFG_FLAG.QUIET_LISTEN;
    if (asBool(c.confirm_transcripts, false)) flags |= protocol.CFG_FLAG.CONFIRM_TRANSCRIPTS;
    if (asBool(c.location_enabled, true)) flags |= protocol.CFG_FLAG.LOCATION_ENABLED;
    if (asBool(c.stt_codec_ulaw, false)) flags |= protocol.CFG_FLAG.CODEC_ULAW;

    var payload = {
        CFG_UI_LANG: asInt(c.ui_lang, 1),
        CFG_THEME: asInt(c.theme_color, 1),
        CFG_BACKLIGHT_MODE: asInt(c.backlight_mode, 1),
        CFG_BACKLIGHT_COLOR: asInt(c.backlight_color, 3),
        CFG_IDLE_EXIT_SEC: asInt(c.idle_exit_sec, 30),
        CFG_QUICK_LAUNCH: asInt(c.quick_launch, 1),
        CFG_ALARM_VIBE: asInt(c.alarm_vibe, 5),
        CFG_TIMER_VIBE: asInt(c.timer_vibe, 5),
        CFG_FLAGS: flags
    };
    if (applyPreview) {
        payload.CFG_APPLY_PREVIEW = 1;
    }
    return payload;
}

exports.DEFAULTS = DEFAULTS;
exports.getAll = getAll;
exports.get = get;
exports.update = update;
exports.resolveLlm = resolveLlm;
exports.resolveStt = resolveStt;
exports.isSttReady = isSttReady;
exports.buildWatchSyncPayload = buildWatchSyncPayload;
