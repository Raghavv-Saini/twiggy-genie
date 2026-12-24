import { describe, it, expect } from 'vitest';
import {
  CITY_CENTERS,
  haversineKm,
  travelMinutes,
  dishEtaMinutes,
  restaurantEtaMinutes,
  cartEtaMinutes,
  isLongEta,
  resolveUserCoordinates,
} from '../src/domain/eta.js';

describe('CITY_CENTERS', () => {
  it('contains canonical coordinates for all 6 cities', () => {
    expect(CITY_CENTERS.Bengaluru).toEqual({ lat: 12.9716, lng: 77.5946 });
    expect(CITY_CENTERS.Mumbai).toEqual({ lat: 19.076, lng: 72.8777 });
    expect(CITY_CENTERS.Delhi).toEqual({ lat: 28.6139, lng: 77.209 });
    expect(CITY_CENTERS.Hyderabad).toEqual({ lat: 17.385, lng: 78.4867 });
    expect(CITY_CENTERS.Chennai).toEqual({ lat: 13.0827, lng: 80.2707 });
    expect(CITY_CENTERS.Pune).toEqual({ lat: 18.5204, lng: 73.8567 });
  });
});

describe('resolveUserCoordinates', () => {
  it('uses explicit lat/lng when both are provided', () => {
    expect(resolveUserCoordinates({ city: 'Bengaluru', lat: 12.93, lng: 77.62 })).toEqual({
      lat: 12.93,
      lng: 77.62,
    });
  });

  it('falls back to city center when lat or lng is null/undefined', () => {
    expect(resolveUserCoordinates({ city: 'Mumbai', lat: null, lng: null })).toEqual(
      CITY_CENTERS.Mumbai,
    );
    expect(resolveUserCoordinates({ city: 'Pune', lat: 18.5 })).toEqual(CITY_CENTERS.Pune);
  });
});

describe('haversineKm', () => {
  it('returns 0 for identical coordinates', () => {
    expect(haversineKm(CITY_CENTERS.Bengaluru, CITY_CENTERS.Bengaluru)).toBeCloseTo(0, 6);
  });

  it('computes accurate great-circle distance between Bengaluru and Mumbai (~845 km)', () => {
    const km = haversineKm(CITY_CENTERS.Bengaluru, CITY_CENTERS.Mumbai);
    expect(km).toBeGreaterThan(830);
    expect(km).toBeLessThan(860);
  });
});

describe('travelMinutes', () => {
  it('enforces minimum floor of 5 minutes for very short distances', () => {
    expect(travelMinutes(0)).toBe(5);
    expect(travelMinutes(0.5)).toBe(5);
    expect(travelMinutes(1.5)).toBe(5);
  });

  it('rounds up km * 3 for longer distances', () => {
    expect(travelMinutes(2)).toBe(6);
    expect(travelMinutes(2.1)).toBe(7);
    expect(travelMinutes(10)).toBe(30);
  });
});

describe('dishEtaMinutes / restaurantEtaMinutes / cartEtaMinutes', () => {
  it('computes dish ETA as prep + travel', () => {
    expect(dishEtaMinutes(20, 12)).toBe(32);
    expect(dishEtaMinutes(0, 5)).toBe(5);
  });

  it('computes restaurant ETA as min matching prep + travel', () => {
    expect(restaurantEtaMinutes([25, 10, 18], 8)).toBe(18);
    expect(restaurantEtaMinutes([], 8)).toBe(8);
  });

  it('computes cart ETA as max cart prep + travel', () => {
    expect(cartEtaMinutes([25, 10, 18], 8)).toBe(33);
    expect(cartEtaMinutes([], 8)).toBe(8);
  });
});

describe('isLongEta', () => {
  it('returns true strictly above 45 minutes and false at or below 45', () => {
    expect(isLongEta(44)).toBe(false);
    expect(isLongEta(45)).toBe(false);
    expect(isLongEta(46)).toBe(true);
    expect(isLongEta(60)).toBe(true);
  });
});
