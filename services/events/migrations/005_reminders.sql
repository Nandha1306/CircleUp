CREATE TABLE event_reminder_schedule (
  event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  reminder_minutes integer NOT NULL CHECK (reminder_minutes >= 0),
  group_id uuid NOT NULL,
  due_at timestamptz NOT NULL,
  occurrence_id uuid NOT NULL DEFAULT gen_random_uuid(),
  transferred_at timestamptz,
  PRIMARY KEY (event_id, reminder_minutes),
  UNIQUE (occurrence_id)
);

CREATE INDEX event_reminder_schedule_due ON event_reminder_schedule(due_at,event_id,reminder_minutes)
  WHERE transferred_at IS NULL;

INSERT INTO event_reminder_schedule(event_id,reminder_minutes,group_id,due_at)
SELECT e.id, reminder.minutes, e.group_id, e.starts_at - reminder.minutes * interval '1 minute'
FROM events e CROSS JOIN LATERAL unnest(e.reminder_minutes) AS reminder(minutes)
WHERE e.starts_at > now()
ON CONFLICT (event_id,reminder_minutes) DO NOTHING;
