DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "Shift"
    WHERE "closedAt" IS NULL
    GROUP BY "closedAt"
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Cannot enforce one active shift while multiple shifts are open; close or reconcile them before retrying this migration.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "Shift"
    WHERE "openingNote" ~ '^Opening cash: [0-9]+([.][0-9]{1,2})? EGP$'
      AND ROUND((regexp_match("openingNote", '^Opening cash: ([0-9]+([.][0-9]{1,2})?) EGP$'))[1]::numeric * 100) > 2000000000
  ) THEN
    RAISE EXCEPTION 'An existing opening cash note exceeds the supported amount; review it before retrying this migration.';
  END IF;
END $$;

ALTER TABLE "Shift"
  ADD COLUMN "openingCashMinor" INTEGER NOT NULL DEFAULT 0;

UPDATE "Shift"
SET "openingCashMinor" = ROUND(
  (regexp_match("openingNote", '^Opening cash: ([0-9]+([.][0-9]{1,2})?) EGP$'))[1]::numeric * 100
)::integer
WHERE "openingNote" ~ '^Opening cash: [0-9]+([.][0-9]{1,2})? EGP$';

CREATE UNIQUE INDEX "Shift_one_active_unique_idx"
  ON "Shift" ((1))
  WHERE "closedAt" IS NULL;
