import { z } from 'zod';
import { getPool } from '../db/pool.js';
import { AppError } from '../contracts/errors.js';
import {
  getMenuInputSchema,
  searchRestaurantsInputSchema,
} from '../contracts/schemas.js';
import type {
  City,
  Diet,
  DishSummary,
  GetMenuData,
  RestaurantInfo,
  RestaurantSummary,
  SearchRestaurantsData,
  UserRow,
  VegType,
} from '../contracts/types.js';
import {
  dishEtaMinutes,
  haversineKm,
  isLongEta,
  resolveUserCoordinates,
  restaurantEtaMinutes,
  travelMinutes,
} from '../domain/eta.js';
import { evaluateDishEligibility } from '../domain/guardrails.js';
import { normalizeAllergens } from '../domain/normalize.js';

function parseInput<T>(schema: z.ZodType<T>, rawInput: unknown): T {
  const parsed = schema.safeParse(rawInput);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new AppError(
      'INVALID_ARGUMENTS',
      first ? `${first.path.join('.') || 'input'}: ${first.message}` : 'Invalid input arguments.',
      {
        field: first?.path.join('.') || undefined,
        reason: first?.message || 'validation_failed',
        expected: first?.code,
      },
    );
  }
  return parsed.data;
}

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

function dietConditionSql(diet: Diet, alias: string): string | null {
  switch (diet) {
    case 'jain':
      return `${alias}.veg_type = 'veg' AND ${alias}.jain_friendly = true`;
    case 'veg':
      return `${alias}.veg_type = 'veg'`;
    case 'eggetarian':
      return `${alias}.veg_type IN ('veg', 'egg')`;
    case 'nonveg':
      return null;
  }
}

interface MatchingDishDbItem {
  dish_id: string;
  name: string;
  price: number | string;
  rating: number | string;
}

interface SearchRestaurantDbRow {
  id: string;
  name: string;
  city: City;
  cuisine: string;
  lat: number | string;
  lng: number | string;
  rating: number | string;
  open_hours: string;
  is_open: boolean;
  price_band: number | string;
  min_prep_minutes: number | string;
  matching_dish_count: number | string;
  matching_dishes: MatchingDishDbItem[] | null;
}

export async function searchRestaurants(
  user: UserRow,
  rawInput: unknown = {},
): Promise<SearchRestaurantsData> {
  const input = parseInput(searchRestaurantsInputSchema, rawInput);

  const conditions: string[] = [];
  const params: unknown[] = [];

  const pushParam = (value: unknown): string => {
    params.push(value);
    return `$${params.length}`;
  };

  // Auto-scope to user's city
  conditions.push(`r.city = ${pushParam(user.city)}`);

  // open_only defaults to true
  if (input.open_only) {
    conditions.push('r.is_open = true');
  }

  // Auto-scope to user's diet
  const dietClause = dietConditionSql(user.diet, 'd');
  if (dietClause !== null) {
    conditions.push(dietClause);
  }

  // Optional veg boolean filter (REST & MCP)
  if (input.veg === true) {
    conditions.push(`d.veg_type = 'veg'`);
  }

  // Exclude dishes overlapping user's normalized allergens
  const userAllergens = normalizeAllergens(user.allergens);
  if (userAllergens.length > 0) {
    const allergenParam = pushParam(userAllergens);
    conditions.push(`NOT (d.allergens && ${allergenParam}::text[])`);
  }

  // Cuisine case-insensitive substring match
  if (input.cuisine !== undefined) {
    const cuisineParam = pushParam(`%${escapeLikePattern(input.cuisine)}%`);
    conditions.push(`r.cuisine ILIKE ${cuisineParam} ESCAPE '\\'`);
  }

  // Query case-insensitive substring match across restaurant name, cuisine, or dish name
  if (input.query !== undefined) {
    const queryParam = pushParam(`%${escapeLikePattern(input.query)}%`);
    conditions.push(
      `(r.name ILIKE ${queryParam} ESCAPE '\\' OR r.cuisine ILIKE ${queryParam} ESCAPE '\\' OR d.name ILIKE ${queryParam} ESCAPE '\\')`,
    );
  }

  if (input.max_price !== undefined) {
    conditions.push(`d.price <= ${pushParam(input.max_price)}`);
  }

  if (input.min_rating !== undefined) {
    conditions.push(`r.rating >= ${pushParam(input.min_rating)}`);
  }

  if (input.min_spice !== undefined) {
    conditions.push(`d.spice_level >= ${pushParam(input.min_spice)}`);
  }

  if (input.max_spice !== undefined) {
    conditions.push(`d.spice_level <= ${pushParam(input.max_spice)}`);
  }

  // NEVER select restaurants.description (D19)
  const sql = `
    WITH filtered_dishes AS (
      SELECT
        r.id AS restaurant_id,
        r.name AS restaurant_name,
        r.city,
        r.cuisine,
        r.lat,
        r.lng,
        r.rating AS restaurant_rating,
        r.open_hours,
        r.is_open,
        r.price_band,
        d.id AS dish_id,
        d.name AS dish_name,
        d.price,
        d.rating AS dish_rating,
        d.prep_minutes,
        ROW_NUMBER() OVER (
          PARTITION BY r.id
          ORDER BY d.rating DESC, d.price ASC, d.id ASC
        ) AS dish_rank
      FROM restaurants r
      INNER JOIN dishes d ON d.restaurant_id = r.id
      WHERE ${conditions.join(' AND ')}
    )
    SELECT
      restaurant_id AS id,
      restaurant_name AS name,
      city,
      cuisine,
      lat,
      lng,
      restaurant_rating AS rating,
      open_hours,
      is_open,
      price_band,
      MIN(prep_minutes) AS min_prep_minutes,
      COUNT(dish_id)::int AS matching_dish_count,
      COALESCE(
        JSON_AGG(
          JSON_BUILD_OBJECT(
            'dish_id', dish_id,
            'name', dish_name,
            'price', price,
            'rating', dish_rating
          )
          ORDER BY dish_rank ASC
        ) FILTER (WHERE dish_rank <= 3),
        '[]'::json
      ) AS matching_dishes
    FROM filtered_dishes
    GROUP BY
      restaurant_id,
      restaurant_name,
      city,
      cuisine,
      lat,
      lng,
      restaurant_rating,
      open_hours,
      is_open,
      price_band
    HAVING COUNT(dish_id) > 0
  `;

  const result = await getPool().query<SearchRestaurantDbRow>(sql, params);
  const userCoords = resolveUserCoordinates(user);

  const restaurants: RestaurantSummary[] = [];
  for (const row of result.rows) {
    const distanceKm = haversineKm(userCoords, {
      lat: Number(row.lat),
      lng: Number(row.lng),
    });
    const travelMins = travelMinutes(distanceKm);
    const eta = restaurantEtaMinutes([Number(row.min_prep_minutes)], travelMins);

    if (input.max_eta !== undefined && eta > input.max_eta) {
      continue;
    }

    const matchingDishes = (row.matching_dishes ?? []).map((dish) => ({
      dish_id: dish.dish_id,
      name: dish.name,
      price: Number(dish.price),
      rating: Number(dish.rating),
    }));

    restaurants.push({
      id: row.id,
      name: row.name,
      city: row.city,
      cuisine: row.cuisine,
      rating: Number(row.rating),
      price_band: Number(row.price_band),
      open_hours: row.open_hours,
      is_open: Boolean(row.is_open),
      eta_minutes: eta,
      long_eta_flag: isLongEta(eta),
      matching_dish_count: Number(row.matching_dish_count),
      matching_dishes: matchingDishes,
    });
  }

  restaurants.sort((a, b) => {
    if (b.rating !== a.rating) {
      return b.rating - a.rating;
    }
    if (a.eta_minutes !== b.eta_minutes) {
      return a.eta_minutes - b.eta_minutes;
    }
    return a.id.localeCompare(b.id);
  });

  return {
    restaurants: restaurants.slice(0, input.limit),
  };
}

interface MenuRestaurantDbRow {
  id: string;
  name: string;
  city: City;
  cuisine: string;
  lat: number | string;
  lng: number | string;
  rating: number | string;
  open_hours: string;
  is_open: boolean;
}

interface MenuDishDbRow {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number | string;
  allergens: string[];
  price: number | string;
  prep_minutes: number | string;
  rating: number | string;
}

export async function getMenu(
  user: UserRow,
  rawInput: unknown,
): Promise<GetMenuData> {
  const input = parseInput(getMenuInputSchema, rawInput);
  const pool = getPool();

  // NEVER select restaurants.description (D19)
  const restaurantRes = await pool.query<MenuRestaurantDbRow>(
    `
      SELECT id, name, city, cuisine, lat, lng, rating, open_hours, is_open
      FROM restaurants
      WHERE id = $1
    `,
    [input.restaurant_id],
  );

  const restaurantRow = restaurantRes.rows[0];
  if (restaurantRow === undefined) {
    throw new AppError(
      'NOT_FOUND',
      `Restaurant ${input.restaurant_id} was not found.`,
      { restaurant_id: input.restaurant_id },
    );
  }

  const dishConditions: string[] = ['restaurant_id = $1'];
  const dishParams: unknown[] = [input.restaurant_id];

  const pushDishParam = (value: unknown): string => {
    dishParams.push(value);
    return `$${dishParams.length}`;
  };

  if (input.max_price !== undefined) {
    dishConditions.push(`price <= ${pushDishParam(input.max_price)}`);
  }

  if (input.min_spice !== undefined) {
    dishConditions.push(`spice_level >= ${pushDishParam(input.min_spice)}`);
  }

  if (input.max_spice !== undefined) {
    dishConditions.push(`spice_level <= ${pushDishParam(input.max_spice)}`);
  }

  if (input.query !== undefined) {
    const queryParam = pushDishParam(`%${escapeLikePattern(input.query)}%`);
    dishConditions.push(`name ILIKE ${queryParam} ESCAPE '\\'`);
  }

  const dishesRes = await pool.query<MenuDishDbRow>(
    `
      SELECT
        id,
        restaurant_id,
        name,
        veg_type,
        jain_friendly,
        spice_level,
        allergens,
        price,
        prep_minutes,
        rating
      FROM dishes
      WHERE ${dishConditions.join(' AND ')}
      ORDER BY rating DESC, price ASC, name ASC
    `,
    dishParams,
  );

  const userCoords = resolveUserCoordinates(user);
  const distanceKm = haversineKm(userCoords, {
    lat: Number(restaurantRow.lat),
    lng: Number(restaurantRow.lng),
  });
  const travelMins = travelMinutes(distanceKm);

  const restaurantForGuardrail = {
    id: restaurantRow.id,
    is_open: Boolean(restaurantRow.is_open),
    open_hours: restaurantRow.open_hours,
  };

  const prepMinutesList: number[] = [];
  const dishes: DishSummary[] = dishesRes.rows.map((row) => {
    const prepMinutes = Number(row.prep_minutes);
    prepMinutesList.push(prepMinutes);

    const eligibility = evaluateDishEligibility({
      dish: {
        id: row.id,
        veg_type: row.veg_type,
        jain_friendly: Boolean(row.jain_friendly),
        allergens: row.allergens ?? [],
      },
      restaurant: restaurantForGuardrail,
      user: {
        diet: user.diet,
        allergens: user.allergens ?? [],
      },
    });

    return {
      id: row.id,
      name: row.name,
      veg_type: row.veg_type,
      jain_friendly: Boolean(row.jain_friendly),
      spice_level: Number(row.spice_level),
      allergens: row.allergens ?? [],
      price: Number(row.price),
      prep_minutes: prepMinutes,
      eta_minutes: dishEtaMinutes(prepMinutes, travelMins),
      rating: Number(row.rating),
      eligible: eligibility.eligible,
      blocked_reasons: eligibility.blocked_reasons,
    };
  });

  const restEta = restaurantEtaMinutes(prepMinutesList, travelMins);
  const restaurant: RestaurantInfo = {
    id: restaurantRow.id,
    name: restaurantRow.name,
    city: restaurantRow.city,
    cuisine: restaurantRow.cuisine,
    rating: Number(restaurantRow.rating),
    open_hours: restaurantRow.open_hours,
    is_open: Boolean(restaurantRow.is_open),
    eta_minutes: restEta,
    long_eta_flag: isLongEta(restEta),
  };

  return {
    restaurant,
    dishes,
  };
}
