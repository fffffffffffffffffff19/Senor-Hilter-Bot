const VARIATION_TERMS = /\b(?:remix|cover|acoustic|live|nightcore|slowed|reverb|sped up|speed up|karaoke|instrumental|remaster(?:ed)?|rehearsal|mashup|medley)\b/i;
const MEDLEY_SEPARATOR = /\s(?:\/|\|)\s/;

function hasVariationTerm(value) {
    return VARIATION_TERMS.test(String(value || ''));
}

function isVariationTrack(track) {
    const title = track?.info?.title || '';
    return hasVariationTerm(title) || MEDLEY_SEPARATOR.test(title);
}

function filterTextSearchTracks(tracks, query) {
    if (hasVariationTerm(query)) return tracks;

    return tracks.filter((track) => !isVariationTrack(track));
}

function normalizeTrackTitle(title) {
    return String(title || '')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
        .replace(VARIATION_TERMS, ' ')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim()
        .replace(/\s+/g, ' ');
}

function isSameSongVersion(track, referenceTracks) {
    const title = normalizeTrackTitle(track?.info?.title);
    if (!title) return false;

    return referenceTracks.some((referenceTrack) => normalizeTrackTitle(referenceTrack?.info?.title) === title);
}

module.exports = { filterTextSearchTracks, isSameSongVersion };
