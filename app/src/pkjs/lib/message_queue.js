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

var MAX_BYTES_IN_FLIGHT = 400;
var MAX_MESSAGES_IN_FLIGHT = 6;
var MAX_SEND_RETRIES = 2;

function MessageQueue() {
    this.queue = [];
    this.log = null;
    this.messagesInFlight = 0;
    this.bytesInFlight = 0;
}

function utf8ByteLength(str) {
    var bytes = 0;
    for (var i = 0; i < str.length; i++) {
        var code = str.charCodeAt(i);
        if (code < 0x80) {
            bytes += 1;
        } else if (code < 0x800) {
            bytes += 2;
        } else if (code >= 0xD800 && code <= 0xDBFF && i + 1 < str.length) {
            bytes += 4;
            i++;
        } else {
            bytes += 3;
        }
    }
    return bytes;
}

function countBytes(message) {
    var bytes = 0;
    for (var key in message) {
        if (message.hasOwnProperty(key)) {
            var value = message[key];
            if (typeof value === 'string') {
                bytes += utf8ByteLength(value);
            } else if (typeof value === 'number') {
                bytes += 4; // 4 bytes for numbers
            } else if (typeof value == 'boolean') {
                bytes += 1; // 1 byte for boolean
            } else if (Array.isArray(value)) {
                bytes += value.length; // 1 byte per array element
            } else if (typeof Uint8Array !== 'undefined' && value instanceof Uint8Array) {
                bytes += value.length; // 1 byte per array element
            }
            bytes += 12; // space for some overhead for the key.
        }
    }
    return bytes;
}

MessageQueue.prototype.startLogging = function() {
    this.log = [];
};

MessageQueue.prototype.stopLogging = function() {
    this.log = null;
}

MessageQueue.prototype.getLog = function() {
    return this.log || [];
}

MessageQueue.prototype.enqueue = function(message) {
    if (this.log) {
        this.log.push(message);
    }
    this.queue.push({payload: message, attempts: 0});
    this.pump();
}

MessageQueue.prototype.pump = function() {
    if (this.queue.length > 0 && this.messagesInFlight < MAX_MESSAGES_IN_FLIGHT && this.bytesInFlight < MAX_BYTES_IN_FLIGHT) {
        this.dequeue();
    }
}

MessageQueue.prototype.dequeue = function() {
    if (this.queue.length === 0) {
        return;
    }
    var item = this.queue.shift();
    var m = item.payload;
    var mSize = countBytes(m);
    this.messagesInFlight++;
    this.bytesInFlight += mSize;
    var self = this;
    var settled = false;
    function onDone(success) {
        if (settled) {
            return;
        }
        settled = true;
        self.messagesInFlight = Math.max(0, self.messagesInFlight - 1);
        self.bytesInFlight = Math.max(0, self.bytesInFlight - mSize);
        if (success) {
            self.pump();
        } else {
            if (item.attempts < MAX_SEND_RETRIES) {
                item.attempts++;
                self.queue.unshift(item);
            } else {
                console.log('AppMessage dropped after retries.');
            }
            setTimeout(function() {
                self.pump();
            }, 50 * (item.attempts || 1));
        }
    }
    try {
        Pebble.sendAppMessage(m, function() {
            onDone(true);
        }, function() {
            onDone(false);
        });
    } catch (e) {
        console.log('Pebble.sendAppMessage threw: ' + (e && e.message ? e.message : e));
        self.messagesInFlight = Math.max(0, self.messagesInFlight - 1);
        self.bytesInFlight = Math.max(0, self.bytesInFlight - mSize);
        self.pump();
    }
}

exports.Queue = new MessageQueue();
