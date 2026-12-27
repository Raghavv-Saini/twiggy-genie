import { AppError } from '../contracts/errors.js';
import { updateProfileSchema } from '../contracts/schemas.js';
import type { PublicUser, UserRow } from '../contracts/types.js';
import { getPool } from '../db/pool.js';
import { isUuid, normalizeAllergens, normalizeCity } from '../domain/normalize.js';
import { toPublicUser, zodErrorToAppError } from './auth.service.js';

const USER_SELECT_COLUMNS =
  'id, email, password_hash, address, city, lat, lng, diet, allergens, default_budget, created_at';

function stringArraysEqualAsSet(a: string[], b: string[]): boolean {
  const sortedA = [...new Set(a)].sort();
  const sortedB = [...new Set(b)].sort();
  if (sortedA.length !== sortedB.length) {
    return false;
  }
  for (let i = 0; i < sortedA.length; i += 1) {
    if (sortedA[i] !== sortedB[i]) {
      return false;
    }
  }
  return true;
}

export async function getProfile(userId: string): Promise<PublicUser> {
  if (!isUuid(userId)) {
    throw new AppError('NOT_FOUND', 'User not found.');
  }

  const pool = getPool();
  const result = await pool.query<UserRow>(
    `SELECT ${USER_SELECT_COLUMNS}
     FROM users
     WHERE id = $1`,
    [userId],
  );

  const userRow = result.rows[0];
  if (!userRow) {
    throw new AppError('NOT_FOUND', 'User not found.');
  }

  return toPublicUser(userRow);
}

export async function updateProfile(userId: string, input: unknown): Promise<PublicUser> {
  if (!isUuid(userId)) {
    throw new AppError('NOT_FOUND', 'User not found.');
  }

  const parsedResult = updateProfileSchema.safeParse(input);
  if (!parsedResult.success) {
    throw zodErrorToAppError(parsedResult.error);
  }
  const parsed = parsedResult.data;

  const normalizedCity = parsed.city !== undefined ? normalizeCity(parsed.city) : undefined;
  const normalizedAllergens =
    parsed.allergens !== undefined ? normalizeAllergens(parsed.allergens) : undefined;

  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const existingResult = await client.query<UserRow>(
      `SELECT ${USER_SELECT_COLUMNS}
       FROM users
       WHERE id = $1
       FOR UPDATE`,
      [userId],
    );

    const existing = existingResult.rows[0];
    if (!existing) {
      await client.query('ROLLBACK');
      throw new AppError('NOT_FOUND', 'User not found.');
    }

    const nextAddress = parsed.address !== undefined ? parsed.address : existing.address;
    const nextCity = normalizedCity !== undefined ? normalizedCity : existing.city;
    const nextLat = parsed.lat !== undefined ? parsed.lat : existing.lat;
    const nextLng = parsed.lng !== undefined ? parsed.lng : existing.lng;
    const nextDiet = parsed.diet !== undefined ? parsed.diet : existing.diet;
    const nextAllergens =
      normalizedAllergens !== undefined ? normalizedAllergens : existing.allergens;
    const nextDefaultBudget =
      parsed.default_budget !== undefined ? parsed.default_budget : existing.default_budget;

    const dietChanged = nextDiet !== existing.diet;
    const cityChanged = nextCity !== existing.city;
    const allergensChanged = !stringArraysEqualAsSet(existing.allergens, nextAllergens);

    const updatedResult = await client.query<UserRow>(
      `UPDATE users
       SET address = $2,
           city = $3,
           lat = $4,
           lng = $5,
           diet = $6,
           allergens = $7,
           default_budget = $8
       WHERE id = $1
       RETURNING ${USER_SELECT_COLUMNS}`,
      [
        userId,
        nextAddress,
        nextCity,
        nextLat,
        nextLng,
        nextDiet,
        nextAllergens,
        nextDefaultBudget,
      ],
    );

    const updatedRow = updatedResult.rows[0];
    if (!updatedRow) {
      throw new Error('Failed to update user profile.');
    }

    if (dietChanged || allergensChanged || cityChanged) {
      await client.query(
        `UPDATE order_confirmations
         SET expires_at = now() - interval '1 second'
         WHERE user_id = $1
           AND used_at IS NULL
           AND expires_at > now()`,
        [userId],
      );
    }

    if (cityChanged) {
      await client.query(`DELETE FROM carts WHERE user_id = $1`, [userId]);
    }

    await client.query('COMMIT');

    return toPublicUser(updatedRow);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
