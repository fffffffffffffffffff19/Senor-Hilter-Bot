const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');

const commandDirectory = path.resolve(__dirname, '../commands');
const expectedCommands = [
    'autoplay',
    'help',
    'pause',
    'play',
    'previous',
    'repeat',
    'response',
    'resume',
    'sending',
    'setchannel',
    'setup',
    'shuffle',
    'skip',
    'stop',
];

function loadModule(modulePath, mocks) {
    const resolveFromModule = createRequire(modulePath);
    const replacements = new Map(
        Object.entries(mocks).map(([request, exports]) => [resolveFromModule.resolve(request), exports]),
    );
    const originalLoad = Module._load;

    Module._load = function (request, parent, isMain) {
        const resolvedPath = Module._resolveFilename(request, parent, isMain);
        if (replacements.has(resolvedPath)) return replacements.get(resolvedPath);
        return originalLoad.call(this, request, parent, isMain);
    };

    delete require.cache[modulePath];
    try {
        return require(modulePath);
    } finally {
        Module._load = originalLoad;
    }
}

function loadCommand(relativePath, mocks) {
    return loadModule(path.join(commandDirectory, relativePath), mocks);
}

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

function makeInteraction(overrides = {}) {
    const calls = {
        reply: [],
        followUp: [],
        deferReply: [],
        editReply: [],
        deleteReply: [],
    };
    const interaction = {
        id: 'interaction-1',
        guildId: 'guild-1',
        channelId: 'text-channel-1',
        user: { id: 'user-1' },
        client: {},
        options: {
            getString: () => null,
            getAttachment: () => null,
            getChannel: () => null,
        },
        replied: false,
        deferred: false,
        async reply(payload) {
            calls.reply.push(payload);
            this.replied = true;
        },
        async followUp(payload) {
            calls.followUp.push(payload);
        },
        async deferReply(payload) {
            calls.deferReply.push(payload);
            this.deferred = true;
        },
        async editReply(payload) {
            calls.editReply.push(payload);
        },
        async deleteReply() {
            calls.deleteReply.push([]);
        },
        ...overrides,
    };

    return { interaction, calls };
}

function commandErrorHandler(values = {}) {
    return async () => ({ guildId: 'guild-1', player: {}, voiceChannel: { id: 'voice-1' }, ...values });
}

test('discovers every registered slash command', () => {
    const { findCommands } = require('../class/fileExplorer');
    const mainPath = createRequire(path.join(commandDirectory, 'music/play.js')).resolve('../../main');
    const originalLoad = Module._load;
    Module._load = function (request, parent, isMain) {
        if (Module._resolveFilename(request, parent, isMain) === mainPath) return { lavalink: {} };
        return originalLoad.call(this, request, parent, isMain);
    };

    let commands;
    try {
        commands = findCommands();
    } finally {
        Module._load = originalLoad;
    }

    assert.deepEqual(
        commands.map((command) => command.data.name).sort(),
        expectedCommands,
    );
});

test('registers Discord event handlers only once during startup', async () => {
    const { EventEmitter } = require('node:events');
    const { Collection } = require('discord.js');
    const appPath = path.resolve(__dirname, '../app.js');
    const eventsHandlerPath = path.resolve(__dirname, '../handlers/events.js');
    const resolveFromApp = createRequire(appPath);
    const client = new EventEmitter();
    const lavalink = new EventEmitter();
    const registration = asyncSpy();
    const login = asyncSpy();
    const addColumn = asyncSpy();
    client.login = login.fn;
    lavalink.sendRawData = async () => undefined;

    const mocks = new Map(
        [
            ['dotenv', { config() { } }],
            ['discord.js', { Collection }],
            ['./main', { client, lavalink }],
            [
                './class/fileExplorer',
                {
                    findHandlers: () => [eventsHandlerPath],
                    findEvents: () => [{ name: 'ready', once: true, execute: async () => undefined }],
                },
            ],
            ['./class/logger', { createLogger: { error() { }, warn() { } }, fileName: () => 'app.js' }],
            ['./database/sequelize', {
                authenticate: async () => undefined,
                getQueryInterface: () => ({
                    describeTable: async () => ({}),
                    addColumn: addColumn.fn,
                }),
            }],
            ['./database/models/guildConfig', {
                sync: async () => undefined,
                getTableName: () => 'guildConfigs',
                rawAttributes: { queueMessage: { type: 'TEXT' } },
            }],
            ['./audio/events', registration.fn],
        ].map(([request, exports]) => [resolveFromApp.resolve(request), exports]),
    );
    const originalLoad = Module._load;
    const requiredVariables = ['TOKEN', 'CLIENT_ID', 'LAVALINK_PASSWORD'];
    const originalEnvironment = Object.fromEntries(
        requiredVariables.map((key) => [key, process.env[key]]),
    );
    requiredVariables.forEach((key) => {
        process.env[key] = `test-${key}`;
    });

    Module._load = function (request, parent, isMain) {
        const resolvedPath = Module._resolveFilename(request, parent, isMain);
        if (mocks.has(resolvedPath)) return mocks.get(resolvedPath);
        return originalLoad.call(this, request, parent, isMain);
    };

    delete require.cache[appPath];
    delete require.cache[eventsHandlerPath];
    try {
        const start = require(appPath);
        await start();

        assert.equal(client.listenerCount('ready'), 1);
        assert.equal(client.listenerCount('raw'), 1);
        assert.equal(login.calls.length, 1);
        assert.equal(registration.calls.length, 1);
        assert.deepEqual(addColumn.calls[0], ['guildConfigs', 'queueMessage', { type: 'TEXT' }]);
    } finally {
        Module._load = originalLoad;
        delete require.cache[appPath];
        delete require.cache[eventsHandlerPath];
        requiredVariables.forEach((key) => {
            if (originalEnvironment[key] === undefined) delete process.env[key];
            else process.env[key] = originalEnvironment[key];
        });
    }
});

test('waits for the configured Lavalink node before initializing its WebSocket', async () => {
    const node = { options: { host: '127.0.0.1', port: 2333 } };
    const calls = [];
    const waitForLavalink = asyncSpy(async (connectedNode) => {
        assert.equal(connectedNode, node);
        calls.push('ready');
    });
    const init = asyncSpy(async () => calls.push('init'));
    const setPresence = asyncSpy();
    const client = {
        lavalink: {
            nodeManager: { nodes: { get: () => node } },
            init: init.fn,
        },
        user: { id: 'bot-1', username: 'Test bot', setPresence: setPresence.fn },
    };
    const originalConsoleLog = console.log;
    const event = loadModule(path.resolve(__dirname, '../events/bot-started/botStarted.js'), {
        '../../assets/txt/logoCmd.js': 'logo',
        '../../assets/txt/botStatus.js': () => 'status',
        '../../../config.js': { clientPresence: 'test', clientStatus: 'online' },
        '../../audio/waitForLavalink': waitForLavalink.fn,
        '../../class/botConfig': { load: async () => ({}) },
    });

    console.log = () => undefined;
    try {
        await event.execute(client);
    } finally {
        console.log = originalConsoleLog;
    }

    assert.deepEqual(calls, ['ready', 'init']);
    assert.deepEqual(init.calls[0][0], { id: 'bot-1', username: 'Test bot' });
    assert.equal(setPresence.calls.length, 1);
});

test('waits and retries when Lavalink is still starting', async () => {
    let attempts = 0;
    const sleeps = [];
    const warnings = asyncSpy();
    const waitForLavalink = loadModule(path.resolve(__dirname, '../audio/waitForLavalink.js'), {
        '../class/logger': {
            createLogger: { warn: warnings.fn },
            fileName: () => 'waitForLavalink.js',
        },
    });

    await waitForLavalink(
        { options: { host: '127.0.0.1', port: 2333, authorization: 'test-password', secure: false } },
        {
            fetchImpl: async (url, options) => {
                attempts += 1;
                assert.equal(url, 'http://127.0.0.1:2333/v4/info');
                assert.equal(options.headers.Authorization, 'test-password');
                if (attempts === 1) throw new TypeError('Connection refused');
                return { ok: true, status: 200 };
            },
            sleep: async (milliseconds) => sleeps.push(milliseconds),
        },
    );

    assert.equal(attempts, 2);
    assert.deepEqual(sleeps, [2000]);
    assert.equal(warnings.calls.length, 1);
});

test('reports an incorrect Lavalink password without retrying', async () => {
    const waitForLavalink = loadModule(path.resolve(__dirname, '../audio/waitForLavalink.js'), {
        '../class/logger': { createLogger: { warn() { } }, fileName: () => 'waitForLavalink.js' },
    });
    let attempts = 0;

    await assert.rejects(
        waitForLavalink(
            { options: { host: 'lavalink', port: 2333, authorization: 'test-password', secure: false } },
            {
                fetchImpl: async () => {
                    attempts += 1;
                    return { ok: false, status: 401 };
                },
                sleep: async () => undefined,
            },
        ),
        /check that LAVALINK_PASSWORD matches the server/,
    );
    assert.equal(attempts, 1);
});

test('reports an invalid Lavalink readiness endpoint without retrying', async () => {
    const waitForLavalink = loadModule(path.resolve(__dirname, '../audio/waitForLavalink.js'), {
        '../class/logger': { createLogger: { warn() { } }, fileName: () => 'waitForLavalink.js' },
    });
    let attempts = 0;

    await assert.rejects(
        waitForLavalink(
            { options: { host: 'lavalink', port: 2333, authorization: 'test-password', secure: false } },
            {
                fetchImpl: async () => {
                    attempts += 1;
                    return { ok: false, status: 404 };
                },
                sleep: async () => undefined,
            },
        ),
        /failed with HTTP 404/,
    );
    assert.equal(attempts, 1);
});

test('play searches and queues a track', async () => {
    const track = { info: { title: 'Test track' } };
    const queueAdd = asyncSpy();
    const play = asyncSpy();
    const metrics = [];
    const { interaction, calls } = makeInteraction({
        options: {
            getString: () => 'Test track',
            getAttachment: () => null,
        },
    });
    const player = {
        voiceChannelId: 'voice-1',
        connected: true,
        playing: false,
        paused: false,
        queue: { add: queueAdd.fn },
        search: asyncSpy(async () => {
            assert.equal(interaction.deferred, true);
            return { tracks: [track] };
        }).fn,
        play: play.fn,
    };
    const command = loadCommand('music/play.js', {
        '../../main': { lavalink: { getPlayer: () => null, createPlayer: () => player } },
        '../../class/guildTemplate': { guildGet: async () => ({ textChannel: 'music-text' }) },
        '../../panels/playerPanel': { updateQueuePanel: asyncSpy().fn },
        '../../class/logger': {
            createLogger: { error() { }, metric: (...args) => metrics.push(args) },
            fileName: () => 'play.js',
        },
        '../../func/commandErrorHandler': commandErrorHandler(),
        '../../assets/txt/response': { noSongSearch: 'No result.' },
    });

    await command.execute(interaction);

    assert.equal(queueAdd.calls.length, 1);
    assert.deepEqual(queueAdd.calls[0][0], [track]);
    assert.equal(play.calls.length, 1);
    assert.equal(calls.deferReply.length, 1);
    assert.match(calls.editReply[0].content, /Added 1 track/);
    assert.equal(track.requestTraceId, interaction.id);
    assert.ok(metrics.some(([event, fields]) => event === 'play_pipeline' && fields.phase === 'metadata_load'));
});

test('play rejects a request without a search term or attachment', async () => {
    const createPlayer = asyncSpy();
    const { interaction, calls } = makeInteraction();
    const command = loadCommand('music/play.js', {
        '../../main': { lavalink: { getPlayer: () => null, createPlayer: createPlayer.fn } },
        '../../class/guildTemplate': { guildGet: async () => ({}) },
        '../../class/logger': { createLogger: { error() { }, metric() { } }, fileName: () => 'play.js' },
        '../../func/commandErrorHandler': commandErrorHandler(),
        '../../assets/txt/response': { noSongSearch: 'No result.' },
    });

    await command.execute(interaction);

    assert.equal(createPlayer.calls.length, 0);
    assert.equal(calls.deferReply.length, 1);
    assert.match(calls.editReply[0].content, /Provide either/);
});

test('play explains Spotify Premium access errors', async () => {
    const spotifyError = new Error('Something went wrong while looking up the track.');
    spotifyError.code = 'SPOTIFY_LOOKUP_FAILED';
    const player = {
        voiceChannelId: 'voice-1',
        search: async () => {
            throw spotifyError;
        },
        destroy: asyncSpy().fn,
    };
    const { interaction, calls } = makeInteraction({
        options: {
            getString: () => 'https://open.spotify.com/track/4wYCZ6QS5EClBXqjakTieR',
            getAttachment: () => null,
        },
    });
    const command = loadCommand('music/play.js', {
        '../../main': { lavalink: { getPlayer: () => null, createPlayer: () => player } },
        '../../class/guildTemplate': { guildGet: async () => ({}) },
        '../../class/logger': { createLogger: { error() { }, metric() { } }, fileName: () => 'play.js' },
        '../../func/commandErrorHandler': commandErrorHandler(),
        '../../assets/txt/response': { noSongSearch: 'No result.' },
    });

    await command.execute(interaction);

    assert.equal(calls.deferReply.length, 1);
    assert.match(calls.editReply[0].content, /Lavalink logs/);
    assert.match(calls.editReply[0].content, /Premium/);
});

test('commandErrorHandler edits an already deferred validation response', async () => {
    const { interaction, calls } = makeInteraction({
        guild: {
            members: {
                fetch: async () => ({ voice: { channel: null } }),
            },
        },
        deferred: true,
    });
    const handler = loadModule(path.resolve(__dirname, '../func/commandErrorHandler.js'), {
        '../main': { lavalink: { getPlayer: () => null } },
        '../class/guildTemplate': { guildFetch: async () => true },
        '../assets/txt/response': {
            needVoiceChannel: 'Join a voice channel.',
            noQueue: 'Queue is empty.',
            noGuildOnDB: 'Guild is not configured.',
        },
    });

    const result = await handler(interaction, true);

    assert.equal(result.error, true);
    assert.equal(calls.reply.length, 0);
    assert.equal(calls.editReply[0].content, 'Join a voice channel.');
});

test('pause pauses playback and updates the guild state', async () => {
    const pause = asyncSpy();
    const guildUpdate = asyncSpy();
    const notice = asyncSpy();
    const { interaction, calls } = makeInteraction();
    const command = loadCommand('music/pause.js', {
        '../../class/guildTemplate': { guildUpdate: guildUpdate.fn },
        '../../assets/embeds/pausedEmbed': async (paused) => ({ paused }),
        '../../panels/playerPanel': { sendTemporaryNotice: notice.fn },
        '../../assets/txt/response': { hasPaused: 'Already paused.' },
        '../../func/commandErrorHandler': commandErrorHandler({ player: { paused: false, pause: pause.fn } }),
    });

    await command.execute(interaction);

    assert.equal(pause.calls.length, 1);
    assert.deepEqual(guildUpdate.calls[0][0], { guildId: 'guild-1', paused: true });
    assert.equal(notice.calls[0][2].embeds[0].paused, true);
    assert.equal(calls.deleteReply.length, 1);
});

test('resume resumes playback and clears the guild paused state', async () => {
    const resume = asyncSpy();
    const guildUpdate = asyncSpy();
    const notice = asyncSpy();
    const { interaction } = makeInteraction();
    const command = loadCommand('music/resume.js', {
        '../../class/guildTemplate': { guildUpdate: guildUpdate.fn },
        '../../assets/embeds/pausedEmbed': async (paused) => ({ paused }),
        '../../panels/playerPanel': { sendTemporaryNotice: notice.fn },
        '../../assets/txt/response': { notPaused: 'Not paused.' },
        '../../func/commandErrorHandler': commandErrorHandler({ player: { paused: true, resume: resume.fn } }),
    });

    await command.execute(interaction);

    assert.equal(resume.calls.length, 1);
    assert.deepEqual(guildUpdate.calls[0][0], { guildId: 'guild-1', paused: false });
    assert.equal(notice.calls[0][2].embeds[0].paused, false);
});

test('skip skips the current track when the queue has more tracks', async () => {
    const currentTrack = { info: { title: 'Current track' } };
    const skip = asyncSpy();
    const notice = asyncSpy();
    const { interaction } = makeInteraction();
    const command = loadCommand('music/skip.js', {
        '../../class/guildTemplate': { guildGet: async () => ({ autoplay: false }) },
        '../../assets/txt/response': { noQueueToSkip: 'No queued track.' },
        '../../panels/playerPanel': { sendTemporaryNotice: notice.fn },
        '../../assets/embeds/songSkipedEmbed': (track) => ({ track }),
        '../../func/commandErrorHandler': commandErrorHandler({
            player: { queue: { tracks: [{}], current: currentTrack }, skip: skip.fn },
        }),
    });

    await command.execute(interaction);

    assert.equal(skip.calls.length, 1);
    assert.equal(notice.calls[0][2].embeds[0].track, currentTrack);
});

test('skip rejects an empty queue when autoplay is disabled', async () => {
    const skip = asyncSpy();
    const { interaction, calls } = makeInteraction();
    const command = loadCommand('music/skip.js', {
        '../../class/guildTemplate': { guildGet: async () => ({ autoplay: false }) },
        '../../assets/txt/response': { noQueueToSkip: 'No queued track.' },
        '../../panels/playerPanel': { sendTemporaryNotice: asyncSpy().fn },
        '../../assets/embeds/songSkipedEmbed': () => ({}),
        '../../func/commandErrorHandler': commandErrorHandler({
            player: { queue: { tracks: [], current: {} }, skip: skip.fn },
        }),
    });

    await command.execute(interaction);

    assert.equal(skip.calls.length, 0);
    assert.equal(calls.reply[0].content, 'No queued track.');
});

test('previous plays the previous track when one exists', async () => {
    const playPrevious = asyncSpy(async () => true);
    const { interaction, calls } = makeInteraction();
    const command = loadCommand('music/previous.js', {
        '../../assets/txt/response': { noPreviousSong: 'No previous track.' },
        '../../audio/controls': { playPrevious: playPrevious.fn },
        '../../func/commandErrorHandler': commandErrorHandler({ player: { id: 'player-1' } }),
    });

    await command.execute(interaction);

    assert.equal(playPrevious.calls[0][0].id, 'player-1');
    assert.equal(calls.deleteReply.length, 1);
});

test('previous reports when there is no previous track', async () => {
    const { interaction, calls } = makeInteraction();
    const command = loadCommand('music/previous.js', {
        '../../assets/txt/response': { noPreviousSong: 'No previous track.' },
        '../../audio/controls': { playPrevious: asyncSpy(async () => false).fn },
        '../../func/commandErrorHandler': commandErrorHandler({ player: {} }),
    });

    await command.execute(interaction);

    assert.equal(calls.reply[0].content, 'No previous track.');
});

test('stop resets playback settings, stops the player, and clears the panel', async () => {
    const guildUpdate = asyncSpy();
    const stop = asyncSpy();
    const resetPlayerPanel = asyncSpy();
    const { interaction } = makeInteraction();
    const command = loadCommand('music/stop.js', {
        '../../class/guildTemplate': { guildUpdate: guildUpdate.fn },
        '../../panels/playerPanel': { resetPlayerPanel: resetPlayerPanel.fn },
        '../../audio/controls': { stop: stop.fn },
        '../../func/commandErrorHandler': commandErrorHandler({ player: { id: 'player-1' } }),
    });

    await command.execute(interaction);

    assert.deepEqual(guildUpdate.calls[0][0], {
        guildId: 'guild-1',
        autoplay: false,
        paused: false,
        repeatMode: false,
    });
    assert.equal(stop.calls[0][0].id, 'player-1');
    assert.equal(resetPlayerPanel.calls[0][1], 'guild-1');
});

test('shuffle shuffles the queue and reports success', async () => {
    const shuffle = asyncSpy();
    const notice = asyncSpy();
    const updateQueuePanel = asyncSpy();
    const { interaction } = makeInteraction();
    const command = loadCommand('music/shuffle.js', {
        '../../audio/controls': { shuffle: shuffle.fn },
        '../../panels/playerPanel': { sendTemporaryNotice: notice.fn, updateQueuePanel: updateQueuePanel.fn },
        '../../func/commandErrorHandler': commandErrorHandler({
            player: { id: 'player-1', queue: { tracks: [] } },
        }),
    });

    await command.execute(interaction);

    assert.equal(shuffle.calls[0][0].id, 'player-1');
    assert.deepEqual(updateQueuePanel.calls[0].slice(0, 3), [interaction.client, 'guild-1', []]);
    assert.equal(notice.calls[0][2].content, 'Queue shuffled.');
});

test('shuffle button refreshes the queue list after shuffling', async () => {
    const calls = [];
    const tracks = [{ info: { title: 'Shuffled track' } }];
    const player = { queue: { tracks } };
    const shuffle = asyncSpy(async () => calls.push('shuffle'));
    const updateQueuePanel = asyncSpy(async () => calls.push('queue'));
    const { interaction } = makeInteraction({
        async deferUpdate() {
            calls.push('defer');
        },
    });
    const script = loadModule(path.resolve(__dirname, '../buttons/scripts/shuffleScript.js'), {
        '../../audio/controls': { shuffle: shuffle.fn },
        '../../panels/playerPanel': {
            sendTemporaryNotice: asyncSpy().fn,
            updateQueuePanel: updateQueuePanel.fn,
        },
        '../../func/commandErrorHandler': commandErrorHandler({ player }),
    });

    await script.execute(interaction);

    assert.deepEqual(calls, ['shuffle', 'defer', 'queue']);
    assert.deepEqual(updateQueuePanel.calls[0], [interaction.client, 'guild-1', tracks]);
});

test('repeat toggles repeat mode and publishes the updated state', async () => {
    const toggleRepeat = asyncSpy(async () => ({ enabled: true }));
    const notice = asyncSpy();
    const { interaction } = makeInteraction();
    const command = loadCommand('music/repeat.js', {
        '../../audio/controls': { toggleRepeat: toggleRepeat.fn },
        '../../assets/embeds/repeatModeEmbed': async (enabled) => ({ enabled }),
        '../../panels/playerPanel': { sendTemporaryNotice: notice.fn },
        '../../func/commandErrorHandler': commandErrorHandler({ player: {}, guildId: 'guild-1' }),
    });

    await command.execute(interaction);

    assert.equal(toggleRepeat.calls.length, 1);
    assert.equal(notice.calls[0][2].embeds[0].enabled, true);
});

test('repeat reports when repeat mode cannot be toggled', async () => {
    const { interaction, calls } = makeInteraction();
    const command = loadCommand('music/repeat.js', {
        '../../audio/controls': { toggleRepeat: asyncSpy(async () => ({ error: 'No current track.' })).fn },
        '../../assets/embeds/repeatModeEmbed': async () => ({}),
        '../../panels/playerPanel': { sendTemporaryNotice: asyncSpy().fn },
        '../../func/commandErrorHandler': commandErrorHandler({ player: {}, guildId: 'guild-1' }),
    });

    await command.execute(interaction);

    assert.equal(calls.reply[0].content, 'No current track.');
});

test('autoplay toggles the setting and publishes the updated state', async () => {
    const toggleAutoplay = asyncSpy(async () => ({ enabled: true }));
    const refreshAutoplayQueue = asyncSpy();
    const notice = asyncSpy();
    const { interaction } = makeInteraction();
    const command = loadCommand('music/autoplay.js', {
        '../../audio/controls': { toggleAutoplay: toggleAutoplay.fn },
        '../../panels/playerPanel': { sendTemporaryNotice: notice.fn },
        '../../audio/autoplay': { refreshAutoplayQueue: refreshAutoplayQueue.fn },
        '../../assets/embeds/autoplayEmbed': async (enabled) => ({ enabled }),
        '../../func/commandErrorHandler': commandErrorHandler({ player: {}, guildId: 'guild-1' }),
    });

    await command.execute(interaction);

    assert.equal(toggleAutoplay.calls.length, 1);
    assert.deepEqual(refreshAutoplayQueue.calls[0], [interaction.client, {}, true]);
    assert.equal(notice.calls[0][2].embeds[0].enabled, true);
});

test('help replies with the help embed', async () => {
    const helpEmbed = { title: 'Help' };
    const { interaction, calls } = makeInteraction();
    const command = loadCommand('misc/help.js', {
        '../../assets/txt/response': { helpEmbed },
    });

    await command.execute(interaction);

    assert.equal(calls.reply[0].embeds[0], helpEmbed);
});

for (const commandName of ['sending', 'response']) {
    test(`${commandName} replies with its development notice`, async () => {
        const { interaction, calls } = makeInteraction();
        const command = loadCommand(`api/${commandName}.js`, {});

        await command.execute(interaction);

        assert.match(calls.reply[0].content, /In development/);
    });
}

test('setup rejects members who are not the bot owner', async () => {
    const { interaction, calls } = makeInteraction({
        user: { id: 'member-1' },
        client: {
            application: { owner: { id: 'owner-1' }, fetch: async () => undefined },
        },
    });
    const command = loadCommand('admin/setup.js', {
        '../../../config': {},
        '../../class/botConfig': { set: async () => undefined },
        '../../class/guildTemplate': {},
        '../../class/webhookManager': {},
        '../../buttons/creating/playerButtons': {},
        '../../assets/embeds/playerEmbed': () => ({}),
    });

    await command.execute(interaction);

    assert.match(calls.editReply[0].content, /Only the bot owner/);
});

test('setup reuses an existing configured music channel', async () => {
    const channel = { id: 'music-text' };
    const { interaction, calls } = makeInteraction({
        user: { id: 'owner-1' },
        client: {
            application: { owner: { id: 'owner-1' }, fetch: async () => undefined },
            user: { setUsername: async () => undefined },
        },
        guild: {
            id: 'guild-1',
            channels: { cache: { get: (channelId) => (channelId === channel.id ? channel : undefined) } },
        },
        options: {
            getSubcommand: () => 'channel',
            getString: () => null,
            getAttachment: () => null,
            getChannel: () => null,
        },
    });
    const command = loadCommand('admin/setup.js', {
        '../../class/guildTemplate': {
            guildCreate: asyncSpy().fn,
            guildFetch: async () => true,
            guildGet: async () => ({ textChannel: channel.id, webhookMessage: 'message-1' }),
            guildUpdate: asyncSpy().fn,
        },
        '../../../config': { clientUsername: 'TestBot' },
        '../../class/botConfig': { set: async () => undefined },
        '../../class/webhookManager': {
            createWebhook: asyncSpy().fn,
            fetchWebhook: async () => true,
            getWebhook: () => ({ fetchMessage: async () => ({ id: 'message-1' }) }),
        },
        '../../buttons/creating/playerButtons': { row1: {}, row2: {} },
        '../../assets/embeds/playerEmbed': () => ({}),
    });

    await command.execute(interaction);

    assert.match(calls.editReply[0].content, /already a music text channel/);
});

test('setchannel creates the player message in a selected text channel', async () => {
    const { ChannelType } = require('discord.js');
    const selectedChannel = { id: 'new-music-text', type: ChannelType.GuildText };
    const guildUpdate = asyncSpy();
    const createWebhook = asyncSpy();
    const { interaction, calls } = makeInteraction({
        guild: { id: 'guild-1', channels: { cache: { get: () => undefined } } },
        options: { getChannel: () => selectedChannel },
    });
    const command = loadCommand('admin/setChannel.js', {
        '../../buttons/creating/playerButtons': { row1: {}, row2: {} },
        '../../class/guildTemplate': {
            guildUpdate: guildUpdate.fn,
            guildCreate: asyncSpy().fn,
            guildGet: async () => ({ textChannel: null, webhookMessage: null }),
            guildFetch: async () => true,
        },
        '../../class/webhookManager': {
            fetchWebhook: async () => false,
            getWebhook: () => ({ send: async () => ({ id: 'player-message' }) }),
            createWebhook: createWebhook.fn,
        },
        '../../assets/embeds/playerEmbed': () => ({}),
    });

    await command.execute(interaction);

    assert.equal(createWebhook.calls.length, 1);
    assert.equal(guildUpdate.calls[0][0].textChannel, selectedChannel);
    assert.match(calls.reply[0].content, /new bot player/);
});

test('setchannel rejects non-text channels', async () => {
    const { ChannelType, MessageFlags } = require('discord.js');
    const { interaction, calls } = makeInteraction({
        guild: { id: 'guild-1', channels: { cache: { get: () => undefined } } },
        options: { getChannel: () => ({ id: 'voice-1', type: ChannelType.GuildVoice }) },
    });
    const command = loadCommand('admin/setChannel.js', {
        '../../buttons/creating/playerButtons': { row1: {}, row2: {} },
        '../../class/guildTemplate': {
            guildUpdate: asyncSpy().fn,
            guildCreate: asyncSpy().fn,
            guildGet: async () => ({}),
            guildFetch: async () => true,
        },
        '../../class/webhookManager': {
            fetchWebhook: asyncSpy().fn,
            getWebhook: () => ({}),
            createWebhook: asyncSpy().fn,
        },
        '../../assets/embeds/playerEmbed': () => ({}),
    });

    await command.execute(interaction);

    assert.equal(calls.reply[0].flags, MessageFlags.Ephemeral);
    assert.match(calls.reply[0].content, /only text channel/);
});

test('lavalinkManager normalizes localized Spotify URLs and parses playlist and track results', async () => {
    const LavalinkManager = require('../audio/lavalinkManager');
    const dummyClient = {
        guilds: { cache: new Map() },
        ws: { on() { } },
    };
    const manager = new LavalinkManager(dummyClient, { password: 'test', host: '127.0.0.1', port: 2333 });

    let requestedQuery = null;
    manager.backend.loadTracks = async (q) => {
        requestedQuery = q;
        if (q.includes('album')) {
            return {
                loadType: 'playlist',
                data: {
                    tracks: [
                        { encoded: 'enc-1', info: { title: 'Track 1', author: 'Artist' } },
                        { encoded: 'enc-2', info: { title: 'Track 2', author: 'Artist' } },
                    ],
                },
            };
        }
        return {
            loadType: 'track',
            data: { encoded: 'enc-single', info: { title: 'Single Track', author: 'Artist' } },
        };
    };

    const player = manager.createPlayer({ guildId: 'guild-test', voiceChannelId: 'vc-test' });

    const albumResult = await player.search(
        { query: 'https://open.spotify.com/intl-pt/album/4LH4d3cOWNNXdsqFd4Bw1v?si=123' },
        { id: 'user-1' },
    );
    assert.equal(requestedQuery, 'https://open.spotify.com/album/4LH4d3cOWNNXdsqFd4Bw1v?si=123');
    assert.equal(albumResult.playlist, true);
    assert.equal(albumResult.tracks.length, 2);
    assert.equal(albumResult.tracks[0].info.title, 'Track 1');
    assert.equal(albumResult.tracks[0].requester.id, 'user-1');

    const trackResult = await player.search(
        { query: 'https://open.spotify.com/intl-es/track/7qiZfU4dY1lWllzX7mPBI3' },
        { id: 'user-2' },
    );
    assert.equal(requestedQuery, 'https://open.spotify.com/track/7qiZfU4dY1lWllzX7mPBI3');
    assert.equal(trackResult.playlist, false);
    assert.equal(trackResult.tracks.length, 1);
    assert.equal(trackResult.tracks[0].info.title, 'Single Track');
    assert.equal(trackResult.tracks[0].requester.id, 'user-2');
});

test('lavalinkManager caches bounded Spotify playlist metadata and reapplies the requester', async () => {
    const LavalinkManager = require('../audio/lavalinkManager');
    const manager = new LavalinkManager(
        { guilds: { cache: new Map() }, ws: { on() { } } },
        { password: 'test', host: '127.0.0.1', port: 2333 },
    );
    let loads = 0;
    manager.backend.loadTracks = async () => {
        loads += 1;
        return {
            loadType: 'playlist',
            data: {
                tracks: Array.from({ length: 64 }, (_, index) => ({
                    encoded: `spotify-track-${index}`,
                    info: { title: `Cached track ${index}`, sourceName: 'spotify' },
                })),
            },
        };
    };

    const player = manager.createPlayer({ guildId: 'guild-test', voiceChannelId: 'vc-test' });
    const first = await player.search(
        { query: 'https://open.spotify.com/playlist/playlistid123?si=first' },
        { id: 'user-1' },
    );
    const second = await player.search(
        { query: 'https://open.spotify.com/playlist/playlistid123?si=second' },
        { id: 'user-2' },
    );

    assert.equal(loads, 1);
    assert.equal(first.cacheHit, false);
    assert.equal(second.cacheHit, true);
    assert.equal(second.tracks[0].requester.id, 'user-2');

    for (let index = 2; index < 7; index += 1) {
        await player.search({
            query: `https://open.spotify.com/playlist/playlistid${index}`,
        });
    }

    const cachedTrackCount = [...manager.spotifyPlaylistCache.values()].reduce(
        (total, entry) => total + entry.tracks.length,
        0,
    );
    assert.ok(manager.spotifyPlaylistCache.size <= 4);
    assert.ok(cachedTrackCount <= 250);
});

test('lavalinkManager loads every supported direct URL without turning service errors into empty results', async () => {
    const LavalinkManager = require('../audio/lavalinkManager');
    const manager = new LavalinkManager(
        { guilds: { cache: new Map() }, ws: { on() { } } },
        { password: 'test', host: '127.0.0.1', port: 2333 },
    );
    const urls = [
        'https://www.youtube.com/watch?v=video',
        'https://soundcloud.com/artist/track',
        'https://artist.bandcamp.com/track/song',
        'https://www.twitch.tv/channel',
        'https://vimeo.com/123456',
        'https://cdn.example.com/audio.mp3',
        'https://open.spotify.com/track/track-id',
    ];
    const requestedUrls = [];

    manager.backend.loadTracks = async (url) => {
        requestedUrls.push(url);
        return {
            loadType: 'track',
            data: { encoded: 'encoded-track', info: { title: 'Track' } },
        };
    };

    const player = manager.createPlayer({ guildId: 'guild-test', voiceChannelId: 'vc-test' });
    for (const url of urls) {
        const result = await player.search({ query: url });
        assert.equal(result.tracks.length, 1);
    }
    assert.deepEqual(requestedUrls, urls);

    manager.backend.loadTracks = async () => ({
        loadType: 'error',
        data: { message: 'Spotify credentials are invalid.' },
    });
    await assert.rejects(
        player.search({ query: 'https://open.spotify.com/track/track-id' }),
        {
            code: 'SPOTIFY_LOOKUP_FAILED',
            message: /Spotify credentials are invalid/,
        },
    );
});

test('lavalinkManager prefers YouTube Music text search and falls back when it is empty', async () => {
    const LavalinkManager = require('../audio/lavalinkManager');
    const manager = new LavalinkManager(
        { guilds: { cache: new Map() }, ws: { on() { } } },
        { password: 'test', host: '127.0.0.1', port: 2333 },
    );
    const searches = [];
    manager.backend.tracks = async (query, source) => {
        searches.push(source);
        return source === 'ytmsearch'
            ? { loadType: 'search', data: [] }
            : { loadType: 'search', data: [{ encoded: 'encoded-track', info: { title: query } }] };
    };

    const player = manager.createPlayer({ guildId: 'guild-test', voiceChannelId: 'vc-test' });
    const result = await player.search({ query: '  artist - song  ' });
    assert.deepEqual(searches, ['ytmsearch', 'ytsearch']);
    assert.equal(result.tracks[0].info.title, 'artist - song');

    manager.backend.tracks = async () => ({
        loadType: 'error',
        data: { message: 'Search service unavailable.' },
    });
    await assert.rejects(player.search({ query: 'another song' }), /Search service unavailable/);
});

test('lavalinkManager filters labeled variants from text searches but leaves direct links alone', async () => {
    const LavalinkManager = require('../audio/lavalinkManager');
    const manager = new LavalinkManager(
        { guilds: { cache: new Map() }, ws: { on() {} } },
        { password: 'test', host: '127.0.0.1', port: 2333 },
    );
    const textSearches = [];
    manager.backend.tracks = async (query, source) => {
        textSearches.push({ query, source });
        if (query === 'Only variants') {
            return {
                loadType: 'search',
                data: [{ encoded: 'acoustic-only', info: { title: 'Crawling (Acoustic Rehearsal)' } }],
            };
        }
        return {
            loadType: 'search',
            data: [
                { encoded: 'acoustic', info: { title: 'Crawling (Acoustic Rehearsal)' } },
                { encoded: 'medley', info: { title: 'Points of Authority / 99 Problems / One Step Closer' } },
                { encoded: 'song', info: { title: 'In the End' } },
            ],
        };
    };
    manager.backend.loadTracks = async (query) => ({
        loadType: 'track',
        data: { encoded: 'linked-track', info: { title: 'Crawling Remix', uri: query } },
    });

    const player = manager.createPlayer({ guildId: 'guild-test', voiceChannelId: 'vc-test' });
    const textResult = await player.search({ query: 'Crawling' });
    const noValidTextResult = await player.search({ query: 'Only variants' });
    const linkedResult = await player.search({ query: 'https://www.youtube.com/watch?v=linked-track' });
    const explicitVersionResult = await player.search({ query: 'Crawling remix' });

    assert.deepEqual(textSearches[0], { query: 'Crawling', source: 'ytmsearch' });
    assert.deepEqual(textResult.tracks.map((track) => track.info.title), ['In the End']);
    assert.deepEqual(noValidTextResult.tracks, []);
    assert.equal(linkedResult.tracks[0].info.title, 'Crawling Remix');
    assert.deepEqual(explicitVersionResult.tracks.map((track) => track.info.title), [
        'Crawling (Acoustic Rehearsal)',
        'Points of Authority / 99 Problems / One Step Closer',
        'In the End',
    ]);
});

test('lavalinkManager reports queue and play timing when a track starts', () => {
    const { performance } = require('node:perf_hooks');
    const LavalinkManager = require('../audio/lavalinkManager');
    const manager = new LavalinkManager(
        { guilds: { cache: new Map() }, ws: { on() { } } },
        { password: 'test', host: '127.0.0.1', port: 2333 },
    );
    const player = manager.createPlayer({ guildId: 'guild-test', voiceChannelId: 'vc-test' });
    player.queue.current = {
        encoded: 'encoded-track',
        info: { title: 'Track', sourceName: 'spotify' },
        requestTraceId: 'trace-test',
        requestStartedAt: performance.now() - 30,
        enqueuedAt: performance.now() - 20,
        playRequestedAt: performance.now() - 10,
    };

    let started;
    manager.on('trackStart', (eventPlayer, track, timing) => {
        started = { eventPlayer, track, timing };
    });
    manager.backend.emit('trackStart', {
        guildId: 'guild-test',
        track: { encoded: 'encoded-track', info: { title: 'Track' } },
    });

    assert.equal(started.eventPlayer, player);
    assert.equal(started.track, player.queue.current);
    assert.equal(started.timing.requestId, 'trace-test');
    assert.ok(started.timing.requestToTrackStartMs >= 30);
    assert.ok(started.timing.queueWaitMs >= 20);
    assert.ok(started.timing.playRequestToTrackStartMs >= 10);
    assert.equal(started.timing.source, 'spotify');
});

test('autoplay buffers a full page behind user tracks and stays unique', async () => {
    const LavalinkManager = require('../audio/lavalinkManager');
    const manager = new LavalinkManager(
        { guilds: { cache: new Map() }, ws: { on() {} } },
        { password: 'test', host: '127.0.0.1', port: 2333 },
    );
    const player = manager.createPlayer({ guildId: 'guild-test', voiceChannelId: 'vc-test' });
    const currentTrack = {
        encoded: 'current-track',
        info: {
            title: 'Current track',
            author: 'Artist',
            identifier: 'current-track',
            uri: 'https://www.youtube.com/watch?v=current-track',
            sourceName: 'youtube',
        },
    };
    const recommendations = Array.from({ length: 7 }, (_, index) => ({
        encoded: `autoplay-track-${index + 1}`,
        info: { title: `Suggested track ${index + 1}`, identifier: `autoplay-track-${index + 1}` },
    }));
    const searchResults = [
        currentTrack,
        recommendations[0],
        {
            encoded: 'acoustic-version',
            info: { title: 'Current track (Acoustic Rehearsal)', identifier: 'acoustic-version' },
        },
        {
            encoded: 'medley',
            info: { title: 'Points of Authority / 99 Problems / One Step Closer', identifier: 'medley' },
        },
        {
            encoded: 'duplicate-autoplay-track',
            info: { title: 'Duplicate suggestion', identifier: 'autoplay-track-1' },
        },
        ...recommendations.slice(1),
    ];
    const search = asyncSpy(async () => ({ tracks: searchResults }));
    player.queue.current = currentTrack;
    player.search = search.fn;

    const autoplay = loadModule(path.resolve(__dirname, '../audio/autoplay.js'), {
        '../class/guildTemplate': { guildGet: async () => ({ autoplay: true }) },
        '../class/logger': { createLogger: { error() {} }, fileName: () => 'autoplay.js' },
        '../panels/playerPanel': { updateQueuePanel: async () => undefined },
    });

    const [firstRecommendation, concurrentRecommendation] = await Promise.all([
        autoplay.queueAutoplayRecommendations(player, currentTrack),
        autoplay.queueAutoplayRecommendations(player, currentTrack),
    ]);
    assert.deepEqual(firstRecommendation, recommendations);
    assert.deepEqual(concurrentRecommendation, recommendations);
    assert.equal(player.queue.countAutoplayTracks(), 7);
    assert.equal(
        search.calls[0][0].query,
        'https://www.youtube.com/watch?v=current-track&list=RDcurrent-track',
    );
    assert.deepEqual(player.queue.addAutoplayTracks([{ encoded: 'overflow' }]), []);

    const userTracks = [
        { encoded: 'user-track-1', info: { title: 'User track 1' } },
        { encoded: 'user-track-2', info: { title: 'User track 2' } },
    ];
    player.queue.add(userTracks);

    assert.deepEqual(await autoplay.queueAutoplayRecommendations(player, currentTrack), []);
    assert.equal(search.calls.length, 1);
    assert.deepEqual(player.queue.tracks, [...userTracks, ...recommendations]);
    assert.ok(recommendations.every((track) => track.queueSource === 'autoplay'));

    player.queue.shuffle();
    assert.deepEqual(
        player.queue.tracks.slice(0, userTracks.length).map((track) => track.encoded).sort(),
        userTracks.map((track) => track.encoded).sort(),
    );
    assert.deepEqual(player.queue.tracks.slice(userTracks.length), recommendations);
    assert.equal(player.queue.removeAutoplay(), 7);
    assert.deepEqual(
        player.queue.tracks.map((track) => track.encoded).sort(),
        userTracks.map((track) => track.encoded).sort(),
    );
});

test('autoplay seeds a YouTube radio mix for tracks without a YouTube URL', async () => {
    const LavalinkManager = require('../audio/lavalinkManager');
    const manager = new LavalinkManager(
        { guilds: { cache: new Map() }, ws: { on() {} } },
        { password: 'test', host: '127.0.0.1', port: 2333 },
    );
    const player = manager.createPlayer({ guildId: 'guild-test', voiceChannelId: 'vc-test' });
    const sourceTrack = {
        encoded: 'spotify-track',
        info: {
            title: 'Crawling',
            author: 'Linkin Park',
            identifier: 'spotify-track',
            sourceName: 'spotify',
        },
    };
    const seedTrack = {
        encoded: 'youtube-seed',
        info: {
            title: 'Crawling',
            author: 'Linkin Park',
            identifier: 'youtube-seed',
            uri: 'https://www.youtube.com/watch?v=youtube-seed',
            sourceName: 'youtube',
        },
    };
    const recommendations = [
        { info: { title: 'Crawling (Remix)', identifier: 'remix' } },
        { info: { title: 'In the End', identifier: 'recommendation-1' } },
        { info: { title: 'Numb', identifier: 'recommendation-2' } },
    ];
    const searches = [];
    player.queue.current = sourceTrack;
    player.search = asyncSpy(async ({ query }) => {
        searches.push(query);
        return query.startsWith('ytmsearch:') ? { tracks: [seedTrack] } : { tracks: [seedTrack, ...recommendations] };
    }).fn;

    const autoplay = loadModule(path.resolve(__dirname, '../audio/autoplay.js'), {
        '../class/guildTemplate': { guildGet: async () => ({ autoplay: true }) },
        '../class/logger': { createLogger: { error() {} }, fileName: () => 'autoplay.js' },
        '../panels/playerPanel': { updateQueuePanel: async () => undefined },
    });

    const added = await autoplay.queueAutoplayRecommendations(player, sourceTrack);

    assert.deepEqual(searches, [
        'ytmsearch:Linkin Park - Crawling',
        'https://www.youtube.com/watch?v=youtube-seed&list=RDyoutube-seed',
    ]);
    assert.deepEqual(added, recommendations.slice(1));
});

test('autoplay refills its buffer as recommendations start playing', async () => {
    const LavalinkManager = require('../audio/lavalinkManager');
    const manager = new LavalinkManager(
        { guilds: { cache: new Map() }, ws: { on() {} } },
        { password: 'test', host: '127.0.0.1', port: 2333 },
    );
    const player = manager.createPlayer({ guildId: 'guild-test', voiceChannelId: 'vc-test' });
    const currentTrack = {
        encoded: 'current-autoplay-track',
        info: {
            title: 'Current autoplay track',
            identifier: 'current-autoplay-track',
            uri: 'https://www.youtube.com/watch?v=current-autoplay-track',
            sourceName: 'youtube',
        },
        queueSource: 'autoplay',
    };
    const queuedTracks = Array.from({ length: 6 }, (_, index) => ({
        encoded: `queued-autoplay-${index + 1}`,
        info: { title: `Queued autoplay ${index + 1}`, identifier: `queued-autoplay-${index + 1}` },
    }));
    const nextRecommendation = {
        encoded: 'next-autoplay',
        info: { title: 'Next autoplay', identifier: 'next-autoplay' },
    };
    const search = asyncSpy(async () => ({ tracks: [currentTrack, ...queuedTracks, nextRecommendation] }));
    player.queue.current = currentTrack;
    player.queue.addAutoplayTracks(queuedTracks);
    player.search = search.fn;

    const autoplay = loadModule(path.resolve(__dirname, '../audio/autoplay.js'), {
        '../class/guildTemplate': { guildGet: async () => ({ autoplay: true }) },
        '../class/logger': { createLogger: { error() {} }, fileName: () => 'autoplay.js' },
        '../panels/playerPanel': { updateQueuePanel: async () => undefined },
    });

    const added = await autoplay.queueAutoplayRecommendations(player, currentTrack);

    assert.deepEqual(added, [nextRecommendation]);
    assert.equal(player.queue.countAutoplayTracks(), 7);
    assert.equal(player.queue.tracks.at(-1), nextRecommendation);
    assert.equal(search.calls.length, 1);
});

test('clearing autoplay while a search is pending prevents stale recommendations', async () => {
    const LavalinkManager = require('../audio/lavalinkManager');
    const manager = new LavalinkManager(
        { guilds: { cache: new Map() }, ws: { on() {} } },
        { password: 'test', host: '127.0.0.1', port: 2333 },
    );
    const player = manager.createPlayer({ guildId: 'guild-test', voiceChannelId: 'vc-test' });
    const currentTrack = {
        encoded: 'current-track',
        info: {
            title: 'Current track',
            identifier: 'current-track',
            uri: 'https://www.youtube.com/watch?v=current-track',
            sourceName: 'youtube',
        },
    };
    const recommendation = {
        encoded: 'autoplay-track',
        info: { title: 'Suggested track', identifier: 'autoplay-track' },
    };
    let resolveConfig;
    let notifyConfigRequested;
    const configPromise = new Promise((resolve) => {
        resolveConfig = resolve;
    });
    const configRequested = new Promise((resolve) => {
        notifyConfigRequested = resolve;
    });
    player.queue.current = currentTrack;
    player.search = async () => ({ tracks: [recommendation] });

    const autoplay = loadModule(path.resolve(__dirname, '../audio/autoplay.js'), {
        '../class/guildTemplate': {
            guildGet: async () => {
                notifyConfigRequested();
                return configPromise;
            },
        },
        '../class/logger': { createLogger: { error() {} }, fileName: () => 'autoplay.js' },
        '../panels/playerPanel': { updateQueuePanel: async () => undefined },
    });

    const pendingRecommendations = autoplay.queueAutoplayRecommendations(player, currentTrack);
    await configRequested;
    player.queue.removeAutoplay();
    resolveConfig({ autoplay: true });

    assert.deepEqual(await pendingRecommendations, []);
    assert.equal(player.queue.countAutoplayTracks(), 0);
});

test('trackStart prefetches autoplay before synchronizing the queue panel', async () => {
    const { EventEmitter } = require('node:events');
    const calls = [];
    const player = { guildId: 'guild-1', queue: { tracks: [] } };
    const recommendations = Array.from({ length: 7 }, (_, index) => ({
        queueSource: 'autoplay',
        info: { title: `Autoplay ${index + 1}` },
    }));
    const lavalink = new EventEmitter();
    const registerAudioEvents = loadModule(path.resolve(__dirname, '../audio/events.js'), {
        '../class/guildTemplate': {
            guildGet: async () => ({ autoplay: true }),
            guildUpdate: async () => undefined,
        },
        '../class/logger': {
            createLogger: { metric() {}, error() {}, warn() {} },
            fileName: () => 'events.js',
        },
        '../panels/playerPanel': {
            resetPlayerPanel: async () => undefined,
            updatePlayerPanel: async (...args) => {
                calls.push('player');
                assert.deepEqual(args[4], { refreshQueue: false });
            },
            updateQueuePanel: async (_client, _guildId, tracks) => {
                calls.push('queue');
                assert.deepEqual(tracks, recommendations);
            },
        },
        './autoplay': {
            queueAutoplayRecommendations: async () => {
                calls.push('prefetch');
                player.queue.tracks.push(...recommendations);
            },
        },
    });

    registerAudioEvents({}, lavalink);
    await lavalink.listeners('trackStart')[0](player, { info: { title: 'Current track' } });

    assert.deepEqual(calls, ['player', 'prefetch', 'queue']);
});

test('queueEnd starts a recovered autoplay track without publishing a transient queue update', async () => {
    const { EventEmitter } = require('node:events');
    const calls = [];
    const recommendation = { queueSource: 'autoplay' };
    const player = {
        guildId: 'guild-1',
        playing: false,
        queue: { current: null, previous: [{ info: { title: 'Previous track' } }], tracks: [] },
        async play() {
            calls.push('play');
            this.queue.current = recommendation;
            this.playing = true;
        },
        async destroy() {
            calls.push('destroy');
        },
    };
    const lavalink = new EventEmitter();
    const registerAudioEvents = loadModule(path.resolve(__dirname, '../audio/events.js'), {
        '../class/guildTemplate': {
            guildGet: async () => ({ autoplay: true }),
            guildUpdate: async () => undefined,
        },
        '../class/logger': {
            createLogger: { metric() {}, error() {}, warn() {} },
            fileName: () => 'events.js',
        },
        '../panels/playerPanel': {
            resetPlayerPanel: async () => calls.push('reset'),
            updatePlayerPanel: async () => undefined,
            updateQueuePanel: async () => calls.push('queue'),
        },
        './autoplay': {
            queueAutoplayRecommendations: async () => {
                calls.push('prefetch');
                player.queue.tracks.push(recommendation);
            },
        },
    });

    registerAudioEvents({}, lavalink);
    await lavalink.listeners('queueEnd')[0](player);

    assert.deepEqual(calls, ['prefetch', 'play']);
});
