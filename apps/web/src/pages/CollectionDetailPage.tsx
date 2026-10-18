import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, Loader2, Pencil, Trash2, X } from 'lucide-react';
import { api } from '@/lib/api-client';
import { MediaBrowser } from '@/components/media/MediaBrowser';

export default function CollectionDetailPage() {
  const { id } = useParams();
  const collectionId = Number(id);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');

  const { data: collection, isLoading, isError } = useQuery({
    queryKey: ['collection', collectionId],
    queryFn: () => api.getCollection(collectionId),
    enabled: !!collectionId,
  });

  const renameMutation = useMutation({
    mutationFn: (n: string) => api.renameCollection(collectionId, n),
    onSuccess: () => {
      setEditing(false);
      queryClient.invalidateQueries({ queryKey: ['collections'] });
      queryClient.invalidateQueries({ queryKey: ['collection', collectionId] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () => api.deleteCollection(collectionId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['collections'] });
      queryClient.removeQueries({ queryKey: ['collection', collectionId] });
      navigate('/listes');
    },
  });

  const startEditing = () => {
    setName(collection?.name ?? '');
    renameMutation.reset();
    setEditing(true);
  };

  const submitRename = () => {
    const trimmed = name.trim();
    if (!trimmed || trimmed === collection?.name) { setEditing(false); return; }
    renameMutation.mutate(trimmed);
  };

  const handleDelete = () => {
    if (!collection) return;
    if (!confirm(`Supprimer la liste « ${collection.name} » ? Les films et séries ne sont pas supprimés.`)) return;
    deleteMutation.mutate();
  };

  if (isError) {
    return (
      <div className="px-4 md:px-8 py-20 text-center">
        <p className="text-zinc-500">Liste introuvable</p>
        <Link to="/listes" className="text-primary hover:underline mt-4 inline-block">Retour aux listes</Link>
      </div>
    );
  }

  const title = (
    <div className="flex items-center gap-3 min-w-0">
      <Link to="/listes" className="text-zinc-500 hover:text-white flex-shrink-0" title="Toutes les listes">
        <ArrowLeft className="w-5 h-5" />
      </Link>
      {editing ? (
        <div>
          <form onSubmit={(e) => { e.preventDefault(); submitRename(); }} className="flex items-center gap-2">
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Escape') setEditing(false); }}
              maxLength={60}
              className="h-10 w-64 rounded-lg bg-zinc-900 border border-zinc-700 px-3 text-xl font-bold text-white focus:outline-none focus:border-zinc-500"
            />
            <button type="submit" disabled={renameMutation.isPending} className="p-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-emerald-400 cursor-pointer" title="Valider">
              {renameMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
            </button>
            <button type="button" onClick={() => setEditing(false)} className="p-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-400 cursor-pointer" title="Annuler">
              <X className="w-4 h-4" />
            </button>
          </form>
          {renameMutation.isError && <p className="text-xs text-red-400 mt-1">{renameMutation.error.message}</p>}
        </div>
      ) : (
        <h1 className="text-3xl font-black tracking-tight truncate">{collection?.name ?? '…'}</h1>
      )}
    </div>
  );

  const headerActions = collection && !editing && (
    <>
      <button
        onClick={startEditing}
        className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm text-zinc-400 hover:text-white hover:bg-white/5 transition-colors cursor-pointer"
      >
        <Pencil className="w-3.5 h-3.5" />
        Renommer
      </button>
      <button
        onClick={handleDelete}
        disabled={deleteMutation.isPending}
        className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm text-zinc-400 hover:text-red-400 hover:bg-white/5 disabled:opacity-40 transition-colors cursor-pointer"
      >
        {deleteMutation.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
        Supprimer
      </button>
    </>
  );

  return (
    <MediaBrowser
      title={title}
      items={collection?.items ?? []}
      isLoading={isLoading}
      emptyMessage={collection?.items.length ? 'Aucun titre dans cette catégorie.' : 'Cette liste est vide. Ajoutez-y des titres depuis leur fiche.'}
      recentLabel="Ordre d'ajout"
      headerActions={headerActions}
    />
  );
}
