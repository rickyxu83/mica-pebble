'use strict';

// Single Source of Truth for all LLM & STT service presets.

var OPENAI_SERVICES = {
    deepseek: {
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat',
        requiresCustomEndpoint: false
    },
    openai: {
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        requiresCustomEndpoint: false
    },
    kimi: {
        baseUrl: 'https://api.moonshot.cn/v1',
        model: 'moonshot-v1-8k',
        requiresCustomEndpoint: false
    },
    kimicoding: {
        baseUrl: 'https://api.kimi.com/coding/v1',
        model: 'kimi-for-coding',
        requiresCustomEndpoint: false
    },
    qwen: {
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        model: 'qwen-plus',
        requiresCustomEndpoint: false
    },
    openrouter: {
        baseUrl: 'https://openrouter.ai/api/v1',
        model: 'openai/gpt-4o-mini',
        requiresCustomEndpoint: false
    },
    ollama: {
        baseUrl: 'http://192.168.1.100:11434/v1',
        model: 'llama3.1',
        requiresCustomEndpoint: true
    },
    lmstudio: {
        baseUrl: 'http://192.168.1.100:1234/v1',
        model: 'local-model',
        requiresCustomEndpoint: true
    },
    custom: {
        baseUrl: '',
        model: '',
        requiresCustomEndpoint: true
    }
};

var LLM_DEFAULTS = {
    gemini: {
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        model: 'gemini-3.1-flash-lite',
        fallbackModels: ['gemini-3.1-flash-lite', 'gemini-2.5-flash'],
        timeoutMs: 45000
    },
    openai: {
        service: 'deepseek',
        timeoutMs: 60000
    },
    claude: {
        baseUrl: 'https://api.anthropic.com/v1/messages',
        model: 'claude-sonnet-4-5',
        timeoutMs: 60000
    }
};

var STT_SERVICES = {
    system: {
        baseUrl: '',
        model: '',
        transport: 'system',
        timeoutMs: 0
    },
    siliconflow: {
        baseUrl: 'https://api.siliconflow.cn/v1',
        model: 'FunAudioLLM/SenseVoiceSmall',
        transport: 'whisper',
        timeoutMs: 28000
    },
    groq: {
        baseUrl: 'https://api.groq.com/openai/v1',
        model: 'whisper-large-v3-turbo',
        transport: 'whisper',
        timeoutMs: 15000
    },
    openai: {
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini-transcribe',
        transport: 'whisper',
        timeoutMs: 15000
    },
    gemini: {
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        model: 'gemini-3.1-flash-lite',
        transport: 'gemini',
        timeoutMs: 20000
    },
    custom: {
        baseUrl: '',
        model: 'whisper-1',
        transport: 'whisper',
        timeoutMs: 28000
    }
};

function getOpenAiService(name) {
    var key = String(name || 'deepseek').toLowerCase();
    return OPENAI_SERVICES[key] || OPENAI_SERVICES.custom;
}

function getSttService(name) {
    var key = String(name || 'custom').toLowerCase();
    return STT_SERVICES[key] || STT_SERVICES.custom;
}

exports.OPENAI_SERVICES = OPENAI_SERVICES;
exports.LLM_DEFAULTS = LLM_DEFAULTS;
exports.STT_SERVICES = STT_SERVICES;
exports.getOpenAiService = getOpenAiService;
exports.getSttService = getSttService;
