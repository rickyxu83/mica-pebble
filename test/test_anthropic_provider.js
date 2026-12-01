'use strict';
const assert = require('assert');
const http = require('http');

const settings = {
    LLM_PROVIDER: 'claude',
    CLAUDE_API_KEY: 'sk-ant-test',
    CLAUDE_MODEL: 'claude-sonnet-4-5',
    CLAUDE_BASE_URL: ''
};
global.localStorage = {
    getItem: k => (k === 'clay-settings' ? JSON.stringify(settings) : null),
    setItem: () => {}
};
global.XMLHttpRequest = require('./xhr_shim');
const provider = require('../app/src/pkjs/agent/providers/anthropic');

let turn = 0;
const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
        const parsed = JSON.parse(body);
        turn++;
        res.setHeader('Content-Type', 'application/json');
        assert.strictEqual(req.headers['x-api-key'], 'sk-ant-test', 'x-api-key header');
        assert.strictEqual(req.headers['anthropic-version'], '2023-06-01', 'anthropic-version header');
        assert.strictEqual(parsed.system, 'You are Mica.', 'system prompt');
        if (turn === 1) {
            assert.strictEqual(parsed.messages[0].role, 'user', 'user first');
            // Emit TWO parallel tool_use blocks in one assistant turn.
            res.end(JSON.stringify({
                usage: {input_tokens: 10, output_tokens: 8},
                content: [
                    {type: 'tool_use', id: 'toolu_1', name: 'set_timer', input: {minutes: 5}},
                    {type: 'tool_use', id: 'toolu_2', name: 'get_weather', input: {location: 'Suzhou'}}
                ]
            }));
        } else {
            // Both tool_result blocks MUST be merged into a single user message.
            const last = parsed.messages[parsed.messages.length - 1];
            assert.strictEqual(last.role, 'user', 'last role is user');
            assert.strictEqual(last.content.length, 2, 'parallel tool_results merged into one user message');
            assert.strictEqual(last.content[0].type, 'tool_result');
            assert.strictEqual(last.content[0].tool_use_id, 'toolu_1');
            assert.strictEqual(last.content[1].type, 'tool_result');
            assert.strictEqual(last.content[1].tool_use_id, 'toolu_2');
            res.end(JSON.stringify({
                usage: {input_tokens: 20, output_tokens: 6},
                content: [{type: 'text', text: 'Timer set and Suzhou is sunny.'}]
            }));
        }
    });
});

server.listen(0, '127.0.0.1', () => {
    settings.CLAUDE_BASE_URL = `http://127.0.0.1:${server.address().port}/v1/messages`;
    const tools = [
        {type: 'function', name: 'set_timer', description: 'Set timer', parameters: {type: 'object', properties: {minutes: {type: 'number'}}}},
        {type: 'function', name: 'get_weather', description: 'Get weather', parameters: {type: 'object', properties: {location: {type: 'string'}}}}
    ];
    const history = [{type: 'user_input', content: [{type: 'text', text: 'Set a 5 min timer and check Suzhou weather'}]}];
    provider.generate(history, {systemInstruction: 'You are Mica.', tools}, (err1, r1) => {
        if (err1) { console.error('FAIL turn1:', err1); process.exit(1); }
        assert.strictEqual(r1.functionCalls.length, 2, 'parsed 2 parallel tool calls');
        r1.historyItems.forEach(item => history.push(item));
        history.push({type: 'function_result', name: 'set_timer', call_id: 'toolu_1', result: [{type: 'text', text: '{"status":"ok"}'}]});
        history.push({type: 'function_result', name: 'get_weather', call_id: 'toolu_2', result: [{type: 'text', text: '{"temp_c":20}'}]});
        provider.generate(history, {systemInstruction: 'You are Mica.', tools}, (err2, r2) => {
            if (err2) { console.error('FAIL turn2:', err2); process.exit(1); }
            assert(r2.text.includes('sunny'), 'final answer returned');
            console.log('ALL ANTHROPIC PROVIDER TESTS PASSED');
            server.close();
            process.exit(0);
        });
    });
});
