import { describe, expect, it } from 'vitest';
import {
  createSeededRng,
  generateObstacleRow,
  getZoneForDistance,
  isRowSolvable,
  nextRowGap,
} from '../game/trackPatterns';

describe('trackPatterns', () => {
  it('always generates solvable rows across 1,000 procedural rows', () => {
    const rng = createSeededRng(42);
    for (let i = 0; i < 1000; i += 1) {
      const dist = i * 24;
      const row = generateObstacleRow(dist, rng);
      expect(row.obstacles.length).toBeGreaterThan(0);
      expect(isRowSolvable(row.obstacles)).toBe(true);
    }
  });

  it('rejects impossible triple-train walls in isRowSolvable', () => {
    const impossible = [
      { lane: -1 as const, type: 'TRAIN' as const, length: 13.8, speed: 0, variant: 0 },
      { lane: 0 as const, type: 'TRAIN' as const, length: 13.8, speed: 0, variant: 1 },
      { lane: 1 as const, type: 'TRAIN' as const, length: 13.8, speed: 0, variant: 2 },
    ];
    expect(isRowSolvable(impossible)).toBe(false);
  });

  it('scales gap spacing fairly with running speed', () => {
    const slowGap = nextRowGap(8.2, () => 0.5);
    const fastGap = nextRowGap(18, () => 0.5);
    expect(fastGap).toBeGreaterThan(slowGap);
    expect(slowGap).toBeGreaterThanOrEqual(20.0);
  });

  it('cycles seamlessly between yard, tunnel, and viaduct zones', () => {
    expect(getZoneForDistance(0)).toBe('yard');
    expect(getZoneForDistance(299)).toBe('yard');
    expect(getZoneForDistance(300)).toBe('tunnel');
    expect(getZoneForDistance(600)).toBe('viaduct');
    expect(getZoneForDistance(900)).toBe('yard');
  });
});
