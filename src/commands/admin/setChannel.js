const { row1, row2 } = require('../../buttons/creating/playerButtons');
const { SlashCommandBuilder, ChannelType, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { guildUpdate, guildCreate, guildGet, guildFetch } = require('../../class/guildTemplate');
const { fetchWebhook, getWebhook, createWebhook } = require('../../class/webhookManager');
const playerEmbed = require('../../assets/embeds/playerEmbed');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('setchannel')
        .setDescription('set a new channel for the bot')
        .addChannelOption((option) => option.setName('channel').setDescription('Text Channel').setRequired(true))
        .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers),
    async execute(interaction) {
        const guild = interaction.guild;
        const guildChannel = guild.channels;
        const guildId = guild.id;
        const channelOption = interaction.options.getChannel('channel');
        // checking if the guild have config on db
        if (!(await guildFetch(guildId))) await guildCreate(guildId);
        // checking if user selected channel are textChannel based
        if (channelOption.type !== ChannelType.GuildText) {
            return interaction.reply({
                content: 'Invalid channel, only text channel is allowed.',
                flags: MessageFlags.Ephemeral,
            });
        }

        const guildConfig = await guildGet(guildId);
        const oldTextChannel = guildConfig.textChannel;
        const oldWebhookMessage = guildConfig.webhookMessage;
        const oldQueueMessage = guildConfig.queueMessage;
        // checking if the textchannel on db is the same selected by user
        if (oldTextChannel === channelOption.id) {
            return interaction.reply({ content: 'This channel already as selected', flags: MessageFlags.Ephemeral });
        }
        if (oldTextChannel || oldWebhookMessage || oldQueueMessage) {
            const oldChannel = await guildChannel.cache.get(oldTextChannel);
            if (oldChannel) {
                for (const messageId of [oldWebhookMessage, oldQueueMessage]) {
                    if (!messageId) continue;

                    try {
                        const message = await oldChannel.messages.fetch(messageId);
                        await message.delete();
                    } catch (error) {
                        if (error.code !== 10008) throw error;
                    }
                }
            }
            await guildUpdate({ guildId, textChannel: null, webhookMessage: null, queueMessage: null });
        }
        // checking if selected channel have webhook
        if (!(await fetchWebhook(channelOption))) await createWebhook(channelOption);

        const webhook = await getWebhook(channelOption);

        // sending a new menssage and updating then on db
        await webhook.send({ embeds: [playerEmbed()], components: [row1, row2] }).then(async (webhookMessage) => {
            await guildUpdate({
                guildId: guildId,
                textChannel: channelOption,
                webhookMessage: webhookMessage,
            });
        });

        await interaction.reply({
            content: `A new bot player as created on <#${channelOption.id}>`,
            flags: [MessageFlags.Ephemeral],
        });
    },
};
