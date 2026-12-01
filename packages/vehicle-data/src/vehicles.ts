import { MARKET_VARIANTS } from './catalog';
import { resolveVehicleProfile } from './discovery';
import type { VehicleProfile } from './types';

export const SIMULATED_JAPANESE_VEHICLES: VehicleProfile[] = MARKET_VARIANTS.map((variant) => {
  const resolved = resolveVehicleProfile(variant.id);
  if (!resolved) {
    throw new Error(`Failed to resolve normalized catalog variant: ${variant.id}`);
  }
  return resolved;
});

export function findVehicleById(id: string): VehicleProfile | undefined {
  return SIMULATED_JAPANESE_VEHICLES.find((v) => v.identity.id === id);
}
