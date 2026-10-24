import { useState, useRef, useEffect, useCallback, useMemo, memo, forwardRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { deleteCollection, getCollection, getMedia, getWatchedMediaIds, renameCollection } from '../lib/api';
import TextPrompt from '../components/TextPrompt';
import { KEY, useRemoteKeys } from '../hooks/useRemoteKeys';
import type { Screen } from '../App';
import { scrollIntoView } from '../lib/scroll';

interface GridCardProps {
  media: {
    id: number;
    title: string;
    posterUrl?: string;
    type: 'movie' | 'series';
    releaseYear?: number;
    voteAverage?: number;
    videoQuality?: string;
  };
  isFocused: boolean;
  watched: boolean;
  onSelect: (id: number, type: 'movie' | 'series') => void;
}

const GridCard = memo(forwardRef<HTMLDivElement, GridCardProps>(function GridCard({ media, isFocused, watched, onSelect }, ref) {
  return (
    <div
      ref={ref}
      data-focused={isFocused}
      onClick={() => onSelect(media.id, media.type)}
      style={{
        position: 'relative', borderRadius: '5px', overflow: 'hidden', cursor: 'pointer',
        outline: isFocused ? '2px solid var(--accent)' : '2px solid transparent',
        outlineOffset: '5px',
        boxShadow: isFocused
          ? '0 0 0 7px rgba(177,58,48,0.12), 0 20px 60px rgba(0,0,0,0.7)'
          : '0 2px 8px rgba(0,0,0,0.5)',
        transition: 'outline-color 0.15s ease, box-shadow 0.15s ease',
        background: 'var(--bg-card)',
        zIndex: isFocused ? 10 : 1,
      }}
    >
      {/* Ratio 2:3 par padding-bottom (pas d'aspect-ratio sur Chromium 53) */}
      <div style={{ paddingBottom: '150%', position: 'relative' }}>
        {media.posterUrl ? (
          <img
            src={media.posterUrl}
            alt={media.title}
            style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
            loading="lazy"
          />
        ) : (
          <div style={{
            position: 'absolute', top: 0, left: 0,
            width: '100%', height: '100%', display: 'flex',
            alignItems: 'center', justifyContent: 'center',
            background: 'linear-gradient(135deg, #27272a, #18181b)',
            color: 'var(--text-dim)', fontSize: '0.38rem',
            padding: '0.4rem', textAlign: 'center',
          }}>
            {media.title}
          </div>
        )}
        {media.videoQuality === '4K' && (
          <span className="quality uhd" style={{
            position: 'absolute', top: '0.2rem', right: '0.2rem',
          }}>4K</span>
        )}
        {watched && (
          <span style={{
            position: 'absolute', top: '0.2rem', left: '0.2rem',
            fontFamily: 'var(--mono)', fontSize: '0.3rem', fontWeight: 600, letterSpacing: '0.06em',
            color: 'var(--green-online)', background: 'rgba(0,0,0,0.75)',
            padding: '2px 6px', borderRadius: '3px',
          }}>✓ VU</span>
        )}
      </div>
      <div style={{ padding: '0.25rem 0.3rem 0.3rem' }}>
        <div style={{
          fontFamily: 'var(--serif)',
          fontSize: '0.5rem', fontWeight: 400,
          color: isFocused ? '#fff' : 'var(--text)',
          lineHeight: 1.2,
          display: '-webkit-box',
          WebkitLineClamp: 2,
          WebkitBoxOrient: 'vertical',
          overflow: 'hidden',
        }}>
          {media.title}
        </div>
        <div style={{
          fontFamily: 'var(--mono)',
          fontSize: '0.34rem', color: 'var(--text-dim)', marginTop: '0.1rem',
        }}>
          {media.releaseYear}
          {media.voteAverage && media.voteAverage > 0 && ` · ★ ${media.voteAverage.toFixed(1)}`}
        </div>
      </div>
    </div>
  );
}));

const ACTIONS = ['rename', 'delete'] as const;

const ALPHABET = ['#', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z'];
const COLS = 6;

type SortMode = 'recent' | 'alpha' | 'rating' | 'year';
type Zone = 'az' | 'sort' | 'actions' | 'genre' | 'grid';

/** Films, séries, ou contenu d'une liste (collection) du CinéClub. */
export type ListSource = { kind: 'movies' } | { kind: 'series' } | { kind: 'collection'; id: number };

interface Props {
  source: ListSource;
  navigate: (s: Screen) => void;
  navFocused: boolean;
  onFocusNav: () => void;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function normalizeMedia(m: any) {
  return {
    id: m.id as number,
    title: (m.titleVf || m.title || m.titleOriginal || 'Inconnu') as string,
    posterUrl: (m.posterUrl || (m.posterPath ? `https://image.tmdb.org/t/p/w300${m.posterPath}` : undefined)) as string | undefined,
    type: (m.type === 'SERIES' || m.type === 'series' ? 'series' : 'movie') as 'movie' | 'series',
    releaseYear: (m.releaseYear || (m.releaseDate ? new Date(m.releaseDate).getFullYear() : undefined)) as number | undefined,
    voteAverage: m.voteAverage as number | undefined,
    videoQuality: m.videoQuality as string | undefined,
    // L'API renvoie la relation MediaGenre ({ genre: { name } })
    genres: ((m.genres as Array<{ name?: string; genre?: { name: string } }> | undefined) ?? [])
      .map((g) => g.genre?.name ?? g.name)
      .filter((n): n is string => !!n),
  };
}

const SORT_OPTIONS: { id: SortMode; label: string }[] = [
  { id: 'recent', label: 'Récents' },  // ordre d'ajout pour une liste
  { id: 'alpha', label: 'A → Z' },
  { id: 'rating', label: '★ Note' },
  { id: 'year', label: 'Année' },
];


export default function ListPage({ source, navigate, navFocused, onFocusNav }: Props) {
  const { kind } = source;
  const collectionId = source.kind === 'collection' ? source.id : null;
  const queryClient = useQueryClient();
  const [sort, setSort] = useState<SortMode>('recent');
  const [selectedGenre, setSelectedGenre] = useState<string>('Tous');
  const [focusedGenreIdx, setFocusedGenreIdx] = useState(0);
  const [focusedLetter, setFocusedLetter] = useState<string>('A');
  const [focusedIdx, setFocusedIdx] = useState(0);
  const [zone, setZone] = useState<Zone>('grid');
  const [focusedAction, setFocusedAction] = useState(0);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const gridRef = useRef<HTMLDivElement>(null);
  const focusedCardRef = useRef<HTMLDivElement>(null);
  const focusedLetterRef = useRef<HTMLDivElement>(null);
  const azRailRef = useRef<HTMLDivElement>(null);

  const handleCardSelect = useCallback((mediaId: number, mediaType: 'movie' | 'series') => {
    navigate({ name: 'detail', mediaId, mediaType });
  }, [navigate]);

  const { data, isLoading: mediaLoading } = useQuery({
    queryKey: ['media', kind, 'all'],
    queryFn: () => getMedia({ type: kind === 'movies' ? 'movie' : 'series', limit: 300 }),
    staleTime: 5 * 60 * 1000,
    enabled: collectionId === null,
  });

  const { data: collection, isLoading: collectionLoading } = useQuery({
    queryKey: ['collection', collectionId],
    queryFn: () => getCollection(collectionId as number),
    enabled: collectionId !== null,
  });

  const { data: watchedData } = useQuery({
    queryKey: ['watched', 'ids'],
    queryFn: getWatchedMediaIds,
    staleTime: 60_000,
  });
  const watchedIds = useMemo(() => new Set(watchedData?.mediaIds ?? []), [watchedData]);

  const isLoading = collectionId !== null ? collectionLoading : mediaLoading;
  const total = collectionId !== null ? collection?.itemCount : data?.total;
  const pageTitle = kind === 'movies' ? 'Films' : kind === 'series' ? 'Séries' : (collection?.name ?? '…');

  // Mémoïsation : sans ça, le `.map(normalizeMedia)` crée de nouvelles refs à chaque
  // render et casse le memo() de GridCard (re-render des 300 cartes au moindre changement de focus).
  const rawItems = useMemo(
    () => ((collectionId !== null ? collection?.items : data?.data) || []).map(normalizeMedia),
    [collectionId, collection, data],
  );

  const backTarget: Screen = collectionId !== null ? { name: 'collections' } : { name: 'home' };

  const invalidateCollections = () => {
    queryClient.invalidateQueries({ queryKey: ['collections'] });
    queryClient.invalidateQueries({ queryKey: ['collection', collectionId] });
  };

  const renameMutation = useMutation({
    mutationFn: (name: string) => renameCollection(collectionId as number, name),
    onSuccess: () => { setRenaming(false); invalidateCollections(); },
  });

  const deleteMutation = useMutation({
    mutationFn: () => deleteCollection(collectionId as number),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['collections'] });
      queryClient.removeQueries({ queryKey: ['collection', collectionId] });
      navigate({ name: 'collections' });
    },
  });

  const runAction = (action: typeof ACTIONS[number]) => {
    if (action === 'rename') {
      renameMutation.reset();
      setRenaming(true);
    } else if (!confirmDelete) {
      setConfirmDelete(true);
    } else if (!deleteMutation.isPending) {
      deleteMutation.mutate();
    }
  };

  // La confirmation de suppression ne survit pas à un déplacement du focus
  useEffect(() => {
    if (zone !== 'actions' || focusedAction !== 1) setConfirmDelete(false);
  }, [zone, focusedAction]);

  const genreList = useMemo(
    () => ['Tous', ...Array.from(new Set(rawItems.flatMap((m) => m.genres))).sort((a, b) => a.localeCompare(b, 'fr'))],
    [rawItems],
  );

  const filteredItems = useMemo(
    () => selectedGenre === 'Tous' ? rawItems : rawItems.filter((m) => m.genres.includes(selectedGenre)),
    [rawItems, selectedGenre],
  );

  const sortedItems = useMemo(() => [...filteredItems].sort((a, b) => {
    if (sort === 'alpha') return a.title.localeCompare(b.title, 'fr');
    if (sort === 'rating') return (b.voteAverage ?? 0) - (a.voteAverage ?? 0);
    if (sort === 'year') return (b.releaseYear ?? 0) - (a.releaseYear ?? 0);
    return 0;
  }), [filteredItems, sort]);

  const jumpToLetter = (letter: string) => {
    const idx = sortedItems.findIndex((m) => {
      const first = m.title.charAt(0).toUpperCase();
      if (letter === '#') return !/[A-Z]/.test(first);
      return first === letter;
    });
    if (idx >= 0) {
      setFocusedIdx(idx);
      setZone('grid');
    }
  };

  // Auto-scroll focused card/letter into view
  useEffect(() => {
    if (zone === 'grid') {
      scrollIntoView(focusedCardRef.current, { block: 'nearest', behavior: 'smooth' });
    }
    if (zone === 'az') {
      scrollIntoView(focusedLetterRef.current, { block: 'nearest', behavior: 'smooth' });
    }
  }, [focusedIdx, zone, focusedLetter]);

  // Reset focus when source changes
  useEffect(() => {
    setFocusedIdx(0);
    setZone('grid');
    setSort('recent');
    setSelectedGenre('Tous');
    setFocusedGenreIdx(0);
  }, [kind, collectionId]);

  useRemoteKeys((e) => {
    if (navFocused || renaming) return;

    if (e.keyCode === KEY.BACK) {
      e.preventDefault();
      navigate(backTarget);
      return;
    }

    if (zone === 'az') {
      e.preventDefault();
      const idx = ALPHABET.indexOf(focusedLetter);
      if (e.keyCode === KEY.UP) {
        if (idx > 0) setFocusedLetter(ALPHABET[idx - 1]);
        else onFocusNav();
      } else if (e.keyCode === KEY.DOWN) {
        if (idx < ALPHABET.length - 1) setFocusedLetter(ALPHABET[idx + 1]);
      } else if (e.keyCode === KEY.RIGHT) {
        setZone('grid');
      } else if (e.keyCode === KEY.OK) {
        jumpToLetter(focusedLetter);
      }
      return;
    }

    if (zone === 'sort') {
      e.preventDefault();
      const idx = SORT_OPTIONS.findIndex((s) => s.id === sort);
      if (e.keyCode === KEY.LEFT) {
        if (idx > 0) setSort(SORT_OPTIONS[idx - 1].id);
        else setZone('az');
      } else if (e.keyCode === KEY.RIGHT) {
        if (idx < SORT_OPTIONS.length - 1) setSort(SORT_OPTIONS[idx + 1].id);
        else if (collectionId !== null) { setZone('actions'); setFocusedAction(0); }
      } else if (e.keyCode === KEY.UP) {
        onFocusNav();
      } else if (e.keyCode === KEY.DOWN) {
        setZone('genre');
        setFocusedGenreIdx(genreList.indexOf(selectedGenre));
      }
      return;
    }

    if (zone === 'actions') {
      e.preventDefault();
      if (e.keyCode === KEY.LEFT) {
        if (focusedAction > 0) setFocusedAction(focusedAction - 1);
        else setZone('sort');
      } else if (e.keyCode === KEY.RIGHT) {
        if (focusedAction < ACTIONS.length - 1) setFocusedAction(focusedAction + 1);
      } else if (e.keyCode === KEY.UP) {
        onFocusNav();
      } else if (e.keyCode === KEY.DOWN) {
        setZone('genre');
        setFocusedGenreIdx(genreList.indexOf(selectedGenre));
      } else if (e.keyCode === KEY.OK) {
        runAction(ACTIONS[focusedAction]);
      }
      return;
    }

    if (zone === 'genre') {
      e.preventDefault();
      if (e.keyCode === KEY.LEFT) {
        if (focusedGenreIdx > 0) setFocusedGenreIdx((i) => i - 1);
      } else if (e.keyCode === KEY.RIGHT) {
        if (focusedGenreIdx < genreList.length - 1) setFocusedGenreIdx((i) => i + 1);
      } else if (e.keyCode === KEY.UP) {
        setZone('sort');
      } else if (e.keyCode === KEY.DOWN) {
        setZone('grid');
        setFocusedIdx(0);
      } else if (e.keyCode === KEY.OK) {
        setSelectedGenre(genreList[focusedGenreIdx]);
        setFocusedIdx(0);
      }
      return;
    }

    // zone === 'grid'
    e.preventDefault();
    const row = Math.floor(focusedIdx / COLS);
    const col = focusedIdx % COLS;

    if (e.keyCode === KEY.UP) {
      if (row === 0) setZone('sort');
      else setFocusedIdx(focusedIdx - COLS);
    } else if (e.keyCode === KEY.DOWN) {
      const next = focusedIdx + COLS;
      if (next < sortedItems.length) setFocusedIdx(next);
    } else if (e.keyCode === KEY.LEFT) {
      if (col === 0) setZone('az');
      else setFocusedIdx(focusedIdx - 1);
    } else if (e.keyCode === KEY.RIGHT) {
      if (col < COLS - 1 && focusedIdx + 1 < sortedItems.length) setFocusedIdx(focusedIdx + 1);
    } else if (e.keyCode === KEY.OK) {
      const media = sortedItems[focusedIdx];
      if (media) navigate({ name: 'detail', mediaId: media.id, mediaType: media.type });
    }
  }, [zone, focusedLetter, focusedIdx, focusedGenreIdx, focusedAction, confirmDelete, renaming, sort, selectedGenre, genreList, sortedItems, navigate, navFocused, onFocusNav, collectionId]);

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      {/* ── Header bar ── */}
      <div style={{
        display: 'flex', alignItems: 'center',
        padding: '0.6rem 1.2rem 0.6rem 0.6rem',
        background: 'rgba(0,0,0,0.4)',
        borderBottom: '1px solid var(--line)',
        flexShrink: 0,
      }}>
        {/* Title + count (au moins la largeur du rail A-Z ; un titre plus large repousse le tri au lieu de passer dessous) */}
        <div style={{ minWidth: '88px', flexShrink: 0, paddingLeft: '0.6rem' }}>
          <h1 style={{
            fontFamily: 'var(--serif)',
            fontSize: '1.75rem', fontWeight: 400,
            lineHeight: 1, color: '#fff',
          }}>
            {pageTitle}
          </h1>
          {total !== undefined && (
            <div style={{
              fontFamily: 'var(--mono)',
              fontSize: '0.4rem', color: 'var(--text-muted)',
              letterSpacing: '0.1em', marginTop: '0.1rem',
            }}>
              {total} TITRES
            </div>
          )}
        </div>

        {/* Sort tabs in pill container */}
        <div style={{
          display: 'flex', alignItems: 'center', marginLeft: '1rem', flexShrink: 0,
          background: 'var(--bg-elevated)',
          border: '1px solid var(--line-strong)',
          borderRadius: '4px',
          padding: '4px',
        }}>
          {SORT_OPTIONS.map((opt, i) => {
            const isActive = sort === opt.id;
            const isFocused = zone === 'sort' && isActive;
            return (
              <button
                key={opt.id}
                data-focused={isFocused}
                onClick={() => { setSort(opt.id); setZone('sort'); }}
                style={{
                  marginLeft: i > 0 ? '2px' : 0,
                  padding: '6px 14px', borderRadius: '3px',
                  background: isActive ? 'var(--accent)' : 'transparent',
                  border: 'none',
                  color: isActive ? '#fff' : 'var(--text-muted)',
                  fontSize: '0.38rem', fontWeight: isActive ? 600 : 400,
                  cursor: 'pointer',
                  outline: isFocused ? '2px solid var(--accent)' : 'none',
                  outlineOffset: '5px',
                  transition: 'all 0.12s ease',
                }}
              >
                {collectionId !== null && opt.id === 'recent' ? 'Ajout' : opt.label}
              </button>
            );
          })}
        </div>

        {/* Actions sur la liste (renommer / supprimer) */}
        {collectionId !== null && (
          <div style={{ display: 'flex', alignItems: 'center', marginLeft: '1rem', flexShrink: 0 }}>
            {ACTIONS.map((action, i) => {
              const isFocused = zone === 'actions' && focusedAction === i;
              const label = action === 'rename'
                ? 'Renommer'
                : deleteMutation.isPending ? 'Suppression…' : confirmDelete ? 'Confirmer la suppression ?' : 'Supprimer';
              return (
                <button
                  key={action}
                  data-focused={isFocused}
                  onClick={() => { setZone('actions'); setFocusedAction(i); runAction(action); }}
                  style={{
                    marginLeft: i > 0 ? '0.3rem' : 0,
                    padding: '6px 14px', borderRadius: '3px',
                    background: isFocused ? (action === 'delete' && confirmDelete ? 'var(--accent)' : 'rgba(255,255,255,0.12)') : 'transparent',
                    border: '1px solid var(--line-strong)',
                    color: isFocused ? '#fff' : 'var(--text-muted)',
                    fontSize: '0.38rem', fontWeight: 500, cursor: 'pointer',
                    outline: isFocused ? '2px solid var(--accent)' : 'none',
                    outlineOffset: '5px',
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>
        )}

        {/* Genre filter chips — marges droite/basse par chip, la dernière ligne compensée par le conteneur */}
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', marginLeft: '1rem', marginBottom: '-0.3rem' }}>
          {genreList.map((g, i) => {
            const isSelected = g === selectedGenre;
            const isFocused = zone === 'genre' && focusedGenreIdx === i;
            return (
              <span
                key={g}
                onClick={() => { setSelectedGenre(g); setFocusedGenreIdx(i); setFocusedIdx(0); setZone('genre'); }}
                className={isSelected ? 'chip accent' : 'chip'}
                style={{
                  marginRight: '0.3rem', marginBottom: '0.3rem',
                  cursor: 'pointer',
                  outline: isFocused ? '2px solid var(--accent)' : 'none',
                  outlineOffset: '5px',
                }}
              >
                {g}
              </span>
            );
          })}
        </div>
      </div>

      {/* Main: A-Z rail + grid */}
      <div style={{ flex: 1, display: 'flex', minHeight: 0 }}>
        {/* A-Z rail */}
        <div
          ref={azRailRef}
          style={{
            width: '88px', flexShrink: 0,
            display: 'flex', flexDirection: 'column', alignItems: 'center',
            overflowY: 'auto', paddingTop: '0.5rem', paddingBottom: '0.4rem',
            borderRight: '1px solid var(--line)',
          }}
        >
          <span style={{
            fontFamily: 'var(--mono)',
            fontSize: '9px', color: 'var(--text-dim)',
            letterSpacing: '0.15em', marginBottom: '0.35rem',
            textTransform: 'uppercase',
          }}>
            INDEX
          </span>
          {ALPHABET.map((letter) => {
            const isFocused = zone === 'az' && focusedLetter === letter;
            return (
              <div
                key={letter}
                ref={isFocused ? focusedLetterRef : undefined}
                data-focused={isFocused}
                onClick={() => { setFocusedLetter(letter); jumpToLetter(letter); setZone('az'); }}
                style={{
                  width: '1.6rem', height: '1.1rem',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  borderRadius: '3px',
                  fontFamily: 'var(--mono)',
                  fontSize: '0.44rem', fontWeight: 600,
                  color: isFocused ? '#fff' : 'var(--text-muted)',
                  background: isFocused ? 'var(--accent)' : 'transparent',
                  cursor: 'pointer',
                  transition: 'all 0.1s ease',
                  outline: isFocused ? '2px solid var(--accent)' : 'none',
                  outlineOffset: '5px',
                }}
              >
                {letter}
              </div>
            );
          })}
        </div>

        {/* Grid */}
        <div ref={gridRef} style={{ flex: 1, overflowY: 'auto', padding: '0.5rem 1rem 1rem' }}>
          {isLoading ? (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '60%', color: 'var(--text-dim)', fontSize: '0.5rem' }}>
              Chargement…
            </div>
          ) : sortedItems.length === 0 ? (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '60%', color: 'var(--text-dim)', fontSize: '0.5rem' }}>
              {collectionId !== null && rawItems.length === 0
                ? 'Liste vide — ajoutez des titres depuis leur fiche (« Mes listes »)'
                : 'Aucun contenu disponible'}
            </div>
          ) : (
            /* Ni CSS Grid ni `gap` flex sur Chromium 53 : cellules en % avec padding */
            <div style={{ display: 'flex', flexWrap: 'wrap', margin: '-8px' }}>
              {sortedItems.map((media, idx) => {
                const isFocused = zone === 'grid' && focusedIdx === idx;
                return (
                  <div key={media.id} style={{ width: `${100 / COLS}%`, padding: '8px' }}>
                    <GridCard
                      ref={isFocused ? focusedCardRef : null}
                      media={media}
                      isFocused={isFocused}
                      watched={watchedIds.has(media.id)}
                      onSelect={handleCardSelect}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {renaming && collection && (
        <TextPrompt
          label="Renommer la liste"
          initialValue={collection.name}
          pending={renameMutation.isPending}
          error={renameMutation.error?.message ?? null}
          onSubmit={(name) => { if (name === collection.name) setRenaming(false); else renameMutation.mutate(name); }}
          onCancel={() => setRenaming(false)}
        />
      )}
    </div>
  );
}
