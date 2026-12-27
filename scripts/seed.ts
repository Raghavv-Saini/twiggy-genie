import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { DishRow, RestaurantRow } from '../src/contracts/types.js';
import { closePool, getPool } from '../src/db/pool.js';
import { hashPassword } from '../src/services/auth.service.js';

const RESTAURANTS_BATCH_SIZE = 100;
const DISHES_BATCH_SIZE = 250;

const DEMO_USERS = [
  {
    email: 'demo.veg@twiggy.dev',
    password: 'TwiggyDemo123!',
    city: 'Bengaluru',
    diet: 'veg',
    allergens: ['peanut'],
    default_budget: 600,
    address: 'Indiranagar, Bengaluru',
  },
  {
    email: 'demo.jain@twiggy.dev',
    password: 'TwiggyDemo123!',
    city: 'Mumbai',
    diet: 'jain',
    allergens: ['dairy'],
    default_budget: 800,
    address: 'Bandra West, Mumbai',
  },
] as const;

async function main(): Promise<void> {
  const force = process.argv.includes('--force');
  const pool = getPool();

  if (!force) {
    const check = await pool.query<{
      restaurants: string;
      dishes: string;
      demo_users: string;
    }>(
      `SELECT
         (SELECT COUNT(*)::text FROM restaurants) AS restaurants,
         (SELECT COUNT(*)::text FROM dishes) AS dishes,
         (SELECT COUNT(*)::text FROM users WHERE email = ANY($1::text[])) AS demo_users`,
      [DEMO_USERS.map((u) => u.email)],
    );
    const row = check.rows[0];
    const restaurantsCount = Number(row?.restaurants ?? 0);
    const dishesCount = Number(row?.dishes ?? 0);
    const demoUsersCount = Number(row?.demo_users ?? 0);

    if (restaurantsCount >= 120 && dishesCount >= 3000 && demoUsersCount >= 2) {
      console.log(
        `Seed already populated (restaurants=${restaurantsCount} dishes=${dishesCount} demo_users=${demoUsersCount}); skipping.`,
      );
      await closePool();
      return;
    }
  }

  const dataDir = resolve(process.cwd(), 'data/twiggy_genie_v1');
  const restaurantsRaw = await readFile(resolve(dataDir, 'restaurants.json'), 'utf8');
  const dishesRaw = await readFile(resolve(dataDir, 'dishes.json'), 'utf8');

  const restaurants = JSON.parse(restaurantsRaw) as RestaurantRow[];
  const dishes = JSON.parse(dishesRaw) as DishRow[];

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    for (let i = 0; i < restaurants.length; i += RESTAURANTS_BATCH_SIZE) {
      const batch = restaurants.slice(i, i + RESTAURANTS_BATCH_SIZE);
      const values: unknown[] = [];
      const placeholders = batch.map((r, idx) => {
        const base = idx * 11;
        values.push(
          r.id,
          r.name,
          r.city,
          r.cuisine,
          r.description,
          r.lat,
          r.lng,
          r.rating,
          r.open_hours,
          r.is_open,
          r.price_band,
        );
        return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11})`;
      });

      await client.query(
        `INSERT INTO restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
         VALUES ${placeholders.join(', ')}
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name,
           city = EXCLUDED.city,
           cuisine = EXCLUDED.cuisine,
           description = EXCLUDED.description,
           lat = EXCLUDED.lat,
           lng = EXCLUDED.lng,
           rating = EXCLUDED.rating,
           open_hours = EXCLUDED.open_hours,
           is_open = EXCLUDED.is_open,
           price_band = EXCLUDED.price_band`,
        values,
      );
    }

    for (let i = 0; i < dishes.length; i += DISHES_BATCH_SIZE) {
      const batch = dishes.slice(i, i + DISHES_BATCH_SIZE);
      const values: unknown[] = [];
      const placeholders = batch.map((d, idx) => {
        const base = idx * 10;
        values.push(
          d.id,
          d.restaurant_id,
          d.name,
          d.veg_type,
          d.jain_friendly,
          d.spice_level,
          d.allergens,
          d.price,
          d.prep_minutes,
          d.rating,
        );
        return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}::text[], $${base + 8}, $${base + 9}, $${base + 10})`;
      });

      await client.query(
        `INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating)
         VALUES ${placeholders.join(', ')}
         ON CONFLICT (id) DO UPDATE SET
           restaurant_id = EXCLUDED.restaurant_id,
           name = EXCLUDED.name,
           veg_type = EXCLUDED.veg_type,
           jain_friendly = EXCLUDED.jain_friendly,
           spice_level = EXCLUDED.spice_level,
           allergens = EXCLUDED.allergens,
           price = EXCLUDED.price,
           prep_minutes = EXCLUDED.prep_minutes,
           rating = EXCLUDED.rating`,
        values,
      );
    }

    for (const demoUser of DEMO_USERS) {
      const passwordHash = await hashPassword(demoUser.password);
      await client.query(
        `INSERT INTO users (id, email, password_hash, address, city, lat, lng, diet, allergens, default_budget)
         VALUES ($1, $2, $3, $4, $5, NULL, NULL, $6, $7::text[], $8)
         ON CONFLICT (email) DO UPDATE SET
           password_hash = EXCLUDED.password_hash,
           address = EXCLUDED.address,
           city = EXCLUDED.city,
           diet = EXCLUDED.diet,
           allergens = EXCLUDED.allergens,
           default_budget = EXCLUDED.default_budget`,
        [
          randomUUID(),
          demoUser.email,
          passwordHash,
          demoUser.address,
          demoUser.city,
          demoUser.diet,
          demoUser.allergens,
          demoUser.default_budget,
        ],
      );
    }

    const rCount = await client.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM restaurants');
    const dCount = await client.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM dishes');

    await client.query('COMMIT');

    console.log(`restaurants=${rCount.rows[0]?.count ?? 0} dishes=${dCount.rows[0]?.count ?? 0}`);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
    await closePool();
  }
}

main().catch((err: unknown) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
