import { useState, useRef, useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getCollections, getMediaById, getMediaWatched, setEpisodeWatched, setMediaWatched } from '../lib/api';
import CollectionPicker from '../components/CollectionPicker';
import { KEY, useRemoteKeys } from '../hooks/useRemoteKeys';
import { watchProgress } from '../lib/progress';
import type { Screen } from '../App';
import { scrollIntoView, scrollTo } from '../lib/scroll';

interface Props {
  mediaId: number;
  mediaType: 'movie' | 'series';
  navigate: (s: Screen) => void;
  navFocused: boolean;
  onFocusNav: () => void;
}

type ActionButton = 'play' | 'watched' | 'lists' | 'back';
type FocusZone =
  | ActionButton
  | { zone: 'tab'; idx: number }
  | { zone: 'episode'; idx: number }
  // Pastille « Vu » sous la carte d'épisode (↓ depuis l'épisode)
  | { zone: 'epWatched'; idx: number };

const NAV_KEYS: number[] = [KEY.UP, KEY.DOWN, KEY.LEFT, KEY.RIGHT, KEY.OK];

const secondaryButtonStyle = (isFocused: boolean) => ({
  display: 'flex', alignItems: 'center',
  marginRight: '0.6rem', marginBottom: '0.6rem',
  background: 'rgba(255,255,255,0.08)',
  border: '1px solid var(--line-strong)',
  padding: '14px 26px', borderRadius: '4px',
  color: '#fff',
  fontSize: '0.44rem', fontWeight: 600, cursor: 'pointer',
  outline: isFocused ? '2px solid var(--accent)' : 'none',
  outlineOffset: '5px',
  boxShadow: isFocused ? '0 0 0 7px rgba(177,58,48,0.12)' : 'none',
  transition: 'all 0.15s ease',
});

export default function DetailPage({ mediaId, mediaType, navigate, navFocused, onFocusNav }: Props) {
  const [focused, setFocused] = useState<FocusZone>('play');
  const [activeSeasonIdx, setActiveSeasonIdx] = useState(0);
  const [listsOpen, setListsOpen] = useState(false);
  const queryClient = useQueryClient();
  const contentRef = useRef<HTMLDivElement>(null);
  const episodeListRef = useRef<HTMLDivElement>(null);
  const focusedEpisodeRef = useRef<HTMLDivElement>(null);
  const tabBarRef = useRef<HTMLDivElement>(null);
  const focusedTabRef = useRef<HTMLDivElement>(null);

  const { data: media, isLoading } = useQuery({
    queryKey: ['media', mediaId],
    queryFn: () => getMediaById(mediaId),
  });

  const { data: watchedState } = useQuery({
    queryKey: ['watched', 'media', mediaId],
    queryFn: () => getMediaWatched(mediaId),
  });
  const movieWatched = watchedState?.watched ?? false;
  const watchedEpisodeIds = new Set(watchedState?.episodeIds ?? []);

  const { data: collections } = useQuery({
    queryKey: ['collections', 'media', mediaId],
    queryFn: () => getCollections(mediaId),
  });
  const inAnyList = collections?.some((c) => c.containsMedia) ?? false;

  const watchedMutation = useMutation({
    mutationFn: async ({ episodeId, watched }: { episodeId?: number; watched: boolean }) => {
      if (episodeId) await setEpisodeWatched(episodeId, watched);
      else await setMediaWatched(mediaId, watched);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['watched'] }),
  });
  const toggleWatched = (episodeId?: number) => {
    if (watchedMutation.isPending) return;
    const current = episodeId ? watchedEpisodeIds.has(episodeId) : movieWatched;
    watchedMutation.mutate({ episodeId, watched: !current });
  };

  // Sort seasons descending, keep only episodes available on NAS or Jellyfin
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const isEpAvailable = (ep: any) => (!!ep.nasPath && !ep.nasDeletedAt) || !!ep.jellyfinItemId;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const seasonGroups: Array<{ seasonNumber: number; episodes: any[] }> = [...(media?.seasons || [])]
    .sort((a: any, b: any) => b.seasonNumber - a.seasonNumber)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .map((s: any) => ({
      seasonNumber: s.seasonNumber,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      episodes: (s.episodes || []).filter(isEpAvailable).map((ep: any) => ({ ...ep, seasonNumber: s.seasonNumber })),
    }))
    .filter((g) => g.episodes.length > 0);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const episodes: any[] = seasonGroups[activeSeasonIdx]?.episodes ?? [];

  const title = media ? (media.titleVf || media.titleOriginal || '') : '';
  const backdropUrl = media?.backdropUrl ?? null;
  const posterUrl = media?.posterUrl ?? null;
  const year = media?.releaseYear ?? null;
  const genreNames = (media?.genres ?? []).slice(0, 3).map((g) => g.genre.name);

  const movieProgressPct = mediaType === 'movie' ? watchProgress.pct(mediaId) : 0;

  const isSeries = mediaType === 'series';
  const hasTabs = isSeries && seasonGroups.length > 0;

  const actionButtons: ActionButton[] = mediaType === 'movie' ? ['play', 'watched', 'lists', 'back'] : ['play', 'lists', 'back'];

  const playEpisode = (ep: { id: number; seasonNumber: number; episodeNumber: number }) => navigate({
    name: 'player', mediaId, episodeId: ep.id,
    title: `${title} · S${String(ep.seasonNumber).padStart(2, '0')}E${String(ep.episodeNumber).padStart(2, '0')}`,
    seriesTitle: title,
    videoQuality: media?.videoQuality ?? undefined, hdr: media?.hdr,
  });

  const activateButton = (btn: ActionButton) => {
    if (btn === 'back') navigate({ name: 'home' });
    else if (btn === 'watched') toggleWatched();
    else if (btn === 'lists') setListsOpen(true);
    else if (mediaType === 'movie') navigate({ name: 'player', mediaId, title, videoQuality: media?.videoQuality ?? undefined, hdr: media?.hdr });
    else if (hasTabs) setFocused({ zone: 'tab', idx: activeSeasonIdx });
  };

  useRemoteKeys((e) => {
    if (navFocused || listsOpen) return;
    if (e.keyCode === KEY.BACK) {
      navigate({ name: 'home' });
      return;
    }
    if (NAV_KEYS.indexOf(e.keyCode) < 0) return;
    e.preventDefault();

    // Rangée de boutons (Regarder · Vu · Mes listes · Retour)
    if (typeof focused === 'string') {
      const idx = actionButtons.indexOf(focused);
      if (e.keyCode === KEY.LEFT && idx > 0) setFocused(actionButtons[idx - 1]);
      else if (e.keyCode === KEY.RIGHT && idx < actionButtons.length - 1) setFocused(actionButtons[idx + 1]);
      else if (e.keyCode === KEY.UP) onFocusNav();
      else if (e.keyCode === KEY.DOWN && hasTabs) setFocused({ zone: 'tab', idx: activeSeasonIdx });
      else if (e.keyCode === KEY.OK) activateButton(focused);
      return;
    }

    if (focused.zone === 'tab') {
      if (e.keyCode === KEY.UP) setFocused('play');
      else if ((e.keyCode === KEY.DOWN || e.keyCode === KEY.OK) && episodes.length > 0) setFocused({ zone: 'episode', idx: 0 });
      else if (e.keyCode === KEY.LEFT && focused.idx > 0) {
        setActiveSeasonIdx(focused.idx - 1);
        setFocused({ zone: 'tab', idx: focused.idx - 1 });
      } else if (e.keyCode === KEY.RIGHT && focused.idx + 1 < seasonGroups.length) {
        setActiveSeasonIdx(focused.idx + 1);
        setFocused({ zone: 'tab', idx: focused.idx + 1 });
      }
      return;
    }

    // Épisode ou sa pastille « Vu » : ←/→ changent d'épisode en restant sur la même ligne
    const { zone, idx } = focused;
    if (e.keyCode === KEY.LEFT && idx > 0) setFocused({ zone, idx: idx - 1 });
    else if (e.keyCode === KEY.RIGHT && idx + 1 < episodes.length) setFocused({ zone, idx: idx + 1 });
    else if (zone === 'episode') {
      if (e.keyCode === KEY.UP) setFocused({ zone: 'tab', idx: activeSeasonIdx });
      else if (e.keyCode === KEY.DOWN) setFocused({ zone: 'epWatched', idx });
      else if (e.keyCode === KEY.OK && episodes[idx]) playEpisode(episodes[idx]);
    } else {
      if (e.keyCode === KEY.UP) setFocused({ zone: 'episode', idx });
      else if (e.keyCode === KEY.OK && episodes[idx]) toggleWatched(episodes[idx].id);
    }
  }, [focused, mediaType, episodes, mediaId, navigate, navFocused, listsOpen, onFocusNav, title, hasTabs, activeSeasonIdx, seasonGroups.length, movieWatched, watchedState, watchedMutation.isPending]);

  // Auto-scroll focused episode / tab into view
  useEffect(() => {
    // Retour sur la rangée de boutons : on remonte en haut de la fiche
    if (typeof focused === 'string') {
      scrollTo(contentRef.current, { top: 0, behavior: 'smooth' });
    }
    if (typeof focused === 'object' && (focused.zone === 'episode' || focused.zone === 'epWatched') && focusedEpisodeRef.current && episodeListRef.current) {
      scrollIntoView(focusedEpisodeRef.current, { block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    }
    if (typeof focused === 'object' && focused.zone === 'tab' && focusedTabRef.current && tabBarRef.current) {
      scrollIntoView(focusedTabRef.current, { block: 'nearest', inline: 'center', behavior: 'smooth' });
    }
  }, [focused]);

  if (isLoading || !media) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%' }}>
        <div style={{ fontFamily: 'var(--mono)', fontSize: '0.5rem', color: 'var(--text-muted)' }}>Chargement…</div>
      </div>
    );
  }

  return (
    <div style={{ height: '100%', position: 'relative' }}>
      {/* Full-bleed backdrop — covers top 720px */}
      <div style={{ position: 'absolute', top: 0, left: 0, right: 0, height: '720px', overflow: 'hidden' }}>
        {backdropUrl ? (
          <div style={{
            position: 'absolute', top: 0, right: 0, bottom: 0, left: 0,
            backgroundImage: `url(${backdropUrl})`,
            backgroundSize: 'cover', backgroundPosition: 'center top',
          }} />
        ) : (
          <div style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, background: 'linear-gradient(135deg, #1a1a2e, #16213e)' }} />
        )}
        {/* Gradient overlays */}
        <div style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, background: 'linear-gradient(to bottom, rgba(7,7,10,0.45) 0%, rgba(7,7,10,0.85) 60%, var(--bg-deep) 100%)' }} />
        <div style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, background: 'linear-gradient(to right, rgba(7,7,10,0.0) 40%, rgba(7,7,10,0.9) 100%)' }} />
      </div>
      {/* Background fill below backdrop */}
      <div style={{ position: 'absolute', top: '720px', left: 0, right: 0, bottom: 0, background: 'var(--bg-deep)' }} />

      {/* Content — défile verticalement : sur une série, les épisodes ne tiennent pas sous les infos */}
      <div ref={contentRef} style={{ position: 'relative', height: '100%', display: 'flex', padding: '1.25rem 2rem', overflowY: 'auto' }}>
        {/* Left: poster */}
        <div style={{ flexShrink: 0, width: '260px', alignSelf: 'flex-start', position: 'relative' }}>
          {posterUrl ? (
            <img src={posterUrl} alt={title} style={{
              width: '100%', borderRadius: '8px',
              boxShadow: '0 24px 64px rgba(0,0,0,0.7)',
              display: 'block',
            }} />
          ) : (
            <div style={{
              width: '100%', height: '390px', borderRadius: '8px',
              background: '#27272a',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              color: 'rgba(255,255,255,0.4)', fontSize: '0.5rem', padding: '1rem', textAlign: 'center',
            }}>
              {title}
            </div>
          )}
          {/* Quality badges on poster */}
          {(media.videoQuality === '4K' || media.hdr) && (
            <div style={{ position: 'absolute', bottom: '-0.3rem', left: '0.4rem', display: 'flex' }}>
              {media.videoQuality === '4K' && <span className="quality uhd" style={{ marginRight: '0.25rem' }}>4K UHD</span>}
              {media.hdr && <span className="quality hdr">HDR</span>}
            </div>
          )}
        </div>

        {/* Right: info */}
        {/* Hauteur du contenu (flex-start) : étirée à la hauteur de l'écran, la colonne écrasait le carrousel d'épisodes */}
        <div style={{ flex: 1, alignSelf: 'flex-start', display: 'flex', flexDirection: 'column', minWidth: 0, marginLeft: '1.5rem' }}>
          {/* Genre eyebrow */}
          {genreNames.length > 0 && (
            <div className="uppercase-eyebrow" style={{ marginBottom: '0.5rem' }}>
              {genreNames.join(' · ')}
            </div>
          )}

          {/* Title */}
          <h1 style={{
            fontFamily: 'var(--serif)',
            fontSize: '2.625rem', fontWeight: 500,
            lineHeight: 0.95, letterSpacing: '-0.02em',
            color: '#fff', marginBottom: '0.75rem',
            textShadow: '0 2px 16px rgba(0,0,0,0.5)',
          }}>
            {title}
          </h1>

          {/* Meta chips */}
          <div className="chip-row" style={{ marginBottom: '0.35rem' }}>
            {media.voteAverage != null && media.voteAverage > 0 && (
              <span className="chip gold">★ {media.voteAverage.toFixed(1)}</span>
            )}
            {year && <span className="chip">{year}</span>}
            {media.runtime != null && media.runtime > 0 && <span className="chip">{media.runtime} min</span>}
            {isSeries && seasonGroups.length > 0 && (
              <span className="chip">{seasonGroups.length} saison{seasonGroups.length !== 1 ? 's' : ''}</span>
            )}
            {media.videoQuality === '4K' && <span className="quality uhd">4K</span>}
            {media.hdr && <span className="quality hdr">HDR</span>}
            {media.dolbyAtmos && (
              <span className="quality" style={{ background: 'rgba(0,90,170,0.2)', borderColor: 'rgba(0,90,170,0.4)', color: '#7ab3e0' }}>
                Atmos
              </span>
            )}
          </div>

          {/* Overview */}
          {media.overview && (
            <p style={{
              fontSize: '0.5rem', color: 'rgba(236,233,226,0.7)', lineHeight: 1.6,
              marginBottom: '1rem', maxWidth: '38rem',
              display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden',
            }}>
              {media.overview}
            </p>
          )}

          {/* Director/cast if available */}
          {media.cast && media.cast.length > 0 && (() => {
            const director = media.cast.find((c) => c.role === 'director')?.person.name;
            const actors = media.cast.filter((c) => c.role === 'actor').slice(0, 3).map((c) => c.person.name);
            return (
              <div style={{ marginBottom: '1rem', display: 'flex' }}>
                {director && (
                  <div>
                    <div className="uppercase-eyebrow" style={{ marginBottom: '0.2rem' }}>Réalisateur</div>
                    <div style={{ fontSize: '0.4rem', color: 'var(--text)' }}>{director}</div>
                  </div>
                )}
                {actors.length > 0 && (
                  <div style={{ marginLeft: director ? '1.5rem' : 0 }}>
                    <div className="uppercase-eyebrow" style={{ marginBottom: '0.2rem' }}>Avec</div>
                    <div style={{ fontSize: '0.4rem', color: 'var(--text)' }}>{actors.join(', ')}</div>
                  </div>
                )}
              </div>
            );
          })()}

          {/* Action buttons — marges droite/basse sur chaque bouton (pas de `gap` flex sur Chromium 53) */}
          <div style={{ display: 'flex', marginBottom: '0.65rem', flexWrap: 'wrap' }}>
            {/* Primary play button */}
            <button
              data-focused={focused === 'play'}
              onFocus={() => setFocused('play')}
              onClick={() => activateButton('play')}
              style={{
                display: 'flex', alignItems: 'center',
                marginRight: '0.6rem', marginBottom: '0.6rem',
                background: focused === 'play' ? '#fff' : 'rgba(255,255,255,0.85)',
                color: '#0a0a0e', border: 'none',
                padding: '14px 26px', borderRadius: '4px',
                fontSize: '0.44rem', fontWeight: 600, cursor: 'pointer',
                outline: focused === 'play' ? '2px solid var(--accent)' : 'none',
                outlineOffset: '5px',
                boxShadow: focused === 'play' ? '0 0 0 7px rgba(177,58,48,0.12)' : 'none',
                transition: 'all 0.15s ease',
              }}
            >
              <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" style={{ marginRight: '0.31rem' }}>
                <path d="M2 2 L10 6 L2 10 Z" />
              </svg>
              {mediaType === 'series' ? 'Choisir un épisode' : (movieProgressPct > 1 ? 'Reprendre' : 'Regarder')}
            </button>

            {/* Vu / non vu (films ; les épisodes ont leur propre pastille) */}
            {mediaType === 'movie' && (
              <button
                data-focused={focused === 'watched'}
                onFocus={() => setFocused('watched')}
                onClick={() => activateButton('watched')}
                style={{
                  ...secondaryButtonStyle(focused === 'watched'),
                  color: movieWatched ? 'var(--green-online)' : '#fff',
                }}
              >
                {watchedMutation.isPending ? '…' : movieWatched ? '✓ Vu' : '○ Marquer vu'}
              </button>
            )}

            {/* Listes du CinéClub */}
            <button
              data-focused={focused === 'lists'}
              onFocus={() => setFocused('lists')}
              onClick={() => activateButton('lists')}
              style={secondaryButtonStyle(focused === 'lists')}
            >
              {inAnyList ? '✓ Mes listes' : '+ Mes listes'}
            </button>

            {/* Secondary back button */}
            <button
              data-focused={focused === 'back'}
              onFocus={() => setFocused('back')}
              onClick={() => navigate({ name: 'home' })}
              style={secondaryButtonStyle(focused === 'back')}
            >
              ← Retour
            </button>
          </div>

          {/* Movie progress bar */}
          {mediaType === 'movie' && movieProgressPct > 1 && (
            <div style={{ marginBottom: '1rem', maxWidth: '18rem' }}>
              <div className="progress-bar" style={{ height: '3px' }}>
                <span style={{ width: `${movieProgressPct}%` }} />
              </div>
              <span style={{ fontFamily: 'var(--mono)', fontSize: '0.34rem', color: 'var(--text-dim)', marginTop: '0.2rem', display: 'block' }}>
                {Math.round(movieProgressPct)}% REGARDÉ
              </span>
            </div>
          )}

          {/* Season tabs + episode carousel */}
          {hasTabs && (
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              {/* Season tab bar — pill container */}
              <div
                ref={tabBarRef}
                style={{
                  display: 'inline-flex', marginBottom: '0.75rem',
                  overflowX: 'auto',
                  background: 'var(--bg-elevated)',
                  border: '1px solid var(--line-strong)',
                  borderRadius: '4px',
                  padding: '4px',
                  alignSelf: 'flex-start',
                }}
              >
                {seasonGroups.map((group, idx) => {
                  const isFocused = typeof focused === 'object' && focused.zone === 'tab' && focused.idx === idx;
                  const isActive = activeSeasonIdx === idx;
                  return (
                    <div
                      key={group.seasonNumber}
                      ref={isFocused ? focusedTabRef : undefined}
                      data-focused={isFocused}
                      onClick={() => { setActiveSeasonIdx(idx); setFocused({ zone: 'tab', idx }); }}
                      style={{
                        marginLeft: idx > 0 ? '3px' : 0,
                        padding: '6px 14px', borderRadius: '3px',
                        background: isActive ? 'var(--accent)' : 'transparent',
                        border: 'none',
                        color: isActive ? '#fff' : 'var(--text-muted)',
                        fontSize: '0.38rem', fontWeight: isActive ? 600 : 400,
                        cursor: 'pointer', flexShrink: 0,
                        outline: isFocused ? '2px solid var(--accent)' : 'none',
                        outlineOffset: '5px',
                        transition: 'all 0.12s ease',
                      }}
                    >
                      S{group.seasonNumber}
                      <span style={{
                        fontFamily: 'var(--mono)',
                        marginLeft: '0.4rem', fontSize: '0.31rem', opacity: 0.65,
                      }}>
                        {group.episodes.length} ép.
                      </span>
                    </div>
                  );
                })}
              </div>

              {/* Episode horizontal carousel */}
              <div
                ref={episodeListRef}
                style={{
                  display: 'flex',
                  overflowX: 'auto',
                }}
              >
                {episodes.map((ep, idx) => {
                  const isFocused = typeof focused === 'object' && focused.zone === 'episode' && focused.idx === idx;
                  const isWatchedFocused = typeof focused === 'object' && focused.zone === 'epWatched' && focused.idx === idx;
                  const epWatched = watchedEpisodeIds.has(ep.id);
                  const epPct = watchProgress.pct(mediaId, ep.id);
                  const epTitle = ep.name || ep.title || '';
                  return (
                    <div key={ep.id} ref={isFocused || isWatchedFocused ? focusedEpisodeRef : undefined} style={{ width: '320px', flexShrink: 0, marginLeft: idx > 0 ? '12px' : 0, paddingBottom: '0.5rem' }}>
                      <div
                        data-focused={isFocused}
                        onClick={() => playEpisode(ep)}
                        style={{
                          width: '320px',
                          borderRadius: '6px', overflow: 'hidden', cursor: 'pointer',
                          background: 'var(--bg-card)',
                          outline: isFocused ? '2px solid var(--accent)' : '2px solid transparent',
                          outlineOffset: '5px',
                          boxShadow: isFocused
                            ? '0 0 0 7px rgba(177,58,48,0.12), 0 16px 48px rgba(0,0,0,0.7)'
                            : '0 2px 8px rgba(0,0,0,0.5)',
                          transition: 'all 0.12s ease',
                          zIndex: isFocused ? 10 : 1,
                        }}
                      >
                        {/* Thumbnail — 16:9, 320×180 */}
                        <div style={{ width: '320px', height: '180px', position: 'relative', background: 'linear-gradient(135deg, #1a1a2e, #27272a)' }}>
                          {ep.stillUrl && (
                            <img
                              src={ep.stillUrl}
                              alt={epTitle}
                              style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                            />
                          )}
                          {/* Episode number badge top-left */}
                          <div style={{
                            position: 'absolute', top: '0.4rem', left: '0.4rem',
                            fontFamily: 'var(--mono)',
                            fontSize: '0.31rem', fontWeight: 600,
                            color: 'rgba(255,255,255,0.9)',
                            background: 'rgba(0,0,0,0.6)',
                            padding: '2px 6px', borderRadius: '3px',
                            letterSpacing: '0.06em',
                          }}>
                            E{String(ep.episodeNumber).padStart(2, '0')}
                          </div>

                          {/* Pastille « vu » top-right */}
                          {epWatched && (
                            <div style={{
                              position: 'absolute', top: '0.4rem', right: '0.4rem',
                              fontFamily: 'var(--mono)',
                              fontSize: '0.31rem', fontWeight: 600,
                              color: 'var(--green-online)',
                              background: 'rgba(0,0,0,0.7)',
                              padding: '2px 6px', borderRadius: '3px',
                              letterSpacing: '0.06em',
                            }}>
                              ✓ VU
                            </div>
                          )}

                          {/* Duration badge bottom-right */}
                          {ep.runtime && ep.runtime > 0 && (
                            <div style={{
                              position: 'absolute', bottom: '0.4rem', right: '0.4rem',
                              fontFamily: 'var(--mono)',
                              fontSize: '0.31rem', color: 'rgba(255,255,255,0.7)',
                              background: 'rgba(0,0,0,0.5)',
                              padding: '2px 6px', borderRadius: '3px',
                            }}>
                              {ep.runtime} min
                            </div>
                          )}

                          {/* Progress bar at bottom */}
                          {epPct > 1 && (
                            <div style={{
                              position: 'absolute', bottom: 0, left: 0, right: 0,
                              height: '4px', background: 'rgba(255,255,255,0.12)',
                            }}>
                              <div style={{ height: '100%', width: `${epPct}%`, background: 'var(--accent)' }} />
                            </div>
                          )}
                        </div>

                        {/* Info below thumbnail */}
                        <div style={{ padding: '0.4rem 0.5rem 0.5rem' }}>
                          {epTitle && (
                            <div style={{
                              fontFamily: 'var(--serif)',
                              fontSize: '0.44rem', fontWeight: 400,
                              color: isFocused ? '#fff' : 'var(--text)',
                              lineHeight: 1.2, marginBottom: '0.2rem',
                              display: '-webkit-box', WebkitLineClamp: 1,
                              WebkitBoxOrient: 'vertical', overflow: 'hidden',
                            }}>
                              {epTitle}
                            </div>
                          )}
                          {ep.overview && (
                            <div style={{
                              fontFamily: 'var(--mono)',
                              fontSize: '0.31rem', color: 'var(--text-dim)',
                              lineHeight: 1.4,
                              display: '-webkit-box', WebkitLineClamp: 2,
                              WebkitBoxOrient: 'vertical', overflow: 'hidden',
                            }}>
                              {ep.overview}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Bascule vu / non vu (↓ depuis l'épisode) */}
                      <div
                        data-focused={isWatchedFocused}
                        onClick={() => { setFocused({ zone: 'epWatched', idx }); toggleWatched(ep.id); }}
                        style={{
                          display: 'inline-block', marginTop: '0.35rem',
                          padding: '4px 12px', borderRadius: '999px', cursor: 'pointer',
                          fontFamily: 'var(--mono)', fontSize: '0.31rem', fontWeight: 600, letterSpacing: '0.06em',
                          color: epWatched ? 'var(--green-online)' : 'var(--text-muted)',
                          background: isWatchedFocused ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.04)',
                          border: '1px solid var(--line-strong)',
                          outline: isWatchedFocused ? '2px solid var(--accent)' : 'none',
                          outlineOffset: '4px',
                        }}
                      >
                        {watchedMutation.isPending && watchedMutation.variables?.episodeId === ep.id
                          ? '…'
                          : epWatched ? '✓ VU' : '○ MARQUER VU'}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {listsOpen && <CollectionPicker mediaId={mediaId} onClose={() => setListsOpen(false)} />}
    </div>
  );
}
