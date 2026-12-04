'use strict';

var Clay = require('@rebble/clay');
var clayConfig = require('./config.json');
var customConfig = require('./custom_config');
var protocol = require('./core/protocol');
var store = require('./core/store');
var config = require('./core/config');
var diagnostics = require('./core/diagnostics');
var transport = require('./core/transport');
var quiet = require('./services/quiet');
var location = require('./services/location');
var timelineMirror = require('./services/timeline_mirror');
var sttPipeline = require('./stt/pipeline');
var forensic = require('./stt/forensic');
var intentExecutor = require('./intents/executor');

var clay = new Clay(clayConfig, customConfig, {
    autoHandleEvents: false,
    userData: {}
});

function syncWatchConfig(applyPreview) {
    transport.send(config.buildWatchSyncPayload(!!applyPreview));
}

function handleInbox(data) {
    if (sttPipeline.handleMessage(data)) {
        return;
    }
    if (data.SYS_READY !== undefined) {
        diagnostics.record('sys', 'watch_ready');
        syncWatchConfig(false);
        return;
    }
    if (data.SYS_QUIET_REQ !== undefined) {
        var req = data.SYS_QUIET_REQ;
        if (req === protocol.QUIET_REQ.STOP) {
            quiet.stop();
            return;
        }
        var sendAck = function() {
            var sync = config.buildWatchSyncPayload(false);
            sync.SYS_QUIET_ACK = 1;
            transport.send(sync);
        };
        if (req === protocol.QUIET_REQ.START) {
            quiet.start(sendAck);
        } else {
            sendAck();
        }
        return;
    }
    if (data.SCHED_OP === protocol.SCHED_OP.DELETE &&
        data.SCHED_KIND === protocol.SCHED_KIND.REMINDER &&
        typeof data.SCHED_ID === 'number') {
        timelineMirror.deletePin(data.SCHED_ID);
        return;
    }
    if (data.CHAT_PROMPT !== undefined) {
        var prompt = String(data.CHAT_PROMPT || '');
        if (!intentExecutor.tryHandle(prompt, {})) {
            intentExecutor.sendChatReply('AI 对话引擎将在 Phase 3 接入（已收到：' + prompt + '）');
        }
        return;
    }
    if (data.SYS_PING_REQ !== undefined) {
        var res = { SYS_PING_RES: 'Mica v0.4 OK' };
        if (typeof data.REQ_ID === 'number') {
            res.REQ_ID = data.REQ_ID;
        }
        transport.send(res);
    }
}

function onShowConfiguration() {
    clay.meta.userData = {
        diagnosticsReport: diagnostics.formatReport(4500),
        forensic: forensic.getClayPayload()
    };
    Pebble.openURL(clay.generateUrl());
    setTimeout(function() {
        transport.send({ SYS_CONFIG_STATE: 1 });
    }, 100);
}

function onWebviewClosed(e) {
    if (!e || !e.response) {
        transport.send({ SYS_CONFIG_STATE: 0 });
        return;
    }
    try {
        clay.getSettings(e.response, false);
    } catch (err) {
        diagnostics.record('cfg_err', String(err));
    }
    transport.send({ SYS_CONFIG_STATE: 0 });
    syncWatchConfig(true);
}

function boot() {
    var purged = store.purgeLegacyIfNeeded();
    quiet.stop();
    location.update();
    transport.init();
    transport.onMessage(handleInbox);
    diagnostics.record('app_start', 'v0.4.0-phase2 purged=' + purged);
    syncWatchConfig(false);
    console.log('Mica v0.4.0 PKJS ready (purged=' + purged + ')');
}

if (typeof Pebble !== 'undefined') {
    Pebble.addEventListener('showConfiguration', onShowConfiguration);
    Pebble.addEventListener('webviewclosed', onWebviewClosed);
    Pebble.addEventListener('ready', boot);
}

exports.boot = boot;
exports.handleInbox = handleInbox;
exports.syncWatchConfig = syncWatchConfig;
