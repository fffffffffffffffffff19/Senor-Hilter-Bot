const { guildGet } = require('../class/guildTemplate');
const { createLogger, fileName } = require('../class/logger');
const { updateQueuePanel } = require('../panels/playerPanel');
const { MAX_AUTOPLAY_TRACKS } = require('../constants/queue');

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

async function searchAndQueueRecommendations(player, sourceTrack, requestedCount, generation) {
    const info = sourceTrack?.info || {};
    if (!info.title || requestedCount <= 0) return [];

    const query = `${info.author ? `${info.author} ` : ''}similar to ${info.title}`;
    const result = await player.search({ query });
    const unavailableTracks = [
        sourceTrack,
        player.queue.current,
        ...player.queue.tracks,
        ...player.queue.previous,
    ];
    const unavailableKeys = new Set(unavailableTracks.map(trackKey).filter(Boolean));
    const recommendations = [];
    for (const track of result.tracks) {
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
