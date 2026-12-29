import {
  CoinData,
  LANE_X,
  ObstacleData,
  ObstacleType,
  ZoneType,
} from '../types';
import { Lane, LANE_LIST } from '../types';

export interface RowObstacleSpec {
  lane: Lane;
  type: ObstacleType;
  length: number;
  speed: number;
  variant: number;
}

export interface RowCoinSpec {
  lane: Lane;
  zOffset: number;
  y: number;
}

export interface GeneratedRow {
  obstacles: RowObstacleSpec[];
  coins: RowCoinSpec[];
}

export const CHUNK_LENGTH = 30;
export const ZONE_LENGTH = 300;
export const OBSTACLE_LENGTH: Record<ObstacleType, number> = {
  TRAIN: 13.8,
  LOW_BARRIER: 1.0,
  HIGH_BARRIER: 1.1,
  BREAKABLE: 1.4,
};

export function getZoneForDistance(distanceMeters: number): ZoneType {
  const cycle = Math.floor(Math.max(0, distanceMeters) / ZONE_LENGTH) % 3;
  if (cycle === 0) return 'yard';
  if (cycle === 1) return 'tunnel';
  return 'viaduct';
}

export function nextRowGap(speed: number, rng: () => number = Math.random): number {
  return Math.max(20.0, speed * (1.85 + rng() * 0.70));
}

export function isRowSolvable(obstacles: RowObstacleSpec[]): boolean {
  const solidLanes = new Set<Lane>();
  for (const obs of obstacles) {
    if (obs.type === 'TRAIN') {
      solidLanes.add(obs.lane);
    }
  }
  // At least one lane must NOT be blocked by a solid train.
  // Low barriers (jump), high barriers (duck), and breakables (punch) are all solvable!
  if (solidLanes.size >= 3) return false;

  // Also ensure if all 3 lanes have something, at least one lane is passable without switching mid-frame
  return LANE_LIST.some((lane) => {
    const laneObs = obstacles.filter((o) => o.lane === lane);
    return laneObs.every((o) => o.type !== 'TRAIN');
  });
}

/**
 * Generates a guaranteed-solvable row of obstacles and guiding coins.
 */
export function generateObstacleRow(
  distanceMeters: number,
  rng: () => number = Math.random,
): GeneratedRow {
  const obstacles: RowObstacleSpec[] = [];
  const coins: RowCoinSpec[] = [];

  const allowMovingTrains = distanceMeters > 220;
  const pickLane = (): Lane => LANE_LIST[Math.floor(rng() * 3)] as Lane;
  const shuffleLanes = (): Lane[] => {
    const arr: Lane[] = [...LANE_LIST];
    for (let i = arr.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rng() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  };

  // Easy opening rows so the player immediately sees dodge, jump, duck, and punch!
  if (distanceMeters < 42) {
    const lane = pickLane();
    obstacles.push({
      lane,
      type: 'BREAKABLE',
      length: OBSTACLE_LENGTH.BREAKABLE,
      speed: 0,
      variant: 0,
    });
    for (let i = 0; i < 3; i += 1) {
      coins.push({ lane, zOffset: -3.5 - i * 2.1, y: 1.05 });
    }
    return { obstacles, coins };
  }

  const roll = rng();
  const lanes = shuffleLanes();

  if (roll < 0.24) {
    // Pattern A: 2 trains blocking 2 lanes, 1 lane free with coin line or breakable crate
    obstacles.push({
      lane: lanes[0],
      type: 'TRAIN',
      length: OBSTACLE_LENGTH.TRAIN,
      speed: allowMovingTrains && rng() < 0.30 ? 4.2 : 0,
      variant: Math.floor(rng() * 3),
    });
    obstacles.push({
      lane: lanes[1],
      type: 'TRAIN',
      length: OBSTACLE_LENGTH.TRAIN,
      speed: 0,
      variant: Math.floor(rng() * 3),
    });
    const openLane = lanes[2];
    if (rng() < 0.55) {
      obstacles.push({
        lane: openLane,
        type: 'BREAKABLE',
        length: OBSTACLE_LENGTH.BREAKABLE,
        speed: 0,
        variant: 0,
      });
      coins.push({ lane: openLane, zOffset: -3.2, y: 1.1 });
      coins.push({ lane: openLane, zOffset: -5.4, y: 1.1 });
    } else {
      for (let i = 0; i < 4; i += 1) {
        coins.push({ lane: openLane, zOffset: -i * 2.4, y: 1.05 });
      }
    }
  } else if (roll < 0.48) {
    // Pattern B: Low barrier jump showcase + train flank + guiding coin arc
    const jumpLane = lanes[0];
    obstacles.push({
      lane: jumpLane,
      type: 'LOW_BARRIER',
      length: OBSTACLE_LENGTH.LOW_BARRIER,
      speed: 0,
      variant: Math.floor(rng() * 2),
    });
    // Coin arc above low barrier
    coins.push({ lane: jumpLane, zOffset: 2.2, y: 1.25 });
    coins.push({ lane: jumpLane, zOffset: 0, y: 2.35 });
    coins.push({ lane: jumpLane, zOffset: -2.2, y: 1.25 });

    if (rng() < 0.68) {
      obstacles.push({
        lane: lanes[1],
        type: 'TRAIN',
        length: OBSTACLE_LENGTH.TRAIN,
        speed: allowMovingTrains && rng() < 0.25 ? 3.8 : 0,
        variant: Math.floor(rng() * 3),
      });
    }
    if (rng() < 0.55) {
      obstacles.push({
        lane: lanes[2],
        type: 'BREAKABLE',
        length: OBSTACLE_LENGTH.BREAKABLE,
        speed: 0,
        variant: 0,
      });
    }
  } else if (roll < 0.72) {
    // Pattern C: High gantry duck/slide + coin trail underneath + side obstacle
    const duckLane = lanes[0];
    obstacles.push({
      lane: duckLane,
      type: 'HIGH_BARRIER',
      length: OBSTACLE_LENGTH.HIGH_BARRIER,
      speed: 0,
      variant: 0,
    });
    for (let i = -1; i <= 1; i += 1) {
      coins.push({ lane: duckLane, zOffset: i * 2.2, y: 0.62 });
    }
    obstacles.push({
      lane: lanes[1],
      type: rng() < 0.6 ? 'TRAIN' : 'LOW_BARRIER',
      length: rng() < 0.6 ? OBSTACLE_LENGTH.TRAIN : OBSTACLE_LENGTH.LOW_BARRIER,
      speed: 0,
      variant: Math.floor(rng() * 3),
    });
    // Fix length to match actual chosen type!
    const last = obstacles[obstacles.length - 1];
    last.length = OBSTACLE_LENGTH[last.type];
    if (rng() < 0.45) {
      obstacles.push({
        lane: lanes[2],
        type: 'BREAKABLE',
        length: OBSTACLE_LENGTH.BREAKABLE,
        speed: 0,
        variant: 0,
      });
    }
  } else if (roll < 0.90) {
    // Pattern D: Smash row! 2 breakable crates + 1 low or high barrier (super fun punching moment)
    obstacles.push({
      lane: lanes[0],
      type: 'BREAKABLE',
      length: OBSTACLE_LENGTH.BREAKABLE,
      speed: 0,
      variant: 0,
    });
    coins.push({ lane: lanes[0], zOffset: -3.0, y: 1.1 });
    obstacles.push({
      lane: lanes[1],
      type: 'BREAKABLE',
      length: OBSTACLE_LENGTH.BREAKABLE,
      speed: 0,
      variant: 0,
    });
    coins.push({ lane: lanes[1], zOffset: -3.0, y: 1.1 });
    const thirdType: ObstacleType = rng() < 0.5 ? 'LOW_BARRIER' : 'HIGH_BARRIER';
    obstacles.push({
      lane: lanes[2],
      type: thirdType,
      length: OBSTACLE_LENGTH[thirdType],
      speed: 0,
      variant: 0,
    });
  } else {
    // Pattern E: Triple action choice — 1 low, 1 high, 1 breakable!
    obstacles.push({
      lane: lanes[0],
      type: 'LOW_BARRIER',
      length: OBSTACLE_LENGTH.LOW_BARRIER,
      speed: 0,
      variant: 0,
    });
    obstacles.push({
      lane: lanes[1],
      type: 'HIGH_BARRIER',
      length: OBSTACLE_LENGTH.HIGH_BARRIER,
      speed: 0,
      variant: 0,
    });
    obstacles.push({
      lane: lanes[2],
      type: 'BREAKABLE',
      length: OBSTACLE_LENGTH.BREAKABLE,
      speed: 0,
      variant: 0,
    });
    coins.push({ lane: lanes[0], zOffset: 0, y: 2.3 });
    coins.push({ lane: lanes[1], zOffset: 0, y: 0.62 });
    coins.push({ lane: lanes[2], zOffset: -2.8, y: 1.1 });
  }

  // Final safety invariant guard (never allow 3 solid trains)
  if (!isRowSolvable(obstacles)) {
    obstacles.pop();
  }

  return { obstacles, coins };
}

export function laneToX(lane: Lane): number {
  return LANE_X[lane];
}

export function createSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0xffffffff;
  };
}

export type { ObstacleData, CoinData };
