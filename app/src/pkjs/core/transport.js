'use strict';

var diagnostics = require('./diagnostics');

// Strict FIFO single-in-flight AppMessage transport + correlated REQ_ID RPC.
// No other PKJS module may call Pebble.sendAppMessage directly.

var MAX_RETRIES = 2;
var RETRY_BASE_MS = 60;

var s_queue = [];
var s_inFlight = false;
var s_retryTimer = null;
var s_nextReqId = 1;
var s_pendingRpcs = {};
var s_inboxHandlers = [];
var s_initialized = false;
var s_pebble = null;

function getPebble() {
    if (s_pebble) {
        return s_pebble;
    }
    return typeof Pebble !== 'undefined' ? Pebble : null;
}

function nextReqId() {
    var id = s_nextReqId;
    s_nextReqId = (s_nextReqId >= 0x7FFFFFFF) ? 1 : (s_nextReqId + 1);
    return id;
}

function pump() {
    if (s_inFlight || s_retryTimer || s_queue.length === 0) {
        return;
    }
    var pbl = getPebble();
    if (!pbl || typeof pbl.sendAppMessage !== 'function') {
        return;
    }

    var item = s_queue[0];
    s_inFlight = true;

    function handleFailure(err) {
        s_inFlight = false;
        item.attempts++;
        if (item.attempts <= MAX_RETRIES) {
            var delay = RETRY_BASE_MS * item.attempts;
            s_retryTimer = setTimeout(function() {
                s_retryTimer = null;
                pump();
            }, delay);
            return;
        }
        s_queue.shift();
        diagnostics.record('tx_drop', 'keys=' + Object.keys(item.payload).join(',') + ' err=' + String(err || 'nack'));
        if (item.onError) {
            try { item.onError(err); } catch (cbErr) {}
        }
        pump();
    }

    try {
        pbl.sendAppMessage(
            item.payload,
            function() {
                s_inFlight = false;
                s_queue.shift();
                if (item.onSuccess) {
                    try { item.onSuccess(); } catch (cbErr) {}
                }
                pump();
            },
            function(err) {
                handleFailure(err);
            }
        );
    } catch (syncErr) {
        handleFailure(syncErr);
    }
}

function send(payload, onSuccess, onError) {
    if (!payload || typeof payload !== 'object') {
        return;
    }
    s_queue.push({
        payload: payload,
        attempts: 0,
        onSuccess: onSuccess || null,
        onError: onError || null
    });
    pump();
}

function rpc(payload, responseKey, timeoutMs, callback) {
    var reqId = nextReqId();
    var msg = {};
    var keys = Object.keys(payload || {});
    for (var i = 0; i < keys.length; i++) {
        msg[keys[i]] = payload[keys[i]];
    }
    msg.REQ_ID = reqId;

    var ttl = typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : 3000;
    var done = false;

    function settle(err, data) {
        if (done) {
            return;
        }
        done = true;
        var entry = s_pendingRpcs[reqId];
        if (entry && entry.timer) {
            clearTimeout(entry.timer);
        }
        delete s_pendingRpcs[reqId];
        if (callback) {
            callback(err, data);
        }
    }

    var timer = setTimeout(function() {
        diagnostics.record('rpc_timeout', 'req=' + reqId + ' expect=' + responseKey);
        settle(new Error('RPC timeout (' + responseKey + ')'), null);
    }, ttl);

    s_pendingRpcs[reqId] = {
        responseKey: responseKey,
        timer: timer,
        settle: settle
    };

    send(msg, null, function(err) {
        settle(err || new Error('RPC send failed'), null);
    });
    return reqId;
}

function dispatchInbox(data) {
    if (!data || typeof data !== 'object') {
        return;
    }
    if (typeof data.REQ_ID === 'number' && Object.prototype.hasOwnProperty.call(s_pendingRpcs, data.REQ_ID)) {
        var entry = s_pendingRpcs[data.REQ_ID];
        if (!entry.responseKey || Object.prototype.hasOwnProperty.call(data, entry.responseKey) ||
            Object.prototype.hasOwnProperty.call(data, 'SYS_ERROR')) {
            if (Object.prototype.hasOwnProperty.call(data, 'SYS_ERROR')) {
                entry.settle(new Error(String(data.SYS_ERROR)), data);
            } else {
                entry.settle(null, data);
            }
            return;
        }
    }
    var snapshot = s_inboxHandlers.slice();
    for (var i = 0; i < snapshot.length; i++) {
        try {
            snapshot[i](data);
        } catch (e) {
            diagnostics.record('inbox_err', String(e));
        }
    }
}

function onMessage(handler) {
    if (typeof handler === 'function') {
        s_inboxHandlers.push(handler);
    }
}

function init(pebbleOverride) {
    if (pebbleOverride) {
        s_pebble = pebbleOverride;
    }
    if (s_initialized) {
        return;
    }
    var pbl = getPebble();
    if (pbl && typeof pbl.addEventListener === 'function') {
        pbl.addEventListener('appmessage', function(e) {
            dispatchInbox(e && e.payload ? e.payload : e);
        });
    }
    s_initialized = true;
}

function _resetForTest(pebbleOverride) {
    if (s_retryTimer) {
        clearTimeout(s_retryTimer);
        s_retryTimer = null;
    }
    var ids = Object.keys(s_pendingRpcs);
    for (var i = 0; i < ids.length; i++) {
        clearTimeout(s_pendingRpcs[ids[i]].timer);
    }
    s_queue = [];
    s_inFlight = false;
    s_nextReqId = 1;
    s_pendingRpcs = {};
    s_inboxHandlers = [];
    s_initialized = false;
    s_pebble = pebbleOverride || null;
}

exports.init = init;
exports.send = send;
exports.rpc = rpc;
exports.onMessage = onMessage;
exports.dispatchInbox = dispatchInbox;
exports._resetForTest = _resetForTest;
