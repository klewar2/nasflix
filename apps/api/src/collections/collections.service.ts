import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../common/prisma.service';

@Injectable()
export class CollectionsService {
  constructor(private readonly prisma: PrismaService) {}

  // Même forme que les listes de MediaService : les clients réutilisent leurs cartes média
  private readonly mediaInclude = {
    genres: { include: { genre: true } },
    cast: { include: { person: true }, orderBy: { order: 'asc' as const } },
  };

  async list(cineClubId: number, mediaId?: number) {
    const collections = await this.prisma.collection.findMany({
      where: { cineClubId },
      include: {
        _count: { select: { items: true } },
        items: {
          where: { media: { posterUrl: { not: null } } },
          orderBy: { addedAt: 'desc' },
          take: 4,
          select: { media: { select: { posterUrl: true } } },
        },
      },
    });

    const containing = mediaId
      ? new Set(
          (await this.prisma.collectionItem.findMany({
            where: { mediaId, collection: { cineClubId } },
            select: { collectionId: true },
          })).map((i) => i.collectionId),
        )
      : null;

    return collections
      .sort((a, b) => a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' }))
      .map((c) => ({
        id: c.id,
        name: c.name,
        itemCount: c._count.items,
        posterUrls: c.items.map((i) => i.media.posterUrl).filter((u): u is string => !!u),
        ...(containing ? { containsMedia: containing.has(c.id) } : {}),
      }));
  }

  async findById(id: number, cineClubId: number) {
    const collection = await this.prisma.collection.findFirst({
      where: { id, cineClubId },
      include: {
        items: {
          orderBy: { addedAt: 'desc' },
          include: { media: { include: this.mediaInclude } },
        },
      },
    });
    if (!collection) throw new NotFoundException('Liste introuvable');
    return {
      id: collection.id,
      name: collection.name,
      itemCount: collection.items.length,
      items: collection.items.map((i) => ({ ...i.media, addedAt: i.addedAt })),
    };
  }

  async create(cineClubId: number, userId: number, name: string, mediaId?: number) {
    if (mediaId) await this.assertMedia(mediaId, cineClubId);
    const collection = await this.withUniqueName(() =>
      this.prisma.collection.create({
        data: {
          cineClubId,
          name,
          createdByUserId: userId,
          ...(mediaId ? { items: { create: { mediaId, addedByUserId: userId } } } : {}),
        },
      }),
    );
    return { id: collection.id, name: collection.name };
  }

  async rename(id: number, cineClubId: number, name: string) {
    await this.assertCollection(id, cineClubId);
    const collection = await this.withUniqueName(() =>
      this.prisma.collection.update({ where: { id }, data: { name } }),
    );
    return { id: collection.id, name: collection.name };
  }

  async delete(id: number, cineClubId: number) {
    await this.assertCollection(id, cineClubId);
    await this.prisma.collection.delete({ where: { id } });
    return { deleted: true };
  }

  async addMedia(id: number, mediaId: number, cineClubId: number, userId: number) {
    await Promise.all([this.assertCollection(id, cineClubId), this.assertMedia(mediaId, cineClubId)]);
    await this.prisma.collectionItem.upsert({
      where: { collectionId_mediaId: { collectionId: id, mediaId } },
      create: { collectionId: id, mediaId, addedByUserId: userId },
      update: {},
    });
    return { added: true };
  }

  async removeMedia(id: number, mediaId: number, cineClubId: number) {
    await this.assertCollection(id, cineClubId);
    await this.prisma.collectionItem.deleteMany({ where: { collectionId: id, mediaId } });
    return { removed: true };
  }

  private async assertCollection(id: number, cineClubId: number) {
    const found = await this.prisma.collection.findFirst({ where: { id, cineClubId }, select: { id: true } });
    if (!found) throw new NotFoundException('Liste introuvable');
  }

  private async assertMedia(mediaId: number, cineClubId: number) {
    const found = await this.prisma.media.findFirst({ where: { id: mediaId, cineClubId }, select: { id: true } });
    if (!found) throw new NotFoundException('Média introuvable');
  }

  private async withUniqueName<T>(op: () => Promise<T>): Promise<T> {
    try {
      return await op();
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException('Une liste porte déjà ce nom');
      }
      throw e;
    }
  }
}
