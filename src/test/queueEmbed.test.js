const assert = require('node:assert/strict');
const test = require('node:test');
const { QUEUE_PAGE_SIZE, createQueueEmbed } = require('../audio/queueEmbed');

test('queue pages show track duration and requester', () => {
    const tracks = [
        {
            info: {
                title: 'A track',
                uri: 'https://example.com/track',
                length: 3 * 60 * 1000 + 4 * 1000,
                requester: { id: 'user-1' },
            },
        },
        {
            info: {
                title: 'A long track',
                length: (60 * 60 + 2 * 60 + 3) * 1000,
                requester: { username: 'Listener' },
            },
        },
        { info: { title: 'A stream', isStream: true } },
    ];

    const payload = createQueueEmbed(tracks, 'guild-1');
    const description = payload.embeds[0].toJSON().description;

    assert.match(description, /3m 04s/);
    assert.match(description, /<@user-1>/);
    assert.match(description, /1h 02m 03s/);
    assert.match(description, /AO VIVO/);
    assert.match(description, /\[A track\]\(https:\/\/example\.com\/track\)/);
});

test('queue pagination shows each track once and clamps stale page requests', () => {
    const tracks = Array.from({ length: QUEUE_PAGE_SIZE + 1 }, (_, index) => ({
        info: { title: `Track ${index + 1}` },
    }));

    const secondPage = createQueueEmbed(tracks, 'guild-1', 1);
    const secondDescription = secondPage.embeds[0].toJSON().description;
    assert.match(secondDescription, /Track 11/);
    assert.doesNotMatch(secondDescription, /Track 10/);
    assert.equal(secondPage.components[0].components[0].data.disabled, false);
    assert.equal(secondPage.components[0].components[2].data.disabled, true);

    const clampedPage = createQueueEmbed(tracks.slice(0, 1), 'guild-1', 5);
    assert.match(clampedPage.embeds[0].toJSON().footer.text, /Página 1\/1/);
    assert.match(clampedPage.embeds[0].toJSON().description, /Track 1/);
});
