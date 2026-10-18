/**
 * Watch progress persistence via localStorage.
 * Saves position every ~15s during playback; considère le média comme vu
 * (et le retire du panel Reprendre) quand il reste ≤ 5 min de lecture
 * (ou 95 % visionné pour les contenus < 100 min de durée).
 */

const PREFIX = 'nf_prog_';
const END_THRESHOLD_SECONDS = 300; // 5 min

/** Position considérée comme « vu » : ≤ 5 min restantes (ou > 95 %), et au moins la moitié lue. */
export function isWatchedPosition(currentTime: number, duration: number): boolean {
  if (!duration || duration <= 0) return false;
  const pct = currentTime / duration;
  return pct >= 0.5 && (duration - currentTime <= END_THRESHOLD_SECONDS || pct > 0.95);
}

function key(mediaId: number, episodeId?: number): string {
  return `${PREFIX}${mediaId}_${episodeId ?? 'm'}`;
}

export interface WatchProgress {
  currentTime: number;
  duration: number;
  savedAt: number; // unix ms
}

export const watchProgress = {
  get(mediaId: number, episodeId?: number): WatchProgress | null {
    try {
      const raw = localStorage.getItem(key(mediaId, episodeId));
      if (!raw) return null;
      const p = JSON.parse(raw) as WatchProgress;
      // Ignore entries older than 90 days
      if (Date.now() - p.savedAt > 90 * 24 * 3600 * 1000) {
        localStorage.removeItem(key(mediaId, episodeId));
        return null;
      }
      return p;
    } catch { return null; }
  },

  save(mediaId: number, episodeId: number | undefined, currentTime: number, duration: number) {
    if (!duration || duration <= 0) return;
    const pct = currentTime / duration;
    if (pct < 0.01) return; // barely started — don't save
    if (duration - currentTime <= END_THRESHOLD_SECONDS || pct > 0.95) {
      // Considéré vu — retirer du panel Reprendre
      localStorage.removeItem(key(mediaId, episodeId));
      return;
    }
    try {
      localStorage.setItem(key(mediaId, episodeId), JSON.stringify({
        currentTime, duration, savedAt: Date.now(),
      }));
    } catch { /* quota exceeded — ignore */ }
  },

  clear(mediaId: number, episodeId?: number) {
    localStorage.removeItem(key(mediaId, episodeId));
  },

  /** Returns progress % (0-100) for displaying on cards/episode list */
  pct(mediaId: number, episodeId?: number): number {
    const p = watchProgress.get(mediaId, episodeId);
    if (!p || !p.duration) return 0;
    return Math.min(100, (p.currentTime / p.duration) * 100);
  },

  /** Returns all in-progress entries sorted by most recently watched */
  listInProgress(): Array<{ mediaId: number; episodeId?: number; progress: WatchProgress }> {
    const result: Array<{ mediaId: number; episodeId?: number; progress: WatchProgress }> = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k?.startsWith(PREFIX)) continue;
      const rest = k.slice(PREFIX.length);
      const parts = rest.split('_');
      const mediaId = Number(parts[0]);
      const episodeId = parts[1] && parts[1] !== 'm' ? Number(parts[1]) : undefined;
      if (!isFinite(mediaId)) continue;
      const p = watchProgress.get(mediaId, episodeId);
      if (!p) continue;
      // Filtre défensif : un media saved avec l'ancienne règle peut être au-delà du seuil
      // 5 min de la fin — on l'écarte du panel Reprendre.
      if (p.duration > 0 && p.duration - p.currentTime <= END_THRESHOLD_SECONDS) continue;
      result.push({ mediaId, episodeId, progress: p });
    }
    return result.sort((a, b) => b.progress.savedAt - a.progress.savedAt);
  },
};
