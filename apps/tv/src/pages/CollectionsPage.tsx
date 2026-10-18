import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CollectionSummary } from '@nasflix/shared';
import { createCollection, getCollections } from '../lib/api';
import { KEY, useRemoteKeys } from '../hooks/useRemoteKeys';
import { scrollIntoView } from '../lib/scroll';
import TextPrompt from '../components/TextPrompt';
import type { Screen } from '../App';

const COLS = 5;

interface Props {
  navigate: (s: Screen) => void;
  navFocused: boolean;
  onFocusNav: () => void;
}

const focusStyle = (isFocused: boolean) => ({
  outline: isFocused ? '2px solid var(--accent)' : '2px solid transparent',
  outlineOffset: '5px',
  boxShadow: isFocused ? '0 0 0 7px rgba(177,58,48,0.12), 0 20px 60px rgba(0,0,0,0.7)' : '0 2px 8px rgba(0,0,0,0.5)',
  transition: 'outline-color 0.15s ease, box-shadow 0.15s ease',
});

/** Mosaïque 2×2 carrée (padding-bottom : pas d'aspect-ratio ni de grid sur Chromium 53). */
function Mosaic({ posterUrls }: { posterUrls: string[] }) {
  return (
    <div style={{ position: 'relative', paddingBottom: '100%', background: 'var(--bg-card)' }}>
      {[0, 1, 2, 3].map((i) => {
        const url = posterUrls[i];
        return (
          <div key={i} style={{
            position: 'absolute', width: '50%', height: '50%',
            top: i < 2 ? 0 : '50%', left: i % 2 === 0 ? 0 : '50%',
            borderRight: i % 2 === 0 ? '1px solid var(--bg-deep)' : 'none',
            borderBottom: i < 2 ? '1px solid var(--bg-deep)' : 'none',
            boxSizing: 'border-box', overflow: 'hidden',
            background: url ? undefined : 'linear-gradient(135deg, #27272a, #18181b)',
          }}>
            {url && <img src={url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />}
          </div>
        );
      })}
    </div>
  );
}

function Tile({ collection, isFocused, tileRef, onClick }: {
  collection: CollectionSummary;
  isFocused: boolean;
  tileRef?: React.Ref<HTMLDivElement>;
  onClick: () => void;
}) {
  return (
    <div ref={tileRef} data-focused={isFocused} onClick={onClick} style={{
      borderRadius: '6px', overflow: 'hidden', cursor: 'pointer', background: 'var(--bg-card)',
      ...focusStyle(isFocused),
    }}>
      <Mosaic posterUrls={collection.posterUrls} />
      <div style={{ padding: '0.3rem 0.35rem 0.35rem' }}>
        <div style={{
          fontFamily: 'var(--serif)', fontSize: '0.56rem', lineHeight: 1.1,
          color: isFocused ? '#fff' : 'var(--text)',
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        }}>
          {collection.name}
        </div>
        <div style={{ fontFamily: 'var(--mono)', fontSize: '0.34rem', color: 'var(--text-dim)', marginTop: '0.1rem' }}>
          {collection.itemCount} TITRE{collection.itemCount !== 1 ? 'S' : ''}
        </div>
      </div>
    </div>
  );
}

export default function CollectionsPage({ navigate, navFocused, onFocusNav }: Props) {
  const queryClient = useQueryClient();
  // Index 0 = tuile « Nouvelle liste », puis les listes
  const [focusedIdx, setFocusedIdx] = useState(1);
  const [prompting, setPrompting] = useState(false);
  const focusedRef = useRef<HTMLDivElement>(null);

  const { data: collections = [], isLoading } = useQuery({
    queryKey: ['collections'],
    queryFn: () => getCollections(),
  });

  const createMutation = useMutation({
    mutationFn: (name: string) => createCollection(name),
    onSuccess: () => {
      setPrompting(false);
      queryClient.invalidateQueries({ queryKey: ['collections'] });
    },
  });

  const count = collections.length + 1;
  const safeIdx = Math.min(focusedIdx, count - 1);

  useEffect(() => {
    scrollIntoView(focusedRef.current, { block: 'nearest', behavior: 'smooth' });
  }, [safeIdx]);

  useRemoteKeys((e) => {
    if (navFocused || prompting) return;
    e.preventDefault();
    const row = Math.floor(safeIdx / COLS);
    const col = safeIdx % COLS;
    if (e.keyCode === KEY.BACK) {
      navigate({ name: 'home' });
    } else if (e.keyCode === KEY.UP) {
      if (row === 0) onFocusNav();
      else setFocusedIdx(safeIdx - COLS);
    } else if (e.keyCode === KEY.DOWN) {
      if (safeIdx + COLS < count) setFocusedIdx(safeIdx + COLS);
    } else if (e.keyCode === KEY.LEFT) {
      if (col > 0) setFocusedIdx(safeIdx - 1);
    } else if (e.keyCode === KEY.RIGHT) {
      if (col < COLS - 1 && safeIdx + 1 < count) setFocusedIdx(safeIdx + 1);
    } else if (e.keyCode === KEY.OK) {
      if (safeIdx === 0) {
        createMutation.reset();
        setPrompting(true);
      } else {
        const c = collections[safeIdx - 1];
        if (c) navigate({ name: 'collection', collectionId: c.id });
      }
    }
  }, [navFocused, prompting, safeIdx, count, collections, navigate, onFocusNav]);

  return (
    <div style={{ height: '100%', overflowY: 'auto', padding: '0.6rem 1.2rem 1rem' }}>
      <div style={{ marginBottom: '0.6rem' }}>
        <h1 style={{ fontFamily: 'var(--serif)', fontSize: '1.75rem', fontWeight: 400, lineHeight: 1, color: '#fff' }}>
          Listes
        </h1>
        <div style={{ fontFamily: 'var(--mono)', fontSize: '0.4rem', color: 'var(--text-muted)', letterSpacing: '0.1em', marginTop: '0.1rem' }}>
          {isLoading ? 'CHARGEMENT…' : `${collections.length} LISTE${collections.length !== 1 ? 'S' : ''}`}
        </div>
      </div>

      {/* Pas de `gap` flex sur Chromium 53 : marges sur les cellules */}
      <div style={{ display: 'flex', flexWrap: 'wrap', margin: '0 -10px' }}>
        <div style={{ width: `${100 / COLS}%`, padding: '10px', boxSizing: 'border-box' }}>
          <div
            ref={safeIdx === 0 ? focusedRef : undefined}
            data-focused={safeIdx === 0}
            onClick={() => { setFocusedIdx(0); setPrompting(true); }}
            style={{
              borderRadius: '6px', cursor: 'pointer',
              border: '2px dashed var(--line-strong)', background: 'rgba(255,255,255,0.03)',
              ...focusStyle(safeIdx === 0),
            }}
          >
            <div style={{ position: 'relative', paddingBottom: '100%' }}>
              <div style={{
                position: 'absolute', top: 0, right: 0, bottom: 0, left: 0,
                display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
                color: safeIdx === 0 ? '#fff' : 'var(--text-muted)',
              }}>
                <div style={{ fontSize: '1.6rem', lineHeight: 1, fontWeight: 300 }}>+</div>
                <div style={{ fontSize: '0.44rem', marginTop: '0.2rem' }}>Nouvelle liste</div>
              </div>
            </div>
          </div>
        </div>

        {collections.map((c, i) => {
          const idx = i + 1;
          const isFocused = safeIdx === idx;
          return (
            <div key={c.id} style={{ width: `${100 / COLS}%`, padding: '10px', boxSizing: 'border-box' }}>
              <Tile
                collection={c}
                isFocused={isFocused}
                tileRef={isFocused ? focusedRef : undefined}
                onClick={() => navigate({ name: 'collection', collectionId: c.id })}
              />
            </div>
          );
        })}
      </div>

      {!isLoading && collections.length === 0 && (
        <div style={{ marginTop: '0.8rem', fontSize: '0.44rem', color: 'var(--text-dim)' }}>
          Aucune liste pour l'instant. Créez-en une, ou ajoutez un titre depuis sa fiche avec « Mes listes ».
        </div>
      )}

      {prompting && (
        <TextPrompt
          label="Nouvelle liste"
          placeholder="Nom de la liste"
          pending={createMutation.isPending}
          error={createMutation.error?.message ?? null}
          onSubmit={(name) => createMutation.mutate(name)}
          onCancel={() => setPrompting(false)}
        />
      )}
    </div>
  );
}
