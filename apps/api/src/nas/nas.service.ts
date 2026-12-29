import { BadGatewayException, BadRequestException, Injectable, Logger, NotFoundException, UnauthorizedException, ForbiddenException, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createSocket } from 'node:dgram';
import { lookup } from 'node:dns/promises';
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import * as https from 'node:https';
import * as http from 'node:http';
import { Readable } from 'node:stream';
import { Client as SshClient } from 'ssh2';
import { MediaType } from '@prisma/client';
import { PrismaService } from '../common/prisma.service';
import { CryptoService } from '../common/crypto.service';
import { NasGateway } from './nas.gateway';
import {
  buildBundleExtractionScript, isPgsSubtitleCodec, isTextSubtitleCodec,
  parseExtractionProgress, parseSidecarSizes, parseSubtitleBundle, sidecarFileStationPath,
} from './subtitle-bundle';
import type { BundleFormat, BundleTrack } from './subtitle-bundle';

interface FetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

function fetchInsecure(url: string, init: FetchInit = {}, timeoutMs = 10000): Promise<{ json: () => Promise<unknown> }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const isHttps = parsed.protocol === 'https:';
    const options = {
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: parsed.pathname + parsed.search,
      method: init.method ?? 'GET',
      headers: init.headers ?? {},
      rejectUnauthorized: false,
      timeout: timeoutMs,
    };
    const lib = isHttps ? https : http;
    const req = lib.request(options, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString();
        resolve({ json: () => Promise.resolve(JSON.parse(text)) });
      });
    });
    req.on('timeout', () => { req.destroy(new Error(`Timeout (${timeoutMs}ms) — URL injoignable : ${url}`)); });
    req.on('error', reject);
    if (init.body) req.write(init.body);
    req.end();
  });
}
 
const ffmpegPath: string = require('ffmpeg-static');

// Même échappement shell que jobs.processor (rsync) — sûr pour sh/bash/busybox
function shellEscape(s: string): string {
  if (s === '') return "''";
  if (/^[a-zA-Z0-9_\-./@:=,]+$/.test(s)) return s;
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** Nom de fichier accepté par Windows/macOS/Linux, et sans « / » (il devient un segment d'URL). */
function safeDownloadName(name: string): string {
  return name.replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

interface SynoResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: { code: number };
}

export interface AudioTrackInfo {
  index: number;
  language: string;
  title: string;
  codec: string;
  channels: number;
}

export interface SubtitleTrackInfo {
  index: number;
  language: string;
  title: string;
  codec: string;
  jellyfinIndex?: number;
}

export interface MediaTracks {
  audio: AudioTrackInfo[];
  subtitles: SubtitleTrackInfo[];
}

export interface NasSubtitleTrack {
  trackIdx: number;
  language: string;
  title: string;
  codec: string;
  vttContent: string;
  /** Extraction encore en cours : le client re-sonde le endpoint jusqu'au VTT. */
  pending?: boolean;
  /** Progression de l'extraction (% du fichier lu depuis le NAS). */
  progressPercent?: number;
}

/** État d'une piste PGS (.sup) : les données binaires se téléchargent à part une fois `ready`. */
export interface NasImageSubtitleStatus {
  trackIdx: number;
  language: string;
  codec: string;
  ready: boolean;
  pending?: boolean;
  progressPercent?: number;
}


/** Pistes extraites en une passe : VTT restitués (index → contenu) et .sup laissés sur le NAS (index → octets). */
export interface ExtractedBundle {
  text: Map<number, Buffer>;
  sidecars: Map<number, number>;
}

/** Zip d'une saison : `fields` à poster vers `url` (miroir de SeasonDownloadResponse dans @nasflix/shared). */
export interface SeasonDownload {
  url: string;
  fields: Record<string, string>;
  episodeCount: number;
  missingCount: number;
}

/** Fichier du NAS relayé en flux (jamais tamponné en entier). */
export interface NasFileStream {
  stream: Readable;
  length: number;
}

export interface SynoFileInfo {
  path: string;
  name: string;
  isdir: boolean;
  additional?: {
    size?: number | string;
    time?: { mtime?: number; crtime?: number; atime?: number; ctime?: number };
    real_path?: string;
  };
}

export interface NasSession {
  baseUrl: string;
  sid: string;
}

@Injectable()
export class NasService implements OnModuleInit {
  private readonly logger = new Logger(NasService.name);

  /** Évite deux logins FileStation concurrents (même NAS / même user) : la 2ᵉ session invalide souvent la 1ʳᵉ → 404 sur les URLs signées. */
  private readonly fileStationSessionTtlMs = 4 * 60 * 1000;
  private fileStationSidByKey = new Map<string, { sid: string; expiresAt: number }>();
  private fileStationLoginInFlight = new Map<string, Promise<NasSession>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly nasGateway: NasGateway,
    private readonly crypto: CryptoService,
  ) {}

  /**
   * Au boot : reset les flags `nasWakeInProgress` des cineclubs dont le timer a expiré
   * (évite les états bloqués si l'API a crashé en plein wake).
   */
  async onModuleInit() {
    try {
      const clubs = await this.prisma.cineClub.findMany({
        where: { nasWakeInProgress: true },
        select: { id: true, nasWakeStartedAt: true, nasWolWaitSeconds: true },
      });
      const now = Date.now();
      for (const club of clubs) {
        const startedAt = club.nasWakeStartedAt?.getTime() ?? 0;
        const timeoutMs = (club.nasWolWaitSeconds || 300) * 1000;
        if (now - startedAt > timeoutMs) {
          await this.prisma.cineClub.update({
            where: { id: club.id },
            data: { nasWakeInProgress: false, nasWakeStartedAt: null, nasWakeStartedByUserId: null },
          });
          this.logger.warn(`[WoL] Reset flag wake bloqué pour cineClub#${club.id}`);
        }
      }
    } catch (err) {
      this.logger.error(`[WoL] onModuleInit reset failed: ${err}`);
    }
  }

  /** État NAS enrichi pour le frontend (online + wake en cours). */
  async getNasStatusForCineClub(cineClubId: number): Promise<{
    online: boolean;
    wakeInProgress: boolean;
    wakeStartedAt: string | null;
    wakeStartedByUserId: number | null;
    wakeTimeoutSeconds: number;
  }> {
    const club = await this.prisma.cineClub.findUnique({
      where: { id: cineClubId },
      select: {
        nasBaseUrl: true,
        nasWakeInProgress: true,
        nasWakeStartedAt: true,
        nasWakeStartedByUserId: true,
        nasWolWaitSeconds: true,
      },
    });
    const wakeTimeoutSeconds = club?.nasWolWaitSeconds || 300;

    if (!club?.nasBaseUrl) {
      return {
        online: false,
        wakeInProgress: !!club?.nasWakeInProgress,
        wakeStartedAt: club?.nasWakeStartedAt?.toISOString() ?? null,
        wakeStartedByUserId: club?.nasWakeStartedByUserId ?? null,
        wakeTimeoutSeconds,
      };
    }

    const online = await this.checkStatusForCineClub(cineClubId);

    // Si online + un wake était en cours, reset les flags (cas : NAS répond avant la fin du poll).
    if (online && club.nasWakeInProgress) {
      await this.prisma.cineClub.update({
        where: { id: cineClubId },
        data: { nasWakeInProgress: false, nasWakeStartedAt: null, nasWakeStartedByUserId: null },
      });
      this.nasGateway.emitNasOnline(cineClubId);
      return { online: true, wakeInProgress: false, wakeStartedAt: null, wakeStartedByUserId: null, wakeTimeoutSeconds };
    }

    return {
      online,
      wakeInProgress: club.nasWakeInProgress,
      wakeStartedAt: club.nasWakeStartedAt?.toISOString() ?? null,
      wakeStartedByUserId: club.nasWakeStartedByUserId,
      wakeTimeoutSeconds,
    };
  }

  private fileStationSessionKey(baseUrl: string, username: string): string {
    return `${baseUrl.replace(/\/$/, '')}\u0000${username}`;
  }

  /** Session FileStation réutilisée (TTL court) + une seule promesse en vol par clé. */
  async getFileStationSession(baseUrl: string, username: string, password: string): Promise<NasSession> {
    const key = this.fileStationSessionKey(baseUrl, username);
    const now = Date.now();
    const cached = this.fileStationSidByKey.get(key);
    if (cached && cached.expiresAt > now) {
      return { baseUrl, sid: cached.sid };
    }
    let pending = this.fileStationLoginInFlight.get(key);
    if (!pending) {
      pending = (async () => {
        try {
          const session = await this.login(baseUrl, username, password, 'FileStation');
          this.fileStationSidByKey.set(key, { sid: session.sid, expiresAt: Date.now() + this.fileStationSessionTtlMs });
          return session;
        } finally {
          this.fileStationLoginInFlight.delete(key);
        }
      })();
      this.fileStationLoginInFlight.set(key, pending);
    }
    return pending;
  }

  private async request<T>(baseUrl: string, params: Record<string, string>): Promise<SynoResponse<T>> {
    const url = new URL('/webapi/entry.cgi', baseUrl);
    Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
    const response = await fetch(url.toString(), { signal: AbortSignal.timeout(10000) });
    return response.json() as Promise<SynoResponse<T>>;
  }

  async login(baseUrl: string, username: string, password: string, session = 'FileStation'): Promise<NasSession> {
    const url = new URL('/webapi/auth.cgi', baseUrl);
    url.searchParams.set('api', 'SYNO.API.Auth');
    url.searchParams.set('version', '6');
    url.searchParams.set('method', 'login');
    url.searchParams.set('account', username);
    url.searchParams.set('passwd', password);
    url.searchParams.set('session', session);
    url.searchParams.set('format', 'sid');

    this.logger.log(`[login] url=${url.toString().replace(/(passwd=)[^&]+/, '$1***')}`);
    const response = await fetch(url.toString(), { signal: AbortSignal.timeout(10000) });
    const result: SynoResponse<{ sid: string }> = await response.json();
    this.logger.log(`[login] httpStatus=${response.status} success=${result.success} error=${JSON.stringify(result.error ?? null)} sid=${result.data?.sid?.slice(0, 8) ?? 'none'}…`);

    if (!result.success || !result.data?.sid) {
      throw new Error(`Connexion NAS échouée : ${JSON.stringify(result.error)}`);
    }

    return { baseUrl, sid: result.data.sid };
  }

  async logout(session: NasSession): Promise<void> {
    try {
      const url = new URL('/webapi/auth.cgi', session.baseUrl);
      url.searchParams.set('api', 'SYNO.API.Auth');
      url.searchParams.set('version', '6');
      url.searchParams.set('method', 'logout');
      url.searchParams.set('session', 'FileStation');
      await fetch(url.toString(), { signal: AbortSignal.timeout(5000) });
    } catch {
      // Ignore logout errors
    }
  }

  async checkStatus(baseUrl: string): Promise<boolean> {
    try {
      const url = new URL('/webapi/query.cgi', baseUrl);
      url.searchParams.set('api', 'SYNO.API.Info');
      url.searchParams.set('version', '1');
      url.searchParams.set('method', 'query');
      const response = await fetch(url.toString(), { signal: AbortSignal.timeout(5000) });
      const result: SynoResponse = await response.json();
      return result.success;
    } catch {
      return false;
    }
  }

  async checkStatusForCineClub(cineClubId: number): Promise<boolean> {
    const club = await this.prisma.cineClub.findUnique({ where: { id: cineClubId } });
    if (!club?.nasBaseUrl) return false;

    const online = await this.checkStatus(club.nasBaseUrl);
    if (online) {
      await this.prisma.cineClub.update({ where: { id: cineClubId }, data: { lastOnlineAt: new Date() } });
    }
    return online;
  }

  async listFiles(session: NasSession, folderPath: string, offset = 0, limit = 500): Promise<SynoFileInfo[]> {
    const result = await this.request<{ files: SynoFileInfo[]; total: number; offset: number }>(
      session.baseUrl,
      {
        api: 'SYNO.FileStation.List',
        version: '2',
        method: 'list',
        folder_path: folderPath,
        additional: '["size","time","real_path"]',
        offset: String(offset),
        limit: String(limit),
        _sid: session.sid,
      },
    );

    if (!result.success) {
      throw new Error(`Impossible de lister les fichiers : ${JSON.stringify(result.error)}`);
    }

    return result.data?.files || [];
  }

  async listAllVideoFiles(session: NasSession, sharedFolders: string[]): Promise<SynoFileInfo[]> {
    const allFiles: SynoFileInfo[] = [];

    for (const folder of sharedFolders) {
      try {
        const files = await this.listFilesRecursive(session, folder);
        allFiles.push(...files);
      } catch (error) {
        this.logger.warn(`Échec du scan du dossier ${folder} : ${error}`);
      }
    }

    if (allFiles.length > 0) {
      this.logger.log(`[NAS] Exemple de fichier additional : ${JSON.stringify(allFiles[0].additional)}`);
    }

    return allFiles;
  }

  private async listFilesRecursive(session: NasSession, folderPath: string): Promise<SynoFileInfo[]> {
    const videoExtensions = ['.mkv', '.mp4', '.avi', '.mov', '.wmv', '.flv', '.m4v', '.ts'];
    const allFiles: SynoFileInfo[] = [];
    let offset = 0;
    const limit = 500;

    while (true) {
      const files = await this.listFiles(session, folderPath, offset, limit);
      if (files.length === 0) break;

      for (const file of files) {
        if (file.isdir) {
          const subFiles = await this.listFilesRecursive(session, file.path);
          allFiles.push(...subFiles);
        } else {
          const ext = file.name.toLowerCase().slice(file.name.lastIndexOf('.'));
          if (videoExtensions.includes(ext)) {
            allFiles.push(file);
          }
        }
      }

      if (files.length < limit) break;
      offset += limit;
    }

    return allFiles;
  }

  /**
   * Chemins File Station : commencer par le dossier partagé (/video/…), pas par /volume1/video/…
   * (les sync récentes peuvent stocker le chemin « physique » ; l’API Download refuse alors ou renvoie 404 HTML en mode open).
   */
  private normalizeFileStationPath(path: string): string {
    const trimmed = path.trim();
    const withSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
    const stripped = withSlash.replace(/^\/volume\d+\//i, '/');
    if (stripped !== withSlash) {
      this.logger.log(`[FileStation] chemin normalisé (préfixe /volumeN/ retiré) : "${withSlash}" → "${stripped}"`);
    }
    return stripped;
  }

  /**
   * URL FileStation.Download — doc Synology : exemple avec mode=%22open%22 (chaîne JSON).
   * Dupliquer sid + _sid : certains clients / DSM l’exigent (cf. communauté Synology).
   * @param synoOpenOrDownload stream → API mode "open" (MIME selon fichier) ; download → "download" (octet-stream).
   * @param named ajoute le nom du fichier en fin de chemin (cf. fileStationDownloadPath) — téléchargements navigateur.
   */
  private buildFileStationUrl(baseUrl: string, path: string, sid: string, synoOpenOrDownload: 'stream' | 'download', named = false): string {
    const fsPath = this.normalizeFileStationPath(path);
    const url = new URL(named ? this.fileStationDownloadPath(fsPath.split('/').pop() ?? '') : '/webapi/entry.cgi', baseUrl);
    url.searchParams.set('api', 'SYNO.FileStation.Download');
    url.searchParams.set('version', '2');
    url.searchParams.set('method', 'download');
    url.searchParams.set('path', JSON.stringify([fsPath]));
    const modeVal = synoOpenOrDownload === 'stream' ? 'open' : 'download';
    url.searchParams.set('mode', JSON.stringify(modeVal));
    url.searchParams.set('_sid', sid);
    url.searchParams.set('sid', sid);
    return url.toString();
  }

  /**
   * DSM renvoie « Content-Disposition: attachment; » SANS nom de fichier quand le User-Agent est
   * Firefox, qui nomme alors le téléchargement d'après le dernier segment de l'URL (« entry.cgi »).
   * DSM ignore ce qui suit entry.cgi/ : on y met le nom voulu.
   */
  private fileStationDownloadPath(filename: string): string {
    return `/webapi/entry.cgi/${encodeURIComponent(safeDownloadName(filename))}`;
  }

  /** Fichiers réellement présents sur le NAS parmi `paths`, ou null si la session DSM n'est plus valide. */
  private async filterExistingFiles(session: NasSession, paths: string[]): Promise<string[] | null> {
    // POST : une saison entière de chemins dépasse la longueur d'URL admise par DSM (414 vers 8 Ko)
    const response = await fetch(new URL('/webapi/entry.cgi', session.baseUrl), {
      method: 'POST',
      body: new URLSearchParams({
        api: 'SYNO.FileStation.List',
        version: '2',
        method: 'getinfo',
        path: JSON.stringify(paths),
        additional: '["size"]',
        _sid: session.sid,
      }),
      signal: AbortSignal.timeout(20000),
    });
    const result = await response.json() as SynoResponse<{ files: (SynoFileInfo & { code?: number })[] }>;
    // 106 / 107 / 119 : session expirée, interrompue ou inconnue
    if (!result.success && [106, 107, 119].includes(result.error?.code ?? 0)) return null;
    if (!result.success) throw new BadGatewayException(`Le NAS a refusé la lecture des fichiers (code ${result.error?.code})`);
    // Un fichier absent revient avec un `code` (408) et sans `additional`
    const existing = new Set((result.data?.files ?? []).filter((f) => !f.code && f.additional).map((f) => f.path));
    return paths.filter((p) => existing.has(p));
  }

  /**
   * Zip de tous les épisodes d'une saison présents sur le NAS, généré à la volée par File Station :
   * le navigateur le demande directement au NAS (formulaire POST), rien ne transite par Railway.
   */
  async getSeasonDownload(seasonId: number, userId: number, cineClubId: number): Promise<SeasonDownload> {
    const [member, season, club] = await Promise.all([
      this.prisma.cineClubMember.findUnique({ where: { userId_cineClubId: { userId, cineClubId } } }),
      this.prisma.season.findFirst({
        where: { id: seasonId, media: { cineClubId } },
        select: {
          seasonNumber: true,
          media: { select: { titleVf: true, titleOriginal: true } },
          episodes: {
            where: { sourceType: 'NAS', nasPath: { not: null }, nasDeletedAt: null },
            orderBy: { episodeNumber: 'asc' },
            select: { nasPath: true },
          },
        },
      }),
      this.prisma.cineClub.findUnique({ where: { id: cineClubId } }),
    ]);

    if (!season) throw new NotFoundException('Saison introuvable');
    if (!member?.nasUsername || !member?.nasPassword) {
      // 400 et non 401 : le client web déconnecte l'utilisateur sur 401
      throw new BadRequestException('Credentials NAS non configurés pour ce membre');
    }
    if (!club?.nasBaseUrl) throw new BadRequestException('NAS non configuré pour ce CineClub');

    const paths = season.episodes.map((e) => this.normalizeFileStationPath(e.nasPath!));
    if (paths.length === 0) throw new NotFoundException('Aucun épisode de cette saison sur le NAS');

    // Un seul fichier manquant fait échouer tout le zip (404 DSM) : on ne garde que les présents.
    let session = await this.getFileStationSession(club.nasBaseUrl, member.nasUsername, member.nasPassword);
    let existing = await this.filterExistingFiles(session, paths);
    if (!existing) {
      this.fileStationSidByKey.delete(this.fileStationSessionKey(club.nasBaseUrl, member.nasUsername));
      session = await this.getFileStationSession(club.nasBaseUrl, member.nasUsername, member.nasPassword);
      existing = await this.filterExistingFiles(session, paths);
    }
    if (!existing) throw new BadGatewayException('Session NAS refusée');
    if (existing.length === 0) throw new NotFoundException('Aucun épisode de cette saison sur le NAS');

    const title = season.media.titleVf || season.media.titleOriginal;
    // Pour un fichier unique, DSM renvoie la vidéo telle quelle, pas un zip : garder son vrai nom.
    const filename = existing.length === 1
      ? existing[0].split('/').pop()!
      : safeDownloadName(`${title} - Saison ${String(season.seasonNumber).padStart(2, '0')}.zip`);

    return {
      url: new URL(this.fileStationDownloadPath(filename), club.nasBaseUrl).toString(),
      fields: {
        api: 'SYNO.FileStation.Download',
        version: '2',
        method: 'download',
        path: JSON.stringify(existing),
        mode: JSON.stringify('download'),
        // Nom du zip dans Content-Disposition (sinon « <premier épisode>.mkv.zip »)
        dlname: JSON.stringify(filename),
        _sid: session.sid,
        sid: session.sid,
      },
      episodeCount: existing.length,
      missingCount: paths.length - existing.length,
    };
  }

  async getStreamUrl(
    mediaId: number,
    userId: number,
    cineClubId: number,
    mode: 'stream' | 'download',
    clientType: 'web' | 'tv' = 'web',
  ): Promise<{ nasUrl: string; durationSeconds: number; isHls: boolean; sourceType?: string }> {
    const [member, media, club] = await Promise.all([
      this.prisma.cineClubMember.findUnique({ where: { userId_cineClubId: { userId, cineClubId } } }),
      this.prisma.media.findFirst({ where: { id: mediaId, cineClubId } }),
      this.prisma.cineClub.findUnique({ where: { id: cineClubId } }),
    ]);

    if (!media?.nasPath) throw new NotFoundException('Fichier introuvable sur le NAS');
    if (!club) throw new BadRequestException('CineClub introuvable');

    const durationSeconds = (media.runtime ?? 0) * 60;

    // Streaming : app TV uniquement, et OBLIGATOIREMENT depuis le NAS (cf. exigence produit).
    // Le web ne fait que du téléchargement, en direct — la vidéo ne doit jamais
    // transiter par Railway (égress facturé).
    if (mode === 'stream') {
      if (clientType !== 'tv') {
        throw new BadRequestException('Le streaming web est désactivé — utilisez le téléchargement');
      }
      if (media.sourceType !== 'NAS') {
        throw new BadRequestException(
          'Streaming TV requiert le NAS — ce média doit d\'abord être transféré sur le NAS',
        );
      }
    }

    // ── Source SEEDBOX → téléchargement direct Jellyfin ───────────────────────
    if (media.sourceType === 'SEEDBOX') {
      if (!club.jellyfinBaseUrl || !club.jellyfinApiToken) {
        throw new BadRequestException('Jellyfin non configuré pour ce CineClub');
      }
      if (!media.jellyfinItemId) {
        throw new NotFoundException('jellyfinItemId manquant sur ce média');
      }
      const base = club.jellyfinBaseUrl.replace(/\/$/, '');
      const downloadUrl = `${base}/Items/${media.jellyfinItemId}/Download?api_key=${club.jellyfinApiToken}`;
      return { nasUrl: downloadUrl, durationSeconds, isHls: false, sourceType: 'SEEDBOX' };
    }

    if (!member?.nasUsername || !member?.nasPassword) {
      throw new UnauthorizedException('Credentials NAS non configurés pour ce membre');
    }
    if (!club.nasBaseUrl) throw new BadRequestException('NAS non configuré pour ce CineClub');

    const session = await this.getFileStationSession(club.nasBaseUrl, member.nasUsername, member.nasPassword);
    if (mode === 'stream') this.logger.log(`[Stream #${mediaId}] NAS direct-play (FileStation open)`);
    return {
      // stream (TV) → mode=open (direct play) ; download → mode=download (fichier brut + Content-Disposition)
      nasUrl: this.buildFileStationUrl(club.nasBaseUrl, media.nasPath, session.sid, mode, mode === 'download'),
      durationSeconds,
      isHls: false,
      sourceType: 'NAS',
    };
  }

  async getEpisodeStreamUrl(
    episodeId: number,
    userId: number,
    cineClubId: number,
    mode: 'stream' | 'download',
    clientType: 'web' | 'tv' = 'web',
  ): Promise<{ nasUrl: string; durationSeconds: number; isHls: boolean; sourceType?: string }> {
    const [member, episode, club] = await Promise.all([
      this.prisma.cineClubMember.findUnique({ where: { userId_cineClubId: { userId, cineClubId } } }),
      this.prisma.episode.findFirst({
        where: { id: episodeId, season: { media: { cineClubId } } },
        select: { nasPath: true, runtime: true, sourceType: true, jellyfinItemId: true },
      }),
      this.prisma.cineClub.findUnique({ where: { id: cineClubId } }),
    ]);

    if (!episode) throw new NotFoundException('Épisode introuvable');
    if (!club) throw new BadRequestException('CineClub introuvable');

    const durationSeconds = (episode.runtime ?? 0) * 60;

    // Streaming : app TV uniquement, et OBLIGATOIREMENT depuis le NAS.
    // Le web ne fait que du téléchargement, en direct (jamais via Railway).
    if (mode === 'stream') {
      if (clientType !== 'tv') {
        throw new BadRequestException('Le streaming web est désactivé — utilisez le téléchargement');
      }
      if (episode.sourceType !== 'NAS') {
        throw new BadRequestException(
          'Streaming TV requiert le NAS — cet épisode doit d\'abord être transféré sur le NAS',
        );
      }
    }

    // ── Source SEEDBOX → téléchargement direct Jellyfin ───────────────────────
    if (episode.sourceType === 'SEEDBOX') {
      if (!club.jellyfinBaseUrl || !club.jellyfinApiToken) {
        throw new BadRequestException('Jellyfin non configuré pour ce CineClub');
      }
      if (!episode.jellyfinItemId) {
        throw new NotFoundException('jellyfinItemId manquant sur cet épisode');
      }
      const base = club.jellyfinBaseUrl.replace(/\/$/, '');
      const downloadUrl = `${base}/Items/${episode.jellyfinItemId}/Download?api_key=${club.jellyfinApiToken}`;
      return { nasUrl: downloadUrl, durationSeconds, isHls: false, sourceType: 'SEEDBOX' };
    }

    if (!member?.nasUsername || !member?.nasPassword) {
      throw new UnauthorizedException('Credentials NAS non configurés pour ce membre');
    }
    if (!episode.nasPath) throw new NotFoundException('Fichier épisode introuvable sur le NAS');
    if (!club.nasBaseUrl) throw new BadRequestException('NAS non configuré pour ce CineClub');

    const session = await this.getFileStationSession(club.nasBaseUrl, member.nasUsername, member.nasPassword);
    if (mode === 'stream') this.logger.log(`[Stream ep#${episodeId}] NAS direct-play (FileStation open)`);
    return {
      nasUrl: this.buildFileStationUrl(club.nasBaseUrl, episode.nasPath, session.sid, mode, mode === 'download'),
      durationSeconds,
      isHls: false,
      sourceType: 'NAS',
    };
  }

  // ── Wake-on-LAN ────────────────────────────────────────────────────────────

  async sendWakeOnLan(cineClubId: number, startedByUserId?: number): Promise<{ alreadyInProgress: boolean }> {
    const club = await this.prisma.cineClub.findUnique({ where: { id: cineClubId } });
    if (!club?.nasWolMac) throw new BadRequestException('Adresse MAC WoL non configurée pour ce CineClub');

    const mac = club.nasWolMac.replace(/[:\-\s]/g, '');
    if (mac.length !== 12) throw new BadRequestException('Adresse MAC invalide (format attendu: XX:XX:XX:XX:XX:XX)');

    // Idempotence : si un wake est déjà en cours et n'a pas expiré, on ne renvoie pas de nouveau magic packet.
    const timeoutMs = (club.nasWolWaitSeconds || 300) * 1000;
    if (club.nasWakeInProgress && club.nasWakeStartedAt) {
      const elapsed = Date.now() - club.nasWakeStartedAt.getTime();
      if (elapsed < timeoutMs) {
        this.logger.log(`[WoL] Démarrage déjà en cours pour cineClub#${cineClubId} (élapsed ${Math.round(elapsed / 1000)}s)`);
        return { alreadyInProgress: true };
      }
    }

    // Marquer le wake comme en cours AVANT d'envoyer le packet.
    await this.prisma.cineClub.update({
      where: { id: cineClubId },
      data: {
        nasWakeInProgress: true,
        nasWakeStartedAt: new Date(),
        nasWakeStartedByUserId: startedByUserId ?? null,
      },
    });
    this.nasGateway.emitNasWakeStarted(cineClubId, startedByUserId ?? null);

    try {
      // Méthode préférée : API Freebox (fiable depuis internet)
      if (club.freeboxApiUrl && club.freeboxAppToken) {
        const appToken = this.decryptToken(club.freeboxAppToken);
        await this.sendWakeOnLanViaFreebox(club.freeboxApiUrl, appToken, club.nasWolMac);
        this.logger.log(`[WoL] Magic packet envoyé via Freebox API (MAC: ${club.nasWolMac})`);
      } else {
        // Fallback : UDP direct (nécessite port-forward broadcast côté routeur)
        if (!club.nasWolHost) throw new BadRequestException('Hôte WoL non configuré pour ce CineClub');

        const macBytes = mac.match(/.{2}/g)!.map((h) => parseInt(h, 16));
        const packet = Buffer.alloc(102);
        for (let i = 0; i < 6; i++) packet[i] = 0xff;
        for (let i = 1; i <= 16; i++) macBytes.forEach((b, j) => { packet[i * 6 + j] = b; });

        let address: string;
        try {
          const resolved = await lookup(club.nasWolHost);
          address = resolved.address;
        } catch {
          address = club.nasWolHost;
        }
        const port = club.nasWolPort ?? 9;

        await new Promise<void>((resolve, reject) => {
          const socket = createSocket('udp4');
          socket.once('error', (err) => { socket.close(); reject(err); });
          socket.bind(() => {
            socket.setBroadcast(true);
            socket.send(packet, port, address, (err) => {
              socket.close();
              if (err) reject(err); else resolve();
            });
          });
        });

        this.logger.log(`[WoL] Magic packet envoyé (UDP) → ${address}:${port} (MAC: ${club.nasWolMac})`);
      }
    } catch (err) {
      // Rollback du flag si l'envoi du packet a échoué
      await this.prisma.cineClub.update({
        where: { id: cineClubId },
        data: { nasWakeInProgress: false, nasWakeStartedAt: null, nasWakeStartedByUserId: null },
      });
      this.nasGateway.emitNasWakeFailed(cineClubId, err instanceof Error ? err.message : String(err));
      throw err;
    }

    // Démarre le poll asynchrone (non bloquant) qui détecte le NAS en ligne ou expire après nasWolWaitSeconds.
    this.startWakePoll(cineClubId, timeoutMs);

    return { alreadyInProgress: false };
  }

  private startWakePoll(cineClubId: number, timeoutMs: number) {
    const startedAt = Date.now();
    const intervalMs = 5000;
    const tick = async () => {
      try {
        const club = await this.prisma.cineClub.findUnique({
          where: { id: cineClubId },
          select: { nasBaseUrl: true, nasWakeInProgress: true },
        });
        if (!club?.nasWakeInProgress) return; // déjà cleared par ailleurs

        if (club.nasBaseUrl) {
          const online = await this.checkStatus(club.nasBaseUrl);
          if (online) {
            await this.prisma.cineClub.update({
              where: { id: cineClubId },
              data: { nasWakeInProgress: false, nasWakeStartedAt: null, nasWakeStartedByUserId: null, lastOnlineAt: new Date() },
            });
            this.nasGateway.emitNasOnline(cineClubId);
            this.logger.log(`[WoL] NAS cineClub#${cineClubId} en ligne après ${Math.round((Date.now() - startedAt) / 1000)}s`);
            return;
          }
        }

        if (Date.now() - startedAt > timeoutMs) {
          await this.prisma.cineClub.update({
            where: { id: cineClubId },
            data: { nasWakeInProgress: false, nasWakeStartedAt: null, nasWakeStartedByUserId: null },
          });
          this.nasGateway.emitNasWakeFailed(cineClubId, 'Timeout — aucune réponse du NAS');
          this.logger.warn(`[WoL] Timeout wake cineClub#${cineClubId} après ${Math.round(timeoutMs / 1000)}s`);
          return;
        }

        setTimeout(tick, intervalMs);
      } catch (err) {
        this.logger.error(`[WoL poll] ${err}`);
      }
    };
    setTimeout(tick, intervalMs);
  }

  private async sendWakeOnLanViaFreebox(freeboxApiUrl: string, appToken: string, mac: string): Promise<void> {
    const base = freeboxApiUrl.replace(/\/$/, '');

    // 1. Récupérer le challenge
    const loginRes = await fetchInsecure(`${base}/api/v8/login/`);
    const loginData = await loginRes.json() as { success: boolean; result: { challenge: string } };
    if (!loginData.success) throw new Error('Freebox login: échec récupération challenge');

    // 2. HMAC-SHA1(app_token, challenge)
    const password = createHmac('sha1', appToken).update(loginData.result.challenge).digest('hex');

    // 3. Ouvrir une session
    const sessionRes = await fetchInsecure(`${base}/api/v8/login/session/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app_id: 'nasflix', password }),
    });
    const sessionData = await sessionRes.json() as { success: boolean; msg?: string; error_code?: string; result: { session_token: string } };
    if (!sessionData.success) throw new Error(`Freebox login: échec ouverture session (${sessionData.error_code ?? sessionData.msg ?? JSON.stringify(sessionData)})`);

    const sessionToken = sessionData.result.session_token;

    try {
      // 4. Envoyer WoL via l'interface pub (LAN)
      const wolRes = await fetchInsecure(`${base}/api/v8/lan/wol/pub/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Fbx-App-Auth': sessionToken },
        body: JSON.stringify({ mac }),
      });
      const wolData = await wolRes.json() as { success: boolean; msg?: string };
      if (!wolData.success) throw new Error(`Freebox WoL: ${wolData.msg ?? 'échec'}`);
    } finally {
      // 5. Fermer la session
      await fetchInsecure(`${base}/api/v8/logout/`, {
        method: 'POST',
        headers: { 'X-Fbx-App-Auth': sessionToken },
      }).catch(() => {});
    }
  }

  async saveFreeboxConfig(cineClubId: number, freeboxApiUrl: string, appToken: string): Promise<void> {
    const encrypted = this.encryptToken(appToken.replace(/\\\//g, '/'));
    await this.prisma.cineClub.update({
      where: { id: cineClubId },
      data: { freeboxApiUrl, freeboxAppToken: encrypted },
    });
  }

  // ── Freebox authorization flow ─────────────────────────────────────────────

  async startFreeboxAuthorization(cineClubId: number, freeboxApiUrl: string): Promise<{ trackId: number; appToken: string }> {
    const base = freeboxApiUrl.replace(/\/$/, '');
    const res = await fetchInsecure(`${base}/api/v8/login/authorize/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        app_id: 'nasflix',
        app_name: 'Nasflix',
        app_version: '1.0.0',
        device_name: 'Railway',
      }),
    });
    const data = await res.json() as { success: boolean; result?: { app_token: string; track_id: number }; msg?: string };
    if (!data.success || !data.result) throw new BadRequestException(`Freebox authorize: ${data.msg ?? 'échec'}`);

    // Sauvegarder l'URL et le token en attente de validation
    const encrypted = this.encryptToken(data.result.app_token);
    await this.prisma.cineClub.update({
      where: { id: cineClubId },
      data: { freeboxApiUrl, freeboxAppToken: encrypted },
    });

    return { trackId: data.result.track_id, appToken: data.result.app_token };
  }

  async checkFreeboxAuthorizationStatus(cineClubId: number, trackId: number): Promise<{ status: string; granted: boolean }> {
    const club = await this.prisma.cineClub.findUnique({ where: { id: cineClubId } });
    if (!club?.freeboxApiUrl) throw new BadRequestException('freeboxApiUrl non configurée');

    const base = club.freeboxApiUrl.replace(/\/$/, '');
    const res = await fetchInsecure(`${base}/api/v8/login/authorize/${trackId}`);
    const data = await res.json() as { success: boolean; result?: { status: string }; msg?: string };
    if (!data.success || !data.result) throw new BadRequestException(`Freebox authorize check: ${data.msg ?? 'échec'}`);

    return { status: data.result.status, granted: data.result.status === 'granted' };
  }

  // ── Chiffrement AES-256-GCM ────────────────────────────────────────────────

  private getEncryptionKey(): Buffer {
    const hex = this.config.get<string>('FREEBOX_ENCRYPTION_KEY');
    if (!hex) throw new BadRequestException('FREEBOX_ENCRYPTION_KEY non configurée dans les variables d\'env');
    const key = Buffer.from(hex, 'hex');
    if (key.length !== 32) throw new BadRequestException('FREEBOX_ENCRYPTION_KEY doit être 32 bytes (64 caractères hex)');
    return key;
  }

  private encryptToken(plaintext: string): string {
    const key = this.getEncryptionKey();
    const iv = randomBytes(16);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
  }

  private decryptToken(ciphertext: string): string {
    const key = this.getEncryptionKey();
    const parts = ciphertext.split(':');
    if (parts.length !== 3) throw new Error('Format de token chiffré invalide');
    const [ivHex, tagHex, encHex] = parts;
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    return Buffer.concat([decipher.update(Buffer.from(encHex, 'hex')), decipher.final()]).toString('utf8');
  }

  // ── Track probing ──────────────────────────────────────────────────────────

  async getMediaFileUrl(mediaId: number, userId: number, cineClubId: number): Promise<string> {
    const [member, media, club] = await Promise.all([
      this.prisma.cineClubMember.findUnique({ where: { userId_cineClubId: { userId, cineClubId } } }),
      this.prisma.media.findFirst({ where: { id: mediaId, cineClubId } }),
      this.prisma.cineClub.findUnique({ where: { id: cineClubId } }),
    ]);
    if (!member?.nasUsername || !member?.nasPassword) throw new UnauthorizedException('Credentials NAS non configurés');
    if (!media?.nasPath) throw new NotFoundException('Fichier introuvable sur le NAS');
    if (!club?.nasBaseUrl) throw new BadRequestException('NAS non configuré');
    const session = await this.getFileStationSession(club.nasBaseUrl, member.nasUsername, member.nasPassword);
    // Mode API "download" : évite la page HTML 404 que DSM renvoie pour toute erreur en mode "open" (doc § Download).
    return this.buildFileStationUrl(club.nasBaseUrl, media.nasPath, session.sid, 'download');
  }

  async getEpisodeFileUrl(episodeId: number, userId: number, cineClubId: number): Promise<string> {
    const [member, episode] = await Promise.all([
      this.prisma.cineClubMember.findUnique({ where: { userId_cineClubId: { userId, cineClubId } } }),
      this.prisma.episode.findFirst({
        where: { id: episodeId, season: { media: { cineClubId } } },
        select: { nasPath: true },
      }),
    ]);
    if (!member?.nasUsername || !member?.nasPassword) throw new UnauthorizedException('Credentials NAS non configurés');
    if (!episode?.nasPath) throw new NotFoundException('Fichier épisode introuvable sur le NAS');
    const club = await this.prisma.cineClub.findUnique({ where: { id: cineClubId } });
    if (!club?.nasBaseUrl) throw new BadRequestException('NAS non configuré');
    const session = await this.getFileStationSession(club.nasBaseUrl, member.nasUsername, member.nasPassword);
    return this.buildFileStationUrl(club.nasBaseUrl, episode.nasPath, session.sid, 'download');
  }

  /**
   * Ouvre un flux de lecture HTTP(S) vers le NAS (cert auto-signé toléré) destiné à être
   * pipé dans stdin de FFmpeg. Indispensable : le build Linux de ffmpeg-static (Railway)
   * ne connaît pas l'option -tls_verify et échoue à ouvrir lui-même l'URL https du NAS —
   * en dev macOS le build accepte le flag, d'où un bug invisible en local.
   */
  private openNasFileStream(nasFileUrl: string, timeoutMs: number): Promise<import('node:http').IncomingMessage> {
    return new Promise((resolve, reject) => {
      const parsed = new URL(nasFileUrl);
      const isHttps = parsed.protocol === 'https:';
      const lib = isHttps ? https : http;
      const req = lib.request({
        hostname: parsed.hostname,
        port: Number(parsed.port) || (isHttps ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method: 'GET',
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Nasflix/1.0)', Accept: '*/*' },
        rejectUnauthorized: false,
        timeout: timeoutMs,
      }, (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300) {
          res.resume();
          reject(new Error(`NAS a répondu ${status} (SID expiré ?) sur ${parsed.hostname}`));
          return;
        }
        resolve(res);
      });
      req.on('timeout', () => req.destroy(new Error(`Timeout connexion NAS (${timeoutMs}ms)`)));
      req.on('error', reject);
      req.end();
    });
  }

  async probeMediaTracks(nasFileUrl: string): Promise<MediaTracks> {
    // Lecture du début du fichier via Node pipée dans stdin (cf. openNasFileStream) ;
    // FFmpeg n'analyse que quelques Mo avant d'afficher les pistes puis ferme stdin.
    let nasRes: import('node:http').IncomingMessage;
    try {
      nasRes = await this.openNasFileStream(nasFileUrl, 10_000);
    } catch (err) {
      this.logger.warn(`[probe] ouverture flux NAS échouée : ${err}`);
      return { audio: [], subtitles: [] };
    }

    return new Promise((resolve) => {
      // ffmpeg -i sans sortie : affiche les infos de streams sur stderr puis sort en erreur
      const proc = spawn(ffmpegPath, ['-i', 'pipe:0'], { stdio: ['pipe', 'ignore', 'pipe'] });

      let stderr = '';
      proc.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
      // EPIPE attendu : ffmpeg ferme stdin dès l'analyse terminée
      proc.stdin?.on('error', () => {});
      nasRes.on('error', () => {});
      nasRes.pipe(proc.stdin!);

      const kill = setTimeout(() => proc.kill('SIGKILL'), 15_000);
      proc.on('close', () => {
        clearTimeout(kill);
        nasRes.destroy();
        const tracks = this.parseFfmpegStreamInfo(stderr);
        if (tracks.audio.length === 0 && tracks.subtitles.length === 0) {
          this.logger.warn(`[probe] aucune piste détectée — fin stderr FFmpeg : ${stderr.slice(-600).replace(/\s+/g, ' ')}`);
        }
        resolve(tracks);
      });
      proc.on('error', () => { clearTimeout(kill); nasRes.destroy(); resolve({ audio: [], subtitles: [] }); });
    });
  }

  private parseFfmpegStreamInfo(stderr: string): MediaTracks {
    const audio: AudioTrackInfo[] = [];
    const subtitles: SubtitleTrackInfo[] = [];
    let audioIdx = 0;
    let subIdx = 0;

    for (const line of stderr.split('\n')) {
      const aMatch = line.match(/Stream #\d+:\d+(?:\((\w+)\))?(?:,\s*\w+)?: Audio: (\w+)(.*)/);
      if (aMatch) {
        const lang = aMatch[1] || 'und';
        const rest = aMatch[3];
        const channels = this.parseChannels(rest);
        audio.push({ index: audioIdx++, language: lang, title: this.langLabel(lang), codec: aMatch[2].toUpperCase(), channels });
      }

      const sMatch = line.match(/Stream #\d+:\d+(?:\((\w+)\))?(?:,\s*\w+)?: Subtitle: (\w+)/);
      if (sMatch) {
        const lang = sMatch[1] || 'und';
        subtitles.push({ index: subIdx++, language: lang, title: this.langLabel(lang), codec: sMatch[2].toUpperCase() });
      }
    }

    return { audio, subtitles };
  }

  private parseChannels(rest: string): number {
    if (/\b7\.1\b/.test(rest)) return 8;
    if (/\b5\.1\b/.test(rest)) return 6;
    if (/\b2\.1\b/.test(rest)) return 3;
    if (/\bstereo\b/i.test(rest)) return 2;
    if (/\bmono\b/i.test(rest)) return 1;
    const m = rest.match(/(\d+) channels/);
    return m ? parseInt(m[1]) : 2;
  }

  private langLabel(code: string): string {
    const map: Record<string, string> = {
      fra: 'Français', fre: 'Français', fr: 'Français',
      eng: 'English', en: 'English',
      deu: 'Deutsch', ger: 'Deutsch', de: 'Deutsch',
      spa: 'Español', es: 'Español',
      ita: 'Italiano', it: 'Italiano',
      jpn: '日本語', ja: '日本語',
      kor: '한국어', ko: '한국어',
      por: 'Português', pt: 'Português',
      und: 'Indéfini',
    };
    return map[code.toLowerCase()] || code.toUpperCase();
  }

  // ── Jellyfin / Seedbox ────────────────────────────────────────────────────────

  async getJellyfinPlaybackInfo(
    jellyfinBaseUrl: string,
    jellyfinApiToken: string,
    jellyfinItemId: string,
  ): Promise<MediaTracks> {
    const base = jellyfinBaseUrl.replace(/\/$/, '');
    const url = `${base}/Items/${jellyfinItemId}/PlaybackInfo?api_key=${jellyfinApiToken}`;
    let res: Response;
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(10000) });
    } catch (err) {
      // Timeout undici / seedbox injoignable → tracks vides, ne casse pas la lecture.
      this.logger.warn(`[jellyfin-playbackinfo] fetch ${jellyfinItemId} failed: ${(err as Error).message}`);
      return { audio: [], subtitles: [] };
    }
    if (!res.ok) return { audio: [], subtitles: [] };

    const data = await res.json() as {
      MediaSources?: Array<{
        MediaStreams?: Array<{
          Type: string;
          Index: number;
          Language?: string;
          DisplayTitle?: string;
          Codec?: string;
          Channels?: number;
          IsDefault?: boolean;
        }>;
      }>;
    };

    const streams = data.MediaSources?.[0]?.MediaStreams ?? [];

    const audio: AudioTrackInfo[] = streams
      .filter(s => s.Type === 'Audio')
      .map((s, i) => ({
        index: i,
        language: s.Language || 'und',
        title: s.DisplayTitle || s.Language || `Piste ${i + 1}`,
        codec: s.Codec?.toUpperCase() || '',
        channels: s.Channels || 2,
      }));

    const subtitles: SubtitleTrackInfo[] = streams
      .filter(s => s.Type === 'Subtitle')
      .map((s, i) => ({
        index: i,
        language: s.Language || 'und',
        title: s.DisplayTitle || s.Language || `Sous-titre ${i + 1}`,
        codec: s.Codec?.toUpperCase() || '',
        jellyfinIndex: typeof s.Index === 'number' ? s.Index : undefined,
      }));

    return { audio, subtitles };
  }

  async getJellyfinItems(
    jellyfinBaseUrl: string,
    jellyfinApiToken: string,
    mediaType: 'Movie' | 'Episode',
  ): Promise<Array<{ Id: string; Name: string; Path: string; RunTimeTicks?: number; SeriesName?: string; SeriesId?: string; SeasonName?: string; IndexNumber?: number; ParentIndexNumber?: number }>> {
    const base = jellyfinBaseUrl.replace(/\/$/, '');
    const url = `${base}/Items?IncludeItemTypes=${mediaType}&Recursive=true&Fields=Path,RunTimeTicks,SeriesName,SeriesId,SeasonName,IndexNumber,ParentIndexNumber&api_key=${jellyfinApiToken}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`Jellyfin Items API erreur ${res.status}`);
    const data = await res.json() as { Items: Array<{ Id: string; Name: string; Path: string; RunTimeTicks?: number; SeriesName?: string; SeriesId?: string; SeasonName?: string; IndexNumber?: number; ParentIndexNumber?: number }> };
    return data.Items ?? [];
  }

  async checkJellyfinStatus(cineClubId: number): Promise<{ online: boolean; version?: string; serverName?: string }> {
    const club = await this.prisma.cineClub.findUnique({ where: { id: cineClubId } });
    if (!club?.jellyfinBaseUrl || !club?.jellyfinApiToken) return { online: false };
    try {
      const base = club.jellyfinBaseUrl.replace(/\/$/, '');
      const res = await fetch(`${base}/System/Info?api_key=${club.jellyfinApiToken}`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return { online: false };
      const data = await res.json() as { Version?: string; ServerName?: string };
      return { online: true, version: data.Version, serverName: data.ServerName };
    } catch {
      return { online: false };
    }
  }

  async saveJellyfinConfig(cineClubId: number, jellyfinBaseUrl: string, jellyfinApiToken: string): Promise<void> {
    await this.prisma.cineClub.update({
      where: { id: cineClubId },
      data: { jellyfinBaseUrl, jellyfinApiToken },
    });
  }

  async getJellyfinConfigForClub(cineClubId: number): Promise<{ jellyfinBaseUrl: string | null; jellyfinApiToken: string | null }> {
    const club = await this.prisma.cineClub.findUnique({ where: { id: cineClubId }, select: { jellyfinBaseUrl: true, jellyfinApiToken: true } });
    if (!club) throw new ForbiddenException('CineClub introuvable');
    return { jellyfinBaseUrl: club.jellyfinBaseUrl, jellyfinApiToken: club.jellyfinApiToken };
  }

  async getMediaTracksForJellyfin(
    mediaId: number,
    cineClubId: number,
  ): Promise<MediaTracks | null> {
    const [media, club] = await Promise.all([
      this.prisma.media.findFirst({ where: { id: mediaId, cineClubId }, select: { sourceType: true, jellyfinItemId: true } }),
      this.prisma.cineClub.findUnique({ where: { id: cineClubId }, select: { jellyfinBaseUrl: true, jellyfinApiToken: true } }),
    ]);
    if (!media || media.sourceType !== 'SEEDBOX' || !media.jellyfinItemId || !club?.jellyfinBaseUrl || !club?.jellyfinApiToken) {
      return null;
    }
    return this.getJellyfinPlaybackInfo(club.jellyfinBaseUrl, club.jellyfinApiToken, media.jellyfinItemId);
  }

  async getEpisodeTracksForJellyfin(
    episodeId: number,
    cineClubId: number,
  ): Promise<MediaTracks | null> {
    const episode = await this.prisma.episode.findFirst({
      where: { id: episodeId, season: { media: { cineClubId } } },
      select: { sourceType: true, jellyfinItemId: true, season: { select: { media: { select: { cineClubId: true } } } } },
    });
    const club = await this.prisma.cineClub.findUnique({ where: { id: cineClubId }, select: { jellyfinBaseUrl: true, jellyfinApiToken: true } });
    if (!episode || episode.sourceType !== 'SEEDBOX' || !episode.jellyfinItemId || !club?.jellyfinBaseUrl || !club?.jellyfinApiToken) {
      return null;
    }
    return this.getJellyfinPlaybackInfo(club.jellyfinBaseUrl, club.jellyfinApiToken, episode.jellyfinItemId);
  }

  // ── NAS subtitle extraction & cache ────────────────────────────────────────

  private async extractSubtitleTrack(
    nasFileUrl: string,
    trackIdx: number,
    onProgress?: (percent: number) => void,
  ): Promise<string> {
    // Comme probeMediaTracks : lecture via Node pipée dans stdin (le build Linux de
    // ffmpeg-static ne peut pas ouvrir l'URL https lui-même). Les paquets sous-titres
    // étant entrelacés sur tout le conteneur, FFmpeg doit démuxer le fichier entier —
    // plusieurs minutes pour un gros média, d'où le timeout large. Résultat caché en DB.
    const nasRes = await this.openNasFileStream(nasFileUrl, 15_000);

    const totalBytes = Number(nasRes.headers['content-length']) || 0;
    if (onProgress && totalBytes > 0) {
      let readBytes = 0;
      let lastPercent = 0;
      nasRes.on('data', (chunk: Buffer) => {
        readBytes += chunk.length;
        const percent = Math.min(99, Math.floor((readBytes / totalBytes) * 100));
        if (percent > lastPercent) { lastPercent = percent; onProgress(percent); }
      });
    }

    return new Promise((resolve, reject) => {
      const proc = spawn(ffmpegPath, [
        '-i', 'pipe:0',
        '-map', `0:s:${trackIdx}`,
        '-c:s', 'webvtt',
        '-f', 'webvtt',
        'pipe:1',
      ], { stdio: ['pipe', 'pipe', 'pipe'] });

      const chunks: Buffer[] = [];
      proc.stdout?.on('data', (chunk: Buffer) => chunks.push(chunk));
      let stderrTail = '';
      proc.stderr?.on('data', (chunk: Buffer) => { stderrTail = (stderrTail + chunk.toString()).slice(-1000); });
      proc.stdin?.on('error', () => {});
      nasRes.on('error', () => {});
      nasRes.pipe(proc.stdin!);

      const kill = setTimeout(() => proc.kill('SIGKILL'), 15 * 60_000);
      proc.on('close', (code) => {
        clearTimeout(kill);
        nasRes.destroy();
        const text = Buffer.concat(chunks).toString('utf-8').trim();
        if (text.startsWith('WEBVTT')) resolve(text);
        else reject(new Error(`FFmpeg subtitle extraction empty (code ${code}) — stderr: ${stderrTail.replace(/\s+/g, ' ').slice(-400)}`));
      });
      proc.on('error', (err) => { clearTimeout(kill); nasRes.destroy(); reject(err); });
    });
  }

  /**
   * Extraction d'UNE piste sous-titre à la demande (cache-first).
   * La liste des pistes est fournie côté client par le sondage rapide (`probeMediaTracks`) ;
   * ici on n'extrait le VTT — opération lente qui lit tout le fichier depuis le NAS — que pour
   * la piste réellement sélectionnée, puis on la met en cache DB pour les lectures suivantes.
   */
  /**
   * Exécution d'une commande sur la seedbox via SSH (clé en DB), avec timeout dur.
   * Utilisée pour l'extraction sous-titres NAS ; équivalent simplifié de
   * JobsProcessor.execSsh (rsync), avec accès au flux stderr pour la progression.
   */
  private execSeedboxSsh(p: {
    host: string;
    port: number;
    user: string;
    privateKey: string;
    passphrase?: string;
    command: string;
    timeoutMs: number;
    onStderr?: (chunk: string) => void;
    /** Garde-fou mémoire : au-delà, la commande est abandonnée (défaut 64 Mo). */
    maxStdoutBytes?: number;
  }): Promise<{ code: number; stdout: string; stdoutBuffer: Buffer; stderr: string }> {
    return new Promise((resolve, reject) => {
      const client = new SshClient();
      // stdout collecté en binaire (PGS .sup) et décodé en UTF-8 d'un bloc à la fin :
      // un caractère multi-octets coupé entre deux paquets n'est jamais corrompu.
      const chunks: Buffer[] = [];
      let stdoutBytes = 0;
      const maxStdoutBytes = p.maxStdoutBytes ?? 64 * 1024 * 1024;
      let stderr = '';
      let settled = false;
      const done = (fn: () => void) => { if (!settled) { settled = true; clearTimeout(kill); fn(); } };
      const kill = setTimeout(() => {
        done(() => { client.end(); reject(new Error(`Timeout SSH (${p.timeoutMs}ms)`)); });
      }, p.timeoutMs);

      client
        .on('ready', () => {
          client.exec(p.command, (err, stream) => {
            if (err) { done(() => { client.end(); reject(err); }); return; }
            stream
              .on('close', (code: number | null) => {
                client.end();
                const stdoutBuffer = Buffer.concat(chunks);
                done(() => resolve({ code: code ?? -1, stdout: stdoutBuffer.toString('utf8'), stdoutBuffer, stderr }));
              })
              .on('data', (data: Buffer) => {
                stdoutBytes += data.length;
                if (stdoutBytes > maxStdoutBytes) {
                  done(() => { client.end(); reject(new Error(`Sortie SSH > ${Math.round(maxStdoutBytes / 1048576)} Mo — abandon`)); });
                  return;
                }
                chunks.push(data);
              })
              .stderr.on('data', (data: Buffer) => {
                const chunk = data.toString('utf8');
                stderr = (stderr + chunk).slice(-4000);
                p.onStderr?.(chunk);
              });
          });
        })
        .on('error', (err) => done(() => reject(err)))
        .connect({
          host: p.host,
          port: p.port,
          username: p.user,
          privateKey: p.privateKey,
          passphrase: p.passphrase,
          readyTimeout: 30_000,
        });
    });
  }

  /** Chemins physiques candidats sur le NAS pour un nasPath File Station (/video/… → /volumeN/video/…). */
  private physicalPathCandidates(nasPath: string): string[] {
    const trimmed = nasPath.trim();
    const clean = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
    if (/^\/volume\d+\//i.test(clean)) return [clean];
    return ['/volume1', '/volume2', '/volume3', '/volume4'].map((v) => `${v}${clean}`).concat([clean]);
  }

  /**
   * Extraction d'une piste sous-titre en exécutant FFmpeg SUR le NAS (lecture disque
   * locale, quelques dizaines de secondes) via la chaîne SSH déjà utilisée par rsync :
   * Railway → seedbox (clé en DB) → NAS (clé seedboxToNasKeyPath). Seul le VTT (~100 Ko)
   * transite par le réseau, au lieu de relire tout le fichier à travers Internet.
   */
  private async extractSubtitleTrackViaNasSsh(
    cineClubId: number,
    nasPath: string,
    trackIdx: number,
    durationSeconds: number,
    onProgress: (percent: number) => void,
  ): Promise<string> {
    // -progress pipe:2 → progression sur stderr
    const result = await this.execOnNas({
      cineClubId,
      nasPath,
      script: [`exec "$FF" -nostdin -v error -progress pipe:2 -i "$F" -map 0:s:${trackIdx} -c:s webvtt -f webvtt pipe:1`],
      timeoutMs: 10 * 60_000,
      onStderr: this.ffmpegProgressReporter(durationSeconds, onProgress),
    });

    const vtt = result.stdout.trim();
    if (result.code !== 0 || !vtt.startsWith('WEBVTT')) {
      throw new Error(`FFmpeg NAS exit=${result.code} — stderr: ${result.stderr.replace(/\s+/g, ' ').slice(-300)}`);
    }
    return vtt;
  }

  /**
   * Exécute un script sur le NAS (seedbox → NAS en SSH) après détection du binaire FFmpeg DSM
   * (`$FF`) et du chemin physique du fichier (`$F`).
   */
  private async execOnNas(p: {
    cineClubId: number;
    nasPath: string;
    script: string[];
    timeoutMs: number;
    onStderr?: (chunk: string) => void;
    maxStdoutBytes?: number;
  }): Promise<{ code: number; stdout: string; stdoutBuffer: Buffer; stderr: string }> {
    const club = await this.prisma.cineClub.findUnique({ where: { id: p.cineClubId } });
    if (!club?.seedboxSshHost || !club.seedboxSshUser || !club.seedboxSshPrivateKey || !club.nasSshHost || !club.nasSshUser) {
      throw new Error('chaîne SSH seedbox→NAS non configurée pour ce CineClub');
    }

    const innerScript = [
      'FF=""; for c in ffmpeg /usr/bin/ffmpeg /var/packages/VideoStation/target/bin/ffmpeg /var/packages/MediaServer/target/bin/ffmpeg /var/packages/CodecPack/target/bin/ffmpeg41 /var/packages/ffmpeg6/target/bin/ffmpeg /var/packages/ffmpeg/target/bin/ffmpeg; do command -v "$c" >/dev/null 2>&1 && { FF="$c"; break; }; done',
      '[ -n "$FF" ] || { echo NOFFMPEG >&2; exit 42; }',
      `F=""; for p in ${this.physicalPathCandidates(p.nasPath).map(shellEscape).join(' ')}; do [ -f "$p" ] && { F="$p"; break; }; done`,
      '[ -n "$F" ] || { echo NOFILE >&2; exit 43; }',
      ...p.script,
    ].join('\n');

    const sshOpts = ['-o StrictHostKeyChecking=accept-new', `-p ${club.nasSshPort}`];
    if (club.seedboxToNasKeyPath) {
      sshOpts.push(`-o IdentityFile=${shellEscape(club.seedboxToNasKeyPath)}`, '-o IdentitiesOnly=yes');
    }
    const command = `ssh ${sshOpts.join(' ')} ${shellEscape(`${club.nasSshUser}@${club.nasSshHost}`)} ${shellEscape(innerScript)}`;

    return this.execSeedboxSsh({
      host: club.seedboxSshHost,
      port: club.seedboxSshPort,
      user: club.seedboxSshUser,
      privateKey: this.crypto.decrypt(club.seedboxSshPrivateKey),
      passphrase: club.seedboxSshPassphrase ? this.crypto.decrypt(club.seedboxSshPassphrase) : undefined,
      command,
      timeoutMs: p.timeoutMs,
      onStderr: p.onStderr,
      maxStdoutBytes: p.maxStdoutBytes,
    });
  }

  /**
   * Progression depuis stderr : position de lecture du fichier (`readpos=`, scripts
   * `buildFfmpegWithReadProgress`) ou à défaut `out_time` de FFmpeg rapporté à la durée.
   * `logKey` : trace chaque palier de 10 % (suivi des longues lectures de remux dans les logs).
   */
  private ffmpegProgressReporter(durationSeconds: number, onProgress: (percent: number) => void, logKey?: string): (chunk: string) => void {
    let lastLogged = -1;
    return (chunk) => {
      const percent = parseExtractionProgress(chunk, durationSeconds);
      if (percent === null) return;
      onProgress(percent);
      const step = Math.floor(percent / 10) * 10;
      if (logKey && step !== lastLogged) {
        lastLogged = step;
        this.logger.log(`[subtitles] ${logKey} : ${percent}% du fichier lu`);
      }
    };
  }

  /** Sondage des pistes en exécutant FFmpeg sur le NAS (pas d'URL ni de session File Station requises). */
  private async probeTracksViaNasSsh(cineClubId: number, nasPath: string): Promise<MediaTracks> {
    // ffmpeg -i sans sortie affiche les streams sur stderr (redirigé vers stdout) puis sort en erreur
    const result = await this.execOnNas({
      cineClubId,
      nasPath,
      script: ['"$FF" -nostdin -hide_banner -i "$F" 2>&1 >/dev/null </dev/null; exit 0'],
      timeoutMs: 60_000,
    });
    if (result.code !== 0) {
      throw new Error(`sondage NAS exit=${result.code} — stderr: ${result.stderr.replace(/\s+/g, ' ').slice(-300)}`);
    }
    return this.parseFfmpegStreamInfo(result.stdout);
  }

  // Lecture complète du fichier sur le NAS : un remux UHD (~60 Go) peut prendre plusieurs minutes.
  private static readonly NAS_FULL_READ_TIMEOUT_MS = 30 * 60_000;

  private async extractSubtitleBundleViaNasSsh(
    cineClubId: number,
    nasPath: string,
    tracks: BundleTrack[],
    durationSeconds: number,
    onProgress: (percent: number) => void,
    logKey?: string,
  ): Promise<ExtractedBundle> {
    const result = await this.execOnNas({
      cineClubId,
      nasPath,
      script: buildBundleExtractionScript(tracks),
      timeoutMs: NasService.NAS_FULL_READ_TIMEOUT_MS,
      onStderr: this.ffmpegProgressReporter(durationSeconds, onProgress, logKey),
      // Seuls les VTT transitent (les .sup restent sur le NAS) : quelques Mo au pire (ASS lourds)
      maxStdoutBytes: 32 * 1024 * 1024,
    });
    if (result.code !== 0) {
      throw new Error(`FFmpeg NAS exit=${result.code} — stderr: ${result.stderr.replace(/\s+/g, ' ').slice(-300)}`);
    }
    return { text: parseSubtitleBundle(result.stdoutBuffer), sidecars: parseSidecarSizes(result.stdoutBuffer) };
  }

  /**
   * Extraction d'une piste PGS telle quelle (.sup) en exécutant FFmpeg sur le NAS. Le fichier reste
   * sur le NAS (`.nasflix-subs/` à côté de la vidéo) : renvoie seulement sa taille en octets.
   */
  private async extractImageSubtitleTrackViaNasSsh(
    cineClubId: number,
    nasPath: string,
    trackIdx: number,
    durationSeconds: number,
    onProgress: (percent: number) => void,
    logKey?: string,
  ): Promise<number> {
    const result = await this.execOnNas({
      cineClubId,
      nasPath,
      // À la demande : l'utilisateur attend → priorité normale
      script: buildBundleExtractionScript([{ idx: trackIdx, format: 'sup' }], { lowPriority: false }),
      timeoutMs: NasService.NAS_FULL_READ_TIMEOUT_MS,
      onStderr: this.ffmpegProgressReporter(durationSeconds, onProgress, logKey),
      maxStdoutBytes: 1024 * 1024,
    });
    const size = parseSidecarSizes(result.stdoutBuffer).get(trackIdx);
    if (result.code !== 0 || size === undefined) {
      throw new Error(`FFmpeg NAS exit=${result.code} — stderr: ${result.stderr.replace(/\s+/g, ' ').slice(-300)}`);
    }
    return size;
  }

  /** Ligne SubtitleImageCache d'un .sup laissé sur le NAS (pas de binaire en base). */
  private imageSubtitleRow(
    filter: { mediaId?: number; episodeId?: number },
    nasPath: string,
    track: { index: number; language: string; codec: string },
    sizeBytes: number,
  ) {
    return {
      ...filter,
      trackIdx: track.index,
      language: track.language,
      codec: track.codec,
      nasFilePath: sidecarFileStationPath(this.normalizeFileStationPath(nasPath), track.index),
      sizeBytes,
    };
  }

  // Extraction en arrière-plan par média/piste : le endpoint répond immédiatement
  // « pending » + progression, et le client re-sonde jusqu'au VTT — aucune connexion
  // HTTP longue (l'edge Railway coupe les requêtes qui durent plusieurs minutes).
  private subtitleExtractInFlight = new Map<string, { progressPercent: number }>();
  // Échec d'extraction conservé jusqu'au poll suivant, qui le remonte en erreur HTTP.
  private subtitleExtractErrors = new Map<string, string>();

  // Pré-extraction en une passe de toutes les pistes texte + des pistes PGS fr/en d'un média
  // (clé = média ou épisode). Coexiste avec l'extraction à la demande ci-dessus : mêmes lignes
  // SubtitleCache / SubtitleImageCache, et l'extraction à la demande reste le filet de sécurité
  // si la pré-extraction échoue ou n'a pas eu lieu.
  private subtitlePrefetchInFlight = new Map<string, { progressPercent: number }>();
  // Échec récent : évite de relancer un SSH voué à l'échec à chaque ouverture du média.
  private subtitlePrefetchFailedAt = new Map<string, number>();
  private static readonly SUBTITLE_PREFETCH_RETRY_MS = 30 * 60_000;
  // PGS pré-extraits : seulement les langues susceptibles d'être choisies (plusieurs Mo par piste,
  // un remux en compte souvent une dizaine). Les autres restent extraites à la demande.
  private static readonly PREFETCH_PGS_LANGUAGES = new Set(['fr', 'fre', 'fra', 'en', 'eng']);

  private subtitleSourceKey(filter: { mediaId?: number; episodeId?: number }): string {
    return filter.mediaId !== undefined ? `${filter.mediaId}` : `ep${filter.episodeId}`;
  }

  /**
   * Extrait et met en cache les pistes sous-titres manquantes d'un média/épisode NAS : toutes les
   * pistes texte (VTT) et les pistes PGS fr/en (.sup). Best-effort : ne lève jamais (fire-and-forget).
   * - `tracks` : pistes déjà sondées par l'appelant (sinon sondage FFmpeg via SSH sur le NAS) ;
   * - `force` : fichier remplacé (nouveau téléchargement) → purge du cache avant de ré-extraire.
   */
  private async prefetchSubtitleTracks(
    filter: { mediaId?: number; episodeId?: number },
    source: { cineClubId: number; nasPath: string | null; durationSeconds: number },
    opts: { tracks?: SubtitleTrackInfo[]; force?: boolean } = {},
  ): Promise<void> {
    if (!source.nasPath) return;
    const key = this.subtitleSourceKey(filter);

    // Contrôles et réservation synchrones (avant tout await) : pas de double lancement concurrent.
    if (this.subtitlePrefetchInFlight.has(key)) return;
    // Une extraction à la demande est déjà en cours pour ce média : l'utilisateur l'attend, on ne relit pas le fichier en double.
    for (const k of this.subtitleExtractInFlight.keys()) if (k.startsWith(`${key}:`)) return;
    const failedAt = this.subtitlePrefetchFailedAt.get(key);
    if (!opts.force && failedAt !== undefined && Date.now() - failedAt < NasService.SUBTITLE_PREFETCH_RETRY_MS) return;

    const entry = { progressPercent: 0 };
    this.subtitlePrefetchInFlight.set(key, entry);

    try {
      if (opts.force) {
        await this.prisma.subtitleCache.deleteMany({ where: filter });
        await this.prisma.subtitleImageCache.deleteMany({ where: filter });
      }

      const tracks = opts.tracks ?? (await this.probeTracksViaNasSsh(source.cineClubId, source.nasPath)).subtitles;
      const textTracks = tracks.filter((t) => isTextSubtitleCodec(t.codec));
      const pgsTracks = tracks.filter((t) =>
        isPgsSubtitleCodec(t.codec) && NasService.PREFETCH_PGS_LANGUAGES.has(t.language.toLowerCase()));
      if (textTracks.length === 0 && pgsTracks.length === 0) return;

      const cachedText = await this.cachedTrackIdx('vtt', filter);
      const cachedPgs = await this.cachedTrackIdx('sup', filter);
      const missingText = textTracks.filter((t) => !cachedText.has(t.index));
      const missingPgs = pgsTracks.filter((t) => !cachedPgs.has(t.index));
      const missing = [...missingText, ...missingPgs];
      if (missing.length === 0) return;

      this.logger.log(`[subtitles] pré-extraction ${key} : ${missing.length} piste(s) (${missing.map((t) => `${t.index}:${t.language}${isPgsSubtitleCodec(t.codec) ? ':pgs' : ''}`).join(', ')})`);
      const extracted = await this.extractSubtitleBundleViaNasSsh(
        source.cineClubId, source.nasPath,
        [
          ...missingText.map((t): BundleTrack => ({ idx: t.index, format: 'vtt' })),
          ...missingPgs.map((t): BundleTrack => ({ idx: t.index, format: 'sup' })),
        ],
        source.durationSeconds,
        (p) => { entry.progressPercent = p; },
        `pré-extraction ${key}`,
      );

      // Relecture juste avant écriture : une extraction à la demande a pu cacher une piste entre-temps.
      const nowCachedText = await this.cachedTrackIdx('vtt', filter);
      const textRows = missingText
        .filter((t) => !nowCachedText.has(t.index))
        .map((t) => ({ t, vtt: extracted.text.get(t.index)?.toString('utf8').trim() ?? '' }))
        .filter(({ vtt }) => vtt.startsWith('WEBVTT'))
        .map(({ t, vtt }) => ({ ...filter, trackIdx: t.index, language: t.language, title: t.title, codec: t.codec, vttContent: vtt }));
      if (textRows.length > 0) await this.prisma.subtitleCache.createMany({ data: textRows });

      const nowCachedPgs = await this.cachedTrackIdx('sup', filter);
      let pgsCount = 0;
      for (const t of missingPgs) {
        const size = extracted.sidecars.get(t.index);
        if (size === undefined || nowCachedPgs.has(t.index)) continue;
        await this.prisma.subtitleImageCache.create({ data: this.imageSubtitleRow(filter, source.nasPath, t, size) });
        pgsCount++;
      }
      this.logger.log(`[subtitles] pré-extraction ${key} : ${textRows.length + pgsCount}/${missing.length} piste(s) en cache`);
      this.subtitlePrefetchFailedAt.delete(key);
    } catch (err) {
      const message = (err as Error)?.message || (err as { code?: string })?.code || String(err);
      this.logger.warn(`[subtitles] pré-extraction ${key} échouée (extraction à la demande en secours) : ${message}`);
      this.subtitlePrefetchFailedAt.set(key, Date.now());
    } finally {
      this.subtitlePrefetchInFlight.delete(key);
    }
  }

  private async cachedTrackIdx(format: BundleFormat, filter: { mediaId?: number; episodeId?: number }): Promise<Set<number>> {
    const rows = format === 'vtt'
      ? await this.prisma.subtitleCache.findMany({ where: filter, select: { trackIdx: true } })
      : await this.prisma.subtitleImageCache.findMany({ where: filter, select: { trackIdx: true } });
    return new Set(rows.map((r) => r.trackIdx));
  }

  /** Pré-extraction pour un film, à l'ouverture sur la TV (pistes déjà sondées par `/nas/tracks`). */
  async prefetchSubtitlesForMedia(mediaId: number, cineClubId: number, tracks: SubtitleTrackInfo[]): Promise<void> {
    if (tracks.length === 0) return;
    const media = await this.prisma.media.findFirst({
      where: { id: mediaId, cineClubId },
      select: { nasPath: true, runtime: true },
    }).catch(() => null);
    if (!media) return;
    await this.prefetchSubtitleTracks({ mediaId }, {
      cineClubId, nasPath: media.nasPath, durationSeconds: (media.runtime ?? 0) * 60,
    }, { tracks });
  }

  /** Pré-extraction pour un épisode, à l'ouverture sur la TV. */
  async prefetchSubtitlesForEpisode(episodeId: number, cineClubId: number, tracks: SubtitleTrackInfo[]): Promise<void> {
    if (tracks.length === 0) return;
    const episode = await this.prisma.episode.findFirst({
      where: { id: episodeId, season: { media: { cineClubId } } },
      select: { nasPath: true, runtime: true },
    }).catch(() => null);
    if (!episode) return;
    await this.prefetchSubtitleTracks({ episodeId }, {
      cineClubId, nasPath: episode.nasPath, durationSeconds: (episode.runtime ?? 0) * 60,
    }, { tracks });
  }

  /**
   * Pré-extraction juste après un transfert rsync vers le NAS : retrouve le film/l'épisode par
   * son chemin NAS. Le fichier vient d'être (re)écrit → cache purgé puis reconstruit.
   * Sans entrée catalogue (job sans tmdbId…), ne fait rien : la pré-extraction se fera à l'ouverture.
   */
  async prefetchSubtitlesForNasPath(cineClubId: number, nasPath: string): Promise<void> {
    try {
      // Épisode d'abord : le Media d'une série porte le chemin d'un de ses épisodes comme ancre.
      const episode = await this.prisma.episode.findFirst({
        where: { nasPath, season: { media: { cineClubId } } },
        select: { id: true, runtime: true },
      });
      if (episode) {
        await this.prefetchSubtitleTracks({ episodeId: episode.id }, {
          cineClubId, nasPath, durationSeconds: (episode.runtime ?? 0) * 60,
        }, { force: true });
        return;
      }
      const media = await this.prisma.media.findFirst({
        where: { cineClubId, nasPath, type: MediaType.MOVIE },
        select: { id: true, runtime: true },
      });
      if (media) {
        await this.prefetchSubtitleTracks({ mediaId: media.id }, {
          cineClubId, nasPath, durationSeconds: (media.runtime ?? 0) * 60,
        }, { force: true });
      }
    } catch (err) {
      this.logger.warn(`[subtitles] pré-extraction post-transfert impossible (${nasPath}) : ${(err as Error)?.message ?? err}`);
    }
  }

  private async getNasSubtitleTrack(
    filter: { mediaId?: number; episodeId?: number },
    trackIdx: number,
    source: {
      cineClubId: number;
      nasPath: string | null;
      durationSeconds: number;
      nasUrlFactory: () => Promise<string>;
    },
    meta: { language?: string; title?: string; codec?: string },
  ): Promise<NasSubtitleTrack> {
    const cached = await this.prisma.subtitleCache.findFirst({ where: { ...filter, trackIdx } });
    if (cached) {
      this.logger.log(`[subtitles] cache hit ${JSON.stringify(filter)} track ${trackIdx}`);
      return { trackIdx: cached.trackIdx, language: cached.language, title: cached.title, codec: cached.codec, vttContent: cached.vttContent };
    }

    const key = `${filter.mediaId ?? `ep${filter.episodeId}`}:${trackIdx}`;
    const language = meta.language || 'und';
    const title = meta.title || '';
    const codec = meta.codec || '';
    const pendingResponse = (progressPercent: number): NasSubtitleTrack =>
      ({ trackIdx, language, title, codec, vttContent: '', pending: true, progressPercent });

    const failure = this.subtitleExtractErrors.get(key);
    if (failure !== undefined) {
      this.subtitleExtractErrors.delete(key);
      throw new BadRequestException(`Extraction sous-titre échouée : ${failure}`);
    }

    const inFlight = this.subtitleExtractInFlight.get(key);
    if (inFlight) return pendingResponse(inFlight.progressPercent);

    // Pré-extraction de toutes les pistes déjà en cours pour ce média : on attend son résultat
    // (même coût qu'une extraction seule : une passe sur le fichier) au lieu de relire le
    // fichier en double. Si la piste n'est pas en cache à la fin, le poll suivant retombe
    // sur l'extraction à la demande ci-dessous.
    const prefetching = this.subtitlePrefetchInFlight.get(this.subtitleSourceKey(filter));
    if (prefetching) return pendingResponse(prefetching.progressPercent);

    const entry = { progressPercent: 0 };
    this.subtitleExtractInFlight.set(key, entry);
    this.logger.log(`[subtitles] extraction start ${key} (${language})`);

    void (async () => {
      const onProgress = (p: number) => { entry.progressPercent = p; };

      // 1) FFmpeg sur le NAS via SSH (rapide : lecture disque locale, seul le VTT transite)
      let vttContent: string | null = null;
      if (source.nasPath) {
        try {
          vttContent = await this.extractSubtitleTrackViaNasSsh(source.cineClubId, source.nasPath, trackIdx, source.durationSeconds, onProgress);
          this.logger.log(`[subtitles] extraction NAS-side OK ${key}`);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.logger.warn(`[subtitles] extraction NAS-side impossible (${message}) — fallback HTTP ${key}`);
          entry.progressPercent = 0;
        }
      }

      // 2) Fallback : FFmpeg sur Railway en relisant le fichier via HTTP (lent)
      if (!vttContent) {
        const nasUrl = await source.nasUrlFactory();
        vttContent = await this.extractSubtitleTrack(nasUrl, trackIdx, onProgress);
      }

      await this.prisma.subtitleCache.create({ data: { ...filter, trackIdx, language, title, codec, vttContent } });
      this.logger.log(`[subtitles] track ${trackIdx} (${language}) extracted & cached ${JSON.stringify(filter)}`);
    })()
      .catch((err: Error & { code?: string }) => {
        // AggregateError réseau (ECONNREFUSED…) : message vide, le code est plus parlant
        const message = err?.message || err?.code || String(err);
        this.logger.error(`[subtitles] extraction ${key} échouée : ${message}`);
        this.subtitleExtractErrors.set(key, message);
      })
      .finally(() => this.subtitleExtractInFlight.delete(key));

    return pendingResponse(0);
  }

  async getNasSubtitleTrackForMedia(
    mediaId: number, trackIdx: number, userId: number, cineClubId: number,
    meta: { language?: string; title?: string; codec?: string } = {},
  ): Promise<NasSubtitleTrack> {
    const media = await this.prisma.media.findFirst({
      where: { id: mediaId, cineClubId },
      select: { nasPath: true, runtime: true },
    });
    return this.getNasSubtitleTrack({ mediaId }, trackIdx, {
      cineClubId,
      nasPath: media?.nasPath ?? null,
      durationSeconds: (media?.runtime ?? 0) * 60,
      nasUrlFactory: () => this.getMediaFileUrl(mediaId, userId, cineClubId),
    }, meta);
  }

  async getNasSubtitleTrackForEpisode(
    episodeId: number, trackIdx: number, userId: number, cineClubId: number,
    meta: { language?: string; title?: string; codec?: string } = {},
  ): Promise<NasSubtitleTrack> {
    const episode = await this.prisma.episode.findFirst({
      where: { id: episodeId, season: { media: { cineClubId } } },
      select: { nasPath: true, runtime: true },
    });
    return this.getNasSubtitleTrack({ episodeId }, trackIdx, {
      cineClubId,
      nasPath: episode?.nasPath ?? null,
      durationSeconds: (episode?.runtime ?? 0) * 60,
      nasUrlFactory: () => this.getEpisodeFileUrl(episodeId, userId, cineClubId),
    }, meta);
  }

  // ── Sous-titres image (PGS) : .sup extrait sur le NAS, rendu par l'app TV ──────

  /**
   * Même principe que `getNasSubtitleTrack` (cache-first, extraction en arrière-plan, le client
   * re-sonde), mais le .sup est gardé tel quel et téléchargé ensuite via `getNasImageSubtitleData`.
   * Pas de repli HTTP : relire un remux de plusieurs dizaines de Go à travers Internet est hors de portée.
   */
  private async getNasImageSubtitle(
    filter: { mediaId?: number; episodeId?: number },
    trackIdx: number,
    source: { cineClubId: number; nasPath: string | null; durationSeconds: number },
    meta: { language?: string; codec?: string },
  ): Promise<NasImageSubtitleStatus> {
    const cached = await this.prisma.subtitleImageCache.findFirst({
      where: { ...filter, trackIdx },
      select: { language: true, codec: true },
    });
    if (cached) return { trackIdx, language: cached.language, codec: cached.codec, ready: true };

    const language = meta.language || 'und';
    const codec = meta.codec || '';
    if (!isPgsSubtitleCodec(codec)) throw new BadRequestException(`Codec de sous-titre image non supporté : ${codec || 'inconnu'}`);
    if (!source.nasPath) throw new NotFoundException('Fichier introuvable sur le NAS');

    const key = `${this.subtitleSourceKey(filter)}:img${trackIdx}`;
    const pendingResponse = (progressPercent: number): NasImageSubtitleStatus =>
      ({ trackIdx, language, codec, ready: false, pending: true, progressPercent });

    const failure = this.subtitleExtractErrors.get(key);
    if (failure !== undefined) {
      this.subtitleExtractErrors.delete(key);
      throw new BadRequestException(`Extraction sous-titre échouée : ${failure}`);
    }

    const inFlight = this.subtitleExtractInFlight.get(key);
    if (inFlight) return pendingResponse(inFlight.progressPercent);

    const prefetching = this.subtitlePrefetchInFlight.get(this.subtitleSourceKey(filter));
    if (prefetching) return pendingResponse(prefetching.progressPercent);

    const entry = { progressPercent: 0 };
    this.subtitleExtractInFlight.set(key, entry);
    this.logger.log(`[subtitles] extraction PGS start ${key} (${language})`);
    const nasPath = source.nasPath;

    void (async () => {
      const size = await this.extractImageSubtitleTrackViaNasSsh(
        source.cineClubId, nasPath, trackIdx, source.durationSeconds, (p) => { entry.progressPercent = p; },
        `extraction PGS ${key}`,
      );
      await this.prisma.subtitleImageCache.create({ data: this.imageSubtitleRow(filter, nasPath, { index: trackIdx, language, codec }, size) });
      this.logger.log(`[subtitles] PGS track ${trackIdx} (${language}, ${Math.round(size / 1024)} Ko) extracted on NAS ${JSON.stringify(filter)}`);
    })()
      .catch((err: Error & { code?: string }) => {
        const message = err?.message || err?.code || String(err);
        this.logger.error(`[subtitles] extraction PGS ${key} échouée : ${message}`);
        this.subtitleExtractErrors.set(key, message);
      })
      .finally(() => this.subtitleExtractInFlight.delete(key));

    return pendingResponse(0);
  }

  async getNasImageSubtitleForMedia(
    mediaId: number, trackIdx: number, cineClubId: number, meta: { language?: string; codec?: string } = {},
  ): Promise<NasImageSubtitleStatus> {
    const media = await this.prisma.media.findFirst({ where: { id: mediaId, cineClubId }, select: { nasPath: true, runtime: true } });
    if (!media) throw new NotFoundException('Média introuvable');
    return this.getNasImageSubtitle({ mediaId }, trackIdx, {
      cineClubId, nasPath: media.nasPath, durationSeconds: (media.runtime ?? 0) * 60,
    }, meta);
  }

  async getNasImageSubtitleForEpisode(
    episodeId: number, trackIdx: number, cineClubId: number, meta: { language?: string; codec?: string } = {},
  ): Promise<NasImageSubtitleStatus> {
    const episode = await this.prisma.episode.findFirst({
      where: { id: episodeId, season: { media: { cineClubId } } },
      select: { nasPath: true, runtime: true },
    });
    if (!episode) throw new NotFoundException('Épisode introuvable');
    return this.getNasImageSubtitle({ episodeId }, trackIdx, {
      cineClubId, nasPath: episode.nasPath, durationSeconds: (episode.runtime ?? 0) * 60,
    }, meta);
  }

  /**
   * Contenu .sup (tenant vérifié) — 404 tant que l'extraction n'est pas terminée. Relayé en flux
   * depuis le NAS (File Station, session du membre) : jamais chargé en entier dans la RAM de l'API.
   */
  async getNasImageSubtitleDataForMedia(mediaId: number, trackIdx: number, userId: number, cineClubId: number): Promise<NasFileStream> {
    const media = await this.prisma.media.findFirst({ where: { id: mediaId, cineClubId }, select: { id: true } });
    if (!media) throw new NotFoundException('Média introuvable');
    return this.getNasImageSubtitleData({ mediaId }, trackIdx, userId, cineClubId);
  }

  async getNasImageSubtitleDataForEpisode(episodeId: number, trackIdx: number, userId: number, cineClubId: number): Promise<NasFileStream> {
    const episode = await this.prisma.episode.findFirst({
      where: { id: episodeId, season: { media: { cineClubId } } },
      select: { id: true },
    });
    if (!episode) throw new NotFoundException('Épisode introuvable');
    return this.getNasImageSubtitleData({ episodeId }, trackIdx, userId, cineClubId);
  }

  private async getNasImageSubtitleData(
    filter: { mediaId?: number; episodeId?: number }, trackIdx: number, userId: number, cineClubId: number,
  ): Promise<NasFileStream> {
    const row = await this.prisma.subtitleImageCache.findFirst({
      where: { ...filter, trackIdx },
      select: { id: true, nasFilePath: true, sizeBytes: true },
    });
    if (!row) throw new NotFoundException('Sous-titre image non extrait');
    const file = await this.openNasSidecar(cineClubId, userId, row.nasFilePath);
    if (!file) {
      // .sup disparu du NAS (vidéo déplacée/remplacée, dossier nettoyé) : la ligne est périmée →
      // supprimée, le prochain choix de la piste relance l'extraction.
      await this.prisma.subtitleImageCache.deleteMany({ where: { id: row.id } });
      this.logger.warn(`[subtitles] .sup introuvable sur le NAS (${row.nasFilePath}) — cache invalidé`);
      throw new NotFoundException('Sous-titre image non extrait');
    }
    return { stream: file.stream, length: file.length ?? row.sizeBytes };
  }

  /**
   * Ouvre un fichier du NAS en flux via File Station (session du membre, comme les URLs vidéo ;
   * même client HTTP que le sondage FFmpeg : certificat auto-signé toléré). `null` si le fichier
   * n'existe pas. Le corps est relayé morceau par morceau, sans tampon complet.
   */
  private async openNasSidecar(cineClubId: number, userId: number, fsPath: string): Promise<{ stream: Readable; length?: number } | null> {
    const [member, club] = await Promise.all([
      this.prisma.cineClubMember.findUnique({ where: { userId_cineClubId: { userId, cineClubId } } }),
      this.prisma.cineClub.findUnique({ where: { id: cineClubId } }),
    ]);
    if (!member?.nasUsername || !member?.nasPassword) throw new UnauthorizedException('Credentials NAS non configurés');
    if (!club?.nasBaseUrl) throw new BadRequestException('NAS non configuré');
    const session = await this.getFileStationSession(club.nasBaseUrl, member.nasUsername, member.nasPassword);
    const url = this.buildFileStationUrl(club.nasBaseUrl, fsPath, session.sid, 'download');

    let res: import('node:http').IncomingMessage;
    try {
      res = await this.openNasFileStream(url, 30_000);
    } catch (err) {
      throw new BadGatewayException(`NAS injoignable : ${(err as Error)?.message ?? err}`);
    }
    // Erreur File Station : réponse JSON ({ success:false, error:{ code } }) au lieu du binaire.
    // 408 = fichier inexistant (doc Synology FileStation).
    if (String(res.headers['content-type'] ?? '').includes('json')) {
      const chunks: Buffer[] = [];
      for await (const chunk of res) {
        chunks.push(chunk as Buffer);
        if (chunks.length > 16) break; // une erreur JSON tient en quelques octets
      }
      res.destroy();
      const body = Buffer.concat(chunks).toString('utf8');
      if (/"code"\s*:\s*408\b/.test(body)) return null;
      throw new BadGatewayException(`File Station : ${body.slice(0, 200)}`);
    }
    // La socket reste soumise au timeout d'inactivité de la requête (30 s sans données → coupée).
    const length = Number(res.headers['content-length']);
    return { stream: res, length: Number.isFinite(length) && length > 0 ? length : undefined };
  }

  async deleteFile(session: NasSession, path: string): Promise<void> {
    // SYNO.FileStation.Delete attend `path` comme JSON array (même pour un seul fichier),
    // sinon Synology cherche un fichier nommé littéralement comme la chaîne et renvoie 408.
    // method=delete est synchrone : success=true ne remonte que si le fichier est réellement supprimé.
    // Le chemin doit être relatif au dossier partagé (/video/…) : un chemin physique
    // /volume1/video/… fait chercher un dossier partagé « volume1 » → 408 alors que le fichier existe.
    const fsPath = this.normalizeFileStationPath(path);
    const result = await this.request(session.baseUrl, {
      api: 'SYNO.FileStation.Delete',
      version: '2',
      method: 'delete',
      path: JSON.stringify([fsPath]),
      _sid: session.sid,
    });

    if (!result.success) {
      throw new Error(`Impossible de supprimer le fichier : ${JSON.stringify(result.error)}`);
    }
  }
}
