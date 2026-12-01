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

var config = require('./config');

var cachedLon = undefined;
var cachedLat = undefined;
var cachedAccuracy = undefined;
var cachedUpdatedAt = undefined;

var MAX_PROMPT_LOCATION_AGE_MS = 30 * 60 * 1000;
var MAX_PROMPT_ACCURACY_METERS = 25000;

exports.clear = function() {
    cachedLon = undefined;
    cachedLat = undefined;
    cachedAccuracy = undefined;
    cachedUpdatedAt = undefined;
    try {
        localStorage.removeItem('oldLon');
        localStorage.removeItem('oldLat');
        localStorage.removeItem('oldAccuracy');
        localStorage.removeItem('oldLocationUpdatedAt');
    } catch (e) {
        // Ignore storage errors.
    }
}

exports.update = function(callback) {
    if (!config.isLocationEnabled()) {
        exports.clear();
        if (callback) {
            callback(new Error('Location disabled'));
        }
        return;
    }
    // start with whatever we knew before, if anything.
    var oldLon = localStorage.getItem('oldLon');
    var oldLat = localStorage.getItem('oldLat');
    var oldAccuracy = localStorage.getItem('oldAccuracy');
    var oldUpdatedAt = parseInt(localStorage.getItem('oldLocationUpdatedAt'), 10);
    if (oldLon !== null && oldLat !== null && oldLon !== '' && oldLat !== '' &&
        oldUpdatedAt && Date.now() - oldUpdatedAt < MAX_PROMPT_LOCATION_AGE_MS) {
        var parsedLon = parseFloat(oldLon);
        var parsedLat = parseFloat(oldLat);
        if (!isNaN(parsedLon) && !isNaN(parsedLat)) {
            cachedLon = parsedLon;
            cachedLat = parsedLat;
            cachedAccuracy = oldAccuracy ? parseFloat(oldAccuracy) : undefined;
            cachedUpdatedAt = oldUpdatedAt;
        }
    }

    if (typeof navigator === 'undefined' || !navigator.geolocation || !navigator.geolocation.getCurrentPosition) {
        if (callback) {
            callback(new Error('Geolocation unavailable'));
        }
        return;
    }

    navigator.geolocation.getCurrentPosition(function(pos) {
        if (!config.isLocationEnabled()) {
            exports.clear();
            if (callback) {
                callback(new Error('Location disabled'));
            }
            return;
        }
        cachedLat = pos.coords.latitude;
        cachedLon = pos.coords.longitude;
        cachedAccuracy = pos.coords.accuracy;
        cachedUpdatedAt = Date.now();
        try {
            localStorage.setItem('oldLon', cachedLon);
            localStorage.setItem('oldLat', cachedLat);
            if (cachedAccuracy !== undefined) {
                localStorage.setItem('oldAccuracy', cachedAccuracy);
            }
            localStorage.setItem('oldLocationUpdatedAt', cachedUpdatedAt);
        } catch (e) {
            // Best-effort cache.
        }
        if (callback) {
            callback(null, exports.getPos());
        }
    }, function (err) {
        console.log("Failed to update location: " + (err && err.message ? err.message : err));
        if (callback) {
            callback(err || new Error('Failed to update location'));
        }
    }, {
        enableHighAccuracy: true,
        maximumAge: 60000,
        timeout: 10000,
    });
}

exports.isReady = function() {
    return typeof cachedLon === 'number' && !isNaN(cachedLon) &&
        typeof cachedLat === 'number' && !isNaN(cachedLat);
}

exports.isFresh = function() {
    return exports.isReady() && !!cachedUpdatedAt &&
        (Date.now() - cachedUpdatedAt <= MAX_PROMPT_LOCATION_AGE_MS);
}

exports.getPos = function() {
    return {lon: cachedLon, lat: cachedLat, accuracy: cachedAccuracy, updatedAt: cachedUpdatedAt};
}

exports.getPromptContextSentence = function() {
    if (!config.isLocationEnabled() || !exports.isReady()) {
        return '';
    }
    if (cachedUpdatedAt && Date.now() - cachedUpdatedAt > MAX_PROMPT_LOCATION_AGE_MS) {
        return '';
    }
    if (cachedAccuracy && cachedAccuracy > MAX_PROMPT_ACCURACY_METERS) {
        return '';
    }

    var ageText = cachedUpdatedAt ? Math.round((Date.now() - cachedUpdatedAt) / 60000) + ' minutes ago' : 'recently';
    var accuracyText = cachedAccuracy ? 'accuracy about ' + Math.round(cachedAccuracy) + ' meters' : 'accuracy unknown';
    return 'The user has granted location context. Current phone GPS location is latitude ' +
        cachedLat.toFixed(5) + ', longitude ' + cachedLon.toFixed(5) + ' (' + accuracyText +
        ', updated ' + ageText + '). For weather and local questions, use these coordinates instead of inferring location from IP address, account home, or network region.';
}
