/**
 * Copyright 2025 Google LLC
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

var config = require('../config');
var CompanionlessRuntime = require('./companionless').CompanionlessRuntime;
var watchTools = require('./watch_tools');
var diagnostics = require('./diagnostics');

var COMPANION_SEEN_KEY = 'androidCompanionSeenAt';
var COMPANION_RECENT_MS = 15000;
var COMPANION_CLAIM_MS = 60000;
var AUTOMATIC_COMPANION_WAIT_MS = 5000;
var claimedRequests = {};

function pruneClaims(now) {
    for (var id in claimedRequests) {
        if (Object.prototype.hasOwnProperty.call(claimedRequests, id) &&
            now - claimedRequests[id] >= COMPANION_CLAIM_MS) {
            delete claimedRequests[id];
        }
    }
}

function isAndroidCompanionAvailable() {
    var seenAt = parseInt(localStorage.getItem(COMPANION_SEEN_KEY), 10);
    return !!seenAt && Date.now() - seenAt < COMPANION_RECENT_MS;
}

function shouldWaitForAndroidCompanion(prompt) {
    return config.getAssistantRuntime() === config.RUNTIME_AUTOMATIC &&
        !watchTools.shouldExpose(prompt || '') &&
        !isAndroidCompanionAvailable();
}

function normalizeRequestId(requestId) {
    if (requestId === undefined || requestId === null || requestId === 0 || requestId === '0') {
        return '';
    }
    return String(requestId);
}

function isAndroidClaimedForRequest(requestId) {
    var normalized = normalizeRequestId(requestId);
    if (!normalized) {
        return false;
    }
    var now = Date.now();
    pruneClaims(now);
    var claimedAt = claimedRequests[normalized];
    return !!claimedAt && now - claimedAt < COMPANION_CLAIM_MS;
}

exports.recordAndroidCompanionSeen = function(requestId) {
    var now = Date.now();
    try {
        localStorage.setItem(COMPANION_SEEN_KEY, String(now));
    } catch (e) {
        // Ignore storage errors.
    }
    requestId = normalizeRequestId(requestId);
    if (requestId) {
        pruneClaims(now);
        claimedRequests[requestId] = now;
    }
    console.log('Android companion heartbeat recorded' + (requestId ? ' for request ' + requestId : '') + '.');
}

exports.shouldStandDown = function(session) {
    if (!session || config.getAssistantRuntime() !== config.RUNTIME_AUTOMATIC || watchTools.shouldExpose(session.prompt || '')) {
        return false;
    }
    return isAndroidClaimedForRequest(session.androidRequestId);
}

exports.selectRuntime = function(prompt, threadId) {
    var runtime = config.getAssistantRuntime();
    if (watchTools.shouldExpose(prompt || '')) {
        return config.RUNTIME_COMPANIONLESS;
    }
    if (runtime === config.RUNTIME_ANDROID) {
        return config.RUNTIME_ANDROID;
    }
    if (runtime === config.RUNTIME_COMPANIONLESS) {
        return config.RUNTIME_COMPANIONLESS;
    }
    if (isAndroidCompanionAvailable()) {
        return config.RUNTIME_ANDROID;
    }
    return config.RUNTIME_COMPANIONLESS;
}

exports.run = function(session) {
    session.shouldStandDown = function() {
        return exports.shouldStandDown(session);
    };
    if (!session.waitedForAndroidCompanion && shouldWaitForAndroidCompanion(session.prompt)) {
        session.waitedForAndroidCompanion = true;
        console.log('Automatic runtime waiting briefly for Android companion heartbeat.');
        setTimeout(function() {
            exports.run(session);
        }, AUTOMATIC_COMPANION_WAIT_MS);
        return;
    }
    if (exports.shouldStandDown(session)) {
        diagnostics.record('tools', 'watchTools.shouldExpose=false; stood down to Android companion');
        console.log('Android companion claimed this request; JS phone runtime is standing down.');
        return;
    }
    var runtime = exports.selectRuntime(session.prompt, session.threadId);
    diagnostics.record('tools', 'watchTools.shouldExpose=' + watchTools.shouldExpose(session.prompt || '') +
        '; selected runtime=' + runtime);
    console.log('Selected assistant runtime: ' + runtime);
    if (runtime === config.RUNTIME_ANDROID) {
        console.log('Android companion runtime selected; JS phone runtime is standing down.');
        return;
    }
    new CompanionlessRuntime(session).run();
}
