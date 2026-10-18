import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api-client';
import { MediaBrowser } from '@/components/media/MediaBrowser';

export default function FilmsPage() {
  const { data, isLoading } = useQuery({
    queryKey: ['media', 'films', 'all'],
    queryFn: () => api.getMedia({ type: 'MOVIE', limit: 500 }),
  });

  return (
    <MediaBrowser
      title="Films"
      items={data?.data ?? []}
      isLoading={isLoading}
      emptyMessage="Aucun film dans cette catégorie."
    />
  );
}
