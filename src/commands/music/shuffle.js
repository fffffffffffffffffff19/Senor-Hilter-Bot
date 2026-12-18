const { SlashCommandBuilder } = require('discord.js');
const { shuffle } = require('../../audio/controls');
const { sendTemporaryNotice, updateQueuePanel } = require('../../panels/playerPanel');
const commandErrorHandler = require('../../func/commandErrorHandler');

module.exports = {
    data: new SlashCommandBuilder().setName('shuffle').setDescription('Shuffle the current queue'),
    async execute(interaction) {
        const { player, error } = await commandErrorHandler(interaction);
        if (error) return;

        await shuffle(player);
        await updateQueuePanel(interaction.client, interaction.guildId, player.queue.tracks);
        await interaction.deferReply();
        await sendTemporaryNotice(interaction.client, interaction.guildId, {
            content: 'Queue shuffled.',
        });
        await interaction.deleteReply();
    },
};
