'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const plugin = require('../server-plugin/index.js');

function createMockRouter() {
    const routes = new Map();
    return {
        post(routePath, handler) {
            routes.set(`POST ${routePath}`, handler);
        },
        getHandler(method, routePath) {
            return routes.get(`${method} ${routePath}`);
        },
    };
}

function invokeHandler(handler, body) {
    return new Promise((resolve) => {
        const res = {
            statusCode: 200,
            payload: undefined,
            status(code) {
                this.statusCode = code;
                return this;
            },
            json(data) {
                this.payload = data;
                resolve(this);
                return this;
            },
            end() {
                resolve(this);
                return this;
            },
        };
        handler({ body }, res);
    });
}

test('writeLastActiveTimestamp writes exact 10-digit unix seconds without newline and overwrites atomically', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-idle-test-'));
    const targetFile = path.join(tmpDir, 'st_last_active');

    try {
        const ts1 = plugin.writeLastActiveTimestamp(targetFile, 1_735_210_000_999);
        assert.equal(ts1, '1735210000');

        const raw1 = fs.readFileSync(targetFile, 'utf8');
        assert.equal(raw1, '1735210000');
        assert.equal(Buffer.byteLength(raw1, 'utf8'), 10);
        assert.match(raw1, /^\d{10}$/);

        // Overwrite with a newer timestamp — must replace, not append.
        const ts2 = plugin.writeLastActiveTimestamp(targetFile, 1_735_210_123_456);
        assert.equal(ts2, '1735210123');
        const raw2 = fs.readFileSync(targetFile, 'utf8');
        assert.equal(raw2, '1735210123');
        assert.equal(Buffer.byteLength(raw2, 'utf8'), 10);

        // Ensure no leftover temp files remain.
        const files = fs.readdirSync(tmpDir);
        assert.deepEqual(files, ['st_last_active']);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('init writes startup timestamp immediately, heartbeat updates it, active:false and exit do not touch it', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-idle-init-'));
    const targetFile = path.join(tmpDir, 'st_last_active');
    const prevEnv = process.env.ST_LAST_ACTIVE_FILE;
    process.env.ST_LAST_ACTIVE_FILE = targetFile;

    try {
        const router = createMockRouter();
        await plugin.init(router);

        // 1. Startup timestamp written immediately.
        assert.equal(fs.existsSync(targetFile), true);
        const startupContent = fs.readFileSync(targetFile, 'utf8');
        assert.match(startupContent, /^\d{10}$/);

        const handler = router.getHandler('POST', '/heartbeat');
        assert.equal(typeof handler, 'function');

        // Backdate file content to verify whether subsequent calls touch it.
        fs.writeFileSync(targetFile, '1700000000', 'utf8');

        // 2. Inactive payload must NOT touch the file.
        const inactiveRes = await invokeHandler(handler, { active: false });
        assert.equal(inactiveRes.statusCode, 204);
        assert.equal(fs.readFileSync(targetFile, 'utf8'), '1700000000');

        // 3. Active heartbeat must overwrite with current 10-digit timestamp.
        const activeRes = await invokeHandler(handler, { active: true });
        assert.equal(activeRes.statusCode, 204);
        const updatedContent = fs.readFileSync(targetFile, 'utf8');
        assert.match(updatedContent, /^\d{10}$/);
        assert.notEqual(updatedContent, '1700000000');

        // 4. exit() must NOT touch the file.
        fs.writeFileSync(targetFile, '1700000001', 'utf8');
        await plugin.exit();
        assert.equal(fs.readFileSync(targetFile, 'utf8'), '1700000001');
    } finally {
        if (prevEnv === undefined) {
            delete process.env.ST_LAST_ACTIVE_FILE;
        } else {
            process.env.ST_LAST_ACTIVE_FILE = prevEnv;
        }
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
