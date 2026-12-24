const { Events } = require('discord.js');
const logoCmd = require('../../assets/txt/logoCmd.js');
const botStatus = require('../../assets/txt/botStatus.js');
const clientConfig = require('../../../config.js');
const waitForLavalink = require('../../audio/waitForLavalink');
const botConfig = require('../../class/botConfig');

module.exports = {
    name: Events.ClientReady,
    once: true,
    async execute(client) {
        await botConfig.load();
        if (typeof client.user.setUsername === 'function' && clientConfig.clientUsername && client.user.username !== clientConfig.clientUsername) {
            await client.user.setUsername(clientConfig.clientUsername);
        }
        if (typeof client.user.setAvatar === 'function' && clientConfig.avatarURL) {
            try {
                const response = await fetch(clientConfig.avatarURL);
                if (response.ok) await client.user.setAvatar(Buffer.from(await response.arrayBuffer()));
            } catch (error) {
                console.error('Could not apply the configured bot avatar:', error.message);
            }
        }
        if (typeof client.user.setBanner === 'function' && clientConfig.bannerURL) {
            try {
                const response = await fetch(clientConfig.bannerURL);
                if (response.ok) await client.user.setBanner(Buffer.from(await response.arrayBuffer()));
            } catch (error) {
                console.error('Could not apply the configured bot banner:', error.message);
            }
        }
        const node = client.lavalink?.nodeManager?.nodes?.get('primary');
        if (!node) throw new Error('The configured Lavalink node "primary" was not created.');

        await waitForLavalink(node);
        await client.lavalink.init({
            id: client.user.id,
            username: client.user.username,
        });
        await client.user.setPresence({
            activities: [{ name: clientConfig.clientPresence }],
            status: clientConfig.clientStatus,
        });

        console.log(logoCmd);
        console.log(botStatus(clientConfig, client));
    },
};
