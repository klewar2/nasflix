-- Purge des orphelins (médias/épisodes supprimés sans nettoyage du cache de sous-titres)
DELETE FROM "SubtitleCache" WHERE "mediaId" IS NOT NULL AND "mediaId" NOT IN (SELECT "id" FROM "Media");
DELETE FROM "SubtitleCache" WHERE "episodeId" IS NOT NULL AND "episodeId" NOT IN (SELECT "id" FROM "Episode");
DELETE FROM "SubtitleImageCache" WHERE "mediaId" IS NOT NULL AND "mediaId" NOT IN (SELECT "id" FROM "Media");
DELETE FROM "SubtitleImageCache" WHERE "episodeId" IS NOT NULL AND "episodeId" NOT IN (SELECT "id" FROM "Episode");

-- AddForeignKey
ALTER TABLE "SubtitleCache" ADD CONSTRAINT "SubtitleCache_mediaId_fkey" FOREIGN KEY ("mediaId") REFERENCES "Media"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SubtitleCache" ADD CONSTRAINT "SubtitleCache_episodeId_fkey" FOREIGN KEY ("episodeId") REFERENCES "Episode"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SubtitleImageCache" ADD CONSTRAINT "SubtitleImageCache_mediaId_fkey" FOREIGN KEY ("mediaId") REFERENCES "Media"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SubtitleImageCache" ADD CONSTRAINT "SubtitleImageCache_episodeId_fkey" FOREIGN KEY ("episodeId") REFERENCES "Episode"("id") ON DELETE CASCADE ON UPDATE CASCADE;
