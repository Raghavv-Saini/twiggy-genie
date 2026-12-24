import { LONG_ETA_THRESHOLD_MINUTES, type City } from '../contracts/types.js';

export interface Coordinates {
  lat: number;
  lng: number;
}

export const CITY_CENTERS: Record<City, Coordinates> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};

const EARTH_RADIUS_KM = 6371;
const MIN_TRAVEL_MINUTES = 5;
const MINUTES_PER_KM = 3;

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function resolveUserCoordinates(user: {
  city: City;
  lat?: number | null;
  lng?: number | null;
}): Coordinates {
  if (
    typeof user.lat === 'number' &&
    typeof user.lng === 'number' &&
    Number.isFinite(user.lat) &&
    Number.isFinite(user.lng)
  ) {
    return { lat: user.lat, lng: user.lng };
  }
  return CITY_CENTERS[user.city];
}

export function haversineKm(a: Coordinates, b: Coordinates): number {
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);

  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  const c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  return EARTH_RADIUS_KM * c;
}

export function travelMinutes(distanceKm: number): number {
  return Math.max(MIN_TRAVEL_MINUTES, Math.ceil(distanceKm * MINUTES_PER_KM));
}

export function dishEtaMinutes(prepMinutes: number, travelMins: number): number {
  return prepMinutes + travelMins;
}

export function restaurantEtaMinutes(matchingPrepMinutes: number[], travelMins: number): number {
  if (matchingPrepMinutes.length === 0) {
    return travelMins;
  }
  return Math.min(...matchingPrepMinutes) + travelMins;
}

export function cartEtaMinutes(cartPrepMinutes: number[], travelMins: number): number {
  if (cartPrepMinutes.length === 0) {
    return travelMins;
  }
  return Math.max(...cartPrepMinutes) + travelMins;
}

export function isLongEta(etaMinutes: number): boolean {
  return etaMinutes > LONG_ETA_THRESHOLD_MINUTES;
}
