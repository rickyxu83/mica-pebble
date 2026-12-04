// Node tests for the STT provider presets (test27): preset resolution in
// config.js (mirrored by the settings page in custom_config.js).
// Run: node test/test_stt_presets.js
'use strict';

const assert = require('assert');
const path = require('path');

const store = {};
global.localStorage = {
    getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: k => { delete store[k]; }
};
global.window = {};
global.Pebble = {addEventListener: function() {}, platform: 'node'};

const config = require(path.join(__dirname, '../app/src/pkjs/config'));

let passed = 0;
function ok(name, cond) {
    assert(cond, name);
    passed++;
}
function setSettings(obj) {
    store['clay-settings'] = JSON.stringify(obj);
}

// Preset fills empty/default fields.
let r = config.resolveSttPreset('siliconflow', '', 'whisper-1');
ok('siliconflow fills defaults', r.baseUrl === 'https://api.siliconflow.cn/v1' &&
    r.model === 'FunAudioLLM/SenseVoiceSmall');
r = config.resolveSttPreset('groq', '', '');
ok('groq fills empty', r.baseUrl === 'https://api.groq.com/openai/v1' &&
    r.model === 'whisper-large-v3');

// Switching between presets replaces the other preset's known values (including legacy -turbo).
r = config.resolveSttPreset('siliconflow', 'https://api.groq.com/openai/v1', 'whisper-large-v3-turbo');
ok('groq -> siliconflow switch', r.baseUrl === 'https://api.siliconflow.cn/v1' &&
    r.model === 'FunAudioLLM/SenseVoiceSmall');
r = config.resolveSttPreset('groq', 'https://api.siliconflow.cn/v1', 'FunAudioLLM/SenseVoiceSmall');
ok('siliconflow -> groq switch', r.baseUrl === 'https://api.groq.com/openai/v1' &&
    r.model === 'whisper-large-v3');
r = config.resolveSttPreset('groq', 'https://api.groq.com/openai/v1', 'whisper-large-v3-turbo');
ok('groq upgrades legacy turbo default', r.baseUrl === 'https://api.groq.com/openai/v1' &&
    r.model === 'whisper-large-v3');

// A user's own custom values are never silently overwritten by a preset.
r = config.resolveSttPreset('siliconflow', 'https://my-server.local:8443/v1', 'my-custom-model');
ok('custom values preserved under preset', r.baseUrl === 'https://my-server.local:8443/v1' &&
    r.model === 'my-custom-model');
r = config.resolveSttPreset('groq', 'http://192.168.5.10:8000/v1', 'whisper-1');
ok('custom base preserved, default model filled', r.baseUrl === 'http://192.168.5.10:8000/v1' &&
    r.model === 'whisper-large-v3');

// Custom provider (and unknown values) leave the fields exactly as-is.
r = config.resolveSttPreset('custom', 'https://anything.example/v1', 'some-model');
ok('custom leaves fields untouched', r.baseUrl === 'https://anything.example/v1' && r.model === 'some-model');
r = config.resolveSttPreset('bogus', 'https://anything.example/v1', 'some-model');
ok('unknown provider leaves fields untouched', r.baseUrl === 'https://anything.example/v1' && r.model === 'some-model');

// OpenAI / Gemini presets resolve the same way.
r = config.resolveSttPreset('openai', '', '');
ok('openai fills empty', r.baseUrl === 'https://api.openai.com/v1' &&
    r.model === 'gpt-4o-mini-transcribe');
r = config.resolveSttPreset('gemini', '', '');
ok('gemini fills empty', r.baseUrl === 'https://generativelanguage.googleapis.com/v1beta' &&
    r.model === 'gemini-3.1-flash-lite');
r = config.resolveSttPreset('siliconflow', 'https://generativelanguage.googleapis.com/v1beta', 'gemini-3.1-flash-lite');
ok('gemini -> siliconflow switch', r.baseUrl === 'https://api.siliconflow.cn/v1' &&
    r.model === 'FunAudioLLM/SenseVoiceSmall');

// Gemini STT reuses the chat Gemini key unless an explicit STT key is set.
setSettings({STT_PROVIDER: 'gemini', STT_API_KEY: '', GEMINI_API_KEY: 'g-key',
    STT_BASE_URL: '', STT_MODEL: ''});
ok('gemini key fallback', config.getSttApiKey() === 'g-key');
const rt = config.resolveSttRuntime();
ok('gemini runtime preset fallback', rt.baseUrl === 'https://generativelanguage.googleapis.com/v1beta' &&
    rt.model === 'gemini-3.1-flash-lite' && rt.apiKey === 'g-key');
ok('gemini configured via LLM key', config.isSttConfigured() === true);
setSettings({STT_PROVIDER: 'gemini', STT_API_KEY: 'explicit-stt', GEMINI_API_KEY: 'g-key'});
ok('explicit STT key wins', config.getSttApiKey() === 'explicit-stt');
setSettings({STT_PROVIDER: 'custom', STT_BASE_URL: '', STT_MODEL: '', STT_API_KEY: ''});
ok('custom empty runtime', config.resolveSttRuntime().baseUrl === '' &&
    config.resolveSttRuntime().model === 'whisper-1');
ok('custom unconfigured', config.isSttConfigured() === false);

// Preset providers without an API key must NOT count as configured (direct
// fallback to system dictation instead of jumping into 3rd-party STT first).
setSettings({STT_PROVIDER: 'siliconflow', STT_API_KEY: '', STT_BASE_URL: ''});
ok('siliconflow without key -> unconfigured', config.isSttConfigured() === false);
setSettings({STT_PROVIDER: 'groq', STT_API_KEY: '', STT_BASE_URL: ''});
ok('groq without key -> unconfigured', config.isSttConfigured() === false);
setSettings({STT_PROVIDER: 'openai', STT_API_KEY: '', STT_BASE_URL: ''});
ok('openai without key -> unconfigured', config.isSttConfigured() === false);
setSettings({STT_PROVIDER: 'gemini', STT_API_KEY: '', GEMINI_API_KEY: '', STT_BASE_URL: ''});
ok('gemini without any key -> unconfigured', config.isSttConfigured() === false);
setSettings({LLM_PROVIDER: 'openai', STT_PROVIDER: 'gemini', STT_API_KEY: '', GEMINI_API_KEY: 'stale-hidden-g-key', STT_BASE_URL: ''});
ok('gemini stt does not reuse hidden gemini key when LLM switched away', config.isSttConfigured() === false);
setSettings({STT_PROVIDER: 'custom', STT_BASE_URL: 'https://api.siliconflow.cn/v1', STT_API_KEY: ''});
ok('custom with preset url but empty key -> unconfigured', config.isSttConfigured() === false);
setSettings({STT_PROVIDER: 'custom', STT_BASE_URL: '', STT_API_KEY: 'sk-orphan-key'});
ok('custom with key but empty url -> unconfigured', config.isSttConfigured() === false);

// Configured providers (preset + key, or custom URL + key) -> configured.
setSettings({STT_PROVIDER: 'siliconflow', STT_API_KEY: 'sf-key', STT_BASE_URL: ''});
ok('siliconflow with key -> configured', config.isSttConfigured() === true);
setSettings({STT_PROVIDER: 'groq', STT_API_KEY: 'gsk-key', STT_BASE_URL: ''});
ok('groq with key -> configured', config.isSttConfigured() === true);
setSettings({STT_PROVIDER: 'openai', STT_API_KEY: 'sk-key', STT_BASE_URL: ''});
ok('openai with key -> configured', config.isSttConfigured() === true);
setSettings({STT_PROVIDER: 'custom', STT_BASE_URL: 'https://my-stt.example/v1', STT_API_KEY: 'sk-custom'});
ok('custom with url and key -> configured', config.isSttConfigured() === true);

// Provider getter: default and unknown values fall back to custom.
setSettings({});
ok('provider defaults to custom', config.getSttProvider() === 'custom');
setSettings({STT_PROVIDER: 'siliconflow'});
ok('provider siliconflow', config.getSttProvider() === 'siliconflow');
setSettings({STT_PROVIDER: 'nonsense'});
ok('provider unknown -> custom', config.getSttProvider() === 'custom');

// Switching providers never touches the stored API key: the resolver
// neither reads nor returns it, and the key getter is unaffected.
setSettings({STT_PROVIDER: 'groq', STT_API_KEY: 'test-key-123', STT_BASE_URL: '', STT_MODEL: ''});
r = config.resolveSttPreset(config.getSttProvider(),
    config.getSttBaseUrl(), config.getSttModel());
ok('resolution has no key field', !('apiKey' in r) && !('key' in r));
ok('key unchanged after resolution', config.getSttApiKey() === 'test-key-123');
setSettings({STT_PROVIDER: 'siliconflow', STT_API_KEY: 'test-key-123'});
ok('key unchanged after provider switch', config.getSttApiKey() === 'test-key-123');

// ---------------------------------------------------------------------------
// The settings page itself: run custom_config.js against a mock Clay and
// verify the STT provider select fills the fields and swaps the key help.
// ---------------------------------------------------------------------------
const customConfig = require(path.join(__dirname, '../app/src/pkjs/custom_config'));

function makeItem(initial) {
    return {
        value: initial,
        get: function() { return this.value; },
        set: function(v) { this.value = v; },
        show: function() {}, hide: function() {},
        on: function(event, cb) { this.changeHandler = cb; }
    };
}
const items = {
    LLM_PROVIDER: makeItem('gemini'),
    OPENAI_SERVICE: makeItem('custom'),
    SHOW_ADVANCED: makeItem(false),
    OPENAI_BASE_URL: makeItem(''),
    OPENAI_MODEL: makeItem(''),
    STT_PROVIDER: makeItem('custom'),
    STT_BASE_URL: makeItem(''),
    STT_MODEL: makeItem('whisper-1'),
    STT_API_KEY: makeItem('my-secret-key'),
    STT_KEY_HELP: makeItem('default help')
};
let afterBuild = null;
const fakeClay = {
    EVENTS: {AFTER_BUILD: 'after_build'},
    meta: {},
    on: function(event, cb) { afterBuild = cb; },
    getItemByMessageKey: function(key) { return items[key] || null; },
    getItemById: function(id) { return items[id] || null; }
};
customConfig.call(fakeClay, false);
afterBuild();

// Choosing SiliconFlow fills URL + model, swaps the help text, and the
// API key is left exactly as the user typed it.
items.STT_PROVIDER.set('siliconflow');
items.STT_PROVIDER.changeHandler();
ok('page: siliconflow fills fields', items.STT_BASE_URL.get() === 'https://api.siliconflow.cn/v1' &&
    items.STT_MODEL.get() === 'FunAudioLLM/SenseVoiceSmall');
ok('page: siliconflow help text', items.STT_KEY_HELP.get().indexOf('cloud.siliconflow.cn') >= 0);
ok('page: key untouched by switch', items.STT_API_KEY.get() === 'my-secret-key');

// Switching to Groq replaces the known template values.
items.STT_PROVIDER.set('groq');
items.STT_PROVIDER.changeHandler();
ok('page: groq fills fields', items.STT_BASE_URL.get() === 'https://api.groq.com/openai/v1' &&
    items.STT_MODEL.get() === 'whisper-large-v3');
ok('page: groq help text', items.STT_KEY_HELP.get().indexOf('console.groq.com') >= 0);
ok('page: key still untouched', items.STT_API_KEY.get() === 'my-secret-key');

// Gemini / OpenAI presets fill fields and localized help as well.
items.STT_BASE_URL.set('');
items.STT_PROVIDER.set('gemini');
items.STT_PROVIDER.changeHandler();
ok('page: gemini fills fields', items.STT_BASE_URL.get() === 'https://generativelanguage.googleapis.com/v1beta' &&
    items.STT_MODEL.get() === 'gemini-3.1-flash-lite');
ok('page: gemini help text', items.STT_KEY_HELP.get().indexOf('aistudio.google.com') >= 0);
items.STT_PROVIDER.set('openai');
items.STT_PROVIDER.changeHandler();
ok('page: openai fills fields', items.STT_BASE_URL.get() === 'https://api.openai.com/v1' &&
    items.STT_MODEL.get() === 'gpt-4o-mini-transcribe');
ok('page: openai help text', items.STT_KEY_HELP.get().indexOf('platform.openai.com') >= 0);

// A user's own URL survives a provider switch (never silently overwritten).
items.STT_BASE_URL.set('https://my-server.local/v1');
items.STT_PROVIDER.set('siliconflow');
items.STT_PROVIDER.changeHandler();
ok('page: custom url preserved', items.STT_BASE_URL.get() === 'https://my-server.local/v1');

// Back to Custom: generic help, user custom URL preserved.
items.STT_PROVIDER.set('custom');
items.STT_PROVIDER.changeHandler();
ok('page: custom help text', items.STT_KEY_HELP.get().indexOf('Whisper') >= 0);
ok('page: user custom url survives return to custom', items.STT_BASE_URL.get() === 'https://my-server.local/v1');

// Switching preset -> custom clears a preset URL so it does not linger hidden.
items.STT_BASE_URL.set('');
items.STT_PROVIDER.set('siliconflow');
items.STT_PROVIDER.changeHandler();
ok('page: preset populates base url', items.STT_BASE_URL.get() === 'https://api.siliconflow.cn/v1');
items.STT_PROVIDER.set('custom');
items.STT_PROVIDER.changeHandler();
ok('page: returning to custom clears preset url', items.STT_BASE_URL.get() === '');

console.log('test_stt_presets: all ' + passed + ' checks passed');
