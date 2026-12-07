import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import express from 'express';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js';
import { createMcpHandler, type McpSessions } from '../src/mcp_handler';
import { SessionRegistry } from '../src/session_registry';
import { logger } from '../src/logger';

// The wiring of src/index.ts: the real handler and the real SDK server transport, which keeps no message it sent. A
// response stream that breaks cannot be resumed; what the SDK reports only to the server's `onerror` is logged once.

type LogLine = Record<string, unknown> & { message: string };
(logger as any).info = () => {};
/** The warn lines: the errors the SDK reported for a session. */
const warnLines: LogLine[] = [];
(logger as any).warn = (first: unknown, second?: string) => {
    warnLines.push(typeof first === 'string' ? { message: first } : { ...(first as object), message: second ?? '' });
};
const sessionErrors = (sessionId: string) => warnLines.filter((line) => line.message === `MCP Session error: ${sessionId}`);

const sessions: McpSessions = new SessionRegistry({ idleMs: 60 * 60 * 1000 });
/** The server of each session, in the order the sessions started. */
const servers: McpServer[] = [];

let slowStarted = 0;
let finishSlow = () => {};

async function waitFor(what: string, condition: () => boolean, timeoutMs = 3000) {
    const deadline = Date.now() + timeoutMs;
    while (!condition()) {
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
}

function createServer() {
    const server = new McpServer({ name: 'test', version: '1.0.0' }, { capabilities: { logging: {} } });
    server.registerTool('echo', { description: 'Echo', inputSchema: { text: z.string() } }, async ({ text }) => ({
        content: [{ type: 'text' as const, text }],
    }));
    server.registerTool('slow', { description: 'Runs until the test lets it finish', inputSchema: {} }, async () => {
        slowStarted += 1;
        await new Promise<void>((resolve) => { finishSlow = resolve; });
        return { content: [{ type: 'text' as const, text: 'RESULT-OF-THE-SLOW-CALL' }] };
    });
    servers.push(server);
    return server;
}

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
    // Stands for the token check of the real server: a POST gets `req.auth`, GET and DELETE pass without one.
    if (req.method === 'POST') (req as any).auth = { clientId: 'client-1' };
    next();
});
app.all('/', createMcpHandler({ sessions, createServer, landingHtml: '<html></html>' }));

const httpServer = http.createServer(app);
let port = 0;

before(async () => {
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    port = (httpServer.address() as AddressInfo).port;
});

after(() => {
    httpServer.closeAllConnections();
    httpServer.close();
});

interface RawRequest {
    method?: 'GET' | 'POST';
    sessionId?: string;
    body?: object;
    lastEventId?: string;
    /** How long to read: an SSE stream of a GET stays open, so what arrived by then is the answer. */
    readMs?: number;
    /** Aborting drops the connection, as a network break does. */
    signal?: AbortSignal;
}

interface RawAnswer {
    /** 0 when the connection was dropped before the response began. */
    status: number;
    text: string;
    sessionId?: string;
}

/** A raw request of a client on the latest protocol; returns what arrived before the response ended or `readMs` passed. */
function request({ method = 'POST', sessionId, body, lastEventId, readMs = 300, signal }: RawRequest) {
    return new Promise<RawAnswer>((resolve) => {
        const payload = body ? JSON.stringify(body) : undefined;
        const answer: RawAnswer = { status: 0, text: '' };
        let settled = false;
        const done = () => {
            if (settled) return;
            settled = true;
            req.destroy();
            resolve(answer);
        };
        const req = http.request({
            host: '127.0.0.1', port, path: '/', method, signal,
            headers: {
                accept: method === 'GET' ? 'text/event-stream' : 'application/json, text/event-stream',
                'mcp-protocol-version': LATEST_PROTOCOL_VERSION,
                ...(payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}),
                ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
                ...(lastEventId !== undefined ? { 'last-event-id': lastEventId } : {}),
            },
        }, (res) => {
            answer.status = res.statusCode!;
            answer.sessionId = res.headers['mcp-session-id'] as string | undefined;
            res.on('data', (chunk) => { answer.text += chunk; });
            res.on('end', done);
            res.on('error', () => {});
            setTimeout(done, readMs);
        });
        req.on('error', done);
        if (payload) req.write(payload);
        req.end();
    });
}

async function initialize() {
    const answer = await request({
        body: {
            jsonrpc: '2.0', id: 1, method: 'initialize',
            params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'raw', version: '1' } },
        },
    });
    assert.equal(answer.status, 200, answer.text);
    return { sessionId: answer.sessionId!, server: servers[servers.length - 1], text: answer.text };
}

const call = (sessionId: string, name: string, args: object, extra: RawRequest = {}) =>
    request({ sessionId, body: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } }, readMs: 2000, ...extra });

const eventIds = (text: string) => [...text.matchAll(/^id: /gm)];

/** Starts the slow tool and drops the connection while it runs; returns once the server has seen the break. */
async function breakSlowCall(sessionId: string) {
    const startedBefore = slowStarted;
    const busyBefore = sessions.stats().busy;
    const connection = new AbortController();
    const broken = call(sessionId, 'slow', {}, { signal: connection.signal });
    await waitFor('the call to start', () => slowStarted > startedBefore);
    connection.abort();
    const answer = await broken;
    await waitFor('the server to see the break', () => sessions.stats().busy <= busyBefore);
    return answer;
}

test('no response carries an event ID, so a client on the latest protocol has nothing to resume from', async () => {
    const a = await initialize();
    assert.equal(eventIds(a.text).length, 0, a.text);

    const result = await call(a.sessionId, 'echo', { text: 'RESULT-OF-A' });
    assert.equal(result.status, 200);
    assert.match(result.text, /RESULT-OF-A/);
    assert.equal(eventIds(result.text).length, 0, result.text);
});

test('a GET with Last-Event-ID is a plain GET of the session: it replays nothing, of another session or of its own', async () => {
    const a = await initialize();
    const b = await initialize();
    await call(a.sessionId, 'echo', { text: 'RESULT-OF-A' });
    // No GET stream is open: a message sent outside a call goes nowhere.
    await a.server.server.sendLoggingMessage({ level: 'info', data: 'NOTIFICATION-FOR-A' });

    for (const sessionId of [b.sessionId, a.sessionId]) {
        const resumed = await request({ method: 'GET', sessionId, lastEventId: '_GET_stream::0-0' });
        assert.equal(resumed.status, 200);
        assert.doesNotMatch(resumed.text, /RESULT-OF-A|NOTIFICATION-FOR-A/);
    }
});

// The cases above (results, a GET with Last-Event-ID, a message outside a call) run first.
test('the cases above report no session error', () => {
    assert.deepEqual(warnLines, []);
});

test('a result ready after the server saw the break is lost, and the log names the session, the client and the request', async () => {
    const a = await initialize();
    const broken = await breakSlowCall(a.sessionId);
    assert.doesNotMatch(broken.text, /RESULT-OF-THE-SLOW-CALL/);
    assert.equal(eventIds(broken.text).length, 0, broken.text);
    finishSlow();
    await waitFor('the error line', () => sessionErrors(a.sessionId).length > 0);

    assert.deepEqual(sessionErrors(a.sessionId), [{
        clientId: 'client-1',
        err: 'Failed to send response: Error: No connection established for request ID: 2',
        message: `MCP Session error: ${a.sessionId}`,
    }]);
    // Nothing kept the result, so the client cannot get it back. If an SDK upgrade makes this fail, it is kept now: the
    // README says it is lost.
    const resumed = await request({ method: 'GET', sessionId: a.sessionId, lastEventId: '0' });
    assert.equal(resumed.status, 200);
    assert.doesNotMatch(resumed.text, /RESULT-OF-THE-SLOW-CALL/);
});

test('a client message the server cannot match is logged with its text cut to the first 500 characters', async () => {
    const a = await initialize();
    // A response to a request the server never sent: the SDK quotes it whole in the error.
    const stray = { jsonrpc: '2.0', id: 999, result: { text: 'x'.repeat(2000) } };
    const answer = await request({ sessionId: a.sessionId, body: stray });
    assert.equal(answer.status, 202);
    await waitFor('the error line', () => sessionErrors(a.sessionId).length > 0);

    const expected = `Received a response for an unknown message ID: ${JSON.stringify(stray)}`.slice(0, 500);
    assert.deepEqual(sessionErrors(a.sessionId), [
        { clientId: 'client-1', err: expected, message: `MCP Session error: ${a.sessionId}` },
    ]);
});
