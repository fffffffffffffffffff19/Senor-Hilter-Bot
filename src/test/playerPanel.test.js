const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');

function asyncSpy(implementation = async () => undefined) {
    const calls = [];
    return {
        calls,
        fn: async (...args) => {
            calls.push(args);
            return implementation(...args);
        },
    };
}

function loadPlayerPanel(config, queueMessage) {
    const modulePath = path.resolve(__dirname, '../panels/playerPanel.js');
    const resolveFromModule = createRequire(modulePath);
    const webhook = {
        send: asyncSpy(),
        editMessage: asyncSpy(),
    };
    const channel = {
        isTextBased: () => true,
        messages: {
            fetch: asyncSpy(async (messageId) => {
                if (messageId === config.queueMessage) return queueMessage;
                const error = new Error('Unknown message');
                error.code = 10008;
                throw error;
            }).fn,
        },
    };
    const guildUpdate = asyncSpy();
    const mocks = new Map(
        [
            ['../class/guildTemplate', { guildGet: async () => config, guildUpdate: guildUpdate.fn }],
            ['../class/logger', { createLogger: { warn() {} } }],
            ['../func/playerErrorHandler', async () => ({ webhook, playerMessage: { id: 'player-message' } })],
            ['../assets/embeds/playerEmbed', () => ({})],
            ['../buttons/creating/playerButtons', { row1: {}, row2: {} }],
            ['../utils/trackDetails', () => ({})],
        ].map(([request, exports]) => [resolveFromModule.resolve(request), exports]),
    );
    const originalLoad = Module._load;
    Module._load = function (request, parent, isMain) {
        const resolvedPath = Module._resolveFilename(request, parent, isMain);
        if (mocks.has(resolvedPath)) return mocks.get(resolvedPath);
        return originalLoad.call(this, request, parent, isMain);
    };

    delete require.cache[modulePath];
    let playerPanel;
    try {
        playerPanel = require(modulePath);
    } finally {
        Module._load = originalLoad;
    }

    const client = {
        channels: { cache: { get: () => channel } },
    };
    return { playerPanel, client, channel, webhook, guildUpdate };
}

test('deletes the queue message and clears its stored ID when the queue is empty', async () => {
    const deleteQueueMessage = asyncSpy();
    const queueMessage = { id: 'queue-message', delete: deleteQueueMessage.fn };
    const config = { textChannel: 'music-channel', queueMessage: 'queue-message' };
    const { playerPanel, client, webhook, guildUpdate } = loadPlayerPanel(config, queueMessage);

    await playerPanel.updateQueuePanel(client, 'guild-1', []);

    assert.equal(deleteQueueMessage.calls.length, 1);
    assert.deepEqual(guildUpdate.calls, [[{ guildId: 'guild-1', queueMessage: null }]]);
    assert.equal(webhook.send.calls.length, 0);
    assert.equal(webhook.editMessage.calls.length, 0);
});

test('does not create an empty queue message when no tracks are queued', async () => {
    const config = { textChannel: 'music-channel', queueMessage: null };
    const { playerPanel, client, webhook, guildUpdate } = loadPlayerPanel(config);

    await playerPanel.updateQueuePanel(client, 'guild-1', []);

    assert.equal(webhook.send.calls.length, 0);
    assert.equal(webhook.editMessage.calls.length, 0);
    assert.equal(guildUpdate.calls.length, 0);
});
