import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api-client';
import { useAuth } from '@/lib/auth';

/** Films vus par l'utilisateur (une seule requête partagée par toutes les cartes). */
export function useWatchedMediaIds(): Set<number> {
  const { cineClub } = useAuth();
  const { data } = useQuery({
    queryKey: ['watched', 'ids'],
    queryFn: () => api.getWatchedMediaIds(),
    enabled: !!cineClub,
    staleTime: 60_000,
  });
  return useMemo(() => new Set(data?.mediaIds ?? []), [data]);
}

/** État « vu » d'une fiche (film ou épisodes d'une série) + bascules. */
export function useMediaWatched(mediaId: number) {
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: ['watched', 'media', mediaId],
    queryFn: () => api.getMediaWatched(mediaId),
    enabled: Number.isFinite(mediaId),
  });

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['watched'] });

  const toggleMedia = useMutation({
    mutationFn: (watched: boolean) => api.setMediaWatched(mediaId, watched),
    onSuccess: invalidate,
  });

  const toggleEpisode = useMutation({
    mutationFn: ({ episodeId, watched }: { episodeId: number; watched: boolean }) => api.setEpisodeWatched(episodeId, watched),
    onSuccess: invalidate,
  });

  const episodeIds = useMemo(() => new Set(data?.episodeIds ?? []), [data]);

  return { watched: data?.watched ?? false, episodeIds, toggleMedia, toggleEpisode };
}
