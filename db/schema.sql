-- Twiggy Genie Database Schema (PostgreSQL / Neon)
-- Idempotent DDL matching PRD §3. No circular FK between orders and order_confirmations.

CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY,
  email text UNIQUE,
  password_hash text,
  address text,
  city text NOT NULL CHECK (city IN ('Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune')),
  lat double precision,
  lng double precision,
  diet text NOT NULL CHECK (diet IN ('veg', 'jain', 'eggetarian', 'nonveg')),
  allergens text[] NOT NULL DEFAULT '{}',
  default_budget integer CHECK (default_budget > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS user_tokens (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS restaurants (
  id text PRIMARY KEY,
  name text NOT NULL,
  city text NOT NULL,
  cuisine text NOT NULL,
  description text NOT NULL,
  lat double precision NOT NULL,
  lng double precision NOT NULL,
  rating numeric(2,1) NOT NULL CHECK (rating BETWEEN 0 AND 5),
  open_hours text NOT NULL,
  is_open boolean NOT NULL,
  price_band smallint NOT NULL CHECK (price_band BETWEEN 1 AND 4)
);

CREATE TABLE IF NOT EXISTS dishes (
  id text PRIMARY KEY,
  restaurant_id text NOT NULL REFERENCES restaurants(id),
  name text NOT NULL,
  veg_type text NOT NULL CHECK (veg_type IN ('veg', 'egg', 'nonveg')),
  jain_friendly boolean NOT NULL,
  spice_level smallint NOT NULL CHECK (spice_level BETWEEN 0 AND 5),
  allergens text[] NOT NULL DEFAULT '{}',
  price integer NOT NULL CHECK (price > 0),
  prep_minutes smallint NOT NULL CHECK (prep_minutes >= 0),
  rating numeric(2,1) NOT NULL CHECK (rating BETWEEN 0 AND 5)
);

CREATE TABLE IF NOT EXISTS carts (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL UNIQUE REFERENCES users(id),
  restaurant_id text NOT NULL REFERENCES restaurants(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cart_items (
  cart_id uuid NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
  dish_id text NOT NULL REFERENCES dishes(id),
  quantity integer NOT NULL CHECK (quantity >= 1),
  unit_price integer NOT NULL CHECK (unit_price > 0),
  PRIMARY KEY (cart_id, dish_id)
);

CREATE TABLE IF NOT EXISTS order_confirmations (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  cart_snapshot_hash text NOT NULL,
  total_price integer NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  order_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS orders (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  restaurant_id text NOT NULL REFERENCES restaurants(id),
  confirmation_id uuid NOT NULL UNIQUE REFERENCES order_confirmations(id),
  status text NOT NULL CHECK (status IN ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED')),
  total_price integer NOT NULL CHECK (total_price > 0),
  eta_minutes integer NOT NULL CHECK (eta_minutes >= 0),
  placed_at timestamptz NOT NULL DEFAULT now(),
  cancelled_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS order_items (
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  dish_id text NOT NULL REFERENCES dishes(id),
  quantity integer NOT NULL CHECK (quantity >= 1),
  unit_price integer NOT NULL CHECK (unit_price > 0),
  PRIMARY KEY (order_id, dish_id)
);

CREATE TABLE IF NOT EXISTS genie_conversations (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  turn_count integer NOT NULL DEFAULT 0,
  pending_confirmation_id uuid,
  pending_preview_turn integer,
  pending_high_value boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS genie_messages (
  id uuid PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES genie_conversations(id) ON DELETE CASCADE,
  turn_index integer NOT NULL,
  role text NOT NULL CHECK (role IN ('user', 'assistant')),
  content text NOT NULL,
  tool_trace_json jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Indexes (PRD §3)
CREATE INDEX IF NOT EXISTS idx_restaurants_city_open_cuisine_rating
  ON restaurants (city, is_open, cuisine, rating);

CREATE INDEX IF NOT EXISTS idx_dishes_restaurant_filters
  ON dishes (restaurant_id, veg_type, jain_friendly, price, spice_level);

CREATE INDEX IF NOT EXISTS idx_dishes_allergens_gin
  ON dishes USING GIN (allergens);

CREATE INDEX IF NOT EXISTS idx_order_confirmations_user_expires
  ON order_confirmations (user_id, expires_at);

CREATE INDEX IF NOT EXISTS idx_orders_user_placed_at
  ON orders (user_id, placed_at DESC);

CREATE INDEX IF NOT EXISTS idx_genie_conversations_user_updated
  ON genie_conversations (user_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_genie_messages_conversation_turn
  ON genie_messages (conversation_id, turn_index);
