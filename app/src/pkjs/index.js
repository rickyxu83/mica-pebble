'use strict';

var Clay = require('@rebble/clay');
var clayConfig = require('./config.json');
var customConfig = require('./custom_config');
var protocol = require('./core/protocol');
var store = require('./core/store');
var presets = require('./core/presets');
var config = require('./core/config');
var diagnostics = require('./core/diagnostics');
var transport = require('./core/transport');
var quiet = require('./services/quiet');
var location = require('./services/location');
var timelineMirror = require('./services/timeline_mirror');
var sttPipeline = require('./stt/pipeline');
var forensic = require('./stt/forensic');
var intentRouter = require('./router/intent_router');
var providers = require('./agent/providers');

var clay = new Clay(clayConfig, customConfig, {
    autoHandleEvents: false,
    userData: {}
});

function syncWatchConfig(applyPreview) {
    transport.send(config.buildWatchSyncPayload(!!applyPreview));
}

function runSelfTest(reqId) {
    var stt = config.resolveStt();
    var sttLine = config.isSttReady()
        ? ('STT: ' + stt.provider + ' (' + stt.model + ')')
        : 'STT: System Dictation';
    providers.ping({}, function(err, info) {
        var llmLine = err
            ? ('LLM FAIL: ' + info.provider + ' (' + (err.message || err.kind) + ')')
            : ('LLM OK: ' + info.provider + ' ' + info.ms + 'ms');
        var msg = { SYS_PING_RES: llmLine + '\n' + sttLine };
        if (typeof reqId === 'number') msg.REQ_ID = reqId;
        transport.send(msg);
    });
}

function handleInbox(data) {
    if (data.VOICE_START !== undefined && config.get('quiet_listen', true)) {
        quiet.start();
    } else if (data.VOICE_END !== undefined || data.VOICE_CANCEL !== undefined) {
        quiet.stop();
    }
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
    if (data.CARD_CLARIFY_ANS !== undefined) {
        intentRouter.handleClarifyAnswer(data.CARD_CLARIFY_CTX || '', data.CARD_CLARIFY_ANS, data.CHAT_THREAD_ID || '', {});
        return;
    }
    if (data.CHAT_PROMPT !== undefined) {
        intentRouter.handlePrompt(String(data.CHAT_PROMPT || ''), data.CHAT_THREAD_ID || '', {});
        return;
    }
    if (data.SYS_PING_REQ !== undefined) {
        runSelfTest(data.REQ_ID);
    }
}

function onShowConfiguration() {
    // Notify watch BEFORE opening Clay WebView so idle auto-exit pauses immediately.
    transport.send({ SYS_CONFIG_STATE: 1 });
    clay.meta.userData = {
        diagnosticsReport: diagnostics.formatReport(8000),
        forensic: forensic.getClayPayload(),
        presets: {
            openai: presets.OPENAI_SERVICES,
            stt: presets.STT_SERVICES,
            llmDefaults: presets.LLM_DEFAULTS
        }
    };
    Pebble.openURL(clay.generateUrl());
}

function onWebviewClosed(e) {
    if (!e || !e.response) {
        transport.send({ SYS_CONFIG_STATE: 0 });
        return;
    }
    try {
        var parsed = clay.getSettings(e.response, false);
        if (parsed && parsed.clear_diag && parsed.clear_diag.value) {
            diagnostics.clear();
            config.update({ clear_diag: false });
        }
    } catch (err) {
        diagnostics.record('cfg_err', String(err));
    }
    location.update();
    transport.send({ SYS_CONFIG_STATE: 0 });
    syncWatchConfig(true);
}

function boot() {
    var purged = store.purgeLegacyIfNeeded();
    quiet.startupRestore();
    location.update();
    transport.init();
    transport.onMessage(handleInbox);
    diagnostics.record('app_start', 'v0.4.10 purged=' + purged);
    syncWatchConfig(false);
    console.log('Mica v0.4.10 PKJS ready (purged=' + purged + ')');
}

if (typeof Pebble !== 'undefined') {
    Pebble.addEventListener('showConfiguration', onShowConfiguration);
    Pebble.addEventListener('webviewclosed', onWebviewClosed);
    Pebble.addEventListener('ready', boot);
}

exports.boot = boot;
exports.handleInbox = handleInbox;
exports.syncWatchConfig = syncWatchConfig;
