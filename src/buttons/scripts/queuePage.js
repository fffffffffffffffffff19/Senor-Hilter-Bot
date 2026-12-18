const { MessageFlags } = require('discord.js');
const { lavalink } = require('../../main');
const { createQueueEmbed } = require('../../assets/embeds/queueEmbed');

module.exports = {
    id: 'queuePage',
    async execute(interaction) {
        const [, guildId, requestedPage] = interaction.customId.split(':');
        const page = Number(requestedPage);
        if (guildId !== interaction.guildId || !Number.isSafeInteger(page) || page < 0) {
            return interaction.reply({
                content: 'Não foi possível abrir essa página da fila.',
                flags: MessageFlags.Ephemeral,
            });
        }

        const player = lavalink.getPlayer(guildId);
        const tracks = player?.queue?.tracks || [];
        await interaction.update(createQueueEmbed(tracks, guildId, page));
    },
};
