import { describe, expect, it } from 'vitest';
import { resolveCollisions } from '../game/CollisionSystem';
import { CoinData, ObstacleData, PlayerCollisionState } from '../types';

function makePlayer(overrides: Partial<PlayerCollisionState> = {}): PlayerCollisionState {
  return {
    lane: 0,
    x: 0,
    feetY: 0,
    isDucking: false,
    punchTimer: 0,
    invulnTimer: 0,
    ...overrides,
  };
}

describe('CollisionSystem', () => {
  it('clears LOW_BARRIER with forgiving jump clearance (feetY = 0.7) and hits when grounded', () => {
    const obsA: ObstacleData[] = [
      { id: 1, type: 'LOW_BARRIER', lane: 0, z: 0, length: 1, speed: 0, variant: 0, smashed: false, hitPlayer: false },
    ];
    const jumpingOutcome = resolveCollisions(makePlayer({ feetY: 0.7 }), obsA, []);
    expect(jumpingOutcome.tookDamage).toBe(false);

    const obsB: ObstacleData[] = [
      { id: 2, type: 'LOW_BARRIER', lane: 0, z: 0, length: 1, speed: 0, variant: 0, smashed: false, hitPlayer: false },
    ];
    const groundedOutcome = resolveCollisions(makePlayer({ feetY: 0 }), obsB, []);
    expect(groundedOutcome.tookDamage).toBe(true);
    expect(groundedOutcome.damageCount).toBe(1);
  });

  it('clears HIGH_BARRIER when ducking and hits when standing', () => {
    const obsDuck: ObstacleData[] = [
      { id: 1, type: 'HIGH_BARRIER', lane: 0, z: 0, length: 1.1, speed: 0, variant: 0, smashed: false, hitPlayer: false },
    ];
    expect(resolveCollisions(makePlayer({ isDucking: true }), obsDuck, []).tookDamage).toBe(false);

    const obsStand: ObstacleData[] = [
      { id: 2, type: 'HIGH_BARRIER', lane: 0, z: 0, length: 1.1, speed: 0, variant: 0, smashed: false, hitPlayer: false },
    ];
    expect(resolveCollisions(makePlayer({ isDucking: false }), obsStand, []).tookDamage).toBe(true);
  });

  it('smashes BREAKABLE crate within extended forward punch reach (-8.0m) without damage', () => {
    const crate: ObstacleData[] = [
      { id: 10, type: 'BREAKABLE', lane: 0, z: -8.0, length: 1.4, speed: 0, variant: 0, smashed: false, hitPlayer: false },
    ];
    const outcome = resolveCollisions(makePlayer({ punchTimer: 0.35 }), crate, []);
    expect(outcome.smashedIds).toEqual([10]);
    expect(outcome.tookDamage).toBe(false);
    expect(crate[0].smashed).toBe(true);
  });

  it('allows vaulting over BREAKABLE crate when jumping high enough (feetY = 1.8)', () => {
    const crate: ObstacleData[] = [
      { id: 11, type: 'BREAKABLE', lane: 0, z: 0, length: 1.4, speed: 0, variant: 0, smashed: false, hitPlayer: false },
    ];
    const outcome = resolveCollisions(makePlayer({ feetY: 1.8 }), crate, []);
    expect(outcome.tookDamage).toBe(false);
    expect(crate[0].smashed).toBe(false);
  });

  it('respects invulnerability window on TRAIN collision', () => {
    const train: ObstacleData[] = [
      { id: 20, type: 'TRAIN', lane: 0, z: 0, length: 13.8, speed: 0, variant: 0, smashed: false, hitPlayer: false },
    ];
    const outcome = resolveCollisions(makePlayer({ invulnTimer: 0.9 }), train, []);
    expect(outcome.tookDamage).toBe(false);
    expect(outcome.hitObstacleIds).toEqual([20]);
  });

  it('collects coins in matching lane and height', () => {
    const coins: CoinData[] = [
      { id: 1, lane: 0, z: -0.5, y: 1.0, collected: false },
      { id: 2, lane: 1, z: -0.5, y: 1.0, collected: false },
    ];
    const outcome = resolveCollisions(makePlayer(), [], coins);
    expect(outcome.collectedCoinIds).toEqual([1]);
    expect(coins[0].collected).toBe(true);
    expect(coins[1].collected).toBe(false);
  });
});
