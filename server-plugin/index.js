'use strict';

const fs = require('fs');
const path = require('path');

const DEFAULT_OUTPUT_FILE = '/tmp/st_last_active';

/**
 * Resolve the target file path (can be overridden via ST_LAST_ACTIVE_FILE for testing/custom paths).
 * @returns {string}
 */
function getOutputFilePath() {
    return process.env.ST_LAST_ACTIVE_FILE || DEFAULT_OUTPUT_FILE;
}

let writeSeq = 0;

/**
 * Atomically overwrite the target file with the current 10-digit Unix timestamp (seconds),
 * with no trailing newline and no extra formatting.
 * @param {string} [filePath]
 * @param {number} [nowMs]
 * @returns {string} The written timestamp string
 */
function writeLastActiveTimestamp(filePath = getOutputFilePath(), nowMs = Date.now()) {
    const timestamp = String(Math.floor(nowMs / 1000));
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });

    // Write to a sibling temp file and rename atomically so external readers never see a truncated file.
    const tmpFile = path.join(dir, `.${path.basename(filePath)}.tmp.${process.pid}.${++writeSeq}`);
    fs.writeFileSync(tmpFile, timestamp, { encoding: 'utf8', mode: 0o644 });
    fs.renameSync(tmpFile, filePath);

    return timestamp;
}

/**
 * Initialize the SillyTavern server plugin.
 * @param {import('express').Router} router Express router mounted at /api/plugins/idle-monitor
 * @returns {Promise<void>}
 */
async function init(router) {
    const outputFile = getOutputFilePath();

    // Write immediately on server/plugin startup to prevent false-idle right after boot.
    try {
        const ts = writeLastActiveTimestamp(outputFile);
        console.log(`[idle-monitor] Initialized. Wrote startup timestamp ${ts} to ${outputFile}`);
    } catch (error) {
        console.error(`[idle-monitor] Failed to write startup timestamp to ${outputFile}:`, error);
    }

    // Receive active heartbeats from the frontend UI extension.
    router.post('/heartbeat', (req, res) => {
        // Ignore explicit inactive payloads if ever sent; only touch the file on active heartbeats.
        if (req.body && req.body.active === false) {
            return res.status(204).end();
        }

        try {
            writeLastActiveTimestamp(outputFile);
            return res.status(204).end();
        } catch (error) {
            console.error(`[idle-monitor] Failed to update ${outputFile}:`, error);
            return res.status(500).json({ error: 'Failed to update activity timestamp' });
        }
    });
}

/**
 * Clean up plugin resources on server shutdown.
 * Does NOT touch /tmp/st_last_active on exit.
 * @returns {Promise<void>}
 */
async function exit() {
    // Nothing to clean up.
}

module.exports = {
    init,
    exit,
    info: {
        id: 'idle-monitor',
        name: 'Idle Monitor',
        description: 'Records active frontend heartbeats as a Unix timestamp in /tmp/st_last_active',
    },
    // Exported for unit testing.
    writeLastActiveTimestamp,
    getOutputFilePath,
};
