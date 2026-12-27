-- AlterTable
ALTER TABLE "properties"
  ADD COLUMN "latitude" DECIMAL(9,6),
  ADD COLUMN "longitude" DECIMAL(9,6);

-- Add CHECK constraints enforcing paired nullable coordinates and valid WGS84 ranges
ALTER TABLE "properties"
  ADD CONSTRAINT "properties_coordinates_pair_check"
  CHECK (("latitude" IS NULL) = ("longitude" IS NULL));

ALTER TABLE "properties"
  ADD CONSTRAINT "properties_latitude_range_check"
  CHECK ("latitude" IS NULL OR ("latitude" >= -90 AND "latitude" <= 90));

ALTER TABLE "properties"
  ADD CONSTRAINT "properties_longitude_range_check"
  CHECK ("longitude" IS NULL OR ("longitude" >= -180 AND "longitude" <= 180));

-- CreateIndex
CREATE INDEX "properties_latitude_longitude_idx" ON "properties"("latitude", "longitude");
