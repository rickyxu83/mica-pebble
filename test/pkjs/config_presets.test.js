'use strict';

var assert = require('assert');
var store = require('../../app/src/pkjs/core/store');
var presets = require('../../app/src/pkjs/core/presets');
var config = require('../../app/src/pkjs/core/config');
var protocol = require('../../app/src/pkjs/core/protocol');

delete global.localStorage;
store._resetRamForTest();

// Verify all 9 OpenAI presets & 5 STT presets exist
assert.strictEqual(Object.keys(presets.OPENAI_SERVICES).length, 9);
assert.strictEqual(Object.keys(presets.STT_SERVICES).length, 5);
assert.strictEqual(presets.getSttService('groq').timeoutMs, 15000);
assert.strictEqual(presets.getSttService('siliconflow').timeoutMs, 28000);

// Default state: SiliconFlow default STT preset (unconfigured key -> not ready), Chinese UI, AlwaysOn Amber backlight
assert.strictEqual(config.resolveStt().provider, 'siliconflow');
assert.strictEqual(config.resolveStt().model, 'FunAudioLLM/SenseVoiceSmall');
assert.strictEqual(config.isSttReady(), false);
var sync0 = config.buildWatchSyncPayload(false);
assert.strictEqual(sync0.CFG_UI_LANG, 1);
assert.strictEqual(sync0.CFG_BACKLIGHT_MODE, 1);
assert.strictEqual(sync0.CFG_BACKLIGHT_COLOR, 3);
assert.strictEqual(sync0.CFG_IDLE_EXIT_SEC, 30);
assert.strictEqual(sync0.CFG_FLAGS & protocol.CFG_FLAG.STT_READY, 0);
assert.notStrictEqual(sync0.CFG_FLAGS & protocol.CFG_FLAG.QUIET_LISTEN, 0);
assert.strictEqual(sync0.CFG_APPLY_PREVIEW, undefined);

// Configure Groq STT -> STT ready flag turns on; secrets never leak into watch sync payload
config.update({
    llm_provider: 'openai',
    llm_openai_service: 'deepseek',
    llm_openai_key: 'sk-secret-llm',
    stt_provider: 'groq',
    stt_api_key: 'gsk-secret-stt',
    stt_codec_ulaw: true,
    backlight_mode: '2',
    backlight_color: '5'
});
assert.strictEqual(config.isSttReady(), true);
var llm = config.resolveLlm();
assert.strictEqual(llm.provider, 'openai');
assert.strictEqual(llm.baseUrl, 'https://api.deepseek.com/v1');
assert.strictEqual(llm.model, 'deepseek-chat');

var stt = config.resolveStt();
assert.strictEqual(stt.provider, 'groq');
assert.strictEqual(stt.baseUrl, 'https://api.groq.com/openai/v1');
assert.strictEqual(stt.timeoutMs, 15000);

var sync1 = config.buildWatchSyncPayload(true);
assert.strictEqual(sync1.CFG_BACKLIGHT_MODE, 2);
assert.strictEqual(sync1.CFG_BACKLIGHT_COLOR, 5);
assert.strictEqual(sync1.CFG_APPLY_PREVIEW, 1);
assert.notStrictEqual(sync1.CFG_FLAGS & protocol.CFG_FLAG.STT_READY, 0);
assert.notStrictEqual(sync1.CFG_FLAGS & protocol.CFG_FLAG.CODEC_ULAW, 0);
assert.strictEqual(JSON.stringify(sync1).indexOf('secret'), -1, 'secrets must never cross BLE');

// Gemini STT reuses Gemini LLM key ONLY when LLM provider is gemini
config.update({
    llm_provider: 'openai',
    llm_gemini_key: 'AIza-test',
    stt_provider: 'gemini',
    stt_api_key: ''
});
assert.strictEqual(config.isSttReady(), false);
config.update({ llm_provider: 'gemini' });
assert.strictEqual(config.isSttReady(), true);
assert.strictEqual(config.resolveStt().apiKey, 'AIza-test');

console.log('config_presets.test.js passed');
