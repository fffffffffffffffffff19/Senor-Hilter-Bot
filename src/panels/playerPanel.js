const { guildGet, guildUpdate } = require('../class/guildTemplate');
const { createLogger } = require('../class/logger');
const playerErrorHandler = require('../func/playerErrorHandler');
const playerEmbed = require('../assets/embeds/playerEmbed');
const { row1, row2 } = require('../buttons/creating/playerButtons');
const trackDetails = require('../utils/trackDetails');
const { createQueueEmbed } = require('../assets/embeds/queueEmbed');
const queuePanelLocks = new Map();

function isUnknownMessageError(error) {
    return error.code === 10008;
}

async function updateQueuePanel(client, guildId, tracks = [], requestedPage = 0) {
    const { webhook, playerChannel } = await getPanel(client, guildId);
    const previousOperation = queuePanelLocks.get(guildId) || Promise.resolve();
    let release;
    const currentOperation = new Promise((resolve) => {
        release = resolve;
    });
    queuePanelLocks.set(guildId, currentOperation);
    await previousOperation;

    try {
        const guildConfig = await guildGet(guildId);
        let queueMessage = null;
        if (guildConfig.queueMessage) {
            try {
                queueMessage = await playerChannel.messages.fetch(guildConfig.queueMessage);
            } catch (error) {
                if (!isUnknownMessageError(error)) throw error;
            }
        }

        if (tracks.length === 0) {
            if (queueMessage) {
                try {
                    await queueMessage.delete();
                } catch (error) {
                    if (!isUnknownMessageError(error)) throw error;
                }
            }
            if (guildConfig.queueMessage) await guildUpdate({ guildId, queueMessage: null });
            return null;
        }

        const payload = createQueueEmbed(tracks, guildId, requestedPage);
        if (!queueMessage) {
            queueMessage = await webhook.send(payload);
            await guildUpdate({ guildId, queueMessage });
            return payload;
        }

        await webhook.editMessage(queueMessage.id, payload);
        return payload;
    } finally {
        release();
        if (queuePanelLocks.get(guildId) === currentOperation) queuePanelLocks.delete(guildId);
    }
}

async function getPanel(client, guildId) {
    const guildConfig = await guildGet(guildId);
    if (!guildConfig?.textChannel) {
        throw new Error(`No player text channel is configured for guild ${guildId}`);
    }

    const playerChannel =
        client.channels.cache.get(guildConfig.textChannel) ||
        (await client.channels.fetch(guildConfig.textChannel));
    if (!playerChannel?.isTextBased() || !playerChannel.messages) {
        throw new Error(`Configured player channel ${guildConfig.textChannel} is unavailable`);
    }

    const panel = await playerErrorHandler(guildConfig, playerChannel, guildId);
    return { ...panel, guildConfig, playerChannel };
}

async function updatePlayerPanel(client, guildId, track, player, { refreshQueue = true } = {}) {
    const { webhook, playerMessage, guildConfig } = await getPanel(client, guildId);
    await webhook.editMessage(playerMessage, {
        embeds: [
            playerEmbed({
                track: trackDetails(track),
                autoplay: guildConfig.autoplay,
                paused: guildConfig.paused,
                repeatMode: guildConfig.repeatMode,
            }),
        ],
    });
    if (refreshQueue) await updateQueuePanel(client, guildId, player?.queue?.tracks || []);
}

async function resetPlayerPanel(client, guildId) {
    const { webhook, playerMessage } = await getPanel(client, guildId);
    await webhook.editMessage(playerMessage, {
        embeds: [playerEmbed()],
        components: [row1, row2],
    });
    await updateQueuePanel(client, guildId, []);
}

async function sendTemporaryNotice(client, guildId, payload) {
    const { webhook } = await getPanel(client, guildId);
    const message = await webhook.send(payload);
    const timeout = setTimeout(() => {
        message.delete().catch((error) => {
            createLogger.warn(`Could not delete temporary player notice: ${error.message}`);
        });
    }, 10_000);
    timeout.unref();
}

module.exports = { getPanel, updatePlayerPanel, updateQueuePanel, resetPlayerPanel, sendTemporaryNotice };
