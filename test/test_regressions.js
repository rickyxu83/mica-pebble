// Regression tests for key PKJS bug fixes:
// - actions/reminders.js single callback on error & timeline error propagation
// - osm_map_tool.js arraybuffer error handling & LOCATION_ENABLED privacy gate
// - widgets/index.js malformed JSON safety
// - gemini.js parallel function_result merging & non-quadratic model fallback
'use strict';

const assert = require('assert');
const path = require('path');
const Module = require('module');

const mockKeys = new Proxy({}, {get: () => 0});
const origLoad = Module._load;
Module._load = function(request, parent, isMain) {
    if (request === 'message_keys') return mockKeys;
    if (request === 'package.json') return {version: '0.3.6'};
    return origLoad.apply(this, arguments);
};
if (typeof Bun !== 'undefined' && Bun.plugin) {
    Bun.plugin({
        name: 'pebble-test-mocks',
        setup(build) {
            build.module('message_keys', () => ({exports: mockKeys, loader: 'object'}));
            build.module('package.json', () => ({exports: {version: '0.3.6'}, loader: 'object'}));
        }
    });
}

const store = {};
global.localStorage = {
    getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: k => { delete store[k]; }
};
global.window = {};
global.Pebble = {
    addEventListener: () => {},
    removeEventListener: () => {},
    getTimelineToken: (ok) => ok('tok'),
    sendAppMessage: (m, ok) => { if (ok) ok(); },
    platform: 'node'
};

const root = path.resolve(__dirname, '../app/src/pkjs');

// 1. widgets/index.js: malformed JSON must not throw
const widgets = require(path.join(root, 'widgets'));
widgets.handleWidget({enqueue: () => {}}, '{not valid json');
console.log('widgets malformed JSON guard: OK');

// 2. actions/reminders.js: missing ID and not-found call callback ONCE (no double callback)
let xhrBehavior = () => {};
global.XMLHttpRequest = function() {
    this.headers = {};
};
global.XMLHttpRequest.prototype.open = function(m, u) { this.method = m; this.url = u; };
global.XMLHttpRequest.prototype.setRequestHeader = function(k, v) { this.headers[k] = v; };
global.XMLHttpRequest.prototype.send = function(body) { xhrBehavior(this, body); };

const reminderActions = require(path.join(root, 'actions/reminders'));
const fakeSession = {enqueued: [], enqueue(m) { this.enqueued.push(m); }};

let calls = 0;
reminderActions.deleteReminder(fakeSession, {}, (res) => {
    calls++;
    assert(res.error, 'missing id returns error');
});
assert.strictEqual(calls, 1, 'missing id fires callback exactly once');

calls = 0;
fakeSession.enqueued.length = 0;
reminderActions.deleteReminder(fakeSession, {id: 'nonexistent'}, (res) => {
    calls++;
    assert(res.error && res.error.indexOf('not found') >= 0, 'not found returns error');
});
assert.strictEqual(calls, 1, 'not-found fires callback exactly once');
assert.strictEqual(fakeSession.enqueued.length, 0, 'not-found does not send ACTION_REMINDER_DELETED');

// Timeline HTTP 500 error propagates as error (does not silently succeed)
xhrBehavior = (xhr) => {
    xhr.status = 500;
    xhr.readyState = 4;
    xhr.responseText = 'server error';
    xhr.onload();
};
let setErrRes = null;
reminderActions.setReminder(fakeSession, {what: 'test', time: new Date(Date.now() + 7200000).toISOString()}, (res) => {
    setErrRes = res;
});
assert(setErrRes && setErrRes.error, 'timeline HTTP 500 fails setReminder');
console.log('reminders single-callback & timeline error propagation: OK');

// 3. osm_map_tool.js: arraybuffer + HTTP 503 must not throw InvalidStateError
//    and must not attach mlat0/mlon0 when LOCATION_ENABLED is false.
store['clay-settings'] = JSON.stringify({LOCATION_ENABLED: false});
const capturedUrls = [];
global.XMLHttpRequest = function() {
    this.headers = {};
    Object.defineProperty(this, 'responseText', {
        get() {
            if (this.responseType === 'arraybuffer') {
                throw new Error('InvalidStateError: responseText unavailable for arraybuffer');
            }
            return '';
        }
    });
};
global.XMLHttpRequest.prototype.open = function(m, u) { this.method = m; this.url = u; capturedUrls.push(u); };
global.XMLHttpRequest.prototype.setRequestHeader = function(k, v) { this.headers[k] = v; };
global.XMLHttpRequest.prototype.send = function() {
    this.status = 503;
    this.readyState = 4;
    this.onload();
};

const osmMap = require(path.join(root, 'agent/osm_map_tool'));
let mapRes = null;
osmMap.execute(fakeSession, {
    name: 'show_openstreetmap_map',
    arguments: {destination: 'Test Place', destination_latitude: 31.3, destination_longitude: 120.6}
}, (res) => {
    mapRes = res;
});
assert(mapRes && mapRes.status === 'error' && mapRes.summary.indexOf('503') >= 0, 'arraybuffer HTTP error caught cleanly');
assert(capturedUrls[0].indexOf('mlat0=') === -1, 'location not leaked when LOCATION_ENABLED is false');
console.log('osm_map_tool arraybuffer error & location privacy: OK');

// 4. gemini.js: parallel function_result merged into one user turn & non-quadratic fallback
store['clay-settings'] = JSON.stringify({GEMINI_API_KEY: 'gk-test', GEMINI_MODEL: 'gemini-3.1-flash-lite'});
const geminiReqs = [];
global.XMLHttpRequest = function() { this.headers = {}; };
global.XMLHttpRequest.prototype.open = function(m, u) { this.url = u; };
global.XMLHttpRequest.prototype.setRequestHeader = function() {};
global.XMLHttpRequest.prototype.send = function(body) {
    geminiReqs.push({url: this.url, body: JSON.parse(body)});
    this.status = 503;
    this.readyState = 4;
    this.responseText = JSON.stringify({error: {message: 'overloaded'}});
    this.onload();
};

const gemini = require(path.join(root, 'agent/gemini'));
let gemErr = null;
gemini.generate([
    {type: 'user_input', content: [{type: 'text', text: 'hi'}]},
    {role: 'model', parts: [{functionCall: {name: 'a', args: {}}}, {functionCall: {name: 'b', args: {}}}]},
    {type: 'function_result', name: 'a', call_id: '1', result: [{type: 'text', text: '{"ok":1}'}]},
    {type: 'function_result', name: 'b', call_id: '2', result: [{type: 'text', text: '{"ok":2}'}]}
], {}, (err) => {
    gemErr = err;
});
assert(gemErr, 'all 503 returns error');
assert.strictEqual(geminiReqs.length, 2, 'fallback tries each unique model once (no O(N^2) retries, no gemini-3.5-flash)');
const sentContents = geminiReqs[0].body.contents;
assert.strictEqual(sentContents.length, 3, 'two function_result items merged into single user turn');
assert.strictEqual(sentContents[2].parts.length, 2, 'merged user turn has 2 functionResponse parts');
console.log('gemini parallel function_result & linear fallback: OK');

console.log('ALL REGRESSION TESTS PASSED');
