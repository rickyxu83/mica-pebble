'use strict';

var store = require('../core/store');
var config = require('../core/config');
var i18n = require('../core/i18n');
var http = require('../core/http');
var location = require('./location');

var CACHE_KEY = 'mica.weather';
var CACHE_TTL_MS = 30 * 60 * 1000;

var WMO_ZH = {
    0: '晴', 1: '大部晴朗', 2: '多云', 3: '阴',
    45: '雾', 48: '冻雾', 51: '毛毛雨', 53: '小雨', 55: '中雨',
    61: '小雨', 63: '中雨', 65: '大雨', 66: '冻雨', 67: '大冻雨',
    71: '小雪', 73: '中雪', 75: '大雪', 77: '雪粒',
    80: '阵雨', 81: '中阵雨', 82: '大阵雨', 85: '阵雪', 86: '大阵雪',
    95: '雷阵雨', 96: '雷雨伴冰雹', 99: '强雷暴冰雹'
};

var WMO_EN = {
    0: 'Clear', 1: 'Mostly clear', 2: 'Partly cloudy', 3: 'Overcast',
    45: 'Fog', 48: 'Rime fog', 51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle',
    61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 66: 'Freezing rain', 67: 'Heavy freezing rain',
    71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains',
    80: 'Showers', 81: 'Moderate showers', 82: 'Heavy showers', 85: 'Snow showers', 86: 'Heavy snow showers',
    95: 'Thunderstorm', 96: 'Thunderstorm + hail', 99: 'Severe thunderstorm'
};

function describeWmo(code, zh) {
    var map = zh ? WMO_ZH : WMO_EN;
    return map[code] || (zh ? '多云' : 'Cloudy');
}

function wmoToIcon(code) {
    if (code === 0 || code === 1) return 'sunny';
    if (code === 2) return 'partly_cloudy';
    if (code === 3 || code === 45 || code === 48) return 'cloudy';
    if ((code >= 51 && code <= 63) || code === 80) return 'light_rain';
    if (code === 65 || code === 66 || code === 67 || code === 81 || code === 82 || code >= 95) return 'heavy_rain';
    if (code === 71 || code === 77 || code === 85) return 'light_snow';
    if (code === 73 || code === 75 || code === 86) return 'heavy_snow';
    return 'generic';
}

function resolveUnit() {
    var pref = String(config.get('unit_pref', '') || '').toLowerCase();
    if (pref === 'imperial') return { temp: 'fahrenheit', tempSym: '°F', wind: 'mph', windSym: 'mph', key: 'imp' };
    if (pref === 'uk') return { temp: 'celsius', tempSym: '°C', wind: 'mph', windSym: 'mph', key: 'uk' };
    return { temp: 'celsius', tempSym: '°C', wind: 'kmh', windSym: 'km/h', key: 'met' };
}

function fetchForecast(lat, lon, opts, cb) {
    var unit = resolveUnit();
    var cellLat = Math.round(lat * 100) / 100;
    var cellLon = Math.round(lon * 100) / 100;
    var cached = store.getJson(CACHE_KEY, null);
    if (cached && cached.unitKey === unit.key &&
        Math.abs(cached.lat - cellLat) < 0.015 &&
        Math.abs(cached.lon - cellLon) < 0.015 &&
        (Date.now() - cached.at) < CACHE_TTL_MS &&
        cached.data) {
        cb(null, cached.data, unit);
        return;
    }

    var url = 'https://api.open-meteo.com/v1/forecast?latitude=' + encodeURIComponent(lat.toFixed(4)) +
        '&longitude=' + encodeURIComponent(lon.toFixed(4)) +
        '&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m' +
        '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max' +
        '&temperature_unit=' + unit.temp +
        '&wind_speed_unit=' + unit.wind +
        '&timezone=auto&forecast_days=3';

    http.request({
        method: 'GET',
        url: url,
        timeoutMs: 12000,
        maxAttempts: 2,
        XMLHttpRequest: opts && opts.XMLHttpRequest
    }, function(err, res) {
        if (err) {
            cb(err, null, unit);
            return;
        }
        try {
            var json = JSON.parse(res.text);
            store.setJson(CACHE_KEY, {
                at: Date.now(),
                lat: cellLat,
                lon: cellLon,
                unitKey: unit.key,
                data: json
            });
            cb(null, json, unit);
        } catch (parseErr) {
            cb(parseErr, null, unit);
        }
    });
}

function formatReport(data, unit, dayOffset) {
    var zh = i18n.isChinese();
    var idx = typeof dayOffset === 'number' && dayOffset >= 0 && dayOffset <= 2 ? dayOffset : 0;
    var cur = data && data.current;
    var daily = data && data.daily;
    if (!cur || !daily || !Array.isArray(daily.temperature_2m_max)) {
        return zh ? '暂时无法获取天气数据。' : 'Weather data unavailable.';
    }
    var hi = Math.round(daily.temperature_2m_max[idx]);
    var lo = Math.round(daily.temperature_2m_min[idx]);
    var code = idx === 0 ? cur.weather_code : daily.weather_code[idx];
    var cond = describeWmo(code, zh);
    var rainProb = Array.isArray(daily.precipitation_probability_max) ? daily.precipitation_probability_max[idx] : null;

    if (idx === 0) {
        var nowT = Math.round(cur.temperature_2m);
        var feels = Math.round(cur.apparent_temperature);
        if (zh) {
            var s = '现在 ' + cond + ' ' + nowT + unit.tempSym + '（体感 ' + feels + unit.tempSym + '）\n今日 ' + lo + '~' + hi + unit.tempSym;
            if (typeof rainProb === 'number' && rainProb > 0) s += '，降水概率 ' + rainProb + '%';
            return s;
        }
        var en = 'Now: ' + cond + ' ' + nowT + unit.tempSym + ' (feels ' + feels + unit.tempSym + ')\nToday: ' + lo + '-' + hi + unit.tempSym;
        if (typeof rainProb === 'number' && rainProb > 0) en += ', rain ' + rainProb + '%';
        return en;
    }

    var dayLabel = zh ? (idx === 1 ? '明天' : '后天') : (idx === 1 ? 'Tomorrow' : 'In 2 days');
    if (zh) {
        var line = dayLabel + ' ' + cond + ' ' + lo + '~' + hi + unit.tempSym;
        if (typeof rainProb === 'number' && rainProb > 0) line += '，降水概率 ' + rainProb + '%';
        return line;
    }
    var enLine = dayLabel + ': ' + cond + ' ' + lo + '-' + hi + unit.tempSym;
    if (typeof rainProb === 'number' && rainProb > 0) enLine += ', rain ' + rainProb + '%';
    return enLine;
}

function getLocalWeather(dayOffset, opts, cb) {
    var loc = location.getFresh();
    if (!loc) {
        location.update(function(fresh) {
            if (!fresh) {
                cb(new Error('no_location'), null);
                return;
            }
            fetchForecast(fresh.lat, fresh.lon, opts, function(err, data, unit) {
                if (err) { cb(err, null); return; }
                cb(null, { text: formatReport(data, unit, dayOffset), data: data, unit: unit });
            });
        });
        return;
    }
    fetchForecast(loc.lat, loc.lon, opts, function(err, data, unit) {
        if (err) { cb(err, null); return; }
        cb(null, { text: formatReport(data, unit, dayOffset), data: data, unit: unit });
    });
}

exports.CACHE_KEY = CACHE_KEY;
exports.describeWmo = describeWmo;
exports.wmoToIcon = wmoToIcon;
exports.resolveUnit = resolveUnit;
exports.fetchForecast = fetchForecast;
exports.formatReport = formatReport;
exports.getLocalWeather = getLocalWeather;
