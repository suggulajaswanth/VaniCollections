CREATE TABLE IF NOT EXISTS orders (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  receiver_name TEXT NOT NULL,
  receiver_city TEXT NOT NULL,
  receiver_pin VARCHAR(6) NOT NULL,
  receiver_address TEXT NOT NULL,
  receiver_mobile VARCHAR(16) NOT NULL,
  receiver_state TEXT NOT NULL,
  saree_photos JSONB NOT NULL CHECK (jsonb_typeof(saree_photos) = 'array'),
  payment_screenshot TEXT NOT NULL,
  customer_edit_code_hash TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  tracking_id TEXT,
  package_weight NUMERIC(10, 2) CHECK (package_weight IS NULL OR package_weight > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending'
  CHECK (status IN ('pending', 'approved', 'rejected'));

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS customer_edit_code_hash TEXT;

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS tracking_id TEXT,
  ADD COLUMN IF NOT EXISTS package_weight NUMERIC(10, 2)
  CHECK (package_weight IS NULL OR package_weight > 0);

CREATE INDEX IF NOT EXISTS orders_created_at_idx ON orders (created_at DESC);
