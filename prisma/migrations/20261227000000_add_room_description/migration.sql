-- AlterTable: add optional room description for public detail and landlord management
ALTER TABLE "rooms" ADD COLUMN "description" TEXT;
