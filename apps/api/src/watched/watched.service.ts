import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { MediaType } from '@prisma/client';
import { PrismaService } from '../common/prisma.service';

/** Statut « vu » par utilisateur, limité aux médias du CinéClub courant. */
@Injectable()
export class WatchedService {
  constructor(private readonly prisma: PrismaService) {}

  /** Films vus par l'utilisateur dans le club (pastilles « vu » des grilles). */
  async listMediaIds(userId: number, cineClubId: number) {
    const rows = await this.prisma.watchedMedia.findMany({
      where: { userId, media: { cineClubId } },
      select: { mediaId: true },
    });
    return { mediaIds: rows.map((r) => r.mediaId) };
  }

  /** État « vu » d'une fiche : le film lui-même, ou les épisodes vus d'une série. */
  async getForMedia(mediaId: number, userId: number, cineClubId: number) {
    await this.assertMedia(mediaId, cineClubId);
    const [watched, episodes] = await Promise.all([
      this.prisma.watchedMedia.findUnique({ where: { userId_mediaId: { userId, mediaId } } }),
      this.prisma.watchedEpisode.findMany({
        where: { userId, episode: { season: { mediaId } } },
        select: { episodeId: true },
      }),
    ]);
    return {
      watched: !!watched,
      watchedAt: watched?.watchedAt ?? null,
      episodeIds: episodes.map((e) => e.episodeId),
    };
  }

  async markMedia(mediaId: number, userId: number, cineClubId: number) {
    const media = await this.assertMedia(mediaId, cineClubId);
    if (media.type !== MediaType.MOVIE) throw new BadRequestException('Seuls les films se marquent comme vus ; pour une série, marquez les épisodes');
    await this.prisma.watchedMedia.upsert({
      where: { userId_mediaId: { userId, mediaId } },
      create: { userId, mediaId },
      update: {},
    });
    return { watched: true };
  }

  async unmarkMedia(mediaId: number, userId: number, cineClubId: number) {
    await this.assertMedia(mediaId, cineClubId);
    await this.prisma.watchedMedia.deleteMany({ where: { userId, mediaId } });
    return { watched: false };
  }

  async markEpisode(episodeId: number, userId: number, cineClubId: number) {
    await this.assertEpisode(episodeId, cineClubId);
    await this.prisma.watchedEpisode.upsert({
      where: { userId_episodeId: { userId, episodeId } },
      create: { userId, episodeId },
      update: {},
    });
    return { watched: true };
  }

  async unmarkEpisode(episodeId: number, userId: number, cineClubId: number) {
    await this.assertEpisode(episodeId, cineClubId);
    await this.prisma.watchedEpisode.deleteMany({ where: { userId, episodeId } });
    return { watched: false };
  }

  private async assertMedia(mediaId: number, cineClubId: number) {
    const media = await this.prisma.media.findFirst({ where: { id: mediaId, cineClubId }, select: { id: true, type: true } });
    if (!media) throw new NotFoundException('Média introuvable');
    return media;
  }

  private async assertEpisode(episodeId: number, cineClubId: number) {
    const found = await this.prisma.episode.findFirst({
      where: { id: episodeId, season: { media: { cineClubId } } },
      select: { id: true },
    });
    if (!found) throw new NotFoundException('Épisode introuvable');
  }
}
