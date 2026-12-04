'use strict';

// Data-driven Clay UI controller for Mica v0.4.0.
// Presets are injected from core/presets.js via clay.meta.userData (single source of truth).
module.exports = function() {
    var clayConfig = this;

    var EN_LABELS = {
        H_AI: '1. AI Brain',
        H_STT: '2. Speech-to-Text (STT)',
        H_WATCH: '3. Watch Experience',
        H_TOOLS: '4. Memory, Forensics & Diagnostics',
        llm_provider: 'AI Provider',
        llm_openai_service: 'OpenAI-Compatible Preset',
        llm_gemini_key: 'Gemini API Key',
        llm_gemini_model: 'Gemini Model',
        llm_openai_key: 'API Key (OpenAI-Compatible)',
        llm_openai_base_url: 'Base URL (Custom/Local)',
        llm_openai_model: 'Model Name',
        llm_claude_key: 'Claude API Key',
        llm_claude_model: 'Claude Model',
        reply_lang: 'AI Reply Language',
        unit_pref: 'Units',
        stt_provider: 'STT Provider',
        stt_api_key: 'STT API Key',
        stt_base_url: 'STT Base URL (optional)',
        stt_model: 'STT Model (optional)',
        stt_language: 'Transcription Language',
        stt_prompt: 'Custom Hotwords (blank recommended)',
        stt_codec_ulaw: 'Experimental HD Codec (8kHz u-law)',
        backlight_mode: 'Backlight Mode',
        backlight_color: 'Backlight Color',
        theme_color: 'Theme Accent',
        idle_exit_sec: 'Idle Auto-Exit',
        quick_launch: 'Quick Launch',
        alarm_vibe: 'Alarm Vibration',
        timer_vibe: 'Timer Vibration',
        quiet_listen: 'Quiet Time While Listening',
        confirm_transcripts: 'Confirm System Dictation',
        show_tools: 'Show Advanced & Forensic Tools',
        user_memory: 'Assistant Memory',
        location_enabled: 'Allow Location (Local Weather)',
        forensic_enabled: 'WAV Forensic Capture (last 3)',
        forensic_upload_url: 'LAN Forensic Upload URL',
        diag_enabled: 'Diagnostics Log',
        clear_diag: 'Clear Diagnostics on Save'
    };

    var ADVANCED_TOGGLE_IDS = [
        'user_memory', 'location_enabled', 'forensic_enabled', 'forensic_upload_url',
        'diag_enabled', 'clear_diag'
    ];

    function esc(s) {
        return String(s === undefined || s === null ? '' : s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function getVal(id, fallback) {
        var it = clayConfig.getItemById(id);
        return it && typeof it.get === 'function' ? it.get() : fallback;
    }

    function setVis(id, visible) {
        var it = clayConfig.getItemById(id);
        if (!it) return;
        if (visible && typeof it.show === 'function') it.show();
        else if (!visible && typeof it.hide === 'function') it.hide();
    }

    function setHtml(item, html) {
        if (!item) return;
        if (typeof item.set === 'function') {
            item.set(html);
        } else if (item.$element && item.$element[0]) {
            item.$element[0].innerHTML = html;
        }
    }

    function isZh() {
        return String(getVal('ui_lang', '1')) !== '0';
    }

    function base64ToBytes(b64) {
        if (typeof atob === 'function') {
            var bin = atob(b64);
            var arr = new Uint8Array(bin.length);
            for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
            return arr;
        }
        return null;
    }

    function utf8ToBase64(str) {
        if (typeof btoa !== 'function') return '';
        try {
            return btoa(unescape(encodeURIComponent(str)));
        } catch (e) {
            return '';
        }
    }

    function setStatus(id, msg, isErr) {
        if (typeof document === 'undefined') return;
        var el = document.getElementById(id);
        if (!el) return;
        el.style.color = isErr ? '#c00' : '#137333';
        el.textContent = msg;
    }

    function fallbackCopy(text) {
        if (typeof document === 'undefined') return false;
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.top = '0';
        ta.style.left = '0';
        ta.style.opacity = '0.01';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        try { ta.setSelectionRange(0, text.length); } catch (e) {}
        var ok = false;
        try { ok = !!document.execCommand('copy'); } catch (e) {}
        document.body.removeChild(ta);
        return ok;
    }

    function copyText(text, onDone) {
        try {
            if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(text).then(function() {
                    if (onDone) onDone(true);
                }, function() {
                    if (onDone) onDone(fallbackCopy(text));
                });
                return;
            }
        } catch (e) {}
        if (onDone) onDone(fallbackCopy(text));
    }

    function updateVisibility() {
        var meta = (clayConfig.meta && clayConfig.meta.userData) || {};
        var llm = String(getVal('llm_provider', 'gemini'));
        var oaSvc = String(getVal('llm_openai_service', 'deepseek'));
        var needCustomOa = (oaSvc === 'custom' || oaSvc === 'ollama' || oaSvc === 'lmstudio');

        setVis('llm_gemini_key', llm === 'gemini');
        setVis('llm_gemini_model', llm === 'gemini');
        setVis('llm_openai_service', llm === 'openai');
        setVis('llm_openai_key', llm === 'openai');
        setVis('llm_openai_base_url', llm === 'openai' && needCustomOa);
        setVis('llm_openai_model', llm === 'openai');
        setVis('llm_claude_key', llm === 'claude');
        setVis('llm_claude_model', llm === 'claude');

        var sttProv = String(getVal('stt_provider', 'siliconflow'));
        var showTools = !!getVal('show_tools', false);
        setVis('stt_base_url', sttProv === 'custom' || showTools);
        setVis('stt_model', sttProv === 'custom' || showTools);

        for (var i = 0; i < ADVANCED_TOGGLE_IDS.length; i++) {
            setVis(ADVANCED_TOGGLE_IDS[i], showTools);
        }

        // Always reveal Forensic & Diagnostics viewers when enabled OR when persisted data exists,
        // so real-device users never have to hunt for a collapsed toggle to export WAVs or logs.
        var hasForensic = !!(meta.forensic && meta.forensic.count > 0);
        var hasDiag = !!(meta.diagnosticsReport && meta.diagnosticsReport !== '(no diagnostic events)');
        setVis('FORENSIC_VIEWER', showTools || !!getVal('forensic_enabled', false) || hasForensic);
        setVis('DIAG_VIEWER', showTools || !!getVal('diag_enabled', false) || hasDiag);
    }

    function updateSttBanner() {
        var banner = clayConfig.getItemById('STT_STATUS_BANNER');
        if (!banner) return;
        var sttProv = String(getVal('stt_provider', 'siliconflow'));
        var sttKey = String(getVal('stt_api_key', '')).replace(/^\s+|\s+$/g, '');
        var sttUrl = String(getVal('stt_base_url', '')).replace(/^\s+|\s+$/g, '');
        var gemKey = String(getVal('llm_gemini_key', '')).replace(/^\s+|\s+$/g, '');
        var llmProv = String(getVal('llm_provider', 'gemini'));

        var ready = false;
        if (sttProv === 'custom') {
            ready = sttUrl.length > 0;
        } else if (sttProv === 'gemini') {
            ready = sttKey.length > 0 || (llmProv === 'gemini' && gemKey.length > 0);
        } else {
            ready = sttKey.length > 0;
        }
        var zh = isZh();
        var badge = ready
            ? (zh ? '● 已启用手表直录 STT（' + sttProv + '）' : '● Watch Mic STT Ready (' + sttProv + ')')
            : (zh ? '○ 未配置 STT，将自动回退系统听写' : '○ STT unconfigured — using System Dictation');
        setHtml(banner, '<div style="padding:6px 8px;border-radius:4px;font-weight:bold;background:' +
            (ready ? '#e6f4ea;color:#137333' : '#f1f3f4;color:#555') + ';">' + esc(badge) + '</div>');
    }

    function applyOpenAiPreset() {
        var meta = (clayConfig.meta && clayConfig.meta.userData) || {};
        var map = meta.presets && meta.presets.openai;
        if (!map) return;
        var svc = String(getVal('llm_openai_service', 'deepseek'));
        var p = map[svc];
        if (!p) return;
        var modelIt = clayConfig.getItemById('llm_openai_model');
        var urlIt = clayConfig.getItemById('llm_openai_base_url');
        if (modelIt && p.model) modelIt.set(p.model);
        if (urlIt && p.requiresCustomEndpoint && !urlIt.get() && p.baseUrl) urlIt.set(p.baseUrl);
    }

    function applyLocalization() {
        if (isZh()) return;
        var ids = Object.keys(EN_LABELS);
        for (var i = 0; i < ids.length; i++) {
            var it = clayConfig.getItemById(ids[i]);
            if (it && it.$element && it.$element[0]) {
                var lbl = it.$element[0].querySelector('.label, header, h1, h2');
                if (lbl) lbl.textContent = EN_LABELS[ids[i]];
            }
        }
    }

    function bindForensicActions(fp, zh) {
        if (typeof document === 'undefined' || !fp || !fp.latest || !fp.latest.wavBase64) return;
        var b64 = fp.latest.wavBase64;
        var m = fp.latest.meta || {};
        var fname = 'mica-r' + (m.round || 0) + '.wav';
        var bytes = base64ToBytes(b64);
        var blob = (bytes && typeof Blob !== 'undefined') ? new Blob([bytes], { type: 'audio/wav' }) : null;
        var blobUrl = (blob && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function')
            ? URL.createObjectURL(blob) : '';

        var audioEl = document.getElementById('mica-wav-audio');
        if (audioEl && blobUrl) {
            audioEl.src = blobUrl;
        }

        // 1. Explicit Play button with WebAudio fallback (reliable in iOS WKWebView & Android WebView)
        var playBtn = document.getElementById('mica-play-wav');
        if (playBtn) {
            playBtn.addEventListener('click', function() {
                setStatus('mica-wav-status', zh ? '正在播放…' : 'Playing...', false);
                function playViaWebAudio() {
                    var AC = typeof AudioContext !== 'undefined' ? AudioContext :
                        (typeof webkitAudioContext !== 'undefined' ? webkitAudioContext : null);
                    if (!AC || !bytes) {
                        setStatus('mica-wav-status', zh ? '当前 WebView 不支持内嵌播放，请点「分享/保存」或「复制 Base64」' : 'Inline playback unsupported; use Share or Copy Base64', true);
                        return;
                    }
                    try {
                        var ac = new AC();
                        var copyBuf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
                        ac.decodeAudioData(copyBuf, function(audioBuf) {
                            var src = ac.createBufferSource();
                            src.buffer = audioBuf;
                            src.connect(ac.destination);
                            src.start(0);
                            setStatus('mica-wav-status', zh ? '正在通过 WebAudio 播放 ✓' : 'Playing via WebAudio ✓', false);
                        }, function() {
                            setStatus('mica-wav-status', zh ? '解码失败，请导出 WAV 排查' : 'Audio decode failed; export WAV', true);
                        });
                    } catch (e) {
                        setStatus('mica-wav-status', String(e), true);
                    }
                }
                if (audioEl && typeof audioEl.play === 'function') {
                    try {
                        audioEl.currentTime = 0;
                        var pr = audioEl.play();
                        if (pr && typeof pr.then === 'function') {
                            pr.then(function() {
                                setStatus('mica-wav-status', zh ? '播放中 ✓' : 'Playing ✓', false);
                            }, function() {
                                playViaWebAudio();
                            });
                        }
                    } catch (e) {
                        playViaWebAudio();
                    }
                } else {
                    playViaWebAudio();
                }
            });
        }

        // 2. Native Share Sheet (iOS/Android) -> Blob download fallback
        var shareBtn = document.getElementById('mica-share-wav');
        if (shareBtn) {
            shareBtn.addEventListener('click', function() {
                if (blob && typeof navigator !== 'undefined' && typeof navigator.share === 'function' && typeof File !== 'undefined') {
                    try {
                        var file = new File([blob], fname, { type: 'audio/wav' });
                        if (!navigator.canShare || navigator.canShare({ files: [file] })) {
                            navigator.share({ files: [file], title: fname }).then(function() {
                                setStatus('mica-wav-status', zh ? '已调起系统分享 ✓' : 'Shared ✓', false);
                            }, function(err) {
                                if (err && err.name === 'AbortError') return;
                                triggerBlobDownload();
                            });
                            return;
                        }
                    } catch (e) {}
                }
                triggerBlobDownload();
            });
        }

        function triggerBlobDownload() {
            var href = blobUrl || ('data:audio/wav;base64,' + b64);
            try {
                var a = document.createElement('a');
                a.href = href;
                a.download = fname;
                a.style.display = 'none';
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                setStatus('mica-wav-status', zh ? '已触发下载；若手机 WebView 拦截下载，请点「复制 WAV Base64」或「上传到局域网」' : 'Download triggered; if WebView blocks downloads, use Copy Base64 or LAN Upload', false);
            } catch (e) {
                setStatus('mica-wav-status', zh ? '下载受限，请用「复制 WAV Base64」或「上传到局域网」' : 'Download blocked; use Copy Base64 or LAN Upload', true);
            }
        }

        // 3. Copy WAV Base64 + reveal selectable textarea (100% WebView-proof)
        var copyWavBtn = document.getElementById('mica-copy-wav');
        var wavBox = document.getElementById('mica-wav-b64');
        if (copyWavBtn) {
            copyWavBtn.addEventListener('click', function() {
                if (wavBox) {
                    wavBox.style.display = 'block';
                    wavBox.value = b64;
                    wavBox.focus();
                    wavBox.select();
                }
                copyText(b64, function(ok) {
                    setStatus('mica-wav-status',
                        ok ? (zh ? '已复制 WAV Base64（' + b64.length + ' 字符）✓' : 'Copied WAV Base64 ✓')
                           : (zh ? '已展开 Base64 文本框，请全选复制' : 'Base64 box opened; select all & copy'),
                        !ok);
                });
            });
        }

        // 4. On-demand LAN upload straight from Settings page
        var upBtn = document.getElementById('mica-upload-wav');
        if (upBtn) {
            upBtn.addEventListener('click', function() {
                var url = String(getVal('forensic_upload_url', '') || '').replace(/^\s+|\s+$/g, '');
                if (!url) {
                    setStatus('mica-wav-status', zh ? '请先在上方填写「局域网取证上报地址」（如 http://192.168.x.x:8787/mica-wav）' : 'Enter LAN Forensic Upload URL above first', true);
                    return;
                }
                if (!bytes || typeof XMLHttpRequest === 'undefined') {
                    setStatus('mica-wav-status', zh ? '无法构造上传请求' : 'Upload unavailable', true);
                    return;
                }
                setStatus('mica-wav-status', zh ? '正在上传到 ' + url + ' …' : 'Uploading...', false);
                var xhr = new XMLHttpRequest();
                xhr.open('POST', url, true);
                xhr.timeout = 8000;
                xhr.setRequestHeader('Content-Type', 'audio/wav');
                var metaB64 = utf8ToBase64(JSON.stringify(m));
                if (metaB64) xhr.setRequestHeader('X-Mica-Meta', metaB64);
                xhr.onload = function() {
                    if (xhr.status >= 200 && xhr.status < 300) {
                        setStatus('mica-wav-status', zh ? '已上传到电脑 ✓ (' + bytes.length + ' B)' : 'Uploaded to LAN receiver ✓', false);
                    } else {
                        setStatus('mica-wav-status', (zh ? '上传失败 HTTP ' : 'Upload failed HTTP ') + xhr.status, true);
                    }
                };
                xhr.onerror = function() {
                    setStatus('mica-wav-status', zh ? '连接失败：请确认电脑已启动 forensic_receiver.py 且与手机同局域网' : 'Connection failed; check LAN receiver', true);
                };
                xhr.ontimeout = function() {
                    setStatus('mica-wav-status', zh ? '上传超时（8s）' : 'Upload timed out', true);
                };
                xhr.send(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
            });
        }
    }

    function renderForensicAndDiag() {
        var meta = (clayConfig.meta && clayConfig.meta.userData) || {};
        var zh = isZh();
        var fItem = clayConfig.getItemById('FORENSIC_VIEWER');
        if (fItem) {
            var fp = meta.forensic;
            if (fp && fp.latest && fp.latest.meta) {
                var m = fp.latest.meta;
                var spTxt = (m.speechPct !== undefined) ? (' sp=' + esc(m.speechPct) + '%') : '';
                var provTxt = m.provider ? (' | ' + esc(m.provider) + (m.model ? '/' + esc(m.model) : '')) : '';
                var html = '<div style="font-size:12px;line-height:1.5;word-break:break-all;padding:8px;background:#f7f7f8;color:#111;border:1px solid #ddd;border-radius:6px;">' +
                    '<strong>' + (zh ? '最新取证 WAV' : 'Latest Forensic WAV') + ' (Round #' + esc(m.round) + ')</strong>' + provTxt + '<br>' +
                    'codec=' + esc(m.codec) + ' | wav=' + esc(m.wavMs) + 'ms / wall=' + esc(m.wallMs) + 'ms (ratio ' + esc(m.ratio) + ')<br>' +
                    'rx=' + esc(m.rxChunks) + '/' + esc(m.expectedChunks) + ' drop=' + esc(m.watchDropped) +
                    ' miss=' + esc((m.missingSeqs || []).length) + ' crcErr=' + esc(m.crcErrors) + '<br>' +
                    'rms=' + esc(m.rmsDb) + 'dBFS peak=' + esc(m.peak) + ' clip=' + esc(m.clippedSamples) +
                    ' snr=' + esc(m.snrDb) + 'dB' + spTxt + '<br>' +
                    'result=' + esc(m.transcript || m.error || '(pending)') + '<br>';
                if (fp.latest.wavBase64) {
                    var dataUri = 'data:audio/wav;base64,' + fp.latest.wavBase64;
                    html += '<audio id="mica-wav-audio" controls preload="auto" style="width:100%;margin:8px 0;" src="' + dataUri + '"></audio>' +
                        '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:4px;">' +
                        '<button type="button" id="mica-play-wav" style="padding:6px 10px;background:#137333;color:#fff;border:none;border-radius:4px;font-size:12px;cursor:pointer;">' +
                        (zh ? '▶ 播放 WAV' : '▶ Play WAV') + '</button>' +
                        '<button type="button" id="mica-share-wav" style="padding:6px 10px;background:#1a73e8;color:#fff;border:none;border-radius:4px;font-size:12px;cursor:pointer;">' +
                        (zh ? '分享 / 保存 WAV' : 'Share / Save WAV') + ' (' + esc(fp.latest.wavBytesLen) + ' B)</button>' +
                        '<button type="button" id="mica-copy-wav" style="padding:6px 10px;background:#444;color:#fff;border:none;border-radius:4px;font-size:12px;cursor:pointer;">' +
                        (zh ? '复制 WAV Base64' : 'Copy WAV Base64') + '</button>' +
                        '<button type="button" id="mica-upload-wav" style="padding:6px 10px;background:#6b46c1;color:#fff;border:none;border-radius:4px;font-size:12px;cursor:pointer;">' +
                        (zh ? '上传到局域网' : 'Upload to LAN') + '</button>' +
                        '</div>' +
                        '<div id="mica-wav-status" style="margin-top:6px;font-size:11px;min-height:14px;"></div>' +
                        '<textarea id="mica-wav-b64" readonly rows="3" style="display:none;width:100%;box-sizing:border-box;margin-top:4px;font-family:monospace;font-size:10px;background:#111;color:#eee;padding:4px;"></textarea>';
                } else {
                    html += '<div style="margin-top:6px;color:#b00;">' +
                        (zh ? 'WAV 超过内嵌体积上限（>8秒），请配置上方局域网取证上报地址自动导出完整文件。' : 'WAV exceeded inline limit (>8s); configure LAN Forensic Upload URL.') +
                        '</div>';
                }
                if (fp.history && fp.history.length > 1) {
                    html += '<div style="margin-top:8px;padding-top:6px;border-top:1px solid #ddd;font-size:11px;color:#444;"><strong>' +
                        (zh ? '最近 3 轮摘要：' : 'Last 3 rounds:') + '</strong><br>';
                    for (var hi = fp.history.length - 1; hi >= 0; hi--) {
                        var hm = fp.history[hi];
                        html += '#' + esc(hm.round) + ' ' + esc(hm.wavMs) + 'ms rms=' + esc(hm.rmsDb) +
                            ' peak=' + esc(hm.peak) + ' miss=' + esc((hm.missingSeqs || []).length) +
                            ' → ' + esc(hm.transcript || hm.error || '-') + '<br>';
                    }
                    html += '</div>';
                }
                html += '</div>';
                setHtml(fItem, html);
                bindForensicActions(fp, zh);
            } else {
                setHtml(fItem, '<div style="font-size:12px;color:#666;padding:6px 0;">' +
                    (zh ? '开启「录音取证模式」并录音后，重新打开设置页即可在此播放、分享保存、复制 Base64 或上传到局域网。' :
                          'Enable WAV Forensic Capture and record once, then reopen Settings to play, share, copy Base64, or upload the WAV.') +
                    '</div>');
            }
        }

        var dItem = clayConfig.getItemById('DIAG_VIEWER');
        if (dItem) {
            var report = meta.diagnosticsReport || '';
            if (report && report !== '(no diagnostic events)') {
                var diagHtml = '<div style="font-size:12px;">' +
                    '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:6px;">' +
                    '<button type="button" id="mica-copy-diag" ' +
                    'style="padding:6px 12px;background:#1a73e8;color:#fff;border:none;border-radius:4px;font-size:12px;font-weight:bold;cursor:pointer;">' +
                    (zh ? '一键复制全部日志' : 'Copy All Logs') + '</button>' +
                    '<button type="button" id="mica-share-diag" ' +
                    'style="padding:6px 10px;background:#333;color:#fff;border:none;border-radius:4px;font-size:12px;cursor:pointer;">' +
                    (zh ? '分享 / 导出日志' : 'Share / Export Logs') + '</button>' +
                    '</div>' +
                    '<div id="mica-diag-status" style="margin-bottom:4px;font-size:11px;min-height:14px;"></div>' +
                    '<textarea id="mica-diag-box" readonly rows="10" ' +
                    'style="width:100%;box-sizing:border-box;font-family:monospace;font-size:11px;line-height:1.4;background:#111;color:#eee;padding:8px;border:1px solid #333;border-radius:4px;resize:vertical;">' +
                    esc(report) + '</textarea></div>';
                setHtml(dItem, diagHtml);
            } else {
                setHtml(dItem, '<div style="font-size:12px;color:#666;">' +
                    (zh ? '暂无诊断日志（开启上方「诊断日志」后将自动记录）。' : 'No diagnostic events yet.') + '</div>');
            }
        }

        if (typeof document !== 'undefined') {
            var copyDiagBtn = document.getElementById('mica-copy-diag');
            if (copyDiagBtn && meta.diagnosticsReport) {
                copyDiagBtn.addEventListener('click', function() {
                    var box = document.getElementById('mica-diag-box');
                    if (box && typeof box.select === 'function') {
                        box.focus();
                        box.select();
                    }
                    copyText(meta.diagnosticsReport, function(ok) {
                        setStatus('mica-diag-status',
                            ok ? (zh ? '已复制全部日志 ✓' : 'Copied all logs ✓')
                               : (zh ? '已选中下方日志框，请长按复制' : 'Log box selected; tap Copy'),
                            !ok);
                    });
                });
            }
            var shareDiagBtn = document.getElementById('mica-share-diag');
            if (shareDiagBtn && meta.diagnosticsReport) {
                shareDiagBtn.addEventListener('click', function() {
                    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
                        navigator.share({ title: 'Mica Diagnostics', text: meta.diagnosticsReport }).then(function() {
                            setStatus('mica-diag-status', zh ? '已调起系统分享 ✓' : 'Shared ✓', false);
                        }, function() {});
                        return;
                    }
                    copyText(meta.diagnosticsReport, function(ok) {
                        setStatus('mica-diag-status',
                            ok ? (zh ? '当前 WebView 不支持分享，已自动复制到剪贴板 ✓' : 'Share unavailable; copied to clipboard ✓')
                               : (zh ? '请全选下方日志框复制' : 'Select log box below to copy'),
                            !ok);
                    });
                });
            }
        }
    }

    clayConfig.on(clayConfig.EVENTS.AFTER_BUILD, function() {
        applyLocalization();
        updateVisibility();
        updateSttBanner();
        renderForensicAndDiag();

        var watchIds = [
            'llm_provider', 'llm_openai_service', 'stt_provider', 'stt_api_key',
            'stt_base_url', 'llm_gemini_key', 'show_tools', 'forensic_enabled',
            'diag_enabled', 'ui_lang'
        ];
        for (var i = 0; i < watchIds.length; i++) {
            (function(id) {
                var it = clayConfig.getItemById(id);
                if (it && typeof it.on === 'function') {
                    it.on('change', function() {
                        if (id === 'llm_openai_service') applyOpenAiPreset();
                        updateVisibility();
                        updateSttBanner();
                    });
                }
            })(watchIds[i]);
        }
    });
};
