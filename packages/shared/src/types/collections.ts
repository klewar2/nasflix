import type { MediaResponse } from './media';

/** Vignette d'une liste : nom, nombre de titres et jusqu'à 4 affiches (derniers ajouts). */
export interface CollectionSummary {
  id: number;
  name: string;
  itemCount: number;
  posterUrls: string[];
  /** Présent uniquement quand la liste est demandée pour un média (`?mediaId=`). */
  containsMedia?: boolean;
}

export type CollectionMediaItem = MediaResponse & { addedAt: string };

export interface CollectionDetailResponse {
  id: number;
  name: string;
  itemCount: number;
  /** Triés par date d'ajout décroissante. */
  items: CollectionMediaItem[];
}
