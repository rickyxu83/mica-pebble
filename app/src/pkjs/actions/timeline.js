/**
 * Copyright 2025 Google LLC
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

// The timeline public URL root
var API_URL_ROOT = 'https://timeline-api.rebble.io/';

var diagnostics = require('../agent/diagnostics');

function timelineRequest(pin, type, topics, apiKey, callback) {
    var finished = false;
    function finish(err, responseText) {
        if (finished) {
            return;
        }
        finished = true;
        if (callback) {
            callback(err, responseText);
        }
    }

    // User or shared?
    var url = API_URL_ROOT + 'v1/' + ((topics != null) ? 'shared/' : 'user/') + 'pins/' + encodeURIComponent(pin.id);

    // Create XHR
    var xhr = new XMLHttpRequest();
    xhr.onload = function () {
        diagnostics.record('timeline', type + ' pin ' + pin.id + ' at ' + pin.time + ' -> HTTP ' + this.status);
        if (this.status >= 200 && this.status < 300) {
            finish(null, this.responseText);
        } else {
            finish(new Error('Timeline HTTP ' + this.status));
        }
    };
    xhr.onerror = function () {
        diagnostics.record('timeline', type + ' pin ' + pin.id + ' network error');
        finish(new Error('Timeline network error'));
    };
    xhr.ontimeout = function () {
        diagnostics.record('timeline', type + ' pin ' + pin.id + ' timeout');
        finish(new Error('Timeline request timed out'));
    };
    try {
        xhr.open(type, url);
        xhr.timeout = 12000;

        // Set headers
        xhr.setRequestHeader('Content-Type', 'application/json');
        if (topics != null) {
            xhr.setRequestHeader('X-Pin-Topics', '' + topics.join(','));
            xhr.setRequestHeader('X-API-Key', '' + apiKey);
        }
    } catch (e) {
        finish(e);
        return;
    }

    // Get token
    Pebble.getTimelineToken(function(token) {
        try {
            xhr.setRequestHeader('X-User-Token', '' + token);
            xhr.send(JSON.stringify(pin));
        } catch (e) {
            finish(e);
        }
    }, function(error) {
        diagnostics.record('timeline', type + ' pin ' + pin.id + ' failed: could not get timeline token: ' + error);
        finish(new Error('Could not get timeline token: ' + error));
    });
}

// Insert a pin into the timeline
exports.insertUserPin = function(pin, callback) {
    timelineRequest(pin, 'PUT', null, null, callback);
};

// Delete a pin from the timeline
exports.deleteUserPin = function(pinId, callback) {
    var pin = { "id": pinId };
    timelineRequest(pin, 'DELETE', null, null, callback);
};
