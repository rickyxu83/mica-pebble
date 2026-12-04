'use strict';

/**
 * Unified XHR client with both native xhr.timeout and an independent JS
 * setTimeout watchdog (crucial on iOS WebView where xhr.timeout can stall),
 * plus bounded retries on network/timeout/HTTP >= 500 errors.
 */
function request(opts, callback) {
    var method = (opts.method || 'GET').toUpperCase();
    var url = opts.url;
    var headers = opts.headers || {};
    var body = opts.body !== undefined ? opts.body : null;
    var timeoutMs = typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0 ? opts.timeoutMs : 20000;
    var maxAttempts = typeof opts.maxAttempts === 'number' && opts.maxAttempts >= 1 ? opts.maxAttempts : 1;
    var retryDelayMs = typeof opts.retryDelayMs === 'number' && opts.retryDelayMs >= 0 ? opts.retryDelayMs : 800;
    var responseType = opts.responseType || '';
    var XhrCtor = opts.XMLHttpRequest || (typeof XMLHttpRequest !== 'undefined' ? XMLHttpRequest : null);

    var cancelled = false;
    var activeXhr = null;
    var watchdog = null;
    var retryTimer = null;
    var attempt = 0;

    function clearTimers() {
        if (watchdog) {
            clearTimeout(watchdog);
            watchdog = null;
        }
        if (retryTimer) {
            clearTimeout(retryTimer);
            retryTimer = null;
        }
    }

    function shouldRetry(err) {
        if (attempt >= maxAttempts) {
            return false;
        }
        if (err.kind === 'timeout' || err.kind === 'network') {
            return true;
        }
        if (err.kind === 'http' && err.status >= 500) {
            return true;
        }
        return false;
    }

    function sendOnce() {
        if (cancelled) {
            return;
        }
        if (!XhrCtor) {
            callback({kind: 'network', status: 0, message: 'XMLHttpRequest unavailable'}, null);
            return;
        }
        attempt++;
        var settled = false;
        var startedAt = Date.now();
        var xhr = new XhrCtor();
        activeXhr = xhr;

        function finish(err, res) {
            if (settled || cancelled) {
                return;
            }
            settled = true;
            clearTimers();
            activeXhr = null;
            if (err && shouldRetry(err)) {
                retryTimer = setTimeout(sendOnce, retryDelayMs);
                return;
            }
            callback(err, res);
        }

        try {
            xhr.open(method, url, true);
            if (responseType) {
                xhr.responseType = responseType;
            }
            xhr.timeout = timeoutMs;
            var hKeys = Object.keys(headers);
            for (var i = 0; i < hKeys.length; i++) {
                xhr.setRequestHeader(hKeys[i], headers[hKeys[i]]);
            }
        } catch (openErr) {
            finish({kind: 'network', status: 0, message: String(openErr), attempt: attempt}, null);
            return;
        }

        watchdog = setTimeout(function() {
            try { xhr.abort(); } catch (e) {}
            finish({
                kind: 'timeout',
                status: 0,
                message: 'Request timed out after ' + timeoutMs + 'ms',
                elapsedMs: Date.now() - startedAt,
                attempt: attempt
            }, null);
        }, timeoutMs + 50);

        xhr.onload = function() {
            var status = typeof xhr.status === 'number' ? xhr.status : 0;
            var elapsedMs = Date.now() - startedAt;
            var text = responseType && responseType !== 'text' ? '' : (xhr.responseText || '');
            var res = {
                status: status,
                text: text,
                response: xhr.response,
                elapsedMs: elapsedMs,
                attempt: attempt
            };
            if (status >= 200 && status < 300) {
                finish(null, res);
            } else {
                finish({
                    kind: 'http',
                    status: status,
                    text: text,
                    message: 'HTTP ' + status,
                    elapsedMs: elapsedMs,
                    attempt: attempt
                }, res);
            }
        };

        xhr.onerror = function() {
            finish({
                kind: 'network',
                status: 0,
                message: 'Network error',
                elapsedMs: Date.now() - startedAt,
                attempt: attempt
            }, null);
        };

        xhr.ontimeout = function() {
            finish({
                kind: 'timeout',
                status: 0,
                message: 'XHR timed out',
                elapsedMs: Date.now() - startedAt,
                attempt: attempt
            }, null);
        };

        try {
            xhr.send(body);
        } catch (sendErr) {
            finish({
                kind: 'network',
                status: 0,
                message: String(sendErr),
                elapsedMs: Date.now() - startedAt,
                attempt: attempt
            }, null);
        }
    }

    sendOnce();

    return {
        abort: function() {
            cancelled = true;
            clearTimers();
            if (activeXhr) {
                try { activeXhr.abort(); } catch (e) {}
                activeXhr = null;
            }
        }
    };
}

exports.request = request;
