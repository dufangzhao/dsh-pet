import type { PetSnapshot } from '@pet/contracts';
import type { GroundedPetPosition, SavedPetPosition } from './pet-geometry.js';

export function parsePetPosition(value: unknown): SavedPetPosition | null {
  if (
    !value ||
    typeof value !== 'object' ||
    !('x' in value) ||
    typeof value.x !== 'number' ||
    !Number.isInteger(value.x)
  )
    return null;
  const { x } = value;
  if (
    'displayId' in value &&
    typeof value.displayId === 'number' &&
    Number.isInteger(value.displayId)
  )
    return { x, displayId: value.displayId };
  return { x };
}

export function groundedPetPosition(snapshot: PetSnapshot): GroundedPetPosition | null {
  if (snapshot.dragging || snapshot.locomotion === 'falling') return null;
  return { x: snapshot.bounds.x, displayId: snapshot.displayId };
}
