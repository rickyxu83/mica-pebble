'use strict';

var assert = require('assert');
var Module = require('module');
var origLoad = Module._load;
Module._load = function(req, parent, isMain) {
    if (req === 'message_keys') return {};
    return origLoad.apply(this, arguments);
};
var Clay = require('../../app/node_modules/@rebble/clay/dist/js/index.js');
Module._load = origLoad;
var clayJson = require('../../app/src/pkjs/config.json');
var customFn = require('../../app/src/pkjs/custom_config');
var presets = require('../../app/src/pkjs/core/presets');

// 1. Verify config.json has 4 cards and ZERO TTS/Runtime/Quota/Map keys
var raw = JSON.stringify(clayJson);
assert.strictEqual(/TTS_|ASSISTANT_RUNTIME|QUOTA|NOMINATIM|STATIC_MAP/i.test(raw), false);
var sections = clayJson.filter(function(n) { return n.type === 'section'; });
assert.strictEqual(sections.length, 4, 'must have exactly 4 Clay cards');
var ringSoundItems = [];
clayJson.forEach(function(section) {
    (section.items || []).forEach(function(item) {
        if (item.id === 'ring_sound') ringSoundItems.push(item);
    });
});
assert.strictEqual(ringSoundItems.length, 1);
assert.strictEqual(ringSoundItems[0].label, '响铃提示音');
assert.strictEqual(ringSoundItems[0].defaultValue, true);
var systemSttItems = [];
clayJson.forEach(function(section) {
    (section.items || []).forEach(function(item) {
        if (item.id === 'stt_provider') systemSttItems.push(item);
    });
});
assert.strictEqual(systemSttItems.length, 1);
assert.ok(systemSttItems[0].options.some(function(opt) {
    return opt.value === 'system' && opt.label === '系统听写（无需密钥）';
}));
var watchSection = clayJson.filter(function(s) {
    return (s.items || []).some(function(i) { return i.id === 'H_WATCH'; });
})[0];
var watchIds = watchSection.items.map(function(i) { return i.id; });
assert.strictEqual(watchIds.filter(function(id) { return id === 'reminder_vibe'; }).length, 1);
assert.strictEqual(watchIds.indexOf('alarm_vibe'), -1);
assert.strictEqual(watchIds.indexOf('timer_vibe'), -1);
var idleItem = watchSection.items.filter(function(i) { return i.id === 'idle_exit_sec'; })[0];
assert.deepStrictEqual(idleItem.options.map(function(o) { return o.value; }), ['0', '30', '60', '90', '120', '180']);
assert.strictEqual(idleItem.defaultValue, '30');

// 2. Verify real @rebble/clay URL generation (tosource + template substitution + zero $$ corruption)
global.Pebble = { platform: 'ios', getAccountToken: function() { return ''; }, getWatchToken: function() { return ''; }, addEventListener: function() {} };
global.localStorage = { getItem: function() { return null; }, setItem: function() {} };
var realClay = new Clay(clayJson, customFn, { autoHandleEvents: false, userData: {} });
realClay.meta.userData = {
    presets: { openai: presets.OPENAI_SERVICES, stt: presets.STT_SERVICES },
    diagnosticsReport: '22:00:00 [sys] watch_ready',
    forensic: {
        count: 1,
        latest: {
            wavBytesLen: 16044,
            wavBase64: 'UklGRg==',
            meta: { round: 3, codec: 'ima-adpcm-8k', wavMs: 1000, wallMs: 1050, ratio: 0.95, rxChunks: 12, expectedChunks: 12, watchDropped: 0, missingSeqs: [], crcErrors: 0, rmsDb: -20.1, peak: 12000, clippedSamples: 0, snrDb: 18, speechPct: 75, transcript: '测试测试' }
        },
        history: []
    }
};
var generatedUrl = realClay.generateUrl();
assert.ok(generatedUrl.indexOf('data:text/html;charset=utf-8,') === 0, 'Clay must emit valid data URI');
var decodedHtml = decodeURIComponent(generatedUrl.slice('data:text/html;charset=utf-8,'.length));
assert.ok(decodedHtml.indexOf('mica-share-wav') >= 0, 'custom_config must survive tosource injection');
assert.ok(decodedHtml.indexOf('Ringtone Sound') >= 0, 'ring sound needs an English Clay label');
assert.ok(decodedHtml.indexOf('System Dictation (no key needed)') >= 0, 'system STT option needs English text');
assert.ok(decodedHtml.indexOf('@media (prefers-color-scheme: dark)') >= 0, 'Clay CSS must follow system dark mode');
assert.ok(decodedHtml.indexOf('color-scheme:dark') >= 0);
assert.ok(decodedHtml.indexOf('.component-input input') >= 0);
assert.ok(decodedHtml.indexOf('Reminder Vibration') >= 0);
assert.strictEqual(decodedHtml.indexOf('$$CUSTOM_FN$$'), -1, 'template placeholder must be fully substituted');
delete global.Pebble;
delete global.localStorage;

// 3. Simulate Clay runtime for custom_config.js (verifying official item.set() API!)
function createMockClay(initialVals, userData) {
    var items = {};
    var listeners = {};
    function makeItem(id, val) {
        var cur = val;
        var el = { innerHTML: '', querySelector: function() { return null; } };
        var handlers = {};
        return {
            visible: true,
            setCalls: 0,
            $element: [el],
            get: function() { return cur; },
            set: function(v) { this.setCalls++; cur = v; el.innerHTML = v; },
            show: function() { this.visible = true; },
            hide: function() { this.visible = false; },
            on: function(ev, fn) { handlers[ev] = fn; },
            trigger: function(ev) { if (handlers[ev]) handlers[ev](); }
        };
    }
    Object.keys(initialVals).forEach(function(k) {
        items[k] = makeItem(k, initialVals[k]);
    });
    return {
        EVENTS: { AFTER_BUILD: 'AFTER_BUILD' },
        meta: { userData: userData || {} },
        items: items,
        getItemById: function(id) { return items[id] || null; },
        on: function(ev, fn) { listeners[ev] = fn; },
        fireAfterBuild: function() { if (listeners.AFTER_BUILD) listeners.AFTER_BUILD(); }
    };
}

var mock = createMockClay({
    ui_lang: '1',
    llm_provider: 'openai',
    llm_openai_service: 'ollama',
    llm_gemini_key: '',
    llm_gemini_model: 'gemini-3.1-flash-lite',
    llm_openai_key: '',
    llm_openai_base_url: '',
    llm_openai_model: '',
    llm_claude_key: '',
    llm_claude_model: '',
    stt_provider: 'groq',
    stt_api_key: 'gsk-123',
    stt_base_url: '',
    stt_model: '',
    show_tools: false,
    user_memory: '',
    location_enabled: true,
    forensic_enabled: true,
    forensic_upload_url: '',
    diag_enabled: true,
    clear_diag: false,
    STT_STATUS_BANNER: '',
    LLM_MODEL_PICKER: '',
    FORENSIC_VIEWER: '',
    DIAG_VIEWER: ''
}, realClay.meta.userData);

customFn.call(mock);
mock.fireAfterBuild();

// OpenAI ollama selected -> openai fields & base_url visible, gemini/claude hidden
assert.strictEqual(mock.items.llm_openai_base_url.visible, true);
assert.strictEqual(mock.items.llm_gemini_key.visible, false);
assert.strictEqual(mock.items.llm_claude_key.visible, false);
assert.strictEqual(mock.items.forensic_enabled.visible, false);

// Card 4 (Forensics & Diagnostics) is collapsed by default when show_tools=false
assert.strictEqual(mock.items.FORENSIC_VIEWER.visible, false);
assert.strictEqual(mock.items.DIAG_VIEWER.visible, false);

// Official Clay item.set() API must be used for text components
assert.ok(mock.items.STT_STATUS_BANNER.setCalls >= 1);
assert.ok(mock.items.LLM_MODEL_PICKER.setCalls >= 1);
assert.ok(mock.items.FORENSIC_VIEWER.setCalls >= 1);
assert.ok(mock.items.DIAG_VIEWER.setCalls >= 1);

// AI Model Picker renders refresh button, status line, and scrollable list
var mpHtml = mock.items.LLM_MODEL_PICKER.get();
assert.ok(mpHtml.indexOf('id="mica-fetch-models"') >= 0);
assert.ok(mpHtml.indexOf('id="mica-model-status"') >= 0);
assert.ok(mpHtml.indexOf('id="mica-model-list"') >= 0);

// Live STT banner reflects groq ready with instrument pill styling
assert.ok(mock.items.STT_STATUS_BANNER.get().indexOf('已启用手表直录') >= 0);
assert.ok(mock.items.STT_STATUS_BANNER.get().indexOf('mica-pill-ok') >= 0);

// Explicit System Dictation is a ready green state, hides API key, never says unconfigured.
mock.items.stt_provider.set('system');
mock.items.stt_provider.trigger('change');
assert.ok(mock.items.STT_STATUS_BANNER.get().indexOf('已启用系统听写') >= 0);
assert.ok(mock.items.STT_STATUS_BANNER.get().indexOf('未配置') < 0);
assert.ok(mock.items.STT_STATUS_BANNER.get().indexOf('mica-pill-ok') >= 0);
assert.strictEqual(mock.items.stt_api_key.visible, false);

// Forensic viewer preserves all 4 export paths (play, share/save, copy base64, LAN upload)
var fHtml = mock.items.FORENSIC_VIEWER.get();
assert.ok(fHtml.indexOf('<audio id="mica-wav-audio"') >= 0);
assert.ok(fHtml.indexOf('id="mica-play-wav"') >= 0);
assert.ok(fHtml.indexOf('id="mica-share-wav"') >= 0);
assert.ok(fHtml.indexOf('id="mica-copy-wav"') >= 0);
assert.ok(fHtml.indexOf('id="mica-upload-wav"') >= 0);
assert.ok(fHtml.indexOf('测试测试') >= 0);
assert.ok(fHtml.indexOf('sp=75%') >= 0);

// Diagnostics viewer renders copy button, share button, and selectable textarea
var dHtml = mock.items.DIAG_VIEWER.get();
assert.ok(dHtml.indexOf('id="mica-copy-diag"') >= 0);
assert.ok(dHtml.indexOf('id="mica-share-diag"') >= 0);
assert.ok(dHtml.indexOf('<textarea id="mica-diag-box"') >= 0);

// Toggle show_tools -> expands advanced toggles AND forensic + diagnostics viewers
mock.items.show_tools.set(true);
mock.items.show_tools.trigger('change');
assert.strictEqual(mock.items.forensic_enabled.visible, true);
assert.strictEqual(mock.items.FORENSIC_VIEWER.visible, true);
assert.strictEqual(mock.items.DIAG_VIEWER.visible, true);

console.log('clay_settings.test.js passed');
