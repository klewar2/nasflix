import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KEY, useRemoteKeys } from '../hooks/useRemoteKeys';
import { addToCollection, createCollection, getCollections, removeFromCollection } from '../lib/api';
import { scrollIntoView } from '../lib/scroll';
import TextPrompt from './TextPrompt';

interface Props {
  mediaId: number;
  onClose: () => void;
}

/**
 * Panneau « Mes listes » d'une fiche : ↑/↓ pour choisir, OK coche/décoche le
 * titre, dernière ligne = créer une liste (clavier virtuel), RETOUR ferme.
 */
export default function CollectionPicker({ mediaId, onClose }: Props) {
  const queryClient = useQueryClient();
  const [focusedIdx, setFocusedIdx] = useState(0);
  const [prompting, setPrompting] = useState(false);
  const focusedRowRef = useRef<HTMLDivElement>(null);

  const { data: collections = [], isLoading } = useQuery({
    queryKey: ['collections', 'media', mediaId],
    queryFn: () => getCollections(mediaId),
  });

  const invalidate = (collectionId: number) => {
    queryClient.invalidateQueries({ queryKey: ['collections'] });
    queryClient.invalidateQueries({ queryKey: ['collection', collectionId] });
  };

  const toggleMutation = useMutation({
    mutationFn: async ({ id, contains }: { id: number; contains: boolean }) => {
      if (contains) await removeFromCollection(id, mediaId);
      else await addToCollection(id, mediaId);
    },
    onSuccess: (_, { id }) => invalidate(id),
  });

  const createMutation = useMutation({
    mutationFn: (name: string) => createCollection(name, mediaId),
    onSuccess: ({ id }) => {
      setPrompting(false);
      invalidate(id);
    },
  });

  // Ligne « + Nouvelle liste » après les listes existantes
  const rowCount = collections.length + 1;

  useEffect(() => {
    scrollIntoView(focusedRowRef.current, { block: 'nearest', behavior: 'smooth' });
  }, [focusedIdx]);

  useRemoteKeys((e) => {
    if (prompting) return;
    e.preventDefault();
    if (e.keyCode === KEY.BACK || e.keyCode === KEY.LEFT) {
      onClose();
    } else if (e.keyCode === KEY.UP) {
      setFocusedIdx((i) => Math.max(0, i - 1));
    } else if (e.keyCode === KEY.DOWN) {
      setFocusedIdx((i) => Math.min(rowCount - 1, i + 1));
    } else if (e.keyCode === KEY.OK) {
      const c = collections[focusedIdx];
      if (c) {
        if (!toggleMutation.isPending) toggleMutation.mutate({ id: c.id, contains: !!c.containsMedia });
      } else {
        createMutation.reset();
        setPrompting(true);
      }
    }
  }, [prompting, focusedIdx, rowCount, collections, toggleMutation.isPending, onClose]);

  return (
    <div style={{
      position: 'fixed', top: 0, right: 0, bottom: 0, left: 0, zIndex: 200,
      background: 'linear-gradient(to right, rgba(7,7,10,0.2) 40%, rgba(7,7,10,0.92) 70%)',
    }}>
      <div style={{
        position: 'absolute', top: 0, right: 0, bottom: 0, width: '15rem',
        background: 'var(--bg-elevated)', borderLeft: '1px solid var(--line-strong)',
        padding: '1.2rem 0.8rem', boxSizing: 'border-box',
        display: 'flex', flexDirection: 'column',
      }}>
        <div className="uppercase-eyebrow" style={{ marginBottom: '0.2rem' }}>Mes listes</div>
        <div style={{ fontFamily: 'var(--mono)', fontSize: '0.32rem', color: 'var(--text-dim)', marginBottom: '0.6rem', letterSpacing: '0.06em' }}>
          OK : COCHER / DÉCOCHER · RETOUR : FERMER
        </div>

        <div style={{ flex: 1, overflowY: 'auto', minHeight: 0 }}>
          {isLoading && (
            <div style={{ fontSize: '0.4rem', color: 'var(--text-dim)', padding: '0.3rem' }}>Chargement…</div>
          )}
          {collections.map((c, idx) => {
            const isFocused = focusedIdx === idx;
            const pending = toggleMutation.isPending && toggleMutation.variables?.id === c.id;
            return (
              <div
                key={c.id}
                ref={isFocused ? focusedRowRef : undefined}
                onClick={() => { setFocusedIdx(idx); toggleMutation.mutate({ id: c.id, contains: !!c.containsMedia }); }}
                style={{
                  display: 'flex', alignItems: 'center',
                  padding: '0.28rem 0.35rem', marginBottom: '0.12rem', borderRadius: '4px',
                  background: isFocused ? 'rgba(255,255,255,0.1)' : 'transparent',
                  outline: isFocused ? '2px solid var(--accent)' : 'none',
                  cursor: 'pointer',
                }}
              >
                <span style={{
                  width: '0.6rem', height: '0.6rem', marginRight: '0.4rem', flexShrink: 0,
                  borderRadius: '3px', border: `2px solid ${c.containsMedia ? 'var(--accent)' : 'var(--line-strong)'}`,
                  background: c.containsMedia ? 'var(--accent)' : 'transparent',
                  color: '#fff', fontSize: '0.4rem', lineHeight: '0.6rem', textAlign: 'center',
                }}>
                  {pending ? '…' : c.containsMedia ? '✓' : ''}
                </span>
                <span style={{
                  flex: 1, minWidth: 0, fontSize: '0.44rem', color: isFocused ? '#fff' : 'var(--text)',
                  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                }}>
                  {c.name}
                </span>
                <span style={{ marginLeft: '0.3rem', fontFamily: 'var(--mono)', fontSize: '0.34rem', color: 'var(--text-dim)' }}>
                  {c.itemCount}
                </span>
              </div>
            );
          })}

          {!isLoading && (
            <div
              ref={focusedIdx === collections.length ? focusedRowRef : undefined}
              onClick={() => { setFocusedIdx(collections.length); setPrompting(true); }}
              style={{
                padding: '0.28rem 0.35rem', marginTop: '0.3rem', borderRadius: '4px',
                fontSize: '0.44rem', color: focusedIdx === collections.length ? '#fff' : 'var(--text-muted)',
                background: focusedIdx === collections.length ? 'rgba(255,255,255,0.1)' : 'transparent',
                outline: focusedIdx === collections.length ? '2px solid var(--accent)' : 'none',
                cursor: 'pointer',
              }}
            >
              + Nouvelle liste
            </div>
          )}

          {toggleMutation.isError && (
            <div style={{ marginTop: '0.4rem', fontSize: '0.36rem', color: '#fca5a5' }}>{toggleMutation.error.message}</div>
          )}
        </div>
      </div>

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
