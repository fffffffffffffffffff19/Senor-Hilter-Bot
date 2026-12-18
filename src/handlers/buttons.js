const { Collection, Events, MessageFlags } = require('discord.js');
const { findButtons } = require('../class/fileExplorer');
const { createLogger, fileName } = require('../class/logger');

module.exports = (client) => {
    client.buttons = new Collection();

    for (const button of findButtons()) {
        if ('id' in button && 'execute' in button) client.buttons.set(button.id, button);
        else createLogger.warn('One or more commands not contain "id" or "execute".');
    }

    client.on(Events.InteractionCreate, async (interaction) => {
        if (!interaction.isButton()) return;

        const button = interaction.client.buttons.get(interaction.customId) ||
            (interaction.customId.startsWith('queuePage:') && interaction.client.buttons.get('queuePage'));
        if (!button) {
            return createLogger.error(`Error for run "${interaction.customId}"`);
        }

        try {
            await button.execute(interaction);
        } catch (error) {
            if (interaction.replied || interaction.deferred) {
                createLogger.error(fileName(__filename), error);

                await interaction.followUp({
                    content: 'There was an error while executing this command!',
                    flags: MessageFlags.Ephemeral,
                });
            } else {
                createLogger.error(fileName(__filename), error);

                await interaction.reply({
                    content: 'There was an error while executing this command!',
                    flags: MessageFlags.Ephemeral,
                });
            }
        }
    });
};
