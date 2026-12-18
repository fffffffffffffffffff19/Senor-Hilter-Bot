const { performance } = require('node:perf_hooks');
const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const { lavalink } = require('../../main');
const { guildGet } = require('../../class/guildTemplate');
const { createLogger, fileName } = require('../../class/logger');
const { noSongSearch } = require('../../assets/txt/response');
const commandErrorHandler = require('../../func/commandErrorHandler');
const { updateQueuePanel } = require('../../panels/playerPanel');

function getSourceType(query, audioFile) {
    if (audioFile) return 'discord_attachment';

    try {
        const { hostname } = new URL(query);
        const host = hostname.toLowerCase();
        if (host === 'open.spotify.com' || host.endsWith('.spotify.com')) return 'spotify';
        if (host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtu.be') return 'youtube';
        if (host === 'soundcloud.com' || host.endsWith('.soundcloud.com')) return 'soundcloud';
        if (host.endsWith('.bandcamp.com')) return 'bandcamp';
        if (host === 'twitch.tv' || host.endsWith('.twitch.tv')) return 'twitch';
        if (host === 'vimeo.com' || host.endsWith('.vimeo.com')) return 'vimeo';
        return 'http_url';
    } catch {
        return 'text_search';
    }
}

function durationMs(startedAt) {
    return Math.round((performance.now() - startedAt) * 10) / 10;
}

function memoryUsageMb() {
    const usage = process.memoryUsage();
    return {
        rss_mb: Math.round((usage.rss / 1024 / 1024) * 10) / 10,
        heap_used_mb: Math.round((usage.heapUsed / 1024 / 1024) * 10) / 10,
    };
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('play')
        .setDescription('Add music from a search, URL, or uploaded audio file')
        .addStringOption((option) =>
            option.setName('music').setDescription('Search term or audio URL').setRequired(false),
        )
        .addAttachmentOption((option) =>
            option.setName('file').setDescription('Audio file to play').setRequired(false),
        ),
    async execute(interaction) {
        const requestStartedAt = performance.now();
        const requestId = interaction.id;
        const metric = (fields) =>
            createLogger.metric('play_pipeline', {
                request_id: requestId,
                ...fields,
            });
        let phase = 'interaction_ack';
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        metric({ phase, duration_ms: durationMs(requestStartedAt) });

        phase = 'validation';
        const validationStartedAt = performance.now();
        const { guildId, voiceChannel, error } = await commandErrorHandler(interaction, true);
        if (error) {
            metric({
                phase,
                duration_ms: durationMs(validationStartedAt),
                outcome: 'rejected',
                total_ms: durationMs(requestStartedAt),
            });
            return;
        }

        phase = 'guild_config';
        const configStartedAt = performance.now();
        const guildConfig = await guildGet(guildId);
        const searchQuery = interaction.options.getString('music');
        const audioFile = interaction.options.getAttachment('file');
        const query = audioFile?.url || searchQuery;
        const sourceType = query ? getSourceType(query, audioFile) : 'invalid';
        if (Boolean(searchQuery) === Boolean(audioFile)) {
            await interaction.editReply({ content: 'Provide either a search term/URL or one audio file.' });
            metric({
                phase: 'request_validation',
                source: sourceType,
                outcome: 'rejected',
                total_ms: durationMs(requestStartedAt),
            });
            return;
        }

        metric({ phase, duration_ms: durationMs(configStartedAt) });
        const existingPlayer = lavalink.getPlayer(guildId);
        let player = existingPlayer;

        try {
            if (player && player.voiceChannelId !== voiceChannel.id && player.playing) {
                await interaction.editReply({ content: 'I am already playing in a different voice channel.' });
                metric({
                    phase: 'voice_channel_validation',
                    source: sourceType,
                    outcome: 'rejected',
                    total_ms: durationMs(requestStartedAt),
                });
                return;
            }

            player = lavalink.createPlayer({
                guildId,
                voiceChannelId: voiceChannel.id,
                textChannelId: guildConfig.textChannel || interaction.channelId,
                selfDeaf: true,
                volume: 100,
            });

            if (player.voiceChannelId !== voiceChannel.id) {
                await player.changeVoiceState({ voiceChannelId: voiceChannel.id });
            }

            phase = 'metadata_load';
            const searchStartedAt = performance.now();
            const result = await player.search({ query }, interaction.user);
            const metadataLoadedAt = performance.now();
            const sourceCounts = result.tracks.reduce((counts, track) => {
                const source = track.info?.sourceName || 'unknown';
                counts[source] = (counts[source] || 0) + 1;
                return counts;
            }, {});
            metric({
                phase,
                source: sourceType,
                duration_ms: Math.round((metadataLoadedAt - searchStartedAt) * 10) / 10,
                track_count: result.tracks.length,
                playlist: result.playlist,
                cache_hit: result.cacheHit === true,
                track_sources: sourceCounts,
                ...memoryUsageMb(),
            });
            if (!result.tracks.length) {
                if (!existingPlayer) await player.destroy('empty search result');
                await interaction.editReply({ content: noSongSearch });
                metric({
                    phase: 'metadata_load',
                    source: sourceType,
                    outcome: 'no_tracks',
                    total_ms: durationMs(requestStartedAt),
                });
                return;
            }

            const tracksToAdd = result.playlist ? result.tracks : [result.tracks[0]];
            for (const track of tracksToAdd) {
                track.requestTraceId = requestId;
                track.enqueuedAt = metadataLoadedAt;
                track.requestStartedAt = requestStartedAt;
            }

            phase = 'queue_add';
            const queueStartedAt = performance.now();
            await player.queue.add(tracksToAdd);
            metric({
                phase,
                duration_ms: durationMs(queueStartedAt),
                added_count: tracksToAdd.length,
            });

            if (!player.connected) {
                phase = 'voice_connect';
                const connectStartedAt = performance.now();
                await player.connect();
                metric({ phase, duration_ms: durationMs(connectStartedAt) });
            }
            if (!player.playing && !player.paused) {
                phase = 'play_request';
                const playStartedAt = performance.now();
                await player.play();
                metric({ phase, duration_ms: durationMs(playStartedAt) });
            }

            await updateQueuePanel(interaction.client, guildId, player.queue.tracks);

            phase = 'response_edit';
            const responseStartedAt = performance.now();
            const addedCount = tracksToAdd.length;
            await interaction.editReply({
                content: `Added ${addedCount} track${addedCount === 1 ? '' : 's'} to the queue.`,
            });
            metric({
                phase,
                duration_ms: durationMs(responseStartedAt),
                outcome: 'success',
                total_ms: durationMs(requestStartedAt),
            });
        } catch (error) {
            createLogger.error(fileName(__filename), error);
            if (!existingPlayer && player) {
                try {
                    await player.destroy('play request failed');
                } catch (cleanupError) {
                    createLogger.error(fileName(__filename), cleanupError);
                }
            }

            await interaction.editReply({
                content:
                    error.code === 'SPOTIFY_LOOKUP_FAILED'
                        ? 'Spotify could not read this link. Check the Lavalink logs for details. If they report that an active Premium subscription is required, the Spotify Developer app owner must have Premium; access may take a few hours to update.'
                        : 'The audio service could not process this request.',
            });
            metric({
                phase,
                source: sourceType,
                outcome: 'error',
                error_code: error.code || error.name || 'unknown',
                total_ms: durationMs(requestStartedAt),
            });
        }
    },
};
