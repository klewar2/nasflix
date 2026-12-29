import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NasService } from './nas.service';

const BASE = 'https://nas.example:5001/';

/** Faux DSM : sessions valides + fichiers présents ; tout le reste revient en 408 / 119 comme le vrai. */
function setup(episodePaths: string[], present: string[], title = 'Été : l’île / VF') {
  const validSids = new Set<string>();
  let logins = 0;
  const fetchMock = vi.fn(async (input: URL | string, init?: { body?: URLSearchParams }) => {
    const url = new URL(input.toString());
    if (url.pathname === '/webapi/auth.cgi') {
      const sid = `sid${++logins}`;
      validSids.add(sid);
      return { status: 200, json: async () => ({ success: true, data: { sid } }) };
    }
    const q = init!.body!;
    if (!validSids.has(q.get('_sid')!)) return { json: async () => ({ success: false, error: { code: 119 } }) };
    const files = (JSON.parse(q.get('path')!) as string[]).map((path) =>
      present.includes(path) ? { path, additional: { size: 1 } } : { path, code: 408 });
    return { json: async () => ({ success: true, data: { files } }) };
  });
  vi.stubGlobal('fetch', fetchMock);

  const prisma = {
    cineClubMember: { findUnique: vi.fn(async () => ({ nasUsername: 'u', nasPassword: 'p' })) },
    cineClub: { findUnique: vi.fn(async () => ({ nasBaseUrl: BASE })) },
    media: { findFirst: vi.fn(async () => ({ nasPath: '/volume1/video/Films/Été #1 100%.mkv', runtime: 1, sourceType: 'NAS' })) },
    season: {
      findFirst: vi.fn(async (): Promise<unknown> => ({
        seasonNumber: 1,
        media: { titleVf: title, titleOriginal: 'x' },
        episodes: episodePaths.map((nasPath) => ({ nasPath })),
      })),
    },
  };
  const service = new NasService(prisma as any, {} as any, {} as any, {} as any);
  return { service, prisma, validSids };
}

const lastSegment = (url: string) => decodeURIComponent(new URL(url).pathname.split('/').pop()!);

describe('téléchargements File Station', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllGlobals());

  it('termine l’URL de téléchargement par le nom du fichier (Firefox), pas celle du streaming TV', async () => {
    const { service } = setup([], []);
    const dl = await service.getStreamUrl(1, 1, 1, 'download');
    expect(lastSegment(dl.nasUrl)).toBe('Été #1 100%.mkv');
    expect(new URL(dl.nasUrl).searchParams.get('path')).toBe('["/video/Films/Été #1 100%.mkv"]');
    const tv = await service.getStreamUrl(1, 1, 1, 'stream', 'tv');
    expect(new URL(tv.nasUrl).pathname).toBe('/webapi/entry.cgi');
  });

  it('regroupe la saison dans un zip nommé, sans les fichiers absents du NAS', async () => {
    const { service } = setup(['/volume1/video/a.mkv', '/video/b.mkv', '/video/perdu.mkv'], ['/video/a.mkv', '/video/b.mkv']);
    const dl = await service.getSeasonDownload(1, 1, 1);
    expect(JSON.parse(dl.fields.path)).toEqual(['/video/a.mkv', '/video/b.mkv']);
    expect(dl).toMatchObject({ episodeCount: 2, missingCount: 1 });
    expect(lastSegment(dl.url)).toBe('Été l’île VF - Saison 01.zip');
    expect(JSON.parse(dl.fields.dlname)).toBe('Été l’île VF - Saison 01.zip');
  });

  it('garde le nom de la vidéo quand il ne reste qu’un fichier (DSM ne zippe pas)', async () => {
    const { service } = setup(['/video/a.mkv', '/video/perdu.mkv'], ['/video/a.mkv']);
    expect(lastSegment((await service.getSeasonDownload(1, 1, 1)).url)).toBe('a.mkv');
  });

  it('se reconnecte si la session en cache a expiré côté NAS', async () => {
    const { service, validSids } = setup(['/video/a.mkv', '/video/b.mkv'], ['/video/a.mkv', '/video/b.mkv']);
    await service.getSeasonDownload(1, 1, 1);
    validSids.clear();
    expect((await service.getSeasonDownload(1, 1, 1)).fields._sid).toBe('sid2');
  });

  it('refuse une saison d’un autre CineClub ou sans fichier présent', async () => {
    const { service, prisma } = setup(['/video/perdu.mkv'], []);
    await expect(service.getSeasonDownload(1, 1, 1)).rejects.toThrow('Aucun épisode');
    prisma.season.findFirst.mockResolvedValueOnce(null);
    await expect(service.getSeasonDownload(1, 1, 2)).rejects.toThrow('Saison introuvable');
    expect(prisma.season.findFirst).toHaveBeenLastCalledWith(expect.objectContaining({ where: { id: 1, media: { cineClubId: 2 } } }));
  });
});
