'use strict';

// Clay client-side script: renders built-in WAV forensic player/download + diagnostics report.
module.exports = function() {
    var clayConfig = this;

    function esc(s) {
        return String(s === undefined || s === null ? '' : s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function renderForensicAndDiag() {
        var meta = (clayConfig.meta && clayConfig.meta.userData) || {};
        var fItem = clayConfig.getItemById('FORENSIC_VIEWER');
        if (fItem && fItem.$element) {
            var fp = meta.forensic;
            if (fp && fp.latest && fp.latest.meta) {
                var m = fp.latest.meta;
                var html = '<div style="font-size:12px;line-height:1.45;word-break:break-all;">' +
                    '<strong>最新取证 WAV (Round #' + esc(m.round) + ')</strong><br>' +
                    'codec=' + esc(m.codec) + ' | wav=' + esc(m.wavMs) + 'ms / wall=' + esc(m.wallMs) + 'ms (ratio ' + esc(m.ratio) + ')<br>' +
                    'rx=' + esc(m.rxChunks) + '/' + esc(m.expectedChunks) + ' drop=' + esc(m.watchDropped) +
                    ' miss=' + esc((m.missingSeqs || []).length) + ' crcErr=' + esc(m.crcErrors) + '<br>' +
                    'rms=' + esc(m.rmsDb) + 'dBFS peak=' + esc(m.peak) + ' clip=' + esc(m.clippedSamples) + ' snr=' + esc(m.snrDb) + 'dB<br>' +
                    'result=' + esc(m.transcript || m.error || '(pending)') + '<br>';
                if (fp.latest.wavBase64) {
                    var dataUri = 'data:audio/wav;base64,' + fp.latest.wavBase64;
                    var fname = 'mica-r' + esc(m.round) + '.wav';
                    html += '<audio controls style="width:100%;margin:8px 0;" src="' + dataUri + '"></audio>' +
                        '<a download="' + fname + '" href="' + dataUri + '" ' +
                        'style="display:inline-block;padding:6px 12px;background:#222;color:#fff;border-radius:4px;text-decoration:none;">' +
                        '下载真实 WAV (' + esc(fp.latest.wavBytesLen) + ' B)</a>';
                }
                html += '</div>';
                fItem.$element[0].innerHTML = html;
            }
        }

        var dItem = clayConfig.getItemById('DIAG_VIEWER');
        if (dItem && dItem.$element) {
            var report = meta.diagnosticsReport || '';
            if (report) {
                dItem.$element[0].innerHTML =
                    '<pre style="font-size:11px;white-space:pre-wrap;word-break:break-all;max-height:240px;overflow:auto;background:#111;color:#eee;padding:8px;border-radius:4px;">' +
                    esc(report) + '</pre>';
            }
        }
    }

    clayConfig.on(clayConfig.EVENTS.AFTER_BUILD, function() {
        renderForensicAndDiag();
    });
};
