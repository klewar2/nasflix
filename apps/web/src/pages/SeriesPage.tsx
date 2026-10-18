import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api-client';
import { MediaBrowser } from '@/components/media/MediaBrowser';

export default function SeriesPage() {
  const { data, isLoading } = useQuery({
    queryKey: ['media', 'series', 'all'],
    queryFn: () => api.getMedia({ type: 'SERIES', limit: 500 }),
  });

  return (
    <MediaBrowser
      title="Séries"
      items={data?.data ?? []}
      isLoading={isLoading}
      emptyMessage="Aucune série dans cette catégorie."
    />
  );
}
