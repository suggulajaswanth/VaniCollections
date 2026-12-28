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
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS orders_created_at_idx ON orders (created_at DESC);
