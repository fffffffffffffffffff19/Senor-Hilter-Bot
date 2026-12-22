const { guildGet } = require('../class/guildTemplate');
const { createLogger, fileName } = require('../class/logger');
const { updateQueuePanel } = require('../panels/playerPanel');
const { MAX_AUTOPLAY_TRACKS } = require('../constants/queue');
const { filterTextSearchTracks, isSameSongVersion } = require('../utils/musicSearch');

const pendingSearches = new WeakMap();

function trackKey(track) {
    const info = track?.info || {};
    return (
        info.identifier ||
        info.uri ||
        [info.author, info.title].filter(Boolean).join(':').toLowerCase() ||
        null
    );
}

function getYoutubeVideoId(track) {
    const info = track?.info || {};
    if (typeof info.uri === 'string') {
        let url;
        try {
            url = new URL(info.uri);
        } catch {
            url = null;
        }

        if (url) {
            const hostname = url.hostname.toLowerCase();
            if (hostname === 'youtu.be') return url.pathname.split('/').filter(Boolean)[0] || null;
            if (hostname === 'youtube.com' || hostname.endsWith('.youtube.com')) {
                return url.searchParams.get('v');
            }
        }
    }

    return info.sourceName === 'youtube' && typeof info.identifier === 'string' ? info.identifier : null;
}

function getYoutubeMixQuery(track) {
    const videoId = getYoutubeVideoId(track);
    if (!videoId) return null;

    const url = new URL('https://www.youtube.com/watch');
    url.searchParams.set('v', videoId);
    url.searchParams.set('list', `RD${videoId}`);
    return url.toString();
}

async function getRelatedTracks(player, sourceTrack, generation) {
    let seedTrack = sourceTrack;
    let query = getYoutubeMixQuery(seedTrack);
    if (!query) {
        const info = sourceTrack?.info || {};
        const searchQuery = [info.author, info.title].filter(Boolean).join(' - ');
        if (!searchQuery) return { tracks: [], seedTrack: null };

        const seedResult = await player.search({ query: `ytmsearch:${searchQuery}` });
        if (player.queue.autoplayGeneration !== generation) return { tracks: [], seedTrack: null };

        seedTrack = seedResult.tracks.find((track) => getYoutubeMixQuery(track));
        if (!seedTrack) return { tracks: [], seedTrack: null };
        query = getYoutubeMixQuery(seedTrack);
    }

    const result = await player.search({ query });
    const tracks = filterTextSearchTracks(result.tracks, sourceTrack?.info?.title);
    return { tracks, seedTrack };
}

async function searchAndQueueRecommendations(player, sourceTrack, requestedCount, generation) {
    const info = sourceTrack?.info || {};
    if (!info.title || requestedCount <= 0) return [];

    const { tracks, seedTrack } = await getRelatedTracks(player, sourceTrack, generation);
    if (tracks.length === 0) return [];

    const unavailableTracks = [
        sourceTrack,
        seedTrack,
        player.queue.current,
        ...player.queue.tracks,
        ...player.queue.previous,
    ];
    const unavailableKeys = new Set(unavailableTracks.map(trackKey).filter(Boolean));
    const recommendations = [];
    for (const track of tracks) {
        if (isSameSongVersion(track, [sourceTrack, seedTrack])) continue;

        const key = trackKey(track);
        if (!key || unavailableKeys.has(key)) continue;

        recommendations.push(track);
        unavailableKeys.add(key);
        if (recommendations.length >= requestedCount) break;
    }
    if (recommendations.length === 0) return [];

    const guildConfig = await guildGet(player.guildId);
    if (!guildConfig?.autoplay || player.queue.autoplayGeneration !== generation) return [];

    const currentUnavailableKeys = new Set(
        [sourceTrack, player.queue.current, ...player.queue.tracks, ...player.queue.previous]
            .map(trackKey)
            .filter(Boolean),
    );
    const availableRecommendations = recommendations.filter((track) => {
        const key = trackKey(track);
        if (!key || currentUnavailableKeys.has(key)) return false;
        currentUnavailableKeys.add(key);
        return true;
    });

    return player.queue.addAutoplayTracks(
        availableRecommendations.slice(0, MAX_AUTOPLAY_TRACKS - player.queue.countAutoplayTracks()),
    );
}

async function queueAutoplayRecommendations(player, sourceTrack = player.queue.current) {
    const requestedCount = MAX_AUTOPLAY_TRACKS - player.queue.countAutoplayTracks();
    if (!sourceTrack || requestedCount <= 0) return [];

    const generation = player.queue.autoplayGeneration;
    const pendingSearch = pendingSearches.get(player);
    if (pendingSearch?.generation === generation) return pendingSearch.promise;

    const search = searchAndQueueRecommendations(player, sourceTrack, requestedCount, generation);
    const pending = { generation, promise: search };
    pendingSearches.set(player, pending);

    try {
        return await search;
    } finally {
        if (pendingSearches.get(player) === pending) pendingSearches.delete(player);
    }
}

async function refreshAutoplayQueue(client, player, enabled) {
    if (enabled) {
        try {
            await queueAutoplayRecommendations(player);
        } catch (error) {
            createLogger.error(fileName(__filename), error);
        }
    } else {
        player.queue.removeAutoplay();
    }

    await updateQueuePanel(client, player.guildId, player.queue.tracks);
}

module.exports = { queueAutoplayRecommendations, refreshAutoplayQueue };
