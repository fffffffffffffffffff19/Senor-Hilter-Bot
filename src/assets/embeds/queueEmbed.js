const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require('discord.js');
const { color } = require('../../../config');
const { QUEUE_PAGE_SIZE } = require('../../constants/queue');
const MAX_TRACK_TITLE_CHARS = 40;

function formatDuration(milliseconds, isStream) {
    if (isStream) return 'AO VIVO';
    if (!Number.isFinite(milliseconds) || milliseconds <= 0) return 'Duração desconhecida';

    const totalSeconds = Math.floor(milliseconds / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;

    if (hours) return `${hours}h ${String(minutes).padStart(2, '0')}m ${String(seconds).padStart(2, '0')}s`;
    if (minutes) return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
    return `${seconds}s`;
}

function getRequester(track) {
    if (track?.queueSource === 'autoplay') return '🔃 Autoplay';

    const requester = track?.info?.requester || track?.requester;
    if (requester?.id) return `<@${requester.id}>`;

    const name = requester?.displayName || requester?.username || requester?.tag;
    return name ? String(name).replace(/\s+/g, ' ').trim() : 'Desconhecido';
}

function createQueueEmbed(tracks = [], guildId, requestedPage = 0) {
    const totalPages = Math.max(1, Math.ceil(tracks.length / QUEUE_PAGE_SIZE));
    const page = Math.min(Math.max(0, requestedPage), totalPages - 1);
    const start = page * QUEUE_PAGE_SIZE;
    const pageTracks = tracks.slice(start, start + QUEUE_PAGE_SIZE);
    const description = pageTracks.length
        ? pageTracks
              .map((track, index) => {
                  const info = track?.info || {};
                  const rawTitle =
                      String(info.title || '')
                          .replace(/\s+/g, ' ')
                          .replaceAll('[', '')
                          .replaceAll(']', '')
                          .trim() || 'Música sem título';
                  const titleCharacters = Array.from(rawTitle);
                  const title =
                      titleCharacters.length > MAX_TRACK_TITLE_CHARS
                          ? `${titleCharacters.slice(0, MAX_TRACK_TITLE_CHARS - 1).join('')}…`
                          : rawTitle;
                  const uri = info.uri;
                  const safeUri =
                      typeof uri === 'string' && /^https?:\/\//i.test(uri)
                          ? uri.replace(/[()]/g, (character) => (character === '(' ? '%28' : '%29'))
                          : null;
                  const linkedTitle = safeUri ? `[${title}](${safeUri})` : title;
                  const duration = formatDuration(info.length, info.isStream);
                  return `**${String(start + index + 1).padStart(2, '0')}. ${linkedTitle}** · \`${duration}\` · 👤 ${getRequester(track)}`;
              })
              .join('\n')
        : 'A fila está vazia. Adicione músicas com `/play`.';

    const embed = new EmbedBuilder()
        .setTitle(`Fila de reprodução · ${tracks.length} ${tracks.length === 1 ? 'música' : 'músicas'}`)
        .setDescription(description)
        .setColor(color || '#FFFFFF')
        .setFooter({ text: `Página ${page + 1}/${totalPages}` });

    const components = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`queuePage:${guildId}:${page - 1}`)
            .setLabel('Anterior')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(page === 0),
        new ButtonBuilder()
            .setCustomId(`queuePage:${guildId}:${page}`)
            .setLabel(`${page + 1}/${totalPages}`)
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(true),
        new ButtonBuilder()
            .setCustomId(`queuePage:${guildId}:${page + 1}`)
            .setLabel('Próxima')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(page === totalPages - 1),
    );

    return { embeds: [embed], components: [components] };
}

module.exports = { MAX_TRACK_TITLE_CHARS, QUEUE_PAGE_SIZE, createQueueEmbed };
