import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ListChecks, ListPlus, Loader2, Plus } from 'lucide-react';
import { api } from '@/lib/api-client';
import { cn } from '@/lib/utils';

/** Bouton « Listes » d'une fiche : coche / décoche le titre dans les listes du CinéClub, ou en crée une. */
export function AddToCollectionMenu({ mediaId }: { mediaId: number }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);

  const queryKey = ['collections', 'media', mediaId];
  const { data: collections, isLoading } = useQuery({
    queryKey,
    queryFn: () => api.getCollections(mediaId),
  });

  const invalidate = (collectionId?: number) => {
    queryClient.invalidateQueries({ queryKey: ['collections'] });
    if (collectionId) queryClient.invalidateQueries({ queryKey: ['collection', collectionId] });
  };

  const toggleMutation = useMutation({
    mutationFn: async ({ id, contains }: { id: number; contains: boolean }) => {
      if (contains) await api.removeFromCollection(id, mediaId);
      else await api.addToCollection(id, mediaId);
    },
    onSuccess: (_, { id }) => invalidate(id),
  });

  const createMutation = useMutation({
    mutationFn: (n: string) => api.createCollection(n, mediaId),
    onSuccess: ({ id }) => {
      setName('');
      setCreating(false);
      invalidate(id);
    },
  });

  // Fermeture au clic extérieur / Échap
  useEffect(() => {
    if (!open) return;
    const onPointer = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const inAny = collections?.some((c) => c.containsMedia) ?? false;
  const submit = () => {
    const trimmed = name.trim();
    if (trimmed) createMutation.mutate(trimmed);
  };

  return (
    <div ref={rootRef} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        className={cn(
          'flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm transition-colors border cursor-pointer',
          inAny
            ? 'bg-zinc-800 border-[#e50914]/60 text-white hover:bg-zinc-700'
            : 'bg-zinc-800 border-zinc-700 text-white hover:bg-zinc-700',
        )}
      >
        {inAny ? <ListChecks className="w-4 h-4 text-[#e50914]" /> : <ListPlus className="w-4 h-4" />}
        Listes
      </button>

      {open && (
        <div className="absolute left-0 top-full mt-2 z-30 w-72 rounded-lg bg-zinc-900 border border-zinc-700 shadow-2xl shadow-black/60 py-1.5">
          <p className="px-3 pt-1 pb-2 text-[11px] uppercase tracking-wider text-zinc-500">Ajouter à une liste</p>

          {isLoading ? (
            <div className="px-3 py-3 flex justify-center"><Loader2 className="w-4 h-4 animate-spin text-zinc-500" /></div>
          ) : (
            <div className="max-h-64 overflow-y-auto">
              {collections?.length === 0 && (
                <p className="px-3 py-2 text-sm text-zinc-500">Aucune liste pour l'instant.</p>
              )}
              {collections?.map((c) => {
                const pending = toggleMutation.isPending && toggleMutation.variables?.id === c.id;
                return (
                  <button
                    key={c.id}
                    disabled={pending}
                    onClick={() => toggleMutation.mutate({ id: c.id, contains: !!c.containsMedia })}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-left text-sm hover:bg-zinc-800 transition-colors cursor-pointer disabled:opacity-60"
                  >
                    <span
                      className={cn(
                        'flex items-center justify-center w-4 h-4 rounded border flex-shrink-0',
                        c.containsMedia ? 'bg-[#e50914] border-[#e50914]' : 'border-zinc-600',
                      )}
                    >
                      {pending ? (
                        <Loader2 className="w-3 h-3 animate-spin text-white" />
                      ) : (
                        c.containsMedia && <Check className="w-3 h-3 text-white" />
                      )}
                    </span>
                    <span className="flex-1 truncate text-zinc-200">{c.name}</span>
                    <span className="text-xs text-zinc-600 tabular-nums">{c.itemCount}</span>
                  </button>
                );
              })}
            </div>
          )}

          <div className="border-t border-zinc-800 mt-1.5 pt-1.5 px-1.5">
            {creating ? (
              <form onSubmit={(e) => { e.preventDefault(); submit(); }} className="flex items-center gap-1.5 px-1.5 py-1">
                <input
                  autoFocus
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') { e.stopPropagation(); setCreating(false); setName(''); createMutation.reset(); }
                  }}
                  maxLength={60}
                  placeholder="Nom de la liste"
                  className="flex-1 min-w-0 h-8 rounded bg-zinc-950 border border-zinc-700 px-2 text-sm text-white placeholder:text-zinc-600 focus:outline-none focus:border-zinc-500"
                />
                <button
                  type="submit"
                  disabled={!name.trim() || createMutation.isPending}
                  className="h-8 px-2.5 rounded bg-[#e50914] hover:bg-red-700 disabled:opacity-40 text-xs font-semibold text-white cursor-pointer"
                >
                  {createMutation.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Créer'}
                </button>
              </form>
            ) : (
              <button
                onClick={() => setCreating(true)}
                className="w-full flex items-center gap-2 px-1.5 py-2 rounded text-sm text-zinc-400 hover:text-white hover:bg-zinc-800 transition-colors cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                Nouvelle liste…
              </button>
            )}
            {createMutation.isError && (
              <p className="px-1.5 pb-1 text-xs text-red-400">{createMutation.error.message}</p>
            )}
            {toggleMutation.isError && (
              <p className="px-1.5 pb-1 text-xs text-red-400">{toggleMutation.error.message}</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
