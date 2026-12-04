'use strict';

var assert = require('assert');
var clayJson = require('../../app/src/pkjs/config.json');
var customFn = require('../../app/src/pkjs/custom_config');
var presets = require('../../app/src/pkjs/core/presets');

// 1. Verify config.json has 4 cards and ZERO TTS/Runtime/Quota/Map keys
var raw = JSON.stringify(clayJson);
assert.strictEqual(/TTS_|ASSISTANT_RUNTIME|QUOTA|NOMINATIM|STATIC_MAP/i.test(raw), false);
var sections = clayJson.filter(function(n) { return n.type === 'section'; });
assert.strictEqual(sections.length, 4, 'must have exactly 4 Clay cards');

// 2. Simulate Clay runtime for custom_config.js
function createMockClay(initialVals, userData) {
    var items = {};
    var listeners = {};
    function makeItem(id, val) {
        var cur = val;
        var el = { innerHTML: '', querySelector: function() { return null; } };
        var handlers = {};
        return {
            visible: true,
            $element: [el],
            get: function() { return cur; },
            set: function(v) { cur = v; },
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
    FORENSIC_VIEWER: '',
    DIAG_VIEWER: ''
}, {
    presets: { openai: presets.OPENAI_SERVICES, stt: presets.STT_SERVICES },
    diagnosticsReport: '22:00:00 [sys] watch_ready',
    forensic: {
        count: 1,
        latest: {
            wavBytesLen: 16044,
            wavBase64: 'UklGRg==',
            meta: { round: 3, codec: 'ima-adpcm-8k', wavMs: 1000, wallMs: 1050, ratio: 0.95, rxChunks: 12, expectedChunks: 12, watchDropped: 0, missingSeqs: [], crcErrors: 0, rmsDb: -20.1, peak: 12000, clippedSamples: 0, snrDb: 18, transcript: '测试测试' }
        }
    }
});

customFn.call(mock);
mock.fireAfterBuild();

// OpenAI ollama selected -> openai fields & base_url visible, gemini/claude hidden, tools collapsed
assert.strictEqual(mock.items.llm_openai_base_url.visible, true);
assert.strictEqual(mock.items.llm_gemini_key.visible, false);
assert.strictEqual(mock.items.llm_claude_key.visible, false);
assert.strictEqual(mock.items.forensic_enabled.visible, false);

// Live STT banner reflects groq ready
assert.ok(mock.items.STT_STATUS_BANNER.$element[0].innerHTML.indexOf('已启用手表直录') >= 0);

// Forensic viewer renders <audio> player & download link
var fHtml = mock.items.FORENSIC_VIEWER.$element[0].innerHTML;
assert.ok(fHtml.indexOf('<audio controls') >= 0);
assert.ok(fHtml.indexOf('download="mica-r3.wav"') >= 0);
assert.ok(fHtml.indexOf('测试测试') >= 0);

// Toggle show_tools -> reveals forensic & diag
mock.items.show_tools.set(true);
mock.items.show_tools.trigger('change');
assert.strictEqual(mock.items.forensic_enabled.visible, true);

console.log('clay_settings.test.js passed');
