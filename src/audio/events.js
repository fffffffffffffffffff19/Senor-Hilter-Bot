const { guildGet, guildUpdate } = require('../class/guildTemplate');
const { createLogger, fileName } = require('../class/logger');
const { resetPlayerPanel, updatePlayerPanel, updateQueuePanel } = require('../panels/playerPanel');
const { queueAutoplayRecommendations } = require('./autoplay');

function registerAudioEvents(client, lavalink) {
    lavalink.on('trackStart', async (player, track, timing = {}) => {
        if (timing.requestId) {
            createLogger.metric('playback_track_start', {
                request_id: timing.requestId,
                source: timing.source,
                request_to_track_start_ms: timing.requestToTrackStartMs,
                queue_wait_ms: timing.queueWaitMs,
                play_request_to_track_start_ms: timing.playRequestToTrackStartMs,
            });
        }

        try {
            await updatePlayerPanel(client, player.guildId, track, player, { refreshQueue: false });
        } catch (error) {
            createLogger.error(fileName(__filename), error);
            return;
        }

        try {
            const guildConfig = await guildGet(player.guildId);
            if (guildConfig?.autoplay) {
                await queueAutoplayRecommendations(player, track);
            }
            await updateQueuePanel(client, player.guildId, player.queue.tracks);
        } catch (error) {
            createLogger.error(fileName(__filename), error);
        }
    });

    lavalink.on('queueEnd', async (player) => {
        let resumedWithQueue = false;

        try {
            const guildConfig = await guildGet(player.guildId);
            const previousTrack = player.queue.previous.at(-1);

            if (guildConfig?.autoplay && previousTrack) {
                try {
                    await queueAutoplayRecommendations(player, previousTrack);
                } catch (error) {
                    createLogger.error(fileName(__filename), error);
                }
            }

            if (player.queue.current || player.playing || player.queue.tracks.length > 0) {
                if (!player.queue.current && !player.playing) await player.play();
                resumedWithQueue = true;
                return;
            }

            if (guildConfig?.autoplay) {
                createLogger.warn(
                    `Autoplay could not find a similar track for guild ${player.guildId}.`,
                );
            }

            await guildUpdate({
                guildId: player.guildId,
                paused: false,
                repeatMode: false,
            });
            await resetPlayerPanel(client, player.guildId);
        } catch (error) {
            createLogger.error(fileName(__filename), error);
        } finally {
            if (!resumedWithQueue) {
                try {
                    await player.destroy('queue ended');
                } catch (error) {
                    createLogger.error(fileName(__filename), error);
                }
            }
        }
    });

    lavalink.on('trackError', (player, track, payload) => {
        const title = track?.info?.title || 'Unknown track';
        const reason = payload.exception?.message || payload.exception?.cause || 'Unknown Lavalink error';
        createLogger.error(fileName(__filename), new Error(`Playback failed for "${title}": ${reason}`));
    });

    lavalink.on('trackStuck', (player, track, payload) => {
        const title = track?.info?.title || 'Unknown track';
        createLogger.warn(`Track "${title}" stalled in guild ${player.guildId} after ${payload.thresholdMs}ms.`);
    });
}

module.exports = registerAudioEvents;
