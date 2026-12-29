import { describe, expect, it, vi } from 'vitest';

vi.mock('joy-con-webhid', () => ({
  connectJoyCon: vi.fn(),
  connectedJoyCons: new Map(),
  GeneralController: class {},
  JoyConLeft: class {},
  JoyConRight: class {},
}));

import { extractImuFromPacket } from '../input/JoyConManager';

function makeAccelSample(ax: number, ay: number, az: number) {
  return {
    x: { _raw: new Uint8Array(), _hex: '', acc: ax },
    y: { _raw: new Uint8Array(), _hex: '', acc: ay },
    z: { _raw: new Uint8Array(), _hex: '', acc: az },
  };
}

function makeGyroTriplet(dx: number, dy: number, dz: number) {
  return [
    { dps: dx, rps: dx / 360 },
    { dps: dy, rps: dy / 360 },
    { dps: dz, rps: dz / 360 },
  ];
}

describe('extractImuFromPacket', () => {
  it('reads true-G sub-samples from detail.accelerometers ignoring scaled actualAccelerometer', () => {
    const imu = extractImuFromPacket({
      accelerometers: [
        makeAccelSample(0.0, 0.0, 1.0),
        makeAccelSample(0.2, 0.0, 3.2),
        makeAccelSample(0.1, 0.1, 1.4),
      ],
      // joy-con-webhid multiplies real mean by 0.015 (66.7x too small)
      actualAccelerometer: { x: 0.0015, y: 0.0005, z: 0.028 },
      gyroscopes: [
        makeGyroTriplet(180, 0, -90),
        makeGyroTriplet(180, 0, -90),
        makeGyroTriplet(180, 0, -90),
      ],
    });

    expect(imu).not.toBeNull();
    expect(imu!.samples).toHaveLength(3);
    expect(imu!.samples[0].az).toBeCloseTo(1.0, 4);
    expect(imu!.samples[1].az).toBeCloseTo(3.2, 4);
    expect(imu!.meanAcc.z).toBeCloseTo((1.0 + 3.2 + 1.4) / 3, 4);
    // 180 deg/s = PI rad/s, -90 deg/s = -PI/2 rad/s
    expect(imu!.gyroRads.x).toBeCloseTo(Math.PI, 4);
    expect(imu!.gyroRads.y).toBeCloseTo(0, 4);
    expect(imu!.gyroRads.z).toBeCloseTo(-Math.PI / 2, 4);
  });

  it('falls back to unscaling actualAccelerometer and actualGyroscope.dps by 0.015', () => {
    const imu = extractImuFromPacket({
      actualAccelerometer: { x: 0.0, y: 0.015, z: 0.03 }, // real: 0, 1.0 G, 2.0 G
      actualGyroscope: {
        dps: { x: 0.015 * 90, y: 0, z: -0.015 * 180 },
        rps: { x: 0, y: 0, z: 0 },
      },
    });

    expect(imu).not.toBeNull();
    expect(imu!.samples).toHaveLength(1);
    expect(imu!.meanAcc.y).toBeCloseTo(1.0, 4);
    expect(imu!.meanAcc.z).toBeCloseTo(2.0, 4);
    expect(imu!.gyroRads.x).toBeCloseTo(Math.PI / 2, 4);
    expect(imu!.gyroRads.z).toBeCloseTo(-Math.PI, 4);
  });

  it('returns null when packet has no accelerometer data', () => {
    expect(extractImuFromPacket({})).toBeNull();
  });
});
