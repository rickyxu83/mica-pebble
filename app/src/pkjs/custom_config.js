/**
 * Copyright 2025 Google LLC
 * Modified in 2026 for Mica.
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

// This function is serialised into Clay's settings page. Keep it self-contained.
// IMPORTANT: in @rebble/clay 1.0.6 the custom function runs BEFORE build();
// every item lookup must happen inside the AFTER_BUILD handler.
//
// The settings page ships with Chinese-only strings in config.json; when the
// UI_LANGUAGE toggle is set to English this function rewrites the page DOM
// (labels, descriptions, option labels, headings, texts, submit button) after
// build, so the two languages never mix.
module.exports = function(minified) {
    var clayConfig = this;

    // --- English overrides (config.json holds the Chinese originals) ---
    var EN = {
        H_TITLE: {text: 'Mica'},
        INTRO_TEXT: {text: 'Pick a provider and enter your key — that is all you need. Keys stay on this phone and requests go straight to the provider, never through a Mica server. Everything else lives under Advanced settings below.'},
        H_BASIC: {text: 'Basics'},
        UI_LANGUAGE: {
            label: 'Watch & settings language',
            desc: 'Reopen Mica to apply on the watch; reopen this page to apply here. Chinese fonts are built in, no language pack needed.'
        },
        LLM_PROVIDER: {
            label: 'AI provider',
            desc: 'Your key is stored only on this phone; requests go directly to the provider. No subscription fee.',
            options: ['Google Gemini', 'OpenAI-compatible (DeepSeek / Kimi / Qwen / Ollama…)', 'Anthropic Claude']
        },
        OPENAI_SERVICE: {
            label: 'Compatible service',
            desc: 'Selecting a service fills in its official endpoint and recommended model; usually you only add your key.',
            options: ['DeepSeek (recommended)', 'OpenAI', 'Kimi / Moonshot', 'Kimi Code (kimi.com subscription)', 'Qwen', 'OpenRouter', 'Ollama (local)', 'LM Studio (local)', 'Other OpenAI-compatible endpoint']
        },
        GEMINI_API_KEY: {label: 'Gemini API key', desc: 'Stored only on this phone.'},
        OPENAI_API_KEY: {label: 'API key (OpenAI-compatible)', desc: 'Stored only on this phone. For Ollama / LM Studio, any non-empty placeholder works.'},
        OPENAI_BASE_URL: {label: 'Base URL (required for custom/local)', desc: 'Custom endpoints must support /v1/chat/completions; use the LAN address for local servers.'},
        OPENAI_MODEL: {label: 'Model (required for custom/local)', desc: 'Examples: gpt-4o-mini · deepseek-chat · moonshot-v1-8k · qwen-plus · llama3.1'},
        CLAUDE_API_KEY: {label: 'Claude API key', desc: 'Stored only on this phone.'},
        H_STT: {text: 'Voice transcription (optional)'},
        STT_INTRO: {text: 'Works out of the box: leave it blank and the phone\'s free built-in dictation is used. Configuring a provider streams raw watch-microphone audio for better accuracy, and stops automatically when you finish speaking.'},
        STT_PROVIDER: {
            label: 'STT provider',
            desc: 'A preset fills in the base URL and model; you only add your key.',
            options: ['SiliconFlow', 'Groq', 'OpenAI', 'Google Gemini (reuses the LLM key above)', 'Custom']
        },
        STT_API_KEY: {label: 'STT API key', desc: 'Stored only on this phone, never sent to the watch. The Gemini preset reuses the LLM key above when blank.'},
        H_BACKLIGHT: {text: 'Backlight'},
        BACKLIGHT_MODE: {
            label: 'Backlight mode',
            desc: 'Controls when the backlight stays on while Mica is in the foreground. Applies immediately; Always on uses slightly more battery.',
            options: ['Always on (default)', 'Follow system', 'Off']
        },
        REC_BACKLIGHT_COLOR: {
            label: 'Backlight colour',
            desc: 'RGB frontlight tint used across standby, conversation, and recording (pulses with your voice while recording). Applies immediately.',
            options: ['Amber (default)', 'Red', 'Green', 'White', 'Cyan', 'Blue', 'Purple']
        },
        SHOW_ADVANCED: {label: 'Advanced settings', desc: 'Models, endpoints, voice details, personalization and diagnostics. Most users never need this.'},
        H_ADV_ASSISTANT: {text: 'Assistant'},
        ASSISTANT_RUNTIME: {
            label: 'Runtime',
            desc: 'Default Companionless runs with just the watch app and your phone, no extra companion to install.',
            options: ['Automatic', 'Companionless', 'Android companion']
        },
        GEMINI_MODEL: {label: 'Gemini model', desc: 'The Gemini API model used by the assistant runtime.'},
        CLAUDE_MODEL: {label: 'Claude model', desc: 'Examples: claude-sonnet-4-5 · claude-haiku-4-5'},
        GEMINI_MONTHLY_BUDGET_USD: {label: 'Gemini monthly budget (USD)', desc: 'Used only for Mica\'s local estimate on the Quota screen. Google AI Studio billing is authoritative.'},
        USER_PROFILE_CONTEXT: {label: 'Assistant memory', desc: 'Optional notes Mica should use, such as preferred name, home timezone, family names, pets or preferences. Stored only on this phone.'},
        H_ADV_VOICE: {text: 'Voice'},
        STT_BASE_URL: {label: 'STT base URL', desc: 'OpenAI /v1/audio/transcriptions compatible URL (e.g. https://api.openai.com/v1 or a LAN Faster-Whisper); blank uses system dictation.'},
        STT_MODEL: {label: 'STT model', desc: 'Examples: whisper-1 · whisper-large-v3 · gpt-4o-mini-transcribe'},
        STT_LANGUAGE: {
            label: 'Transcription language',
            desc: 'Follow UI hints from the interface language; Auto lets the server detect; or pin one language.',
            options: ['Follow UI language', 'Auto-detect', 'Chinese (zh)', 'English (en)']
        },
        STT_PROMPT: {label: 'Hotwords (optional)', desc: 'Prompt hint sent to Whisper-compatible endpoints to boost command vocabulary; blank uses the built-in list (alarm/timer/find my phone…).'},
        TTS_BASE_URL: {label: 'TTS base URL (experimental)', desc: 'OpenAI /v1/audio/speech compatible URL for short timer/alarm confirmations via the watch speaker. Blank disables.'},
        TTS_API_KEY: {label: 'TTS API key', desc: 'Stored only on this phone; reuses the STT key when blank.'},
        TTS_MODEL: {label: 'TTS model', desc: 'Examples: tts-1 · gpt-4o-mini-tts'},
        TTS_VOICE: {label: 'TTS voice', desc: 'Examples: alloy · nova · shimmer'},
        H_ADV_PERSONAL: {text: 'Personalization'},
        THEME_COLOUR: {
            label: 'Theme colour',
            desc: 'Page background and accent colour. Reopen Mica to apply everywhere.',
            options: ['Lavender', 'Celeste', 'Mint', 'Melon']
        },
        IDLE_EXIT_TIMEOUT: {
            label: 'Idle auto-exit',
            desc: 'When idle on the home screen, Mica exits back to the watchface. Leaving home stops the timer; returning restarts it.',
            options: ['30 seconds (default)', '1 minute', '20 seconds', '15 seconds', 'Off']
        },
        languageCode: {
            label: 'AI reply language',
            desc: 'Controls the language of AI replies; Automatic follows the language you ask in.'
        },
        unitPreference: {
            label: 'Unit preference',
            desc: 'Your preferred units. If Both, units are provided in both systems.',
            options: ['Automatic', 'Metric', 'Imperial', 'UK', 'Both']
        },
        H_ADV_BEHAVIOUR: {text: 'Behaviour'},
        ALARM_VIBE_PATTERN: {label: 'Alarm vibration'},
        TIMER_VIBE_PATTERN: {label: 'Timer vibration'},
        QUICK_LAUNCH_BEHAVIOUR: {
            label: 'Quick launch behaviour',
            desc: 'What to do when Mica is launched via Quick Launch. Start conversation begins listening immediately; stay open quits after a minute of inactivity; home screen matches a normal launch.',
            options: ['Start conversation and time out', 'Start conversation then stay open', 'Open home screen']
        },
        CONFIRM_TRANSCRIPTS: {label: 'Confirm prompts before responding', desc: 'When enabled, dictation is confirmed before Mica acts; when disabled, Mica responds immediately to whatever was recognised.'},
        QUIET_LISTEN: {label: 'Quiet Time while dictating', desc: 'Watch Do Not Disturb is enabled while dictating and restored afterwards, so notifications cannot interrupt. Skipped silently when the phone plugin is unavailable.'},
        H_ADV_PERMISSIONS: {text: 'Permissions'},
        LOCATION_ENABLED: {label: 'Allow location access', desc: 'Mica can use your location for contextually relevant information such as local weather and transit.'},
        H_ADV_DIAG: {text: 'Diagnostics'},
        DIAGNOSTICS_ENABLED: {label: 'Diagnostics log', desc: 'Events are recorded only while this is on. Off by default. Existing records can still be viewed below.'},
        STT_LEVEL_ENABLED: {label: 'Live VU level telemetry (low-rate)', desc: 'On by default (~3.8 Hz low-rate telemetry so BLE audio uplink stays clean). Turn off to test pure audio uplink with zero downstream AppMessages.'},
        DIAG_INFO: {text: 'Recent session events recorded on this phone: prompts, tool decisions, watch replies and errors. Stored only locally and never sent anywhere. Copy the text below into a bug report if something goes wrong.'},
        DIAGNOSTICS_TEXT: {text: 'No diagnostics recorded yet.'},
        CLEAR_DIAGNOSTICS: {label: 'Clear diagnostics log', desc: 'Turn this on and tap Save to erase the recorded events.'},
        SUBMIT: {text: 'Save'}
    };

    // Items shown only when Advanced settings is enabled.
    var ADVANCED_KEYS = [
        'H_ADV_ASSISTANT',
        'ASSISTANT_RUNTIME',
        'GEMINI_MODEL',
        'CLAUDE_MODEL',
        'GEMINI_MONTHLY_BUDGET_USD',
        'USER_PROFILE_CONTEXT',
        'H_ADV_VOICE',
        'STT_BASE_URL',
        'STT_MODEL',
        'STT_LANGUAGE',
        'STT_PROMPT',
        'TTS_BASE_URL',
        'TTS_API_KEY',
        'TTS_MODEL',
        'TTS_VOICE',
        'H_ADV_PERSONAL',
        'THEME_COLOUR',
        'IDLE_EXIT_TIMEOUT',
        'languageCode',
        'unitPreference',
        'H_ADV_BEHAVIOUR',
        'ALARM_VIBE_PATTERN',
        'TIMER_VIBE_PATTERN',
        'QUICK_LAUNCH_BEHAVIOUR',
        'CONFIRM_TRANSCRIPTS',
        'QUIET_LISTEN',
        'H_ADV_PERMISSIONS',
        'LOCATION_ENABLED',
        'H_ADV_DIAG',
        'DIAGNOSTICS_ENABLED',
        'STT_LEVEL_ENABLED',
        'DIAG_INFO',
        'DIAGNOSTICS_TEXT',
        'CLEAR_DIAGNOSTICS'
    ];

    clayConfig.on(clayConfig.EVENTS.AFTER_BUILD, function() {
        var provider = clayConfig.getItemByMessageKey('LLM_PROVIDER');
        var service = clayConfig.getItemByMessageKey('OPENAI_SERVICE');
        var advanced = clayConfig.getItemByMessageKey('SHOW_ADVANCED');
        var baseUrl = clayConfig.getItemByMessageKey('OPENAI_BASE_URL');
        var openaiModel = clayConfig.getItemByMessageKey('OPENAI_MODEL');
        var uiLanguage = clayConfig.getItemByMessageKey('UI_LANGUAGE');

        function isChinese() {
            return String(uiLanguage && uiLanguage.get() || '1') !== '0';
        }

        function t(zh, en) {
            return isChinese() ? zh : en;
        }

        var templates = {
            deepseek: {base: 'https://api.deepseek.com/v1', model: 'deepseek-chat'},
            openai: {base: 'https://api.openai.com/v1', model: 'gpt-4o-mini'},
            kimi: {base: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k'},
            kimicoding: {base: 'https://api.kimi.com/coding/v1', model: 'kimi-for-coding'},
            qwen: {base: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus'},
            openrouter: {base: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini'},
            ollama: {base: 'http://<IP>:11434/v1', model: 'llama3.1'},
            lmstudio: {base: 'http://<IP>:1234/v1', model: 'local-model'},
            custom: {base: '', model: ''}
        };
        var knownBaseUrls = [''].concat(Object.keys(templates).map(function(key) {
            return templates[key].base;
        }));
        var knownModels = ['', 'gpt-4o-mini', 'deepseek-chat', 'moonshot-v1-8k', 'qwen-plus', 'llama3.1', 'local-model', 'openai/gpt-4o-mini', 'kimi-for-coding'];

        function show(item, visible) {
            if (item) {
                if (visible) {
                    item.show();
                } else {
                    item.hide();
                }
            }
        }

        function byKeyOrId(key) {
            return clayConfig.getItemByMessageKey(key) || clayConfig.getItemById(key);
        }

        // --- Page localization: rewrite the DOM when English is selected ---
        function localizeItem(id) {
            var strings = EN[id];
            if (!strings) {
                return;
            }
            var item = byKeyOrId(id);
            if (!item) {
                return;
            }
            if (strings.text !== undefined && typeof item.set === 'function') {
                // heading / text / submit use the html (or button) manipulator
                item.set(strings.text);
            }
            var $el = item.$element;
            if (!$el || typeof $el.select !== 'function') {
                return;
            }
            if (strings.label !== undefined) {
                var $label = $el.select('.label');
                if ($label.length) {
                    $label.set('innerHTML', strings.label);
                }
            }
            if (strings.desc !== undefined) {
                var $desc = $el.select('.description');
                if ($desc.length) {
                    $desc.set('innerHTML', strings.desc);
                }
            }
            if (strings.options) {
                var $options = $el.select('option');
                $options.each(function(option, i) {
                    if (strings.options[i] !== undefined) {
                        option.innerHTML = strings.options[i];
                    }
                });
                // Refresh the collapsed value display with the new label.
                var selectEl = $el.select('select')[0];
                var $value = $el.select('.value');
                if (selectEl && $value.length) {
                    var selected = selectEl.options[selectEl.selectedIndex];
                    $value.set('innerHTML', selected ? selected.innerHTML : '');
                }
            }
        }

        function localize() {
            if (isChinese()) {
                return;
            }
            for (var id in EN) {
                if (EN.hasOwnProperty(id)) {
                    localizeItem(id);
                }
            }
        }

        function applyTemplate() {
            var template = templates[service.get()] || templates.custom;
            var currentBase = String(baseUrl.get() || '');
            var currentModel = String(openaiModel.get() || '');
            if (!currentBase || knownBaseUrls.indexOf(currentBase) >= 0) {
                baseUrl.set(template.base);
            }
            if (!currentModel || knownModels.indexOf(currentModel) >= 0) {
                openaiModel.set(template.model);
            }
        }

        function updateVisibility() {
            var currentProvider = provider.get();
            var currentService = service.get();
            var needsEndpointInput = ['custom', 'ollama', 'lmstudio'].indexOf(currentService) >= 0;
            var showAdvanced = advanced.get();

            show(byKeyOrId('GEMINI_API_KEY'), currentProvider === 'gemini');
            show(byKeyOrId('CLAUDE_API_KEY'), currentProvider === 'claude');
            show(byKeyOrId('OPENAI_API_KEY'), currentProvider === 'openai');
            show(service, currentProvider === 'openai');

            // Endpoint/model are required (and shown) for custom and local
            // services; for standard services they stay in Advanced.
            show(baseUrl, currentProvider === 'openai' && (needsEndpointInput || showAdvanced));
            show(openaiModel, currentProvider === 'openai' && (needsEndpointInput || showAdvanced));

            ADVANCED_KEYS.forEach(function(key) {
                // The OpenAI endpoint pair is handled above (required even
                // outside Advanced for custom/local services).
                if (key === 'OPENAI_BASE_URL' || key === 'OPENAI_MODEL') {
                    return;
                }
                show(byKeyOrId(key), showAdvanced);
            });
        }

        // --- STT provider presets (test27) ---
        // Mirrors config.js resolveSttPreset: a preset fills the base URL
        // and model only when the field is empty or still holds a known
        // template/default value, so values the user typed themselves are
        // never silently overwritten. The API key field is never touched,
        // so switching providers cannot lose the key. The URL/model fields
        // stay visible and editable in every mode; at request time the
        // final field values are what gets used.
        var sttProvider = clayConfig.getItemByMessageKey('STT_PROVIDER');
        var sttBaseUrl = clayConfig.getItemByMessageKey('STT_BASE_URL');
        var sttModel = clayConfig.getItemByMessageKey('STT_MODEL');
        var sttKeyHelp = clayConfig.getItemById('STT_KEY_HELP');
        var sttTemplates = {
            siliconflow: {base: 'https://api.siliconflow.cn/v1', model: 'FunAudioLLM/SenseVoiceSmall'},
            groq: {base: 'https://api.groq.com/openai/v1', model: 'whisper-large-v3'},
            openai: {base: 'https://api.openai.com/v1', model: 'gpt-4o-mini-transcribe'},
            gemini: {base: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-3.1-flash-lite'}
        };
        var sttKnownBaseUrls = ['', 'https://api.siliconflow.cn/v1', 'https://api.groq.com/openai/v1',
            'https://api.openai.com/v1', 'https://generativelanguage.googleapis.com/v1beta'];
        var sttKnownModels = ['', 'whisper-1', 'FunAudioLLM/SenseVoiceSmall', 'whisper-large-v3', 'whisper-large-v3-turbo',
            'gpt-4o-mini-transcribe', 'gemini-3.1-flash-lite'];
        var sttKeyHelpTexts = {
            siliconflow: t('硅基流动：在 cloud.siliconflow.cn 注册后，进入控制台「API 密钥」新建密钥，填入上方 STT API 密钥（有免费额度可用）。',
                'SiliconFlow: register at cloud.siliconflow.cn, create a key under API Keys in the console, and paste it into the STT API key field above (free quota available).'),
            groq: t('Groq：在 console.groq.com 注册后，进入 API Keys 新建密钥，填入上方 STT API 密钥（有免费额度可用）。',
                'Groq: register at console.groq.com, create a key under API Keys, and paste it into the STT API key field above (free quota available).'),
            openai: t('OpenAI：在 platform.openai.com 创建 API 密钥后填入上方 STT API 密钥。',
                'OpenAI: create a key at platform.openai.com and paste it into the STT API key field above.'),
            gemini: t('Gemini：留空即可，默认直接复用上方 Gemini（LLM）密钥；也可在 STT API 密钥中单独填写覆盖。密钥在 aistudio.google.com 创建。',
                'Gemini: leave the STT key blank to reuse your Gemini (LLM) key above, or override it. Create a key at aistudio.google.com.'),
            custom: t('自定义：在你的 Whisper 兼容服务商处创建 API 密钥后填入上方。',
                'Custom: create an API key with your Whisper-compatible provider and paste it above.')
        };

        function applySttTemplate(isUserChange) {
            if (!sttProvider) {
                return;
            }
            var template = sttTemplates[sttProvider.get()];
            if (template && sttBaseUrl && sttModel) {
                var currentBase = String(sttBaseUrl.get() || '');
                var currentModel = String(sttModel.get() || '');
                if (sttKnownBaseUrls.indexOf(currentBase) >= 0) {
                    sttBaseUrl.set(template.base);
                }
                if (sttKnownModels.indexOf(currentModel) >= 0) {
                    sttModel.set(template.model);
                }
            } else if (!template && isUserChange && sttBaseUrl) {
                // Only clear a preset URL when the user actively switches
                // STT_PROVIDER to 'custom', never on initial page open (e.g.,
                // when opening Clay just to inspect Backlight settings).
                var customBase = String(sttBaseUrl.get() || '');
                if (sttKnownBaseUrls.indexOf(customBase) >= 0) {
                    sttBaseUrl.set('');
                }
            }
            if (sttKeyHelp) {
                sttKeyHelp.set(sttKeyHelpTexts[sttProvider.get()] || sttKeyHelpTexts.custom);
            }
        }

        // Fill the Diagnostics section with the current log, passed from
        // pkjs through Clay's userData channel (see index.js).
        var diagnosticsText = clayConfig.getItemById('DIAGNOSTICS_TEXT');
        var diagnosticsRefresh = clayConfig.getItemById('DIAGNOSTICS_REFRESH');
        function readStoredReport() {
            // userData is the canonical channel; localStorage is a best-effort
            // mirror for environments where WebView storage works.
            if (clayConfig.meta && clayConfig.meta.userData &&
                clayConfig.meta.userData.diagnosticsReport) {
                return clayConfig.meta.userData.diagnosticsReport;
            }
            try {
                if (typeof localStorage !== 'undefined') {
                    var stored = localStorage.getItem('mica_diagnostics_report');
                    if (stored) {
                        return stored;
                    }
                }
            } catch (e) {
                // localStorage unavailable.
            }
            return null;
        }
        function diagnosticsStatus() {
            var report = readStoredReport();
            var eventCount = report ? 'see report' : 'none';
            return t('报告=' + (report ? '已生成' : '无') + ' · 事件=' + eventCount,
                'report=' + (report ? 'generated' : 'none') + ' · events=' + eventCount);
        }
        function renderReport() {
            var latestReport = readStoredReport();
            var status = diagnosticsStatus();
            if (!latestReport) {
                latestReport = t('（无数据：手机端未生成诊断报告。请确认诊断开关已保存，并回手表复现一次语音识别。）',
                    '(No data: the phone has not generated a diagnostics report. Make sure the toggle was saved, then reproduce the issue on the watch.)');
            }
            var escaped = String(latestReport)
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;');
            diagnosticsText.set('<span style="font-family: monospace; font-size: 11px;">' +
                '<b>' + status + '</b><br>' +
                escaped.replace(/\n/g, '<br>') + '</span>');
        }
        if (diagnosticsText) {
            renderReport();
        }
        if (diagnosticsRefresh && diagnosticsText) {
            diagnosticsRefresh.on('click', renderReport);
        }

        localize();
        applyTemplate();
        applySttTemplate(false);
        updateVisibility();
        provider.on('change', updateVisibility);
        service.on('change', function() {
            applyTemplate();
            updateVisibility();
        });
        advanced.on('change', updateVisibility);
        if (sttProvider) {
            sttProvider.on('change', function() {
                applySttTemplate(true);
            });
        }
    });
};
