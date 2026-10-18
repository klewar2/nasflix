/** Statut « vu » (propre à l'utilisateur) d'une fiche : film vu, ou épisodes vus d'une série. */
export interface MediaWatchedResponse {
  watched: boolean;
  watchedAt: string | null;
  episodeIds: number[];
}
