const botConfigModel = require('../database/models/botConfig');
const clientConfig = require('../../config');

const keys = [
    'clientUsername',
    'clientStatus',
    'clientPresence',
    'avatarURL',
    'bannerURL',
    'imageURL',
    'color',
];

async function getAll() {
    const rows = await botConfigModel.findAll();
    return Object.fromEntries(rows.map((row) => [row.key, row.value]));
}

async function set(key, value) {
    if (!keys.includes(key)) throw new Error(`Invalid bot config key: ${key}`);
    await botConfigModel.upsert({ key, value });
    clientConfig[key] = value;
}

async function load() {
    const settings = await getAll();
    for (const [key, value] of Object.entries(settings)) {
        if (keys.includes(key) && value) clientConfig[key] = value;
    }
    return clientConfig;
}

module.exports = { getAll, set, load };
