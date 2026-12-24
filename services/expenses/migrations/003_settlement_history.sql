CREATE INDEX expense_settlements_history ON expense_settlements(group_id, created_at DESC, id DESC);
