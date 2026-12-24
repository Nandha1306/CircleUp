CREATE TABLE expense_ledgers (
  group_id uuid PRIMARY KEY,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  UNIQUE (group_id, currency)
);

CREATE TABLE expenses (
  id uuid PRIMARY KEY,
  group_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  payer_id uuid NOT NULL,
  description text NOT NULL CHECK (char_length(description) BETWEEN 1 AND 200),
  total_minor bigint NOT NULL CHECK (total_minor BETWEEN 1 AND 999999999999999999),
  currency text NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 16 AND 512),
  fingerprint text NOT NULL,
  FOREIGN KEY (group_id, currency) REFERENCES expense_ledgers(group_id, currency),
  UNIQUE (group_id, actor_id, idempotency_key)
);
CREATE INDEX expenses_group_page ON expenses(group_id, created_at DESC, id DESC);

CREATE TABLE expense_shares (
  expense_id uuid NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor BETWEEN 0 AND 999999999999999999),
  PRIMARY KEY (expense_id, user_id)
);

CREATE FUNCTION check_expense_shares() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  target uuid;
  expected bigint;
  actual numeric;
BEGIN
  IF TG_TABLE_NAME = 'expenses' THEN
    target := NEW.id;
  ELSIF TG_OP = 'DELETE' THEN
    target := OLD.expense_id;
  ELSE
    target := NEW.expense_id;
  END IF;
  SELECT total_minor INTO expected FROM expenses WHERE id = target;
  IF FOUND THEN
    SELECT COALESCE(sum(amount_minor), 0) INTO actual FROM expense_shares WHERE expense_id = target;
    IF actual <> expected THEN
      RAISE EXCEPTION 'Expense shares must equal total' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER expense_total_check
  AFTER INSERT OR UPDATE ON expenses DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_expense_shares();
CREATE CONSTRAINT TRIGGER expense_share_check
  AFTER INSERT OR UPDATE OR DELETE ON expense_shares DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_expense_shares();

CREATE TABLE expense_event_outbox (
  id uuid PRIMARY KEY,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid,
  lease_until timestamptz
);
CREATE INDEX expense_events_due ON expense_event_outbox(next_attempt_at) WHERE published_at IS NULL;

CREATE TABLE expense_policy (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL,
  revision integer NOT NULL DEFAULT 1
);
INSERT INTO expense_policy(singleton, enabled) VALUES (true, true);
