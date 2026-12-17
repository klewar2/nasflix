-- Les .sup (PGS) quittent Postgres : ils restent sur le NAS, la table ne garde que leur emplacement.
-- TRUNCATE (et non DELETE) rend immédiatement l'espace disque des ~200 Mo de bytea.
-- Les pistes déjà extraites le seront de nouveau (sur le NAS) au prochain choix sur la TV.
TRUNCATE TABLE "SubtitleImageCache";

ALTER TABLE "SubtitleImageCache" DROP COLUMN "data",
ADD COLUMN "nasFilePath" TEXT NOT NULL,
ADD COLUMN "sizeBytes" INTEGER NOT NULL;
