var location = require("../location");
var reminders = require("../reminders");
var emulatorSession = require("./emulator_session");
var quota = require("../quota");
var config = require("../config");
var stt = require("../agent/stt");
var messageQueue = require("../lib/message_queue").Queue;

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

function main() {
    location.update();
    stt.init();
    Pebble.addEventListener('appmessage', handleAppMessage);
    messageQueue.enqueue(buildWatchSyncPayload('emu_main'));
}


function handleAppMessage(e) {
    console.log("Inbound app message!");
    console.log(JSON.stringify(e));
    var data = e.payload;
    if ('WATCH_READY' in data) {
        messageQueue.enqueue(buildWatchSyncPayload('emu_watch_ready'));
        return;
    }
    if ('QUIET_START' in data) {
        var src = data.QUIET_START ? 'emu_quiet_start' : 'emu_stt_probe';
        messageQueue.enqueue({QUIET_READY: 1, STT_ENABLED: evalSttEnabled(src)});
        return;
    }
    if ('QUIET_STOP' in data) {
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
        console.log("STT_STOP_REASON: " + data.STT_STOP_REASON);
        return;
    }
    if (data.PROMPT) {
        console.log("Starting a new Session...");
        var s = new emulatorSession.Session(data.PROMPT, data.THREAD_ID);
        s.run();
        return;
    }

    if (reminders.handleReminderMessage(data)) {
        return;
    }

    if (data.QUOTA_REQUEST) {
        console.log("Requesting quota...");
        quota.handleQuotaRequest();
    }
    if ('LOCATION_ENABLED' in data) {
        config.setSetting("LOCATION_ENABLED", !!data.LOCATION_ENABLED);
        console.log("Location enabled: " + config.isLocationEnabled());
        // We need to confirm that we received this for the watch to proceed.
        Pebble.sendAppMessage({
            LOCATION_ENABLED: data.LOCATION_ENABLED,
        });
    }
}

exports.main = main;
