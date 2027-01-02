CREATE UNIQUE INDEX "uq_contracts_renewed_from_id"
ON "contracts" ("renewed_from_id")
WHERE "renewed_from_id" IS NOT NULL;
