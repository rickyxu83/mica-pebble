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

var location = require('./location');
var session = require('./session');
var quota = require('./quota');
var Clay = require('@rebble/clay');
var clayConfig = require('./config.json');
var customConfigFunction = require('./custom_config');
var config = require('./config');
var reminders = require('./reminders');
var quiet = require('./lib/quiet');
var messageQueue = require('./lib/message_queue').Queue;
var package_json = require('package.json');
var runtimeRouter = require('./agent/runtime_router');
var diagnostics = require('./agent/diagnostics');
var localActions = require('./agent/local_actions');
var stt = require('./agent/stt');


// Only these 10 keys are consumed by the watch (app/src/c/settings/settings.c).
// Phone-only secrets (API keys, custom endpoints, profile memory) must stay on
// the phone and never be transmitted over BLE or overflow the 1024-byte inbox.
var WATCH_SETTING_KEYS = [
    'QUICK_LAUNCH_BEHAVIOUR',
    'ALARM_VIBE_PATTERN',
    'TIMER_VIBE_PATTERN',
    'CONFIRM_TRANSCRIPTS',
    'USE_SYSTEM_CJK_FONT',
    'THEME_COLOUR',
    'BACKLIGHT_MODE',
    'REC_BACKLIGHT_COLOR',
    'IDLE_EXIT_TIMEOUT',
    'QUIET_LISTEN',
    'UI_LANGUAGE',
    'ASSISTANT_RUNTIME'
];

// The diagnostics report reaches the settings page through Clay's userData
// channel. Cap the URL-embedded report so it never exceeds mobile WebView URL
// length limits. A copy is also mirrored to localStorage so the settings
// page can always read the latest report even if userData is stale.
var diagnosticsUserData = {diagnosticsReport: '暂无诊断记录。No diagnostics recorded yet.'};
var DIAGNOSTICS_REPORT_STORAGE_KEY = 'mica_diagnostics_report';

function refreshDiagnosticsReport() {
    try {
        var report = diagnostics.formatReport(5000);
        diagnosticsUserData.diagnosticsReport = report;
        // Keep Clay's own copy in sync: userData is deep-copied at
        // construction time, so the settings page would otherwise see a
        // stale snapshot.
        try {
            clay.meta.userData.diagnosticsReport = report;
        } catch (metaErr) {
            // Diagnostics must never break the app.
        }
        // localStorage mirror is best-effort only; the settings page reads
        // from userData, which works even when WebView storage is disabled.
        try {
            localStorage.setItem(DIAGNOSTICS_REPORT_STORAGE_KEY, report);
        } catch (storageErr) {
            // Diagnostics must never break the app.
        }
    } catch (e) {
        // Diagnostics must never break the app.
    }
}

var clay = new Clay(clayConfig, customConfigFunction, {
    autoHandleEvents: false,
    userData: diagnosticsUserData
});

Pebble.addEventListener('showConfiguration', function() {
    // Refresh the report before opening the page so the snapshot is current.
    // Sending CONFIG_OPEN is deferred to avoid interfering with openURL.
    refreshDiagnosticsReport();
    Pebble.openURL(clay.generateUrl());
    setTimeout(function() {
        try {
            messageQueue.enqueue({CONFIG_OPEN: 1});
        } catch (e) {
            // Best effort only.
        }
    }, 100);
});

function evalSttEnabled(source) {
    var rt = config.resolveSttRuntime();
    var enabled = config.isSttConfigured() ? 1 : 0;
    console.log('[STT] ' + source + ': enabled=' + enabled +
        ' provider=' + rt.provider +
        ' hasBaseUrl=' + (rt.baseUrl ? 1 : 0) +
        ' hasApiKey=' + (rt.apiKey ? 1 : 0));
    return enabled;
}

function buildWatchSyncPayload(source) {
    var payload = {STT_ENABLED: evalSttEnabled(source)};
    var blMode = config.getSetting('BACKLIGHT_MODE', '1');
    var blColor = config.getSetting('REC_BACKLIGHT_COLOR', '3');
    if (blMode !== undefined && blMode !== null && blMode !== '') {
        payload.BACKLIGHT_MODE = String(blMode);
    }
    if (blColor !== undefined && blColor !== null && blColor !== '') {
        payload.REC_BACKLIGHT_COLOR = String(blColor);
    }
    console.log('[BL] ' + source + ': mode=' + payload.BACKLIGHT_MODE + ' color=' + payload.REC_BACKLIGHT_COLOR);
    return payload;
}

Pebble.addEventListener('webviewclosed', function(e) {
    if (!e || !e.response) {
        messageQueue.enqueue({CONFIG_CLOSED: 1});
        return;
    }
    try {
        // Persist all settings locally to localStorage['clay-settings'] without
        // letting Clay broadcast secrets to the watch.
        clay.getSettings(e.response, false);
    } catch (err) {
        diagnostics.record('exception', 'clay.getSettings: ' + (err && err.message ? err.message : err));
        messageQueue.enqueue({CONFIG_CLOSED: 1});
        return;
    }
    var saved = config.getSettings();
    var watchPayload = {CONFIG_CLOSED: 1};
    for (var i = 0; i < WATCH_SETTING_KEYS.length; i++) {
        var key = WATCH_SETTING_KEYS[i];
        if (saved[key] !== undefined && saved[key] !== null) {
            watchPayload[key] = typeof saved[key] === 'boolean' ? (saved[key] ? 1 : 0) : saved[key];
        }
    }
    // Only send a boolean capability flag to the watch; STT URL & key stay on phone.
    watchPayload.STT_ENABLED = evalSttEnabled('webviewclosed');
    console.log('[BL] webviewclosed: mode=' + watchPayload.BACKLIGHT_MODE + ' color=' + watchPayload.REC_BACKLIGHT_COLOR);
    messageQueue.enqueue(watchPayload);
    if (config.isLocationEnabled()) {
        location.update();
    } else {
        location.clear();
    }
    try {
        if (config.getSetting('CLEAR_DIAGNOSTICS', false)) {
            diagnostics.clear();
            config.setSetting('CLEAR_DIAGNOSTICS', false);
            diagnostics.record('diagnostics', 'log cleared from settings');
        }
        // Record that the settings page was closed with diagnostics enabled,
        // so the next open shows at least one event even if nothing else ran.
        if (config.getSetting('DIAGNOSTICS_ENABLED', false)) {
            diagnostics.record('settings_saved', 'diagnostics enabled');
        }
    } catch (err) {
        // Diagnostics must never break the app.
    }
    refreshDiagnosticsReport();
});

function main() {
    // Put back any Quiet Time change a previous run left behind (the watch
    // app was closed mid-dictation, the phone restarted, ...). No-op when
    // there is nothing to restore.
    quiet.stop();
    if (config.isLocationEnabled()) {
        location.update();
    } else {
        location.clear();
    }
    stt.init();
    diagnostics.record('app_start', 'Mica PKJS started');
    Pebble.addEventListener('appmessage', handleAppMessage);
    messageQueue.enqueue(buildWatchSyncPayload('main'));
}

function runAiTest() {
    var agentProviders = require('./agent/providers');
    var startedAt = Date.now();
    var isChinese = String(config.getSetting('UI_LANGUAGE', '1')) !== '0';
    agentProviders.generate(
        [{type: 'user_input', content: [{type: 'text', text: 'ping'}]}],
        {systemInstruction: 'You are Mica. Reply with exactly: OK', tools: undefined, enableSearchGrounding: false},
        function(err, response) {
            if (typeof Pebble === 'undefined' || typeof Pebble.showSimpleNotificationOnPebble !== 'function') {
                return;
            }
            var providerName = agentProviders.currentProviderName();
            var seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
            if (err) {
                Pebble.showSimpleNotificationOnPebble(
                    isChinese ? 'Mica 连接失败' : 'Mica connection failed',
                    providerName + ' · ' + seconds + 's\n' + err.message
                );
                return;
            }
            var replyText = String(response && response.text ? response.text : (isChinese ? '(空)' : '(empty)')).substring(0, 80);
            Pebble.showSimpleNotificationOnPebble(
                isChinese ? 'Mica 连接成功' : 'Mica connected',
                providerName + ' · ' + seconds + 's\n' + (isChinese ? '回复: ' : 'Reply: ') + replyText
            );
        }
    );
}

function handleAppMessage(e) {
    try {
        handleAppMessageInner(e);
    } catch (err) {
        diagnostics.record('exception', 'handleAppMessage: ' + (err && err.message ? err.message : err));
        throw err;
    }
}

function handleAppMessageInner(e) {
    var data = (e && e.payload) || {};
    if (data.ANDROID_COMPANION_READY) {
        runtimeRouter.recordAndroidCompanionSeen(data.ANDROID_REQUEST_ID);
        return;
    }
    if ('WATCH_READY' in data) {
        messageQueue.enqueue(buildWatchSyncPayload('watch_ready'));
        return;
    }
    if ('STT_CANCEL' in data) {
        stt.cancel();
        return;
    }
    if ('STT_CAP_START' in data) {
        stt.handleCaptureStart(data);
        return;
    }
    if ('STT_CAP_DATA' in data) {
        stt.handleCaptureData(data);
        return;
    }
    if ('STT_CAP_END' in data) {
        stt.handleCaptureEnd(data);
        return;
    }
    if ('STT_STOP_REASON' in data) {
        diagnostics.record('stt_stop_reason', 'reason=' + data.STT_STOP_REASON);
        return;
    }
    if ('QUIET_START' in data) {
        // The watch wants to start voice input: live-evaluate STT_ENABLED now
        // so mid-session key clears take effect immediately on EVERY entry.
        // QUIET_START=0 is a pure status probe (no Quiet Time change);
        // QUIET_START=1 also engages Quiet Time when QUIET_LISTEN is enabled.
        var wantQuiet = !!data.QUIET_START;
        var sttEnabled = evalSttEnabled(wantQuiet ? 'quiet_start' : 'stt_probe');
        if (wantQuiet && config.getSetting('QUIET_LISTEN', true)) {
            quiet.start(function() {
                messageQueue.enqueue({QUIET_READY: 1, STT_ENABLED: sttEnabled});
            });
        } else {
            messageQueue.enqueue({QUIET_READY: 1, STT_ENABLED: sttEnabled});
        }
        return;
    }
    if ('QUIET_STOP' in data) {
        quiet.stop();
        return;
    }
    if (data.AI_TEST_REQUEST) {
        runAiTest();
        return;
    }
    if (data.PROMPT) {
        // Local intent layer: timers, alarms, find-my-phone, music,
        // local weather and the health coach are handled on the phone
        // without an AI round trip when the phrasing matches.
        if (localActions.tryHandle(data)) {
            return;
        }
        diagnostics.record('session_start', 'thread=' + (data.THREAD_ID || 'new'));
        diagnostics.record('prompt', String(data.PROMPT).substring(0, 200));
        var s = new session.Session(data.PROMPT, data.THREAD_ID, data.ANDROID_REQUEST_ID, data.PROMPT_CONTEXT);
        s.run();
        return;
    }

    if (reminders.handleReminderMessage(data)) {
        return;
    }

    if (data.QUOTA_REQUEST) {
        quota.handleQuotaRequest();
    }
    if ('LOCATION_ENABLED' in data) {
        var enabled = !!data.LOCATION_ENABLED;
        config.setSetting("LOCATION_ENABLED", enabled);
        if (enabled) {
            location.update();
        } else {
            location.clear();
        }
        // We need to confirm that we received this for the watch to proceed.
        messageQueue.enqueue({
            LOCATION_ENABLED: data.LOCATION_ENABLED,
        });
    }
}

function doCobbleWarning() {
    if (typeof window !== 'undefined' && window.cobble) {
        console.log("WARNING: Running Mica on Cobble is not supported, and has multiple known issues.");
        messageQueue.enqueue({COBBLE_WARNING: 1});
    }
}

Pebble.addEventListener("ready",
    function(e) {
        // This happens before anything else because I don't trust Cobble to get through the normal flow,
        // given how many things bizarrely don't work.
        doCobbleWarning();
        console.log("Mica " + package_json['version']);
        if (Pebble.platform === 'pypkjs') {
            console.log("Entering emulator mode.");
            var emulator_main = require('./emulator/emulator_main');
            emulator_main.main();
            return;
        }
        // Always start main() unconditionally so optional Timeline permission
        // denial or offline launch never bricks AppMessage handling.
        main();
        if (typeof Pebble.getTimelineToken === 'function') {
            Pebble.getTimelineToken(function(token) {
                session.userToken = token;
            }, function(err) {
                console.log("Get timeline token unavailable: " + err);
            });
        }
    }
);
