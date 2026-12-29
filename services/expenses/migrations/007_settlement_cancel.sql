ALTER TABLE expense_settlements
  ADD COLUMN closed_at timestamptz(3),
  ADD COLUMN closed_by uuid,
  ADD COLUMN region text,
  ADD COLUMN organization_id uuid;

ALTER TABLE expense_settlements
  DROP CONSTRAINT expense_settlements_status_check,
  DROP CONSTRAINT expense_settlements_check1,
  ADD CONSTRAINT expense_settlements_status_check
    CHECK (status IN ('pending', 'confirmed', 'cancelled', 'rejected')),
  ADD CONSTRAINT expense_settlements_check1 CHECK (
    (status = 'pending' AND confirmed_at IS NULL AND closed_at IS NULL AND closed_by IS NULL) OR
    (status = 'confirmed' AND confirmed_at IS NOT NULL AND closed_at IS NULL AND closed_by IS NULL) OR
    (status IN ('cancelled', 'rejected') AND confirmed_at IS NULL AND closed_at IS NOT NULL AND closed_by IS NOT NULL)
  );
