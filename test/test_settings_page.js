// Node tests for the settings page (custom_config.js): English localization
// rewrite driven by the UI_LANGUAGE toggle, and the Basic/Advanced
// visibility split. Run: node test/test_settings_page.js
'use strict';

const assert = require('assert');
const path = require('path');

const customConfig = require(path.join(__dirname, '../app/src/pkjs/custom_config'));
const configJson = require(path.join(__dirname, '../app/src/pkjs/config.json'));

// Minimal stand-in for minified's M object used by Clay ($element.select()).
function M(nodes) {
    const arr = Array.prototype.slice.call(nodes);
    arr.set = function(prop, value) {
        arr.forEach(n => { n[prop] = value; });
        return arr;
    };
    arr.each = function(fn) {
        arr.forEach((n, i) => fn(n, i));
        return arr;
    };
    return arr;
}

function makeDomItem(initial, options) {
    const labelEl = {innerHTML: '中文标签'};
    const descEl = {innerHTML: '中文描述'};
    const optionEls = (options || []).map(l => ({innerHTML: l}));
    const selectEl = options ? {options: optionEls, selectedIndex: 0, value: initial} : null;
    const valueEl = {innerHTML: optionEls.length ? optionEls[0].innerHTML : ''};
    const $element = {
        select: function(selector) {
            if (selector === '.label') return M([labelEl]);
            if (selector === '.description') return M([descEl]);
            if (selector === 'option') return M(optionEls);
            if (selector === 'select') return M(selectEl ? [selectEl] : []);
            if (selector === '.value') return M([valueEl]);
            return M([]);
        }
    };
    return {
        value: initial,
        hidden: false,
        setValue: null,
        get: function() { return this.value; },
        set: function(v) { this.setValue = v; },
        show: function() { this.hidden = false; },
        hide: function() { this.hidden = true; },
        on: function(event, cb) { this.changeHandler = cb; },
        $element: $element,
        _els: {labelEl, descEl, optionEls, selectEl, valueEl}
    };
}

function buildPage(uiLanguage) {
    const items = {
        UI_LANGUAGE: makeDomItem(uiLanguage, ['简体中文', 'English']),
        LLM_PROVIDER: makeDomItem('gemini', ['Google Gemini', 'OpenAI 兼容（…）', 'Anthropic Claude']),
        OPENAI_SERVICE: makeDomItem('custom', ['DeepSeek（推荐）', 'OpenAI', 'Kimi / Moonshot 开放平台',
            'Kimi 编程版（kimi.com 订阅）', '通义千问 Qwen', 'OpenRouter', 'Ollama（本机）',
            'LM Studio（本机）', '其他 OpenAI 兼容端点']),
        SHOW_ADVANCED: makeDomItem(false),
        OPENAI_BASE_URL: makeDomItem(''),
        OPENAI_MODEL: makeDomItem(''),
        H_BASIC: makeDomItem(null),
        STT_PROVIDER: makeDomItem('custom', ['硅基流动 SiliconFlow', 'Groq', 'OpenAI',
            'Google Gemini（复用上方 LLM 密钥）', '自定义']),
        STT_BASE_URL: makeDomItem(''),
        STT_MODEL: makeDomItem('whisper-1'),
        STT_API_KEY: makeDomItem('my-secret-key'),
        STT_KEY_HELP: makeDomItem(null),
        H_BACKLIGHT: makeDomItem(null),
        BACKLIGHT_MODE: makeDomItem('1', ['常亮（默认）', '跟随系统', '关闭']),
        REC_BACKLIGHT_COLOR: makeDomItem('3', ['琥珀（默认）', '红色', '绿色', '白色', '青色', '蓝色', '紫色']),
        SUBMIT: makeDomItem(null)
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
    return items;
}

let passed = 0;
function ok(name, cond) {
    assert(cond, name);
    passed++;
}

// --- English page: labels, descriptions, options and text items rewritten ---
{
    const items = buildPage('0');
    const llm = items.LLM_PROVIDER;
    ok('en: label rewritten', llm._els.labelEl.innerHTML === 'AI provider');
    ok('en: description rewritten', llm._els.descEl.innerHTML.indexOf('subscription fee') >= 0);
    ok('en: options rewritten', llm._els.optionEls[1].innerHTML.indexOf('OpenAI-compatible') >= 0);
    ok('en: collapsed value refreshed', llm._els.valueEl.innerHTML === 'Google Gemini');
    ok('en: heading rewritten', items.H_BASIC.setValue === 'Basics');
    ok('en: submit rewritten', items.SUBMIT.setValue === 'Save');
    ok('en: stt help localized', items.STT_KEY_HELP.setValue.indexOf('Custom:') === 0);

    // Advanced is off by default: advanced items hidden, basics + backlight stay visible.
    ok('advanced off: STT model hidden', items.STT_MODEL.hidden === true);
    ok('advanced off: STT provider visible', items.STT_PROVIDER.hidden === false);
    ok('advanced off: LLM provider visible', items.LLM_PROVIDER.hidden === false);
    ok('advanced off: backlight heading visible', items.H_BACKLIGHT.hidden === false);
    ok('advanced off: backlight mode visible', items.BACKLIGHT_MODE.hidden === false);
    ok('advanced off: backlight color visible', items.REC_BACKLIGHT_COLOR.hidden === false);
    ok('en: backlight heading rewritten', items.H_BACKLIGHT.setValue === 'Backlight');
    ok('en: backlight mode label rewritten', items.BACKLIGHT_MODE._els.labelEl.innerHTML === 'Backlight mode');
    ok('en: backlight mode options rewritten', items.BACKLIGHT_MODE._els.optionEls[0].innerHTML === 'Always on (default)' && items.BACKLIGHT_MODE._els.optionEls[2].innerHTML === 'Off');
    ok('en: backlight color options rewritten', items.REC_BACKLIGHT_COLOR._els.optionEls[0].innerHTML === 'Amber (default)' && items.REC_BACKLIGHT_COLOR._els.optionEls.length === 7);

    // Flipping Advanced on reveals the advanced items again.
    items.SHOW_ADVANCED.value = true;
    items.SHOW_ADVANCED.changeHandler();
    ok('advanced on: STT model visible', items.STT_MODEL.hidden === false);

    // Custom OpenAI-compatible service needs endpoint+model even in Basics.
    items.LLM_PROVIDER.value = 'openai';
    items.LLM_PROVIDER.changeHandler();
    ok('custom service: base url visible', items.OPENAI_BASE_URL.hidden === false);
    items.SHOW_ADVANCED.value = false;
    items.SHOW_ADVANCED.changeHandler();
    ok('custom service: base url still visible without advanced',
        items.OPENAI_BASE_URL.hidden === false);
    items.OPENAI_SERVICE.value = 'deepseek';
    items.OPENAI_SERVICE.changeHandler();
    ok('standard service: base url hidden without advanced',
        items.OPENAI_BASE_URL.hidden === true);
}

// --- Chinese page: original strings are untouched ---
{
    const items = buildPage('1');
    ok('zh: label untouched', items.LLM_PROVIDER._els.labelEl.innerHTML === '中文标签');
    ok('zh: heading untouched', items.H_BASIC.setValue === null);
    ok('zh: stt help Chinese', items.STT_KEY_HELP.setValue.indexOf('自定义：') === 0);
}

// --- config.json defaults for Backlight group ---
{
    const allItems = [];
    configJson.forEach(entry => {
        if (Array.isArray(entry.items)) {
            entry.items.forEach(it => allItems.push(it));
        } else {
            allItems.push(entry);
        }
    });
    const modeItems = allItems.filter(it => it.messageKey === 'BACKLIGHT_MODE');
    const colorItems = allItems.filter(it => it.messageKey === 'REC_BACKLIGHT_COLOR');
    ok('config.json: single BACKLIGHT_MODE item', modeItems.length === 1);
    ok('config.json: BACKLIGHT_MODE defaults to always-on (1)', modeItems[0].defaultValue === '1');
    ok('config.json: single REC_BACKLIGHT_COLOR item', colorItems.length === 1);
    ok('config.json: REC_BACKLIGHT_COLOR defaults to amber (3)', colorItems[0].defaultValue === '3');
    ok('config.json: REC_BACKLIGHT_COLOR has 7 colors', colorItems[0].options.length === 7);
}

// --- Opening Clay to adjust Backlight must never clear existing STT_BASE_URL ---
{
    const items = buildPage('1');
    // Simulate a legacy user whose STT_PROVIDER is 'custom' with a known preset URL
    const legacyItems = {};
    let afterBuild = null;
    const clayConfig = {
        EVENTS: { AFTER_BUILD: 'AFTER_BUILD' },
        meta: { userData: {} },
        on: (ev, cb) => { if (ev === 'AFTER_BUILD') afterBuild = cb; },
        getItemByMessageKey: k => legacyItems[k],
        getItemById: id => legacyItems[id]
    };
    const vals = {
        UI_LANGUAGE: '1',
        LLM_PROVIDER: 'gemini',
        OPENAI_SERVICE: 'custom',
        OPENAI_BASE_URL: '',
        OPENAI_MODEL: '',
        SHOW_ADVANCED: false,
        STT_PROVIDER: 'custom',
        STT_BASE_URL: 'https://api.siliconflow.cn/v1',
        STT_MODEL: 'FunAudioLLM/SenseVoiceSmall',
        STT_API_KEY: 'sk-keep-me',
        BACKLIGHT_MODE: '1',
        REC_BACKLIGHT_COLOR: '3'
    };
    Object.keys(vals).forEach(k => {
        legacyItems[k] = {
            value: vals[k],
            get() { return this.value; },
            set(v) { this.value = v; },
            show() {},
            hide() {},
            on(ev, cb) { if (ev === 'change') this.changeHandler = cb; }
        };
    });
    customConfig.call(clayConfig, {});
    afterBuild();
    ok('clay open preserves custom STT_BASE_URL', legacyItems.STT_BASE_URL.value === 'https://api.siliconflow.cn/v1');
    ok('clay open preserves STT_API_KEY', legacyItems.STT_API_KEY.value === 'sk-keep-me');
    // Explicitly switching provider -> siliconflow -> custom clears template URL as intended
    legacyItems.STT_PROVIDER.value = 'custom';
    legacyItems.STT_PROVIDER.changeHandler();
    ok('explicit switch to custom clears template STT_BASE_URL', legacyItems.STT_BASE_URL.value === '');
    ok('explicit switch still preserves STT_API_KEY', legacyItems.STT_API_KEY.value === 'sk-keep-me');
}

console.log('test_settings_page: all ' + passed + ' checks passed');
