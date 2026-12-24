const {
    SlashCommandBuilder,
    ChannelType,
    PermissionFlagsBits,
    MessageFlags,
} = require('discord.js');
const { guildCreate, guildFetch, guildGet, guildUpdate } = require('../../class/guildTemplate');
const clientConfig = require('../../../config');
const botConfig = require('../../class/botConfig');
const { createWebhook, fetchWebhook, getWebhook } = require('../../class/webhookManager');
const { row1, row2 } = require('../../buttons/creating/playerButtons');
const playerEmbed = require('../../assets/embeds/playerEmbed');

async function isBotOwner(interaction) {
    if (!interaction.client.application) return false;
    await interaction.client.application.fetch();
    const owner = interaction.client.application.owner;
    if (!owner) return false;
    if (owner.id === interaction.user.id) return true;
    return Boolean(owner.members?.get(interaction.user.id));
}

async function setupChannel(interaction) {
    const guild = interaction.guild;
    const guildChannel = guild.channels;
    const guildId = guild.id;
    if (!(await guildFetch(guildId))) await guildCreate(guildId);

    const guildConfig = await guildGet(guildId);
    if (!guildConfig.textChannel || !(await guildChannel.cache.get(guildConfig.textChannel))) {
        const newChannel = await guild.channels.create({
            name: `${clientConfig.clientUsername}-music`,
            type: ChannelType.GuildText,
        });
        await newChannel.permissionOverwrites.set([
            {
                id: guild.id,
                allow: [
                    PermissionFlagsBits.ViewChannel,
                    PermissionFlagsBits.SendMessages,
                    PermissionFlagsBits.UseApplicationCommands,
                ],
            },
        ]);
        await createWebhook(newChannel);
        const webhook = await getWebhook(newChannel);
        const webhookMessage = await webhook.send({
            embeds: [playerEmbed()],
            components: [row1, row2],
        });
        await guildUpdate({ guildId, textChannel: newChannel, webhookMessage });
        return `A new music text channel was created (<#${newChannel.id}>)`;
    }

    const channel = await guildChannel.cache.get(guildConfig.textChannel);
    if (!(await fetchWebhook(channel))) await createWebhook(channel);
    const webhook = await getWebhook(channel);
    try {
        await webhook.fetchMessage(guildConfig.webhookMessage);
    } catch {
        const webhookMessage = await webhook.send({
            embeds: [playerEmbed()],
            components: [row1, row2],
        });
        await guildUpdate({ guildId, textChannel: channel, webhookMessage });
        return `A new player message was created on <#${channel.id}>`;
    }
    return `There is already a music text channel. (<#${channel.id}>)`;
}

async function fetchImage(interaction, optionName) {
    const attachment = interaction.options.getAttachment(optionName);
    const source = attachment?.url || interaction.options.getString('url');
    if (!source) throw new Error(`Provide a URL or upload for "${optionName}".`);
    const response = await fetch(source);
    if (!response.ok) throw new Error(`Could not download "${optionName}".`);
    return Buffer.from(await response.arrayBuffer());
}

async function applyAllProfile(client) {
    if (
        typeof client.user.setUsername === 'function' &&
        clientConfig.clientUsername &&
        client.user.username !== clientConfig.clientUsername
    ) {
        await client.user.setUsername(clientConfig.clientUsername);
    }
    if (typeof client.user.setAvatar === 'function' && clientConfig.avatarURL) {
        const response = await fetch(clientConfig.avatarURL);
        if (response.ok) await client.user.setAvatar(Buffer.from(await response.arrayBuffer()));
    }
    if (typeof client.user.setBanner === 'function' && clientConfig.bannerURL) {
        const response = await fetch(clientConfig.bannerURL);
        if (response.ok) await client.user.setBanner(Buffer.from(await response.arrayBuffer()));
    }
    await client.user.setPresence({
        activities: [{ name: clientConfig.clientPresence }],
        status: clientConfig.clientStatus,
    });
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('setup')
        .setDescription('Configure the bot and music player.')
        .setDefaultMemberPermissions(PermissionFlagsBits.UseApplicationCommands)
        .addSubcommand((subcommand) =>
            subcommand.setName('all').setDescription('Run all setup operations.'),
        )
        .addSubcommand((subcommand) =>
            subcommand.setName('channel').setDescription('Create or restore the music channel.'),
        )
        .addSubcommand((subcommand) =>
            subcommand
                .setName('name')
                .setDescription('Change the bot username.')
                .addStringOption((option) =>
                    option.setName('value').setDescription('New bot username').setRequired(true),
                ),
        )
        .addSubcommand((subcommand) =>
            subcommand
                .setName('avatar')
                .setDescription('Change the bot avatar.')
                .addStringOption((option) =>
                    option.setName('url').setDescription('Avatar image URL').setRequired(false),
                )
                .addAttachmentOption((option) =>
                    option.setName('image').setDescription('Avatar image').setRequired(false),
                ),
        )
        .addSubcommand((subcommand) =>
            subcommand
                .setName('banner')
                .setDescription('Change the bot banner.')
                .addStringOption((option) =>
                    option.setName('url').setDescription('Banner image URL').setRequired(false),
                )
                .addAttachmentOption((option) =>
                    option.setName('image').setDescription('Banner image').setRequired(false),
                ),
        )
        .addSubcommand((subcommand) =>
            subcommand
                .setName('status')
                .setDescription('Change the bot status.')
                .addStringOption((option) =>
                    option
                        .setName('value')
                        .setDescription('Discord status')
                        .setRequired(true)
                        .addChoices(
                            { name: 'Online', value: 'online' },
                            { name: 'Idle', value: 'idle' },
                            { name: 'Do Not Disturb', value: 'dnd' },
                            { name: 'Invisible', value: 'invisible' },
                        ),
                ),
        )
        .addSubcommand((subcommand) =>
            subcommand
                .setName('presence')
                .setDescription('Change the bot activity text.')
                .addStringOption((option) =>
                    option.setName('value').setDescription('Presence text').setRequired(true),
                ),
        )
        .addSubcommand((subcommand) =>
            subcommand
                .setName('embed-image')
                .setDescription('Change the default player image.')
                .addStringOption((option) =>
                    option.setName('url').setDescription('Embed image URL').setRequired(true),
                ),
        )
        .addSubcommand((subcommand) =>
            subcommand
                .setName('embed-color')
                .setDescription('Change the embed accent color.')
                .addStringOption((option) =>
                    option.setName('value').setDescription('Hex color, such as #a626a6').setRequired(true),
                ),
        ),
    async execute(interaction) {
        await interaction.deferReply();
        if (!(await isBotOwner(interaction))) {
            return interaction.editReply({
                content: 'Only the bot owner can use setup.',
                flags: MessageFlags.Ephemeral,
            });
        }

        const subcommand = interaction.options.getSubcommand();
        let content;
        if (subcommand === 'all') {
            content = await setupChannel(interaction);
            await applyAllProfile(interaction.client);
            content += ' Current bot profile and embed defaults were applied.';
        } else if (subcommand === 'channel') {
            content = await setupChannel(interaction);
        } else if (subcommand === 'name') {
            const value = interaction.options.getString('value');
            await interaction.client.user.setUsername(value);
            await botConfig.set('clientUsername', value);
            content = `Bot name changed to "${value}".`;
        } else if (subcommand === 'avatar') {
            const value = await fetchImage(interaction, 'image');
            await interaction.client.user.setAvatar(value);
            await botConfig.set('avatarURL', interaction.options.getAttachment('image')?.url || interaction.options.getString('url'));
            content = 'Bot avatar changed.';
        } else if (subcommand === 'banner') {
            const value = await fetchImage(interaction, 'image');
            await interaction.client.user.setBanner(value);
            await botConfig.set('bannerURL', interaction.options.getAttachment('image')?.url || interaction.options.getString('url'));
            content = 'Bot banner changed.';
        } else if (subcommand === 'status') {
            const value = interaction.options.getString('value');
            await interaction.client.user.setPresence({
                activities: [{ name: clientConfig.clientPresence }],
                status: value,
            });
            await botConfig.set('clientStatus', value);
            content = `Bot status changed to "${value}".`;
        } else if (subcommand === 'presence') {
            const value = interaction.options.getString('value');
            await interaction.client.user.setPresence({
                activities: [{ name: value }],
                status: clientConfig.clientStatus,
            });
            await botConfig.set('clientPresence', value);
            content = `Bot presence changed to "${value}".`;
        } else if (subcommand === 'embed-image') {
            const value = interaction.options.getString('url');
            await botConfig.set('imageURL', value);
            content = 'Default player image changed.';
        } else if (subcommand === 'embed-color') {
            const value = interaction.options.getString('value');
            if (!/^#[0-9a-f]{6}$/i.test(value)) throw new Error('Use a hex color such as #a626a6.');
            await botConfig.set('color', value);
            content = `Embed color changed to "${value}".`;
        }
        await interaction.editReply({
            content,
            flags: MessageFlags.Ephemeral,
        });
    },
};
