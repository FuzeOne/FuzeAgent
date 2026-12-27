-- Add the columns consumed by TaskExecutionEngine's task_iterations queries.
-- Preserve legacy records: their execution step and payloads were not recorded,
-- so use the generic iteration step, an empty input object, and NULL output,
-- success, and error values where the old schema has no equivalent data.

BEGIN;

ALTER TABLE task_iterations
    ADD COLUMN IF NOT EXISTS step VARCHAR(50),
    ADD COLUMN IF NOT EXISTS started_at TIMESTAMP WITHOUT TIME ZONE,
    ADD COLUMN IF NOT EXISTS input_data JSONB,
    ADD COLUMN IF NOT EXISTS output_data JSONB,
    ADD COLUMN IF NOT EXISTS success BOOLEAN,
    ADD COLUMN IF NOT EXISTS error_message TEXT;

UPDATE task_iterations
SET step = 'execute_iteration'
WHERE step IS NULL;

UPDATE task_iterations
SET started_at = COALESCE(created_at, NOW())
WHERE started_at IS NULL;

UPDATE task_iterations
SET input_data = '{}'::jsonb
WHERE input_data IS NULL;

ALTER TABLE task_iterations
    ALTER COLUMN step SET DEFAULT 'execute_iteration',
    ALTER COLUMN step SET NOT NULL,
    ALTER COLUMN started_at SET DEFAULT NOW(),
    ALTER COLUMN started_at SET NOT NULL,
    ALTER COLUMN input_data SET DEFAULT '{}'::jsonb,
    ALTER COLUMN input_data SET NOT NULL;

COMMIT;
