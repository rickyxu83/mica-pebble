'use strict';

var assert = require('assert');
var store = require('../../app/src/pkjs/core/store');
var config = require('../../app/src/pkjs/core/config');
var diagnostics = require('../../app/src/pkjs/core/diagnostics');
var transport = require('../../app/src/pkjs/core/transport');

delete global.localStorage;
store._resetRamForTest();
diagnostics._resetForTest();
config.update({ diag_enabled: true });

function runTests() {
    // 1. Strict FIFO ordering even when message #1 fails once and retries
    var delivered = [];
    var failFirst = true;
    var mockPebble = {
        listeners: {},
        addEventListener: function(ev, fn) { this.listeners[ev] = fn; },
        sendAppMessage: function(payload, ok, err) {
            setTimeout(function() {
                if (payload.SEQ === 1 && failFirst) {
                    failFirst = false;
                    err('transient_nack');
                    return;
                }
                delivered.push(payload.SEQ);
                ok();
            }, 5);
        }
    };
    transport._resetForTest(mockPebble);
    transport.init(mockPebble);

    var doneCount = 0;
    transport.send({SEQ: 1}, function() { doneCount++; });
    transport.send({SEQ: 2}, function() { doneCount++; });
    transport.send({SEQ: 3}, function() { doneCount++; checkFifo(); });

    function checkFifo() {
        assert.strictEqual(doneCount, 3);
        assert.deepStrictEqual(delivered, [1, 2, 3], 'FIFO order must hold across retries');
        testRpcCorrelation();
    }

    // 2. Correlated REQ_ID RPC ignores stale late replies from timed-out calls
    function testRpcCorrelation() {
        var sentPayloads = [];
        var pbl = {
            listeners: {},
            addEventListener: function(ev, fn) { this.listeners[ev] = fn; },
            sendAppMessage: function(payload, ok) {
                sentPayloads.push(payload);
                setTimeout(ok, 2);
            }
        };
        transport._resetForTest(pbl);
        transport.init(pbl);

        var rpc1TimedOut = false;
        var req1 = transport.rpc({HEALTH_REQ: 1}, 'HEALTH_DATA', 30, function(err) {
            assert.ok(err && /timeout/.test(err.message));
            rpc1TimedOut = true;

            var req2 = transport.rpc({HEALTH_REQ: 1}, 'HEALTH_DATA', 200, function(err2, data2) {
                assert.strictEqual(err2, null);
                assert.strictEqual(data2.REQ_ID, req2);
                assert.strictEqual(data2.HEALTH_DATA, 'fresh-2');
                testSyncThrowDrop();
            });

            // Deliver stale reply for req1 first -> must NOT satisfy req2
            setTimeout(function() {
                pbl.listeners.appmessage({payload: {REQ_ID: req1, HEALTH_DATA: 'stale-1'}});
                pbl.listeners.appmessage({payload: {REQ_ID: req2, HEALTH_DATA: 'fresh-2'}});
            }, 15);
        });
        assert.ok(req1 >= 1);
        setTimeout(function() { assert.ok(rpc1TimedOut); }, 60);
    }

    // 3. Synchronous throw retries bounded times and records tx_drop in diagnostics
    function testSyncThrowDrop() {
        diagnostics.clear();
        var attempts = 0;
        var pbl = {
            addEventListener: function() {},
            sendAppMessage: function() {
                attempts++;
                throw new Error('bridge_down');
            }
        };
        transport._resetForTest(pbl);
        transport.init(pbl);

        transport.send({SYS_READY: 1}, null, function(err) {
            assert.strictEqual(attempts, 3, 'initial + 2 retries');
            assert.ok(err);
            var evs = diagnostics.getEvents();
            assert.ok(evs.some(function(e) { return e.k === 'tx_drop'; }));
            console.log('transport.test.js passed');
        });
    }
}

runTests();
