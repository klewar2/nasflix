import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, Plus } from 'lucide-react';
import { api } from '@/lib/api-client';
import { CollectionTile } from '@/components/media/CollectionTile';
import { Skeleton } from '@/components/ui/skeleton';

export default function CollectionsPage() {
  const queryClient = useQueryClient();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');

  const { data: collections, isLoading } = useQuery({
    queryKey: ['collections'],
    queryFn: () => api.getCollections(),
  });

  const createMutation = useMutation({
    mutationFn: (n: string) => api.createCollection(n),
    onSuccess: () => {
      setName('');
      setCreating(false);
      queryClient.invalidateQueries({ queryKey: ['collections'] });
    },
  });

  const submit = () => {
    const trimmed = name.trim();
    if (trimmed) createMutation.mutate(trimmed);
  };

  return (
    <div className="px-4 md:px-8 pt-8 pb-10">
      <div className="flex items-center justify-between gap-4 flex-wrap mb-6">
        <div className="flex items-center gap-3">
          <h1 className="text-3xl font-black tracking-tight">Listes</h1>
          {collections && (
            <span className="text-sm text-zinc-400 bg-zinc-800/80 border border-zinc-700/50 px-2.5 py-0.5 rounded-full tabular-nums">
              {collections.length}
            </span>
          )}
        </div>

        {creating ? (
          <form
            onSubmit={(e) => { e.preventDefault(); submit(); }}
            className="flex items-center gap-2"
          >
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Escape') { setCreating(false); setName(''); createMutation.reset(); } }}
              maxLength={60}
              placeholder="Nom de la liste"
              className="h-9 w-56 rounded-lg bg-zinc-900 border border-zinc-700 px-3 text-sm text-white placeholder:text-zinc-600 focus:outline-none focus:border-zinc-500"
            />
            <button
              type="submit"
              disabled={!name.trim() || createMutation.isPending}
              className="h-9 px-4 rounded-lg bg-[#e50914] hover:bg-red-700 disabled:opacity-40 text-sm font-semibold text-white transition-colors cursor-pointer"
            >
              {createMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Créer'}
            </button>
          </form>
        ) : (
          <button
            onClick={() => setCreating(true)}
            className="flex items-center gap-1.5 h-9 px-4 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-sm text-white transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Nouvelle liste
          </button>
        )}
      </div>

      {createMutation.isError && (
        <p className="text-xs text-red-400 mb-4 text-right">{createMutation.error.message}</p>
      )}

      {isLoading ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-5">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="aspect-square rounded-lg" />
          ))}
        </div>
      ) : !collections || collections.length === 0 ? (
        <div className="py-20 text-center">
          <p className="text-zinc-400">Aucune liste pour l'instant.</p>
          <p className="text-zinc-600 text-sm mt-1">
            Créez-en une ici, ou depuis la fiche d'un film ou d'une série avec le bouton « Listes ».
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-5">
          {collections.map((c) => (
            <CollectionTile key={c.id} collection={c} />
          ))}
        </div>
      )}
    </div>
  );
}
