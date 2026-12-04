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

    var ADVANCED_IDS = [
        'user_memory', 'location_enabled', 'forensic_enabled', 'forensic_upload_url',
        'diag_enabled', 'clear_diag', 'FORENSIC_VIEWER', 'DIAG_VIEWER'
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

    function isZh() {
        return String(getVal('ui_lang', '1')) !== '0';
    }

    function updateVisibility() {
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

        var sttProv = String(getVal('stt_provider', 'custom'));
        setVis('stt_base_url', sttProv === 'custom' || !!getVal('show_tools', false));
        setVis('stt_model', sttProv === 'custom' || !!getVal('show_tools', false));

        var showTools = !!getVal('show_tools', false);
        for (var i = 0; i < ADVANCED_IDS.length; i++) {
            setVis(ADVANCED_IDS[i], showTools);
        }
    }

    function updateSttBanner() {
        var banner = clayConfig.getItemById('STT_STATUS_BANNER');
        if (!banner || !banner.$element) return;
        var sttProv = String(getVal('stt_provider', 'custom'));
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
        banner.$element[0].innerHTML = '<div style="padding:6px 8px;border-radius:4px;font-weight:bold;background:' +
            (ready ? '#e6f4ea;color:#137333' : '#f1f3f4;color:#555') + ';">' + esc(badge) + '</div>';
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
        applyLocalization();
        updateVisibility();
        updateSttBanner();
        renderForensicAndDiag();

        var watchIds = ['llm_provider', 'llm_openai_service', 'stt_provider', 'stt_api_key', 'stt_base_url', 'llm_gemini_key', 'show_tools', 'ui_lang'];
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
