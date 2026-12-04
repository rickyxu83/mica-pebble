'use strict';

var assert = require('assert');
var http = require('../../app/src/pkjs/core/http');

function makeFakeXhr(handler) {
    return function FakeXhr() {
        var self = this;
        this.headers = {};
        this.aborted = false;
        this.open = function(m, u) { self.method = m; self.url = u; };
        this.setRequestHeader = function(k, v) { self.headers[k] = v; };
        this.abort = function() { self.aborted = true; };
        this.send = function(body) {
            self.body = body;
            handler(self);
        };
    };
}

// 1. 503 then 200 retry succeeds
var calls = 0;
http.request({
    method: 'POST',
    url: 'https://example.test/stt',
    timeoutMs: 200,
    maxAttempts: 2,
    retryDelayMs: 10,
    XMLHttpRequest: makeFakeXhr(function(xhr) {
        calls++;
        setTimeout(function() {
            xhr.status = calls === 1 ? 503 : 200;
            xhr.responseText = calls === 1 ? 'busy' : '{"text":"ok"}';
            xhr.onload();
        }, 5);
    })
}, function(err, res) {
    assert.strictEqual(err, null);
    assert.strictEqual(calls, 2);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.text, '{"text":"ok"}');

    // 2. 400 does NOT retry
    var calls400 = 0;
    http.request({
        url: 'https://example.test/bad',
        maxAttempts: 3,
        retryDelayMs: 10,
        XMLHttpRequest: makeFakeXhr(function(xhr) {
            calls400++;
            setTimeout(function() {
                xhr.status = 400;
                xhr.responseText = 'bad request';
                xhr.onload();
            }, 5);
        })
    }, function(err400) {
        assert.strictEqual(calls400, 1);
        assert.strictEqual(err400.kind, 'http');
        assert.strictEqual(err400.status, 400);

        // 3. Independent JS watchdog aborts stalled XHR that never fires ontimeout
        var stalledXhr = null;
        http.request({
            url: 'https://example.test/hang',
            timeoutMs: 30,
            maxAttempts: 1,
            XMLHttpRequest: makeFakeXhr(function(xhr) {
                stalledXhr = xhr;
                // Intentionally never fire onload/onerror/ontimeout
            })
        }, function(errHang) {
            assert.strictEqual(errHang.kind, 'timeout');
            assert.strictEqual(stalledXhr.aborted, true);
            console.log('http.test.js passed');
        });
    });
});
