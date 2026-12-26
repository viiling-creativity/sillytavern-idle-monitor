import test from 'node:test';
import assert from 'node:assert/strict';

import { createIdleMonitor } from '../ui-extension/index.js';

test('sends heartbeat when visible and active, stops when idle or hidden, resumes when visible', async () => {
    let nowMs = 1_700_000_000_000;
    let hidden = false;
    let generating = false;
    const calls = [];

    const monitor = createIdleMonitor({
        getContext: () => ({
            isGenerating: () => generating,
            getRequestHeaders: () => ({ 'Content-Type': 'application/json', 'X-CSRF-Token': 'test-token' }),
        }),
        fetchFn: async (url, options) => {
            calls.push({ url, options, at: nowMs });
            return { ok: true, status: 204 };
        },
        isHidden: () => hidden,
        now: () => nowMs,
        config: {
            heartbeatIntervalMs: 30_000,
            activeWindowMs: 60_000,
            interactionThrottleMs: 2_000,
            minSendIntervalMs: 10_000,
        },
    });

    // 1. Start on visible tab -> sends immediate initial heartbeat.
    let registeredTick = null;
    monitor.start((fn) => {
        registeredTick = fn;
        return 1;
    });
    await Promise.resolve();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, '/api/plugins/idle-monitor/heartbeat');
    assert.equal(calls[0].options.headers['X-CSRF-Token'], 'test-token');

    // 2. 30s later (still within 60s active window) -> tick sends heartbeat.
    nowMs += 30_000;
    registeredTick();
    await Promise.resolve();
    assert.equal(calls.length, 2);

    // 3. Another 40s later (70s since last interaction > 60s window) -> user is idle, NO heartbeat sent.
    nowMs += 40_000;
    registeredTick();
    await Promise.resolve();
    assert.equal(calls.length, 2);

    // 4. User interacts again -> immediately sends heartbeat.
    nowMs += 5_000;
    monitor.recordActivity();
    await Promise.resolve();
    assert.equal(calls.length, 3);

    // 5. User switches tab away (hidden = true) -> tick does NOT send heartbeat even if generating.
    hidden = true;
    generating = true;
    nowMs += 30_000;
    registeredTick();
    await Promise.resolve();
    assert.equal(calls.length, 3);

    // 6. User returns to tab (hidden = false) -> visibilitychange triggers immediate heartbeat.
    hidden = false;
    generating = false;
    nowMs += 15_000;
    monitor.handleVisibilityChange();
    await Promise.resolve();
    assert.equal(calls.length, 4);

    // 7. While visible and AI is generating, tick keeps sending heartbeats even >60s after last interaction.
    generating = true;
    nowMs += 90_000;
    registeredTick();
    await Promise.resolve();
    assert.equal(calls.length, 5);

    monitor.stop(() => {});
});
