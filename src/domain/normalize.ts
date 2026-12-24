import { CITIES, type City } from '../contracts/types.js';
import { AppError } from '../contracts/errors.js';

const ALLERGEN_ALIASES: Record<string, string> = {
  peanut: 'peanut',
  peanuts: 'peanut',
  groundnut: 'peanut',
  groundnuts: 'peanut',
  nut: 'tree_nut',
  nuts: 'tree_nut',
  tree_nut: 'tree_nut',
  tree_nuts: 'tree_nut',
  treenut: 'tree_nut',
  treenuts: 'tree_nut',
  egg: 'egg',
  eggs: 'egg',
  dairy: 'dairy',
  milk: 'dairy',
  lactose: 'dairy',
  gluten: 'gluten',
  wheat: 'gluten',
  shellfish: 'shellfish',
  shellfishes: 'shellfish',
  crustacean: 'shellfish',
  crustaceans: 'shellfish',
  soy: 'soy',
  soya: 'soy',
  soybean: 'soy',
  soybeans: 'soy',
};

const CITY_ALIASES: Record<string, City> = {
  bengaluru: 'Bengaluru',
  bangalore: 'Bengaluru',
  blr: 'Bengaluru',
  mumbai: 'Mumbai',
  bombay: 'Mumbai',
  delhi: 'Delhi',
  'new delhi': 'Delhi',
  ncr: 'Delhi',
  hyderabad: 'Hyderabad',
  hyd: 'Hyderabad',
  chennai: 'Chennai',
  madras: 'Chennai',
  pune: 'Pune',
  poona: 'Pune',
};

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function normalizeAllergen(value: string): string {
  const cleaned = value
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (cleaned === '') {
    return '';
  }
  const mapped = ALLERGEN_ALIASES[cleaned];
  if (mapped !== undefined) {
    return mapped;
  }
  // Fallback singularization for unknown plural tokens
  if (cleaned.length > 3 && cleaned.endsWith('s') && !cleaned.endsWith('ss')) {
    return cleaned.slice(0, -1);
  }
  return cleaned;
}

export function normalizeAllergens(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values) {
    const normalized = normalizeAllergen(raw);
    if (normalized !== '' && !seen.has(normalized)) {
      seen.add(normalized);
      result.push(normalized);
    }
  }
  return result;
}

export function normalizeCity(value: string): City {
  const key = value.trim().toLowerCase().replace(/\s+/g, ' ');
  const city = CITY_ALIASES[key];
  if (city === undefined) {
    throw new AppError('INVALID_ARGUMENTS', `Unsupported city: "${value}".`, {
      field: 'city',
      reason: 'unsupported_city',
      expected: [...CITIES],
    });
  }
  return city;
}

export function isUuid(value: string): boolean {
  return UUID_REGEX.test(value);
}
