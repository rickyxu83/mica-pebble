'use strict';

var Clay = require('@rebble/clay');
var clayConfig = require('./config.json');
var store = require('./core/store');
var config = require('./core/config');
var diagnostics = require('./core/diagnostics');
var transport = require('./core/transport');

var clay = new Clay(clayConfig, null, {
    autoHandleEvents: false,
    userData: {}
});

function syncWatchConfig(applyPreview) {
    transport.send(config.buildWatchSyncPayload(!!applyPreview));
}

function handleInbox(data) {
    if (data.SYS_READY !== undefined) {
        diagnostics.record('sys', 'watch_ready');
        syncWatchConfig(false);
        return;
    }
    if (data.SYS_PING_REQ !== undefined) {
        var res = {
            SYS_PING_RES: 'Phase 0 OK'
        };
        if (typeof data.REQ_ID === 'number') {
            res.REQ_ID = data.REQ_ID;
        }
        transport.send(res);
    }
}

function onShowConfiguration() {
    clay.meta.userData = {
        diagnosticsReport: diagnostics.formatReport(4500)
    };
    Pebble.openURL(clay.generateUrl());
    setTimeout(function() {
        transport.send({SYS_CONFIG_STATE: 1});
    }, 100);
}

function onWebviewClosed(e) {
    if (!e || !e.response) {
        transport.send({SYS_CONFIG_STATE: 0});
        return;
    }
    try {
        // Parse and persist flat settings locally; secrets never cross BLE.
        clay.getSettings(e.response, false);
    } catch (err) {
        diagnostics.record('cfg_err', String(err));
    }
    transport.send({SYS_CONFIG_STATE: 0});
    syncWatchConfig(true);
}

function boot() {
    var purged = store.purgeLegacyIfNeeded();
    transport.init();
    transport.onMessage(handleInbox);
    diagnostics.record('app_start', 'v0.4.0 purged=' + purged);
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
