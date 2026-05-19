-- ==========================================================
-- Real-time Orders DB Setup
-- Run this once against your PostgreSQL database
-- ==========================================================

-- 1. Create the orders table
CREATE TABLE IF NOT EXISTS orders (
    id            SERIAL PRIMARY KEY,
    customer_name VARCHAR(255)  NOT NULL,
    product_name  VARCHAR(255)  NOT NULL,
    status        VARCHAR(50)   NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'shipped', 'delivered')),
    updated_at    TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- 2. Create the notify function
--    Fires on INSERT, UPDATE, DELETE and sends a JSON payload
--    via NOTIFY on the 'orders_changed' channel.
--    The backend is LISTENing on this channel.
CREATE OR REPLACE FUNCTION notify_orders_change()
RETURNS TRIGGER AS $$
DECLARE
    payload JSON;
    record_data JSON;
BEGIN
    -- Build the record payload depending on operation type
    IF TG_OP = 'DELETE' THEN
        record_data := row_to_json(OLD);
    ELSE
        record_data := row_to_json(NEW);
    END IF;

    -- Construct full payload with metadata
    payload := json_build_object(
        'operation', TG_OP,       -- INSERT | UPDATE | DELETE
        'table',     TG_TABLE_NAME,
        'data',      record_data,
        'timestamp', NOW()
    );

    -- Fire the notification (max payload ~8KB — well within our needs)
    PERFORM pg_notify('orders_changed', payload::TEXT);

    -- Return appropriate record
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    ELSE
        RETURN NEW;
    END IF;
END;
$$ LANGUAGE plpgsql;

-- 3. Attach the trigger to the orders table
--    Fires AFTER any INSERT, UPDATE, or DELETE — row level
DROP TRIGGER IF EXISTS orders_change_trigger ON orders;
CREATE TRIGGER orders_change_trigger
    AFTER INSERT OR UPDATE OR DELETE ON orders
    FOR EACH ROW
    EXECUTE FUNCTION notify_orders_change();

-- 4. Seed some sample data so the UI isn't empty on first load
INSERT INTO orders (customer_name, product_name, status) VALUES
    ('Arjun Mehta',   'Wireless Headphones', 'pending'),
    ('Priya Sharma',  'Mechanical Keyboard',  'shipped'),
    ('Rahul Nair',    'USB-C Hub',            'delivered'),
    ('Sneha Patil',   'Monitor Stand',        'pending'),
    ('Vikram Iyer',   'Laptop Cooling Pad',   'shipped')
ON CONFLICT DO NOTHING;

-- Verify setup
SELECT 'Setup complete! Trigger attached to orders table.' AS status;
SELECT id, customer_name, product_name, status, updated_at FROM orders ORDER BY id;
