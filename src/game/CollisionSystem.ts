import {
  CoinData,
  CollisionOutcome,
  LANE_X,
  ObstacleData,
  PlayerCollisionState,
} from '../types';

export const PLAYER_STANDING_HEIGHT = 1.70;
export const PLAYER_CROUCH_HEIGHT = 0.85;
export const PLAYER_BODY_HALF_Z = 0.45;
export const PLAYER_LANE_HALF_X = 1.15;

export const LOW_BARRIER_CLEAR_FEET_Y = 0.60;
export const HIGH_BARRIER_CLEAR_HEAD_Y = 1.28;
export const PUNCH_REACH_FRONT_Z = -8.5;
export const PUNCH_REACH_BACK_Z = 1.1;
export const COIN_PICKUP_HALF_Z = 1.45;
export const COIN_PICKUP_HALF_X = 1.25;
export const COIN_PICKUP_RADIUS_Y = 1.25;

/**
 * Resolves generous arcade slab collisions between the player, obstacles, and coins.
 * Pure TypeScript so it can be unit-tested without Three.js or DOM.
 */
export function resolveCollisions(
  player: PlayerCollisionState,
  obstacles: ObstacleData[],
  coins: CoinData[],
): CollisionOutcome {
  const outcome: CollisionOutcome = {
    smashedIds: [],
    hitObstacleIds: [],
    collectedCoinIds: [],
    tookDamage: false,
    damageCount: 0,
  };

  const feetY = player.feetY;
  const headY = player.isDucking
    ? feetY + PLAYER_CROUCH_HEIGHT
    : feetY + PLAYER_STANDING_HEIGHT;
  const isPunching = player.punchTimer > 0;

  for (const obs of obstacles) {
    if (obs.smashed || obs.hitPlayer) continue;

    const obsX = LANE_X[obs.lane];
    const inLaneX = Math.abs(player.x - obsX) <= PLAYER_LANE_HALF_X;
    if (!inLaneX) continue;

    const halfLen = obs.length * 0.5;
    const obsFrontZ = obs.z + halfLen; // closest to player (+Z)
    const obsBackZ = obs.z - halfLen;  // furthest down track (-Z)

    // Check generous forward punch smash window on BREAKABLE crates FIRST!
    if (obs.type === 'BREAKABLE' && isPunching) {
      const withinPunchZ = obsBackZ <= PUNCH_REACH_BACK_Z && obsFrontZ >= PUNCH_REACH_FRONT_Z;
      if (withinPunchZ) {
        obs.smashed = true;
        outcome.smashedIds.push(obs.id);
        continue;
      }
    }

    // Standard body overlap along Z (player sits near z = 0)
    const overlapsZ = obsFrontZ >= -PLAYER_BODY_HALF_Z && obsBackZ <= PLAYER_BODY_HALF_Z;
    if (!overlapsZ) continue;

    let hit = false;
    if (obs.type === 'TRAIN') {
      hit = feetY < 3.45;
    } else if (obs.type === 'LOW_BARRIER') {
      hit = feetY < LOW_BARRIER_CLEAR_FEET_Y;
    } else if (obs.type === 'HIGH_BARRIER') {
      hit = headY > HIGH_BARRIER_CLEAR_HEAD_Y;
    } else if (obs.type === 'BREAKABLE') {
      hit = feetY < 1.65;
    }

    if (!hit) continue;

    obs.hitPlayer = true;
    if (obs.type === 'BREAKABLE') {
      obs.smashed = true; // shatter crate on body hit so player doesn't get stuck
    }
    outcome.hitObstacleIds.push(obs.id);

    if (player.invulnTimer <= 0) {
      outcome.tookDamage = true;
      outcome.damageCount += 1;
    }
  }

  // Coin pickups
  const playerCenterY = (feetY + headY) * 0.5;
  for (const coin of coins) {
    if (coin.collected) continue;
    const cx = LANE_X[coin.lane];
    if (Math.abs(player.x - cx) > COIN_PICKUP_HALF_X) continue;
    if (Math.abs(coin.z) > COIN_PICKUP_HALF_Z) continue;
    if (Math.abs(playerCenterY - coin.y) > COIN_PICKUP_RADIUS_Y) continue;

    coin.collected = true;
    outcome.collectedCoinIds.push(coin.id);
  }

  return outcome;
}
