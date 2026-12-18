const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const { lavalink } = require('../../main');
const { guildGet } = require('../../class/guildTemplate');
const { createLogger, fileName } = require('../../class/logger');
const { noSongSearch } = require('../../assets/txt/response');
const commandErrorHandler = require('../../func/commandErrorHandler');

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
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const { guildId, voiceChannel, error } = await commandErrorHandler(interaction, true);
        if (error) return;

        const guildConfig = await guildGet(guildId);
        const searchQuery = interaction.options.getString('music');
        const audioFile = interaction.options.getAttachment('file');
        if (Boolean(searchQuery) === Boolean(audioFile)) {
            return interaction.editReply({ content: 'Provide either a search term/URL or one audio file.' });
        }

        const query = audioFile?.url || searchQuery;
        const existingPlayer = lavalink.getPlayer(guildId);
        let player = existingPlayer;

        try {
            if (player && player.voiceChannelId !== voiceChannel.id && player.playing) {
                return interaction.editReply({ content: 'I am already playing in a different voice channel.' });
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

            const result = await player.search({ query }, interaction.user);
            if (!result.tracks.length) {
                if (!existingPlayer) await player.destroy('empty search result');
                return interaction.editReply({ content: noSongSearch });
            }

            const tracksToAdd = result.playlist ? result.tracks : [result.tracks[0]];
            await player.queue.add(tracksToAdd);
            if (!player.connected) await player.connect();
            if (!player.playing && !player.paused) await player.play();

            const addedCount = tracksToAdd.length;
            await interaction.editReply({
                content: `Added ${addedCount} track${addedCount === 1 ? '' : 's'} to the queue.`,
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
        }
    },
};
