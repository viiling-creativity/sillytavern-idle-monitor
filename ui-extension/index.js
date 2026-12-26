const HEARTBEAT_ENDPOINT = '/api/plugins/idle-monitor/heartbeat';
const HEARTBEAT_INTERVAL_MS = 30_000;   // Periodic check interval (30s)
const ACTIVE_WINDOW_MS = 60_000;        // Max time since last interaction to still count as active (60s)
const INTERACTION_THROTTLE_MS = 2_000;  // Throttle DOM interaction events (2s)
const MIN_SEND_INTERVAL_MS = 10_000;    // Minimum gap between consecutive heartbeats (10s)

const DOM_ACTIVITY_EVENTS = [
    'pointerdown',
    'pointermove',
    'keydown',
    'wheel',
    'scroll',
    'touchstart',
    'click',
];

/**
 * Create an idle monitor controller. Separated from global browser objects for testability.
 * @param {object} deps
 * @param {() => object} deps.getContext Returns SillyTavern context
 * @param {typeof fetch} deps.fetchFn Fetch implementation
 * @param {() => boolean} deps.isHidden Returns whether the page is currently hidden
 * @param {() => number} [deps.now] Clock function
 * @param {object} [deps.config] Timing overrides
 */
export function createIdleMonitor({
    getContext,
    fetchFn,
    isHidden,
    now = () => Date.now(),
    config = {},
}) {
    const heartbeatIntervalMs = config.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS;
    const activeWindowMs = config.activeWindowMs ?? ACTIVE_WINDOW_MS;
    const interactionThrottleMs = config.interactionThrottleMs ?? INTERACTION_THROTTLE_MS;
    const minSendIntervalMs = config.minSendIntervalMs ?? MIN_SEND_INTERVAL_MS;
    const endpoint = config.endpoint ?? HEARTBEAT_ENDPOINT;

    let lastInteractionAt = 0;
    let lastThrottleAt = 0;
    let lastSentAt = 0;
    let inFlight = false;
    let timerId = null;

    function isCurrentlyGenerating() {
        try {
            const ctx = getContext();
            return typeof ctx?.isGenerating === 'function' ? Boolean(ctx.isGenerating()) : false;
        } catch {
            return false;
        }
    }

    function isUserActive(currentTime = now()) {
        if (isHidden()) {
            return false;
        }
        if (isCurrentlyGenerating()) {
            return true;
        }
        return lastInteractionAt > 0 && (currentTime - lastInteractionAt) <= activeWindowMs;
    }

    async function sendHeartbeat({ force = false } = {}) {
        const currentTime = now();
        if (isHidden()) {
            return false;
        }
        if (!force && !isUserActive(currentTime)) {
            return false;
        }
        if (inFlight || (lastSentAt > 0 && currentTime - lastSentAt < minSendIntervalMs)) {
            return false;
        }

        inFlight = true;
        lastSentAt = currentTime;

        try {
            const ctx = getContext();
            const headers = typeof ctx?.getRequestHeaders === 'function'
                ? ctx.getRequestHeaders()
                : { 'Content-Type': 'application/json' };

            await fetchFn(endpoint, {
                method: 'POST',
                headers,
                body: JSON.stringify({ active: true }),
            });
            return true;
        } catch {
            // Silently ignore transient network errors; next active tick will retry.
            return false;
        } finally {
            inFlight = false;
        }
    }

    function recordActivity({ immediate = false, bypassThrottle = false } = {}) {
        if (isHidden()) {
            return;
        }
        const currentTime = now();
        if (!bypassThrottle && currentTime - lastThrottleAt < interactionThrottleMs) {
            return;
        }
        lastThrottleAt = currentTime;
        lastInteractionAt = currentTime;

        // If returning from idle (or requested immediately), notify backend right away (rate-limited).
        if (immediate || lastSentAt === 0 || (currentTime - lastSentAt) >= minSendIntervalMs) {
            void sendHeartbeat();
        }
    }

    function handleVisibilityChange() {
        if (!isHidden()) {
            recordActivity({ immediate: true, bypassThrottle: true });
        }
    }

    function tick() {
        if (isUserActive()) {
            void sendHeartbeat();
        }
    }

    function start(setIntervalFn = setInterval) {
        if (timerId !== null) {
            return;
        }
        if (!isHidden()) {
            recordActivity({ immediate: true, bypassThrottle: true });
        }
        timerId = setIntervalFn(tick, heartbeatIntervalMs);
    }

    function stop(clearIntervalFn = clearInterval) {
        if (timerId !== null) {
            clearIntervalFn(timerId);
            timerId = null;
        }
    }

    return {
        recordActivity,
        handleVisibilityChange,
        sendHeartbeat,
        isUserActive,
        tick,
        start,
        stop,
    };
}

/**
 * Bootstrap the extension inside SillyTavern's browser environment.
 */
function bootstrapBrowserExtension() {
    if (typeof window === 'undefined' || typeof document === 'undefined' || typeof globalThis.SillyTavern === 'undefined') {
        return;
    }

    const monitor = createIdleMonitor({
        getContext: () => globalThis.SillyTavern.getContext(),
        fetchFn: (...args) => window.fetch(...args),
        isHidden: () => document.hidden,
    });

    const init = () => {
        const { eventSource, event_types } = globalThis.SillyTavern.getContext();

        // 1. Track real screen / input interactions while tab is visible.
        for (const eventName of DOM_ACTIVITY_EVENTS) {
            window.addEventListener(eventName, () => monitor.recordActivity(), { passive: true, capture: true });
        }

        // 2. Stop heartbeats when tab is hidden; resume immediately when user returns.
        document.addEventListener('visibilitychange', () => monitor.handleVisibilityChange());
        window.addEventListener('focus', () => monitor.recordActivity({ immediate: true, bypassThrottle: true }));

        // 3. Track SillyTavern chat interactions.
        if (eventSource && event_types) {
            const stEvents = [
                event_types.MESSAGE_SENT,
                event_types.GENERATION_STARTED,
                event_types.CHAT_CHANGED,
                event_types.MESSAGE_EDITED,
                event_types.MESSAGE_SWIPED,
            ].filter(Boolean);

            for (const evt of stEvents) {
                eventSource.on(evt, () => monitor.recordActivity({ immediate: true, bypassThrottle: true }));
            }
        }

        monitor.start();
    };

    const { eventSource, event_types } = globalThis.SillyTavern.getContext();
    if (eventSource && event_types?.APP_READY) {
        eventSource.on(event_types.APP_READY, init);
    } else {
        init();
    }
}

bootstrapBrowserExtension();
