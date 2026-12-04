'use strict';

var config = require('./config');

function isChinese() {
    return String(config.get('ui_lang', '1')) !== '0';
}

function primaryLanguage() {
    var reply = String(config.get('reply_lang', '') || '').replace(/^\s+|\s+$/g, '');
    if (reply) {
        var code = reply.split(/[-_]/)[0].toLowerCase();
        if (/^[a-z]{2,3}$/.test(code)) {
            return code;
        }
    }
    return isChinese() ? 'zh' : 'en';
}

exports.isChinese = isChinese;
exports.primaryLanguage = primaryLanguage;
