import { Link } from 'react-router';
import { Film } from 'lucide-react';
import type { CollectionSummary } from '@nasflix/shared';

/** Vignette d'une liste : mosaïque 2×2 des dernières affiches ajoutées, nom et nombre de titres. */
export function CollectionTile({ collection }: { collection: CollectionSummary }) {
  const slots = Array.from({ length: 4 }, (_, i) => collection.posterUrls[i] ?? null);

  return (
    <Link to={`/listes/${collection.id}`} className="group block">
      <div className="grid grid-cols-2 gap-0.5 aspect-square rounded-lg overflow-hidden bg-zinc-900 border border-zinc-800 transition-all duration-300 group-hover:border-zinc-600 group-hover:scale-[1.03]">
        {slots.map((url, i) =>
          url ? (
            <img key={i} src={url} alt="" className="h-full w-full object-cover" loading="lazy" />
          ) : (
            <div key={i} className="flex h-full w-full items-center justify-center bg-zinc-800/60">
              <Film className="w-5 h-5 text-zinc-700" />
            </div>
          ),
        )}
      </div>
      <div className="mt-2 px-0.5">
        <p className="font-semibold text-sm truncate group-hover:text-white text-zinc-200">{collection.name}</p>
        <p className="text-xs text-zinc-500 tabular-nums">
          {collection.itemCount} titre{collection.itemCount !== 1 ? 's' : ''}
        </p>
      </div>
    </Link>
  );
}
