const { EventEmitter } = require('node:events');
const { performance } = require('node:perf_hooks');
const { Lavalink: DiscordLavalink } = require('discord-lavalink');
const { MAX_AUTOPLAY_TRACKS } = require('../constants/queue');
const { filterTextSearchTracks } = require('../utils/musicSearch');

const SEARCH_PREFIX = /^(ytsearch|ytmsearch|scsearch|spsearch|dzsearch|amsearch|ymsearch):/i;
const SPOTIFY_LOCALE_PREFIX = /^(https?:\/\/(?:open\.)?spotify\.com\/)intl-[a-z-]+\//i;
const SPOTIFY_PLAYLIST_CACHE_TTL_MS = 5 * 60 * 1000;
const SPOTIFY_PLAYLIST_CACHE_MAX_ENTRIES = 4;
const SPOTIFY_PLAYLIST_CACHE_MAX_TRACKS = 250;

function normalizeQuery(query) {
    if (typeof query !== 'string' || !query.trim()) {
        throw new TypeError('A non-empty music query is required.');
    }

    return query.trim().replace(SPOTIFY_LOCALE_PREFIX, '$1');
}

function getSpotifyPlaylistCacheKey(query) {
    try {
        const url = new URL(query);
        const match = url.hostname === 'open.spotify.com' && url.pathname.match(/^\/playlist\/([a-zA-Z0-9]+)\/?$/);
        return match ? `spotify:playlist:${match[1]}` : null;
    } catch {
        return null;
    }
}

function getCachedSpotifyPlaylist(manager, key, requester) {
    if (!key) return null;

    const cached = manager.spotifyPlaylistCache.get(key);
    if (!cached) return null;
    if (cached.expiresAt <= Date.now()) {
        manager.spotifyPlaylistCache.delete(key);
        return null;
    }

    manager.spotifyPlaylistCache.delete(key);
    manager.spotifyPlaylistCache.set(key, cached);
    return cached.tracks.map((track) => normalizeTrack(track, requester)).filter(Boolean);
}

function cacheSpotifyPlaylist(manager, key, tracks) {
    if (
        !key ||
        tracks.length === 0 ||
        tracks.length > SPOTIFY_PLAYLIST_CACHE_MAX_TRACKS ||
        !tracks.every((track) => track.info.sourceName === 'spotify')
    ) {
        return;
    }

    manager.spotifyPlaylistCache.delete(key);
    let cachedTrackCount = [...manager.spotifyPlaylistCache.values()].reduce(
        (total, entry) => total + entry.tracks.length,
        0,
    );
    while (
        manager.spotifyPlaylistCache.size >= SPOTIFY_PLAYLIST_CACHE_MAX_ENTRIES ||
        cachedTrackCount + tracks.length > SPOTIFY_PLAYLIST_CACHE_MAX_TRACKS
    ) {
        const oldestKey = manager.spotifyPlaylistCache.keys().next().value;
        if (oldestKey === undefined) break;
        const oldest = manager.spotifyPlaylistCache.get(oldestKey);
        cachedTrackCount -= oldest.tracks.length;
        manager.spotifyPlaylistCache.delete(oldestKey);
    }

    manager.spotifyPlaylistCache.set(key, {
        tracks,
        expiresAt: Date.now() + SPOTIFY_PLAYLIST_CACHE_TTL_MS,
    });
}

function isUrl(query) {
    return /^https?:\/\//i.test(query);
}

function isSpotifyUrl(query) {
    try {
        const { hostname, protocol } = new URL(query);
        return (
            protocol === 'https:' &&
            ['open.spotify.com', 'spotify.com', 'www.spotify.com'].includes(hostname.toLowerCase())
        );
    } catch {
        return false;
    }
}

function isEmptyResult(result) {
    return (
        !result ||
        result.loadType === 'empty' ||
        (result.loadType === 'search' && Array.isArray(result.data) && result.data.length === 0)
    );
}

async function loadTracks(backend, query) {
    if (isUrl(query) || SEARCH_PREFIX.test(query)) {
        return backend.loadTracks(query);
    }

    const result = await backend.tracks(query, 'ytmsearch');
    return isEmptyResult(result) ? backend.tracks(query, 'ytsearch') : result;
}

function getTracks(result, query) {
    if (!result?.loadType) {
        throw new Error('Lavalink returned an invalid track search result.');
    }

    if (result.loadType === 'error') {
        const error = new Error(result.data?.message || 'Lavalink could not load this music request.');
        if (isSpotifyUrl(query)) error.code = 'SPOTIFY_LOOKUP_FAILED';
        throw error;
    }

    switch (result.loadType) {
        case 'track':
            return { playlist: false, tracks: [result.data] };
        case 'search':
            return { playlist: false, tracks: Array.isArray(result.data) ? result.data : [] };
        case 'playlist':
        case 'album':
            return {
                playlist: true,
                tracks: Array.isArray(result.data?.tracks) ? result.data.tracks : [],
            };
        case 'empty':
            return { playlist: false, tracks: [] };
        default:
            throw new Error(`Lavalink returned an unsupported load type: ${result.loadType}`);
    }
}

function normalizeTrack(rawTrack, requester) {
    if (!rawTrack?.encoded) return null;
    const info = rawTrack.info || {};
    const trackRequester = requester || rawTrack.requester || info.requester;
    return {
        encoded: rawTrack.encoded,
        info: {
            ...info,
            requester: trackRequester,
        },
        requester: trackRequester,
    };
}

class Queue {
    constructor() {
        this.tracks = [];
        this.current = null;
        this.previous = [];
        this.autoplayGeneration = 0;
    }

    add(tracks) {
        const tracksToAdd = (Array.isArray(tracks) ? tracks : [tracks]).filter(Boolean);
        const userTracks = tracksToAdd.filter((track) => track.queueSource !== 'autoplay');
        const autoplayTracks = tracksToAdd.filter((track) => track.queueSource === 'autoplay');
        const autoplayIndex = this.tracks.findIndex((track) => track.queueSource === 'autoplay');
        this.tracks.splice(autoplayIndex === -1 ? this.tracks.length : autoplayIndex, 0, ...userTracks);

        this.addAutoplayTracks(autoplayTracks);
    }

    addAutoplay(track) {
        return this.addAutoplayTracks([track]).length > 0;
    }

    addAutoplayTracks(tracks) {
        const tracksToAdd = (Array.isArray(tracks) ? tracks : [tracks]).filter(Boolean);
        const remainingSlots = Math.max(0, MAX_AUTOPLAY_TRACKS - this.countAutoplayTracks());
        const addedTracks = [];

        for (const track of tracksToAdd) {
            if (addedTracks.length >= remainingSlots) break;

            track.queueSource = 'autoplay';
            this.tracks.push(track);
            addedTracks.push(track);
        }

        return addedTracks;
    }

    hasAutoplayTrack() {
        return this.countAutoplayTracks() > 0;
    }

    countAutoplayTracks() {
        return this.tracks.filter((track) => track.queueSource === 'autoplay').length;
    }

    removeAutoplay() {
        const remainingTracks = this.tracks.filter((track) => track.queueSource !== 'autoplay');
        const removedCount = this.tracks.length - remainingTracks.length;
        this.autoplayGeneration += 1;
        this.tracks = remainingTracks;
        return removedCount;
    }

    shuffle() {
        const autoplayTracks = this.tracks.filter((track) => track.queueSource === 'autoplay');
        const userTracks = this.tracks.filter((track) => track.queueSource !== 'autoplay');

        for (let i = userTracks.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [userTracks[i], userTracks[j]] = [userTracks[j], userTracks[i]];
        }

        this.tracks = [...userTracks, ...autoplayTracks];
        return this.tracks;
    }

    clear() {
        this.autoplayGeneration += 1;
        this.tracks = [];
    }
}

class Player {
    constructor(manager, options) {
        this.manager = manager;
        this.guildId = options.guildId;
        this.voiceChannelId = options.voiceChannelId;
        this.textChannelId = options.textChannelId || null;
        this.selfDeaf = options.selfDeaf ?? true;
        this.volume = options.volume ?? 100;
        this.paused = false;
        this.playing = false;
        this.connected = false;
        this.repeatMode = 'off'; // 'off' | 'track'
        this.queue = new Queue();
    }

    async search({ query }, requester) {
        const normalizedQuery = normalizeQuery(query);
        const cacheKey = getSpotifyPlaylistCacheKey(normalizedQuery);
        const cachedTracks = getCachedSpotifyPlaylist(this.manager, cacheKey, requester);
        if (cachedTracks) {
            return { playlist: true, tracks: cachedTracks, cacheHit: true };
        }

        const result = await loadTracks(this.manager.backend, normalizedQuery);
        const parsedResult = getTracks(result, normalizedQuery);
        const tracks = parsedResult.tracks.map((track) => normalizeTrack(track, requester)).filter(Boolean);
        const searchTracks = isUrl(normalizedQuery) ? tracks : filterTextSearchTracks(tracks, normalizedQuery);
        if (parsedResult.playlist) cacheSpotifyPlaylist(this.manager, cacheKey, tracks);
        return { playlist: parsedResult.playlist, tracks: searchTracks, cacheHit: false };
    }

    async connect() {
        const guild = this.manager.client.guilds.cache.get(this.guildId);
        if (guild) {
            guild.shard.send({
                op: 4,
                d: {
                    guild_id: this.guildId,
                    channel_id: this.voiceChannelId,
                    self_mute: false,
                    self_deaf: Boolean(this.selfDeaf),
                },
            });
        }
        this.connected = true;
    }

    async changeVoiceState({ voiceChannelId }) {
        this.voiceChannelId = voiceChannelId;
        const guild = this.manager.client.guilds.cache.get(this.guildId);
        if (guild) {
            guild.shard.send({
                op: 4,
                d: {
                    guild_id: this.guildId,
                    channel_id: voiceChannelId,
                    self_mute: false,
                    self_deaf: Boolean(this.selfDeaf),
                },
            });
        }
    }

    async play(options = {}) {
        if (options.clientTrack) {
            if (this.queue.current) {
                if (this.queue.current.queueSource === 'autoplay') {
                    this.queue.addAutoplay(this.queue.current);
                } else {
                    this.queue.tracks.unshift(this.queue.current);
                }
            }
            this.queue.current = options.clientTrack;
            const prevIndex = this.queue.previous.lastIndexOf(options.clientTrack);
            if (prevIndex !== -1) {
                this.queue.previous.splice(prevIndex, 1);
            }
        } else if (!this.queue.current && this.queue.tracks.length > 0) {
            this.queue.current = this.queue.tracks.shift();
        }

        if (!this.queue.current) {
            this.playing = false;
            this.manager.emit('queueEnd', this);
            return;
        }

        const trackToPlay = this.queue.current;
        trackToPlay.playRequestedAt = performance.now();
        await this.manager.backend.play(this.guildId, trackToPlay.encoded, {
            volume: this.volume,
            paused: false,
        });

        this.playing = true;
        this.paused = false;
    }

    async pause() {
        await this.manager.backend.pause(this.guildId, true);
        this.paused = true;
    }

    async resume() {
        await this.manager.backend.pause(this.guildId, false);
        this.paused = false;
    }

    async skip() {
        if (this.queue.current) {
            this.queue.previous.push(this.queue.current);
            if (this.queue.previous.length > 25) {
                this.queue.previous.shift();
            }
        }

        if (this.queue.tracks.length > 0) {
            this.queue.current = this.queue.tracks.shift();
            await this.play();
        } else {
            this.queue.current = null;
            this.playing = false;
            await this.manager.backend.stop(this.guildId).catch(() => {});
            this.manager.emit('queueEnd', this);
        }
    }

    setRepeatMode(mode) {
        this.repeatMode = mode;
    }

    async stopPlaying(clearQueue = false) {
        if (clearQueue) {
            this.queue.clear();
        }
        this.queue.current = null;
        this.playing = false;
        this.paused = false;
        await this.manager.backend.stop(this.guildId).catch(() => {});
    }

    async destroy() {
        await this.stopPlaying(true);
        const guild = this.manager.client.guilds.cache.get(this.guildId);
        if (guild) {
            guild.shard.send({
                op: 4,
                d: {
                    guild_id: this.guildId,
                    channel_id: null,
                    self_mute: false,
                    self_deaf: false,
                },
            });
        }
        this.connected = false;
        this.manager.players.delete(this.guildId);
    }
}

class LavalinkManager extends EventEmitter {
    constructor(client, options) {
        super();
        this.client = client;
        this.options = options;
        this.players = new Map();
        this.spotifyPlaylistCache = new Map();

        const protocol = options.secure ? 'https' : 'http';
        const host = options.host || '127.0.0.1';
        const port = options.port || 2333;
        const baseUrl = `${protocol}://${host}:${port}`;

        this.backend = new DiscordLavalink({
            client,
            baseUrl,
            password: options.password,
            logLevel: 'normal',
        });

        const nodeOptions = {
            host,
            port,
            authorization: options.password,
            secure: Boolean(options.secure),
        };
        this.node = { options: nodeOptions };
        this.nodeManager = {
            nodes: new Map([['primary', this.node]]),
        };

        this.backend.on('ready', (payload) => {
            this.emit('ready', payload);
        });

        this.backend.on('trackStart', (payload) => {
            const player = this.players.get(payload.guildId);
            if (!player) return;
            player.playing = true;
            player.paused = false;
            const track = player.queue.current || normalizeTrack(payload.track);
            const trackStartedAt = performance.now();
            this.emit('trackStart', player, track, {
                requestId: track?.requestTraceId,
                requestToTrackStartMs:
                    track?.requestStartedAt === undefined
                        ? null
                        : Math.round((trackStartedAt - track.requestStartedAt) * 10) / 10,
                queueWaitMs:
                    track?.enqueuedAt === undefined
                        ? null
                        : Math.round((trackStartedAt - track.enqueuedAt) * 10) / 10,
                playRequestToTrackStartMs:
                    track?.playRequestedAt === undefined
                        ? null
                        : Math.round((trackStartedAt - track.playRequestedAt) * 10) / 10,
                source: track?.info?.sourceName || 'unknown',
            });
        });

        this.backend.on('trackEnd', async (payload) => {
            const player = this.players.get(payload.guildId);
            if (!player) return;

            if (payload.reason === 'finished') {
                if (player.repeatMode === 'track' && player.queue.current) {
                    await player.play();
                    return;
                }

                if (player.queue.current) {
                    player.queue.previous.push(player.queue.current);
                    if (player.queue.previous.length > 25) {
                        player.queue.previous.shift();
                    }
                }

                if (player.queue.tracks.length > 0) {
                    player.queue.current = player.queue.tracks.shift();
                    await player.play();
                } else {
                    player.queue.current = null;
                    player.playing = false;
                    this.emit('queueEnd', player);
                }
            } else if (payload.reason === 'stopped' || payload.reason === 'cleanup') {
                player.playing = false;
            }
        });

        this.backend.on('trackException', (payload) => {
            const player = this.players.get(payload.guildId);
            this.emit('trackError', player, player?.queue?.current, payload);
        });

        this.backend.on('trackStuck', (payload) => {
            const player = this.players.get(payload.guildId);
            this.emit('trackStuck', player, player?.queue?.current, payload);
        });
    }

    getPlayer(guildId) {
        return this.players.get(guildId) || null;
    }

    createPlayer(options) {
        const existing = this.players.get(options.guildId);
        if (existing) return existing;

        const player = new Player(this, options);
        this.players.set(options.guildId, player);
        return player;
    }

    deletePlayer(guildId) {
        this.players.delete(guildId);
    }

    async init() {
        if (this.backend.sessionId) return this;

        if (!this.client.application?.id && this.client.user?.id) {
            if (!this.client.application) {
                this.client.application = { id: this.client.user.id };
            } else {
                this.client.application.id = this.client.user.id;
            }
        }

        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                if (this.backend.sessionId) resolve(this);
                else reject(new Error('Lavalink connection timed out waiting for ready'));
            }, 15000);

            const onReady = () => {
                this.backend.off('ready', onReady);
                clearTimeout(timer);
                resolve(this);
            };

            this.backend.on('ready', onReady);

            try {
                this.backend.connect();
            } catch (err) {
                clearTimeout(timer);
                reject(err);
            }
        });
    }

    async sendRawData(packet) {
        // Forwarded directly via raw event in app.js
        return packet;
    }
}

module.exports = LavalinkManager;
