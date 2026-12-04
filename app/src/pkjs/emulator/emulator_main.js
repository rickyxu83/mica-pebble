var location = require("../location");
var reminders = require("../reminders");
var emulatorSession = require("./emulator_session");
var quota = require("../quota");
var config = require("../config");
var stt = require("../agent/stt");
var messageQueue = require("../lib/message_queue").Queue;

function main() {
    location.update();
    stt.init();
    Pebble.addEventListener('appmessage', handleAppMessage);
    messageQueue.enqueue({STT_ENABLED: config.isSttConfigured() ? 1 : 0});
}


function handleAppMessage(e) {
    console.log("Inbound app message!");
    console.log(JSON.stringify(e));
    var data = e.payload;
    if ('WATCH_READY' in data) {
        messageQueue.enqueue({STT_ENABLED: config.isSttConfigured() ? 1 : 0});
        return;
    }
    if ('QUIET_START' in data) {
        messageQueue.enqueue({QUIET_READY: 1, STT_ENABLED: config.isSttConfigured() ? 1 : 0});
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
