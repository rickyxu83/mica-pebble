'use strict';

var protocol = require('../../core/protocol');
var i18n = require('../../core/i18n');
var http = require('../../core/http');
var transport = require('../../core/transport');
var location = require('../../services/location');
var weather = require('../../services/weather');

var DECLARATIONS = [
    {
        name: 'get_weather',
        description: 'Get current weather and 3-day forecast for a named city or current user location, and display a weather card on the watch.',
        parameters: {
            type: 'object',
            properties: {
                location_name: { type: 'string', description: 'City or place name (optional; omit for current GPS)' },
                latitude: { type: 'number' },
                longitude: { type: 'number' }
            }
        }
    }
];

function geocodeCity(name, opts, cb) {
    var lang = i18n.isChinese() ? 'zh' : 'en';
    var url = 'https://geocoding-api.open-meteo.com/v1/search?name=' + encodeURIComponent(name) +
        '&count=1&language=' + lang + '&format=json';
    http.request({
        method: 'GET',
        url: url,
        timeoutMs: 10000,
        maxAttempts: 1,
        XMLHttpRequest: opts && opts.XMLHttpRequest
    }, function(err, res) {
        if (err) { cb(err, null); return; }
        try {
            var json = JSON.parse(res.text);
            var hit = json && Array.isArray(json.results) && json.results[0];
            if (!hit) { cb(new Error('city_not_found'), null); return; }
            cb(null, { lat: hit.latitude, lon: hit.longitude, label: hit.name || name });
        } catch (e) {
            cb(e, null);
        }
    });
}

function execute(call, opts, cb) {
    if (call.name !== 'get_weather') return false;
    var args = call.args || {};
    var tx = (opts && opts.transport) || transport;
    var weatherSvc = (opts && opts.weather) || weather;
    var zh = i18n.isChinese();

    function finishWithCoords(lat, lon, label) {
        weatherSvc.fetchForecast(lat, lon, opts, function(err, data, unit) {
            if (err || !data || !data.current || !data.daily) {
                cb({ ok: false, error: err ? err.message : 'weather_failed' });
                return;
            }
            var cur = data.current;
            var d = data.daily;
            var temp = Math.round(cur.temperature_2m);
            var feels = Math.round(cur.apparent_temperature);
            var lo = Math.round(d.temperature_2m_min[0]);
            var hi = Math.round(d.temperature_2m_max[0]);
            var cond = weatherSvc.describeWmo(cur.weather_code, zh);
            var icon = weatherSvc.wmoToIcon(cur.weather_code);
            var place = String(label || (zh ? '本地' : 'Local')).replace(/\|/g, ' ').substring(0, 20);

            // Compact structured Weather Card payload: place|temp|feels|lo|hi|cond|icon|unit
            tx.send({
                CARD_TYPE: protocol.CARD_TYPE.WEATHER,
                CARD_DATA: [place, temp, feels, lo, hi, cond, icon, unit.tempSym].join('|')
            });
            cb({
                ok: true,
                location: place,
                current_temp: temp + unit.tempSym,
                feels_like: feels + unit.tempSym,
                condition: cond,
                today_low: lo + unit.tempSym,
                today_high: hi + unit.tempSym,
                rain_prob_pct: Array.isArray(d.precipitation_probability_max) ? d.precipitation_probability_max[0] : 0
            });
        });
    }

    if (typeof args.latitude === 'number' && typeof args.longitude === 'number') {
        finishWithCoords(args.latitude, args.longitude, args.location_name || '');
        return true;
    }
    if (args.location_name) {
        geocodeCity(args.location_name, opts, function(err, hit) {
            if (err || !hit) { cb({ ok: false, error: 'location_not_found' }); return; }
            finishWithCoords(hit.lat, hit.lon, hit.label);
        });
        return true;
    }
    var loc = location.getFresh();
    if (!loc) {
        cb({ ok: false, error: 'location_unavailable' });
        return true;
    }
    finishWithCoords(loc.lat, loc.lon, '');
    return true;
}

exports.DECLARATIONS = DECLARATIONS;
exports.execute = execute;
