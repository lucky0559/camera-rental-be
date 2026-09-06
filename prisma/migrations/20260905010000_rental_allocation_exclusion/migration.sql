-- Database-native rental overlap protection.
-- Existing overlapping active rentals must be resolved before this migration is deployed.
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE "rental_allocations" (
    "id" TEXT NOT NULL,
    "rental_id" TEXT NOT NULL,
    "equipment_id" TEXT NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "rental_allocations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "rental_allocations_dates_check" CHECK ("start_date" <= "end_date")
);

INSERT INTO "rental_allocations" ("id", "rental_id", "equipment_id", "start_date", "end_date", "active")
SELECT r."id" || ':' || bi."equipment_id", r."id", bi."equipment_id", r."planned_start", r."planned_end",
       r."status" IN ('CONFIRMED', 'PICKED_UP', 'OVERDUE')
FROM "rentals" r
JOIN "booking_items" bi ON bi."booking_request_id" = r."booking_request_id";

CREATE INDEX "rental_allocations_rental_id_idx" ON "rental_allocations"("rental_id");
CREATE INDEX "rental_allocations_equipment_id_start_date_end_date_idx" ON "rental_allocations"("equipment_id", "start_date", "end_date");

ALTER TABLE "rental_allocations"
  ADD CONSTRAINT "rental_allocations_rental_id_fkey"
  FOREIGN KEY ("rental_id") REFERENCES "rentals"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "rental_allocations"
  ADD CONSTRAINT "rental_allocations_equipment_id_fkey"
  FOREIGN KEY ("equipment_id") REFERENCES "equipment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "rental_allocations"
  ADD CONSTRAINT "rental_allocations_no_active_overlap"
  EXCLUDE USING gist (
    "equipment_id" WITH =,
    daterange("start_date", "end_date" + 1, '[)') WITH &&
  ) WHERE ("active");
