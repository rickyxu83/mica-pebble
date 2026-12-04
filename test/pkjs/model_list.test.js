'use strict';

var assert = require('assert');
var modelList = require('../../app/src/pkjs/core/model_list');

// 1. OpenAI-compatible request builder (cloud preset, local no-key, custom URL normalization)
var oaMissing = modelList.buildModelListRequest({ provider: 'openai', openaiService: 'deepseek', apiKey: '' });
assert.strictEqual(oaMissing.error, 'missing_key');

var oaCloud = modelList.buildModelListRequest({ provider: 'openai', openaiService: 'deepseek', apiKey: 'sk-ds-123' });
assert.strictEqual(oaCloud.error, null);
assert.strictEqual(oaCloud.url, 'https://api.deepseek.com/v1/models');
assert.strictEqual(oaCloud.headers.Authorization, 'Bearer sk-ds-123');

var oaLocal = modelList.buildModelListRequest({ provider: 'openai', openaiService: 'ollama', apiKey: '', baseUrl: 'http://127.0.0.1:11434/v1/' });
assert.strictEqual(oaLocal.error, null);
assert.strictEqual(oaLocal.url, 'http://127.0.0.1:11434/v1/models');
assert.strictEqual(oaLocal.headers.Authorization, undefined, 'local service without key must omit Authorization header');

var oaCustomFull = modelList.buildModelListRequest({
    provider: 'openai',
    openaiService: 'custom',
    apiKey: 'sk-c',
    baseUrl: 'http://10.0.0.5:8000/v1/chat/completions'
});
assert.strictEqual(oaCustomFull.error, null);
assert.strictEqual(oaCustomFull.url, 'http://10.0.0.5:8000/v1/models');
assert.strictEqual(oaCustomFull.headers.Authorization, 'Bearer sk-c');

// 2. Google Gemini request builder
assert.strictEqual(modelList.buildModelListRequest({ provider: 'gemini', apiKey: '' }).error, 'missing_key');
var gemReq = modelList.buildModelListRequest({ provider: 'gemini', apiKey: 'AIza-test+key' });
assert.strictEqual(gemReq.error, null);
assert.ok(gemReq.url.indexOf('https://generativelanguage.googleapis.com/v1beta/models?key=AIza-test%2Bkey') === 0);
assert.deepStrictEqual(gemReq.headers, {});

// 3. Anthropic Claude request builder
assert.strictEqual(modelList.buildModelListRequest({ provider: 'claude', apiKey: '' }).error, 'missing_key');
var claudeReq = modelList.buildModelListRequest({ provider: 'claude', apiKey: 'sk-ant-123' });
assert.strictEqual(claudeReq.error, null);
assert.strictEqual(claudeReq.url, 'https://api.anthropic.com/v1/models');
assert.strictEqual(claudeReq.headers['x-api-key'], 'sk-ant-123');
assert.strictEqual(claudeReq.headers['anthropic-version'], '2023-06-01');
assert.strictEqual(claudeReq.headers['anthropic-dangerous-direct-browser-access'], 'true');

// 4. Recorded response fixture parsing: OpenAI style { data: [{ id }] }
var openaiFixture = JSON.stringify({
    object: 'list',
    data: [
        { id: 'deepseek-chat', object: 'model', owned_by: 'deepseek' },
        { id: 'deepseek-reasoner', object: 'model', owned_by: 'deepseek' },
        { id: 'deepseek-chat', object: 'model', owned_by: 'deepseek' }
    ]
});
var parsedOa = modelList.parseModelListResponse('openai', openaiFixture);
assert.strictEqual(parsedOa.error, null);
assert.deepStrictEqual(parsedOa.models, ['deepseek-chat', 'deepseek-reasoner']);

// 5. Recorded response fixture parsing: Gemini style { models: [{ name, supportedGenerationMethods }] }
var geminiFixture = JSON.stringify({
    models: [
        {
            name: 'models/gemini-2.5-flash',
            displayName: 'Gemini 2.5 Flash',
            supportedGenerationMethods: ['generateContent', 'countTokens']
        },
        {
            name: 'models/text-embedding-004',
            displayName: 'Text Embedding 004',
            supportedGenerationMethods: ['embedContent']
        },
        {
            name: 'models/imagen-3.0-generate-002',
            supportedGenerationMethods: ['predict']
        },
        {
            name: 'models/gemini-3.1-flash-lite',
            supportedGenerationMethods: ['generateContent']
        }
    ]
});
var parsedGem = modelList.parseModelListResponse('gemini', geminiFixture);
assert.strictEqual(parsedGem.error, null);
assert.deepStrictEqual(parsedGem.models, ['gemini-2.5-flash', 'gemini-3.1-flash-lite']);

// 6. Recorded response fixture parsing: Anthropic Claude style { data: [{ id }] }
var claudeFixture = JSON.stringify({
    data: [
        { type: 'model', id: 'claude-sonnet-4-5', display_name: 'Claude Sonnet 4.5' },
        { type: 'model', id: 'claude-haiku-4-5', display_name: 'Claude Haiku 4.5' }
    ],
    has_more: false
});
var parsedClaude = modelList.parseModelListResponse('claude', claudeFixture);
assert.strictEqual(parsedClaude.error, null);
assert.deepStrictEqual(parsedClaude.models, ['claude-sonnet-4-5', 'claude-haiku-4-5']);

// 7. Error handling: malformed JSON, missing array, empty list
assert.strictEqual(modelList.parseModelListResponse('openai', 'not-json').error, 'invalid_json');
assert.strictEqual(modelList.parseModelListResponse('openai', '{}').error, 'unexpected_schema');
assert.strictEqual(modelList.parseModelListResponse('gemini', '{"models":[]}').error, 'empty_list');
assert.strictEqual(
    modelList.parseModelListResponse('gemini', '{"models":[{"name":"models/embed","supportedGenerationMethods":["embedContent"]}]}').error,
    'empty_list'
);

console.log('model_list.test.js passed');
