-- AlterTable: allow optional meter reading photo for routine monthly readings
ALTER TABLE "meter_readings" ALTER COLUMN "photo_url" DROP NOT NULL;
