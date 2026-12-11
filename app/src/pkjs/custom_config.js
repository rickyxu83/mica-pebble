'use strict';

// Data-driven Clay UI controller for Mica v0.4.1.
// Pure presentation layer: zero changes to config keys, defaults, or persistence.
// Presets are injected from core/presets.js via clay.meta.userData (single source of truth).
module.exports = function() {
    var clayConfig = this;

    var EN_LABELS = {
        H_AI: 'AI Brain',
        H_STT: 'Speech-to-Text',
        H_WATCH: 'Watch Experience',
        H_TOOLS: 'Forensics & Diagnostics',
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
        stt_codec_ulaw: 'HD Codec (8kHz u-law)',
        backlight_mode: 'Backlight Mode',
        backlight_color: 'Backlight Color',
        theme_color: 'Theme Accent',
        idle_exit_sec: 'Standby Auto-Exit',
        quick_launch: 'Quick Launch',
        reminder_vibe: 'Reminder Vibration',
        ring_sound: 'Ringtone Sound',
        quiet_listen: 'Quiet Time While Listening',
        confirm_transcripts: 'Confirm System Dictation',
        show_tools: 'Expand Memory, Forensics & Logs',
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

    function injectThemeCss() {
        if (typeof document === 'undefined' || !document.head) return;
        if (document.getElementById('mica-clay-theme')) return;
        var css =
            'html,body{background:#f2f3f5 !important;color:#111827 !important;' +
            'font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Helvetica Neue",sans-serif !important;' +
            '-webkit-font-smoothing:antialiased;margin:0;padding:0 0 28px 0;}' +
            'form{max-width:520px;margin:0 auto;padding:8px 14px 20px 14px;box-sizing:border-box;}' +
            'form > .component-heading{padding:14px 4px 6px 4px !important;margin:0 !important;}' +
            'form > .component-heading h1,form > .component-heading header{' +
            'font-size:22px !important;font-weight:700 !important;letter-spacing:-0.02em;color:#111827 !important;' +
            'text-transform:none !important;margin:0 !important;}' +
            '.section{background:#ffffff !important;border:1px solid #e5e7eb !important;border-radius:14px !important;' +
            'margin:12px 0 !important;padding:4px 16px 6px 16px !important;' +
            'box-shadow:0 1px 2px rgba(17,24,39,0.04) !important;}' +
            '.section .component{border:none !important;border-bottom:1px solid #f1f3f5 !important;' +
            'padding:11px 0 !important;margin:0 !important;background:transparent !important;}' +
            '.section .component:last-child{border-bottom:none !important;}' +
            '.section .item,.section .component label{border-color:#f1f3f5 !important;}' +
            '.section .component-heading{border-bottom:1px solid #eceef2 !important;padding:12px 0 9px 0 !important;}' +
            '.section .component-heading h1,.section .component-heading h2,.section .component-heading header{' +
            'font-size:13px !important;font-weight:700 !important;letter-spacing:0.04em;color:#18181b !important;' +
            'text-transform:none !important;margin:0 !important;padding-left:9px;border-left:3px solid #18181b;}' +
            '.section .label,.component-select .label,.component-input .label,.component-toggle .label{' +
            'color:#374151 !important;font-size:14px !important;font-weight:500 !important;}' +
            '.component-select .value{color:#111827 !important;font-size:14px !important;font-weight:600 !important;}' +
            '.component-select .value:after{border-top-color:#18181b !important;}' +
            '.component-input .input{margin-top:6px !important;}' +
            '.component-input input{background:#f7f8fa !important;color:#111827 !important;' +
            'border:1px solid #e5e7eb !important;border-radius:9px !important;padding:9px 11px !important;' +
            'font-size:14px !important;box-sizing:border-box !important;}' +
            '.component-input input:focus{border-color:#18181b !important;background:#ffffff !important;outline:none !important;}' +
            '.component-toggle .graphic .slide{background:#d1d5db !important;}' +
            '.component-toggle .graphic .marker{background:#ffffff !important;box-shadow:0 1px 3px rgba(0,0,0,0.22) !important;}' +
            '.component-toggle input:checked + .graphic .slide{background:#18181b !important;}' +
            '.component-toggle input:checked + .graphic .marker{background:#ffffff !important;}' +
            '.component-text{color:#4b5563 !important;font-size:13px !important;}' +
            '.component-submit{padding:14px 0 4px 0 !important;background:transparent !important;}' +
            '.component-submit button,.component-submit input[type="submit"]{' +
            'width:100% !important;max-width:none !important;background:#18181b !important;color:#ffffff !important;' +
            'border:none !important;border-radius:12px !important;height:46px !important;line-height:46px !important;' +
            'font-size:15px !important;font-weight:600 !important;letter-spacing:0.02em;padding:0 16px !important;' +
            'box-shadow:0 2px 6px rgba(24,24,27,0.16) !important;cursor:pointer;}' +
            '.mica-pill{display:flex;align-items:center;gap:8px;padding:9px 12px;border-radius:10px;' +
            'font-size:13px;font-weight:600;line-height:1.3;}' +
            '.mica-pill-ok{background:#ecfdf5;color:#166534;border:1px solid #bbf7d0;}' +
            '.mica-pill-idle{background:#f3f4f6;color:#4b5563;border:1px solid #e5e7eb;}' +
            '.mica-dot{width:8px;height:8px;border-radius:50%;flex-shrink:0;}' +
            '.mica-card-box{background:#f8f9fa;border:1px solid #e5e7eb;border-radius:10px;padding:10px 12px;' +
            'font-size:12px;line-height:1.55;color:#1f2937;word-break:break-all;box-sizing:border-box;width:100%;}' +
            '.mica-card-box strong{color:#111827 !important;}' +
            '.mica-meta{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:#4b5563;}' +
            '.mica-btn-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:8px;width:100%;box-sizing:border-box;}' +
            '.mica-btn{display:block;width:100% !important;min-width:0 !important;max-width:none !important;margin:0 !important;' +
            'box-sizing:border-box !important;padding:8px 6px !important;border-radius:8px !important;font-size:12px !important;' +
            'font-weight:600 !important;cursor:pointer;text-align:center;border:1px solid #d1d5db !important;background:#ffffff !important;color:#111827 !important;height:auto !important;line-height:1.3 !important;}' +
            '.mica-btn-primary{background:#18181b !important;color:#ffffff !important;border-color:#18181b !important;}' +
            '.mica-btn-subtle{background:#f3f4f6 !important;color:#1f2937 !important;border-color:#e5e7eb !important;}' +
            '.mica-log-box{width:100%;box-sizing:border-box;margin-top:8px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;' +
            'font-size:11px;line-height:1.45;background:#18181b;color:#e5e7eb;padding:10px;border:none;' +
            'border-radius:9px;resize:vertical;}' +
            '.mica-model-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}' +
            '.mica-model-btn{display:inline-flex;align-items:center;gap:4px;padding:6px 11px !important;' +
            'border-radius:8px !important;font-size:12px !important;font-weight:600 !important;' +
            'text-transform:none !important;letter-spacing:0 !important;' +
            'background:#f3f4f6 !important;color:#18181b !important;border:1px solid #d1d5db !important;' +
            'cursor:pointer;width:auto !important;min-width:0 !important;height:auto !important;line-height:1.3 !important;margin:0 !important;}' +
            '.mica-model-btn:disabled{opacity:0.55;cursor:default;}' +
            '.mica-model-status{font-size:12px;color:#4b5563;line-height:1.4;flex:1;min-width:120px;}' +
            '.mica-model-panel{margin-top:8px;border:1px solid #e5e7eb;border-radius:10px;background:#f8f9fa;padding:8px;box-sizing:border-box;}' +
            '.mica-model-search{width:100%;box-sizing:border-box;padding:7px 9px;margin-bottom:6px;' +
            'border:1px solid #d1d5db;border-radius:7px;background:#ffffff;color:#111827;font-size:12px;}' +
            '.mica-model-list{max-height:210px;overflow-y:auto;-webkit-overflow-scrolling:touch;' +
            'display:flex;flex-direction:column;gap:4px;}' +
            '.mica-model-opt{display:block;width:100% !important;min-width:0 !important;margin:0 !important;' +
            'box-sizing:border-box !important;text-align:left !important;padding:7px 9px !important;' +
            'border-radius:7px !important;border:1px solid #e5e7eb !important;background:#ffffff !important;' +
            'color:#111827 !important;font-family:ui-monospace,SFMono-Regular,Menlo,monospace !important;' +
            'font-size:12px !important;font-weight:500 !important;text-transform:none !important;' +
            'letter-spacing:0 !important;cursor:pointer;height:auto !important;' +
            'line-height:1.35 !important;word-break:break-all;}' +
            '.mica-model-opt.is-selected{background:#18181b !important;color:#ffffff !important;border-color:#18181b !important;}' +
            '@media (prefers-color-scheme: dark){' +
            'html{color-scheme:dark;background:#111315 !important;color:#e5e7eb !important;}' +
            'body{background:#111315 !important;color:#e5e7eb !important;}' +
            '.section{background:#1b1e22 !important;border-color:#343a40 !important;box-shadow:none !important;}' +
            '.section .component,.section .item,.section .component label,.section .component-heading{border-color:#343a40 !important;}' +
            'form > .component-heading h1,form > .component-heading header,.section .component-heading h1,.section .component-heading h2,.section .component-heading header{color:#f3f4f6 !important;border-left-color:#9ca3af !important;}' +
            '.section .label,.component-select .label,.component-input .label,.component-toggle .label,.component-select .value{color:#e5e7eb !important;}' +
            '.component-select .value:after{border-top-color:#d1d5db !important;}' +
            '.component-input input,.component-input textarea,.component-select select,textarea,select,input{color:#f3f4f6 !important;background:#25292e !important;border-color:#4b5563 !important;}' +
            '::placeholder{color:#9ca3af !important;}' +
            '.component-text,.mica-meta,.mica-model-status{color:#aab2bc !important;}' +
            '.mica-card-box,.mica-model-panel{background:#181b1f !important;border-color:#3b424a !important;color:#e5e7eb !important;}' +
            '.mica-card-box strong{color:#f3f4f6 !important;}' +
            '.mica-pill-idle{background:#25292e !important;color:#d1d5db !important;border-color:#4b5563 !important;}' +
            '.mica-pill-ok{background:#123626 !important;color:#86efac !important;border-color:#166534 !important;}' +
            '.mica-btn,.mica-model-btn,.mica-model-opt{background:#25292e !important;color:#e5e7eb !important;border-color:#4b5563 !important;}' +
            '.mica-btn-subtle{background:#25292e !important;color:#e5e7eb !important;border-color:#4b5563 !important;}' +
            '.component-submit button,.component-submit input[type="submit"],.mica-btn-primary,.mica-model-opt.is-selected{background:#d1d5db !important;color:#111827 !important;border-color:#d1d5db !important;}' +
            '.component-toggle input:checked + .graphic .slide{background:#d1d5db !important;}' +
            '.mica-model-search{background:#25292e !important;color:#f3f4f6 !important;border-color:#4b5563 !important;}' +
            '}';
        var st = document.createElement('style');
        st.id = 'mica-clay-theme';
        st.textContent = css;
        document.head.appendChild(st);
    }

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
        el.style.color = isErr ? '#b91c1c' : '#166534';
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

    var s_fetchedModels = [];
    var s_fetchingModels = false;

    function trimStr(s) {
        return String(s === undefined || s === null ? '' : s).replace(/^\s+|\s+$/g, '');
    }

    function getActiveModelItemId() {
        var llm = String(getVal('llm_provider', 'gemini'));
        if (llm === 'openai') return 'llm_openai_model';
        if (llm === 'claude') return 'llm_claude_model';
        return 'llm_gemini_model';
    }

    function buildModelListReq() {
        var meta = (clayConfig.meta && clayConfig.meta.userData) || {};
        var openaiMap = (meta.presets && meta.presets.openai) || {};
        var llmDefs = (meta.presets && meta.presets.llmDefaults) || {};
        var provider = trimStr(getVal('llm_provider', 'gemini')).toLowerCase() || 'gemini';

        if (provider === 'gemini') {
            var gKey = trimStr(getVal('llm_gemini_key', ''));
            if (!gKey) return { error: 'missing_key' };
            var gBase = trimStr((llmDefs.gemini && llmDefs.gemini.baseUrl) || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
            return {
                error: null,
                provider: 'gemini',
                url: gBase + '/models?key=' + encodeURIComponent(gKey) + '&pageSize=100',
                headers: {}
            };
        }

        if (provider === 'claude') {
            var cKey = trimStr(getVal('llm_claude_key', ''));
            if (!cKey) return { error: 'missing_key' };
            var cBase = trimStr((llmDefs.claude && llmDefs.claude.baseUrl) || 'https://api.anthropic.com/v1/messages')
                .replace(/\/+$/, '').replace(/\/messages$/i, '');
            return {
                error: null,
                provider: 'claude',
                url: cBase + '/models',
                headers: {
                    'x-api-key': cKey,
                    'anthropic-version': '2023-06-01',
                    'anthropic-dangerous-direct-browser-access': 'true'
                }
            };
        }

        var svcKey = trimStr(getVal('llm_openai_service', 'deepseek')).toLowerCase() || 'deepseek';
        var svc = openaiMap[svcKey] || { baseUrl: '', requiresCustomEndpoint: (svcKey === 'custom' || svcKey === 'ollama' || svcKey === 'lmstudio') };
        var oaKey = trimStr(getVal('llm_openai_key', ''));
        var allowBlankKey = !!svc.requiresCustomEndpoint;
        if (!oaKey && !allowBlankKey) return { error: 'missing_key' };
        var customUrl = trimStr(getVal('llm_openai_base_url', ''));
        var effBase = (allowBlankKey && customUrl) ? customUrl : (customUrl || trimStr(svc.baseUrl));
        if (!effBase) return { error: 'missing_base_url' };
        var cleanBase = effBase.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
        var url = /\/models$/i.test(cleanBase) ? cleanBase : (cleanBase + '/models');
        var headers = {};
        if (oaKey) headers.Authorization = 'Bearer ' + oaKey;
        return { error: null, provider: 'openai', url: url, headers: headers };
    }

    function parseModelListResp(provider, rawText) {
        var json;
        try {
            json = JSON.parse(String(rawText || ''));
        } catch (e) {
            return { error: 'invalid_json', models: [] };
        }
        if (!json || typeof json !== 'object') return { error: 'invalid_json', models: [] };
        var models = [];
        var seen = {};
        function addId(id) {
            var c = trimStr(id);
            if (!c || seen[c]) return;
            seen[c] = true;
            models.push(c);
        }
        if (provider === 'gemini') {
            if (!Array.isArray(json.models)) return { error: 'unexpected_schema', models: [] };
            for (var i = 0; i < json.models.length; i++) {
                var gm = json.models[i];
                if (!gm || typeof gm.name !== 'string') continue;
                var m = gm.supportedGenerationMethods;
                if (!Array.isArray(m) || m.indexOf('generateContent') < 0) continue;
                addId(gm.name.replace(/^models\//, ''));
            }
        } else {
            if (!Array.isArray(json.data)) return { error: 'unexpected_schema', models: [] };
            for (var j = 0; j < json.data.length; j++) {
                var it = json.data[j];
                if (it && typeof it.id === 'string') addId(it.id);
            }
        }
        if (models.length === 0) return { error: 'empty_list', models: [] };
        return { error: null, models: models };
    }

    function renderModelOptions(filterText) {
        if (typeof document === 'undefined') return;
        var listEl = document.getElementById('mica-model-list');
        if (!listEl) return;
        var q = trimStr(filterText).toLowerCase();
        var curModel = trimStr(getVal(getActiveModelItemId(), ''));
        var html = '';
        var shown = 0;
        for (var i = 0; i < s_fetchedModels.length; i++) {
            var id = s_fetchedModels[i];
            if (q && id.toLowerCase().indexOf(q) < 0) continue;
            var selCls = (id === curModel) ? ' is-selected' : '';
            html += '<button type="button" class="mica-model-opt' + selCls + '" data-model-id="' + esc(id) + '">' + esc(id) + '</button>';
            shown++;
        }
        if (shown === 0) {
            html = '<div style="font-size:12px;color:#6b7280;padding:6px 4px;">' +
                (isZh() ? '无匹配模型，可直接在上方手动输入' : 'No matching models; type manually above') + '</div>';
        }
        listEl.innerHTML = html;
        var btns = listEl.querySelectorAll('.mica-model-opt');
        for (var b = 0; b < btns.length; b++) {
            (function(btn) {
                btn.addEventListener('click', function() {
                    var picked = btn.getAttribute('data-model-id');
                    if (!picked) return;
                    var target = clayConfig.getItemById(getActiveModelItemId());
                    if (target && typeof target.set === 'function') {
                        target.set(picked);
                    }
                    setStatus('mica-model-status', (isZh() ? '已填入：' : 'Selected: ') + picked, false);
                    var searchEl = document.getElementById('mica-model-search');
                    renderModelOptions(searchEl ? searchEl.value : '');
                });
            })(btns[b]);
        }
    }

    function fetchModelList() {
        if (s_fetchingModels) return;
        var zh = isZh();
        var req = buildModelListReq();
        if (req.error === 'missing_key') {
            setStatus('mica-model-status', zh ? '请先填写 API 密钥' : 'Enter API key first', true);
            return;
        }
        if (req.error === 'missing_base_url') {
            setStatus('mica-model-status', zh ? '请先填写 API 地址' : 'Enter Base URL first', true);
            return;
        }
        if (typeof XMLHttpRequest === 'undefined') {
            setStatus('mica-model-status', zh ? '当前环境不支持网络请求' : 'Network request unavailable', true);
            return;
        }

        s_fetchingModels = true;
        var btn = (typeof document !== 'undefined') ? document.getElementById('mica-fetch-models') : null;
        if (btn) {
            btn.disabled = true;
            btn.textContent = zh ? '拉取中…' : 'Loading…';
        }
        setStatus('mica-model-status', zh ? '正在查询可用模型…' : 'Fetching models…', false);

        var xhr = new XMLHttpRequest();
        var done = false;
        function finishBtn() {
            s_fetchingModels = false;
            if (btn) {
                btn.disabled = false;
                btn.textContent = zh ? '↻ 刷新列表' : '↻ Refresh List';
            }
        }
        var timer = setTimeout(function() {
            if (done) return;
            done = true;
            try { xhr.abort(); } catch (e) {}
            finishBtn();
            setStatus('mica-model-status', zh ? '请求超时，可继续手动输入模型名' : 'Request timed out; manual input still works', true);
        }, 12000);

        try {
            xhr.open('GET', req.url, true);
            xhr.timeout = 12000;
            var hKeys = Object.keys(req.headers || {});
            for (var i = 0; i < hKeys.length; i++) {
                xhr.setRequestHeader(hKeys[i], req.headers[hKeys[i]]);
            }
        } catch (openErr) {
            clearTimeout(timer);
            done = true;
            finishBtn();
            setStatus('mica-model-status', zh ? '请求地址无效' : 'Invalid endpoint URL', true);
            return;
        }

        xhr.onload = function() {
            if (done) return;
            done = true;
            clearTimeout(timer);
            finishBtn();
            if (xhr.status === 401 || xhr.status === 403) {
                setStatus('mica-model-status', zh ? '鉴权失败 (' + xhr.status + ')，请检查 API 密钥' : 'Auth failed (' + xhr.status + '); check API key', true);
                return;
            }
            if (xhr.status === 404 || xhr.status === 405) {
                setStatus('mica-model-status', zh ? '该端点不支持 /models，请手动输入' : 'Endpoint lacks /models; enter manually', true);
                return;
            }
            if (xhr.status < 200 || xhr.status >= 300) {
                setStatus('mica-model-status', (zh ? '拉取失败 HTTP ' : 'Fetch failed HTTP ') + xhr.status, true);
                return;
            }
            var parsed = parseModelListResp(req.provider, xhr.responseText);
            if (parsed.error) {
                setStatus('mica-model-status', zh ? '未返回可用模型列表，可手动输入' : 'No compatible models returned; enter manually', true);
                return;
            }
            s_fetchedModels = parsed.models;
            setStatus('mica-model-status', zh ? ('已获取 ' + s_fetchedModels.length + ' 个模型，点选填入') : (s_fetchedModels.length + ' models loaded; tap to fill'), false);
            if (typeof document !== 'undefined') {
                var panel = document.getElementById('mica-model-panel');
                var search = document.getElementById('mica-model-search');
                if (panel) panel.style.display = 'block';
                if (search) {
                    search.value = '';
                    search.style.display = s_fetchedModels.length > 10 ? 'block' : 'none';
                }
            }
            renderModelOptions('');
        };

        xhr.onerror = function() {
            if (done) return;
            done = true;
            clearTimeout(timer);
            finishBtn();
            setStatus('mica-model-status', zh ? '网络失败或接口不支持跨域 /models，请手动输入' : 'Network/CORS error; manual input still works', true);
        };

        xhr.ontimeout = function() {
            if (done) return;
            done = true;
            clearTimeout(timer);
            finishBtn();
            setStatus('mica-model-status', zh ? '请求超时，可继续手动输入模型名' : 'Request timed out; enter manually', true);
        };

        try {
            xhr.send(null);
        } catch (sendErr) {
            clearTimeout(timer);
            done = true;
            finishBtn();
            setStatus('mica-model-status', zh ? '发送请求失败' : 'Failed to send request', true);
        }
    }

    function renderModelPicker(resetList) {
        var item = clayConfig.getItemById('LLM_MODEL_PICKER');
        if (!item) return;
        if (resetList) {
            s_fetchedModels = [];
        }
        var zh = isZh();
        var html = '<div class="mica-model-bar">' +
            '<button type="button" id="mica-fetch-models" class="mica-model-btn">' +
            (zh ? '↻ 刷新列表' : '↻ Refresh List') + '</button>' +
            '<span id="mica-model-status" class="mica-model-status">' +
            (zh ? '点刷新拉取可用模型，也可直接手动输入' : 'Refresh to pick a model, or type manually') +
            '</span></div>' +
            '<div id="mica-model-panel" class="mica-model-panel" style="display:none;">' +
            '<input type="text" id="mica-model-search" class="mica-model-search" style="display:none;" placeholder="' +
            (zh ? '筛选模型名称…' : 'Filter models…') + '">' +
            '<div id="mica-model-list" class="mica-model-list"></div></div>';
        setHtml(item, html);

        if (typeof document !== 'undefined') {
            var btn = document.getElementById('mica-fetch-models');
            if (btn) {
                btn.addEventListener('click', fetchModelList);
            }
            var search = document.getElementById('mica-model-search');
            if (search) {
                search.addEventListener('input', function() {
                    renderModelOptions(search.value);
                });
            }
        }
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

        var sttProv = String(getVal('stt_provider', 'siliconflow'));
        var showTools = !!getVal('show_tools', false);
        setVis('stt_api_key', sttProv !== 'system');
        setVis('stt_base_url', sttProv === 'custom' || showTools);
        setVis('stt_model', sttProv === 'custom' || showTools);

        // Card 4 (Memory, Forensics & Diagnostics) stays cleanly collapsed by default;
        // toggling show_tools expands all advanced controls + WAV & log viewers together.
        for (var i = 0; i < ADVANCED_IDS.length; i++) {
            setVis(ADVANCED_IDS[i], showTools);
        }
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
        var systemDictation = sttProv === 'system';
        var badge = systemDictation
            ? (zh ? '已启用系统听写' : 'System Dictation enabled')
            : ready
                ? (zh ? '已启用手表直录 STT · ' + sttProv : 'Watch Mic STT Ready · ' + sttProv)
                : (zh ? '未配置 STT · 将自动使用系统听写' : 'STT unconfigured · System Dictation');
        var dotColor = (ready || systemDictation) ? '#16a34a' : '#9ca3af';
        var pillClass = (ready || systemDictation) ? 'mica-pill mica-pill-ok' : 'mica-pill mica-pill-idle';
        setHtml(banner, '<div class="' + pillClass + '"><span class="mica-dot" style="background:' + dotColor + ';"></span><span>' + esc(badge) + '</span></div>');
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
        var sttItem = clayConfig.getItemById('stt_provider');
        if (sttItem && sttItem.$element && sttItem.$element[0] &&
            typeof sttItem.$element[0].querySelectorAll === 'function') {
            var opts = sttItem.$element[0].querySelectorAll('option');
            for (var oi = 0; oi < opts.length; oi++) {
                if (opts[oi].value === 'system') {
                    opts[oi].textContent = 'System Dictation (no key needed)';
                }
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

        // 1. Play WAV (Blob URL <audio> + WebAudio fallback)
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

        // 2. Native Share Sheet -> Blob download fallback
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
                setStatus('mica-wav-status', zh ? '已触发下载；若 WebView 拦截，请点「复制 Base64」或「上传局域网」' : 'Download triggered; if blocked, use Copy Base64 or LAN Upload', false);
            } catch (e) {
                setStatus('mica-wav-status', zh ? '下载受限，请用「复制 Base64」或「上传局域网」' : 'Download blocked; use Copy Base64 or LAN Upload', true);
            }
        }

        // 3. Copy WAV Base64 + reveal selectable textarea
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

        // 4. On-demand LAN upload
        var upBtn = document.getElementById('mica-upload-wav');
        if (upBtn) {
            upBtn.addEventListener('click', function() {
                var url = String(getVal('forensic_upload_url', '') || '').replace(/^\s+|\s+$/g, '');
                if (!url) {
                    setStatus('mica-wav-status', zh ? '请先在上方填写局域网取证上报地址' : 'Enter LAN Forensic Upload URL above first', true);
                    return;
                }
                if (!bytes || typeof XMLHttpRequest === 'undefined') {
                    setStatus('mica-wav-status', zh ? '无法构造上传请求' : 'Upload unavailable', true);
                    return;
                }
                setStatus('mica-wav-status', zh ? '正在上传…' : 'Uploading...', false);
                var xhr = new XMLHttpRequest();
                xhr.open('POST', url, true);
                xhr.timeout = 8000;
                xhr.setRequestHeader('Content-Type', 'audio/wav');
                var metaB64 = utf8ToBase64(JSON.stringify(m));
                if (metaB64) xhr.setRequestHeader('X-Mica-Meta', metaB64);
                xhr.onload = function() {
                    if (xhr.status >= 200 && xhr.status < 300) {
                        setStatus('mica-wav-status', zh ? '已上传到局域网 ✓ (' + bytes.length + ' B)' : 'Uploaded ✓', false);
                    } else {
                        setStatus('mica-wav-status', (zh ? '上传失败 HTTP ' : 'Upload failed HTTP ') + xhr.status, true);
                    }
                };
                xhr.onerror = function() {
                    setStatus('mica-wav-status', zh ? '连接失败，请确认 forensic_receiver.py 已启动' : 'Connection failed; check LAN receiver', true);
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
                var provTxt = m.provider ? (' · ' + esc(m.provider)) : '';
                var html = '<div class="mica-card-box">' +
                    '<div style="font-weight:700;color:#111827;margin-bottom:4px;">' +
                    (zh ? '最新取证 WAV' : 'Latest Forensic WAV') + ' #' + esc(m.round) + provTxt + '</div>' +
                    '<div class="mica-meta">' +
                    esc(m.codec) + ' · ' + esc(m.wavMs) + 'ms/' + esc(m.wallMs) + 'ms (' + esc(m.ratio) + ') · ' +
                    'rx ' + esc(m.rxChunks) + '/' + esc(m.expectedChunks) + ' miss ' + esc((m.missingSeqs || []).length) + '<br>' +
                    'rms ' + esc(m.rmsDb) + 'dBFS · peak ' + esc(m.peak) + ' · snr ' + esc(m.snrDb) + 'dB' + spTxt +
                    '</div>' +
                    '<div style="margin-top:4px;color:#111827;"><strong>' + (zh ? '转写：' : 'Text: ') + '</strong>' +
                    esc(m.transcript || m.error || '(pending)') + '</div>';
                if (fp.latest.wavBase64) {
                    var dataUri = 'data:audio/wav;base64,' + fp.latest.wavBase64;
                    html += '<audio id="mica-wav-audio" controls preload="auto" style="width:100%;margin:8px 0 2px 0;" src="' + dataUri + '"></audio>' +
                        '<div class="mica-btn-grid">' +
                        '<button type="button" id="mica-play-wav" class="mica-btn mica-btn-primary">' +
                        (zh ? '▶ 播放 WAV' : '▶ Play WAV') + '</button>' +
                        '<button type="button" id="mica-share-wav" class="mica-btn">' +
                        (zh ? '分享 / 保存' : 'Share / Save') + '</button>' +
                        '<button type="button" id="mica-copy-wav" class="mica-btn mica-btn-subtle">' +
                        (zh ? '复制 Base64' : 'Copy Base64') + '</button>' +
                        '<button type="button" id="mica-upload-wav" class="mica-btn mica-btn-subtle">' +
                        (zh ? '上传局域网' : 'LAN Upload') + '</button>' +
                        '</div>' +
                        '<div id="mica-wav-status" style="margin-top:6px;font-size:11px;min-height:14px;"></div>' +
                        '<textarea id="mica-wav-b64" readonly rows="3" class="mica-log-box" style="display:none;"></textarea>';
                } else {
                    html += '<div style="margin-top:6px;color:#b91c1c;">' +
                        (zh ? 'WAV 超过内嵌体积上限（>8秒），请用局域网取证上报导出。' : 'WAV exceeded inline limit (>8s); use LAN upload.') +
                        '</div>';
                }
                if (fp.history && fp.history.length > 1) {
                    html += '<div class="mica-meta" style="margin-top:8px;padding-top:6px;border-top:1px solid #e5e7eb;">' +
                        '<strong>' + (zh ? '最近 3 轮：' : 'Recent:') + '</strong><br>';
                    for (var hi = fp.history.length - 1; hi >= 0; hi--) {
                        var hm = fp.history[hi];
                        html += '#' + esc(hm.round) + ' ' + esc(hm.wavMs) + 'ms rms=' + esc(hm.rmsDb) +
                            ' → ' + esc(hm.transcript || hm.error || '-') + '<br>';
                    }
                    html += '</div>';
                }
                html += '</div>';
                setHtml(fItem, html);
                bindForensicActions(fp, zh);
            } else {
                setHtml(fItem, '<div style="font-size:12px;color:#6b7280;">' +
                    (zh ? '开启「录音取证模式」并录音后，重开设置页即可播放、分享保存、复制 Base64 或上传局域网。' :
                          'Enable WAV Forensic Capture and record once, then reopen Settings to inspect or export the WAV.') +
                    '</div>');
            }
        }

        var dItem = clayConfig.getItemById('DIAG_VIEWER');
        if (dItem) {
            var report = meta.diagnosticsReport || '';
            if (report && report !== '(no diagnostic events)') {
                var diagHtml = '<div class="mica-card-box">' +
                    '<div class="mica-btn-grid" style="margin-top:0;">' +
                    '<button type="button" id="mica-copy-diag" class="mica-btn mica-btn-primary">' +
                    (zh ? '一键复制全部日志' : 'Copy All Logs') + '</button>' +
                    '<button type="button" id="mica-share-diag" class="mica-btn">' +
                    (zh ? '分享 / 导出日志' : 'Share Logs') + '</button>' +
                    '</div>' +
                    '<div id="mica-diag-status" style="margin-top:6px;font-size:11px;min-height:14px;"></div>' +
                    '<textarea id="mica-diag-box" readonly rows="8" class="mica-log-box">' +
                    esc(report) + '</textarea></div>';
                setHtml(dItem, diagHtml);
            } else {
                setHtml(dItem, '<div style="font-size:12px;color:#6b7280;">' +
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
                               : (zh ? '已选中日志框，请长按复制' : 'Log box selected; tap Copy'),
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
                            ok ? (zh ? '已自动复制到剪贴板 ✓' : 'Copied to clipboard ✓')
                               : (zh ? '请全选下方日志框复制' : 'Select log box below to copy'),
                            !ok);
                    });
                });
            }
        }
    }

    clayConfig.on(clayConfig.EVENTS.AFTER_BUILD, function() {
        injectThemeCss();
        applyLocalization();
        updateVisibility();
        updateSttBanner();
        renderModelPicker(true);
        renderForensicAndDiag();

        var watchIds = [
            'llm_provider', 'llm_openai_service', 'stt_provider', 'stt_api_key',
            'stt_base_url', 'llm_gemini_key', 'show_tools', 'ui_lang'
        ];
        for (var i = 0; i < watchIds.length; i++) {
            (function(id) {
                var it = clayConfig.getItemById(id);
                if (it && typeof it.on === 'function') {
                    it.on('change', function() {
                        if (id === 'llm_openai_service') applyOpenAiPreset();
                        updateVisibility();
                        updateSttBanner();
                        if (id === 'llm_provider' || id === 'llm_openai_service' || id === 'ui_lang') {
                            renderModelPicker(id !== 'ui_lang');
                        }
                    });
                }
            })(watchIds[i]);
        }
    });
};
