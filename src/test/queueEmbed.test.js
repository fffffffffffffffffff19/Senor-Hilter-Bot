const assert = require('node:assert/strict');
const test = require('node:test');
const { MAX_TRACK_TITLE_CHARS, QUEUE_PAGE_SIZE, createQueueEmbed } = require('../assets/embeds/queueEmbed');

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

test('autoplay recommendations are labeled as Autoplay instead of inheriting a requester', () => {
    const payload = createQueueEmbed(
        [
            {
                queueSource: 'autoplay',
                info: {
                    title: 'Suggested track',
                    requester: { id: 'previous-requester' },
                },
            },
        ],
        'guild-1',
    );
    const description = payload.embeds[0].toJSON().description;

    assert.match(description, /Autoplay/);
    assert.doesNotMatch(description, /previous-requester/);
});

test('seven autoplay recommendations fit on a single page', () => {
    const tracks = Array.from({ length: QUEUE_PAGE_SIZE }, (_, index) => ({
        queueSource: 'autoplay',
        info: { title: `Autoplay track ${index + 1}` },
    }));
    const payload = createQueueEmbed(tracks, 'guild-1');
    const embed = payload.embeds[0].toJSON();

    assert.match(embed.footer.text, /Página 1\/1/);
    assert.equal(embed.description.match(/👤 🔃 Autoplay/g).length, QUEUE_PAGE_SIZE);
});

test('queue pagination shows each track once and clamps stale page requests', () => {
    const tracks = Array.from({ length: QUEUE_PAGE_SIZE + 1 }, (_, index) => ({
        info: { title: `Track ${index + 1}` },
    }));

    const firstPage = createQueueEmbed(tracks, 'guild-1');
    const firstDescription = firstPage.embeds[0].toJSON().description;
    assert.equal(firstDescription.split('\n').filter((line) => /^\*\*\d{2}\./.test(line)).length, 7);
    assert.match(firstDescription, /Track 7/);
    assert.doesNotMatch(firstDescription, /Track 8/);

    const secondPage = createQueueEmbed(tracks, 'guild-1', 1);
    const secondDescription = secondPage.embeds[0].toJSON().description;
    assert.match(secondDescription, /Track 8/);
    assert.doesNotMatch(secondDescription, /Track 7/);
    assert.equal(secondPage.components[0].components[0].data.disabled, false);
    assert.equal(secondPage.components[0].components[2].data.disabled, true);

    const clampedPage = createQueueEmbed(tracks.slice(0, 1), 'guild-1', 5);
    assert.match(clampedPage.embeds[0].toJSON().footer.text, /Página 1\/1/);
    assert.match(clampedPage.embeds[0].toJSON().description, /Track 1/);
});

test('long titles stay on one line and bracketed titles keep valid hyperlinks', () => {
    const longTitle = `[Monark] ${'A'.repeat(MAX_TRACK_TITLE_CHARS + 10)}\nsecond title line`;
    const payload = createQueueEmbed(
        [{ info: { title: longTitle, uri: 'https://example.com/song' } }],
        'guild-1',
    );
    const description = payload.embeds[0].toJSON().description;
    const linkedTitle = description.match(/\*\*\d{2}\. \[([^\]]+)\]\(/)?.[1];

    assert.equal(description.split('\n').length, 1);
    assert.equal(Array.from(linkedTitle).length, MAX_TRACK_TITLE_CHARS);
    assert.ok(linkedTitle.endsWith('…'));
    assert.doesNotMatch(description, /second title line/);
    assert.match(description, /\]\(https:\/\/example\.com\/song\)\*\* · `Duração desconhecida`/);
});
