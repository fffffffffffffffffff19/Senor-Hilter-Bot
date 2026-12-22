const { shuffle } = require('../../audio/controls');
const { sendTemporaryNotice, updateQueuePanel } = require('../../panels/playerPanel');
const commandErrorHandler = require('../../func/commandErrorHandler');

module.exports = {
    id: 'shuffleButton',
    async execute(interaction) {
        const { player, error } = await commandErrorHandler(interaction);
        if (error) return;

        await shuffle(player);
        await interaction.deferUpdate();
        await updateQueuePanel(interaction.client, interaction.guildId, player.queue.tracks);
        await sendTemporaryNotice(interaction.client, interaction.guildId, {
            content: 'Queue shuffled.',
        });
    },
};
