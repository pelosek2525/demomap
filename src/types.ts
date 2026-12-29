export type Lane = -1 | 0 | 1;

export const LANE_X: Record<Lane, number> = {
  [-1]: -3.1,
  [0]: 0,
  [1]: 3.1,
};

export const LANE_LIST: readonly Lane[] = [-1, 0, 1];

export type TrackingMode = 'standing' | 'seated' | 'keyboard';

export type GamePhase = 'menu' | 'calibrating' | 'playing' | 'paused' | 'gameover';

export type ObstacleType = 'TRAIN' | 'LOW_BARRIER' | 'HIGH_BARRIER' | 'BREAKABLE';

export type ZoneType = 'yard' | 'tunnel' | 'viaduct';

export type PunchSide = 'left' | 'right';

export type ActionType =
  | 'LANE_LEFT'
  | 'LANE_RIGHT'
  | 'JUMP'
  | 'DUCK'
  | 'PUNCH_LEFT'
  | 'PUNCH_RIGHT'
  | 'PAUSE_GESTURE';

export interface NormalizedLandmark {
  x: number;
  y: number;
  z: number;
  visibility?: number;
}

export interface PoseFrame {
  landmarks: NormalizedLandmark[];
  worldLandmarks?: NormalizedLandmark[];
  timestampMs: number;
}

export interface CalibrationProfile {
  mode: Exclude<TrackingMode, 'keyboard'>;
  neutralCenterX: number;
  neutralShoulderY: number;
  neutralNoseY: number;
  shoulderWidth: number;
  leftWristRelZ: number;
  rightWristRelZ: number;
  sampleCount: number;
}

export interface GestureEvent {
  type: ActionType;
  timestampMs: number;
  lane?: Lane;
  strength?: number;
}

export interface GestureDebugMetrics {
  offsetXNorm: number;
  jumpGainNorm: number;
  duckGainNorm: number;
  leftWorldRelZ: number;
  rightWorldRelZ: number;
  leftPunchScore: number; // 0..1.5 proximity to punch threshold
  rightPunchScore: number; // 0..1.5 proximity to punch threshold
  leftWristVis: number;
  rightWristVis: number;
}

export interface HandPointerState {
  active: boolean; // true when a hand is raised into pointer zone
  x: number; // normalized 0..1 mirrored viewport X
  y: number; // normalized 0..1 viewport Y
  side: PunchSide;
}

export interface GestureSnapshot {
  hasPose: boolean;
  confidence: number;
  lane: Lane;
  isDucking: boolean;
  isCalibrating: boolean;
  calibrationProgress: number;
  isCalibrated: boolean;
  lastAction: ActionType | null;
  lastActionAt: number;
  events: GestureEvent[];
  normalizedOffsetX: number;
  pauseHoldProgress: number; // 0..1 while holding T-pose or crossed-arms X
  pointer: HandPointerState;
  debugMetrics?: GestureDebugMetrics;
}

export interface ObstacleData {
  id: number;
  type: ObstacleType;
  lane: Lane;
  z: number;
  length: number;
  speed: number; // 0 for static, >0 for oncoming moving toward player (+Z)
  variant: number; // color livery / variation
  smashed: boolean;
  hitPlayer: boolean;
}

export interface CoinData {
  id: number;
  lane: Lane;
  z: number;
  y: number;
  collected: boolean;
}

export interface PlayerCollisionState {
  lane: Lane;
  x: number;
  feetY: number;
  isDucking: boolean;
  punchTimer: number;
  invulnTimer: number;
}

export interface CollisionOutcome {
  smashedIds: number[];
  hitObstacleIds: number[];
  collectedCoinIds: number[];
  tookDamage: boolean;
  damageCount: number;
}

export interface PopupEvent {
  id: number;
  text: string;
  tone: 'smash' | 'combo' | 'coin' | 'damage' | 'record' | 'dodge';
  timestampMs: number;
}

export type MotionLabel = 'PUNCH_LEFT' | 'PUNCH_RIGHT' | 'JUMP' | 'DUCK' | 'IDLE';

export type MotionSource = 'joycon' | 'camera';

export interface ImuSample {
  side: PunchSide;
  ax: number; // linear/total acceleration in Gs
  ay: number;
  az: number;
  gx: number; // angular velocity in rad/s
  gy: number;
  gz: number;
  timestampMs: number;
}

export interface MotionTemplate {
  id: string;
  label: MotionLabel;
  source: MotionSource;
  frames: number[][];
  createdAt: number;
}

export interface MotionProfile {
  version: 2;
  enabled: boolean;
  templates: MotionTemplate[];
}

export interface DtwMatchResult {
  label: MotionLabel | null;
  confidence: number; // 0..1
  scores: Record<MotionLabel, number>;
  energy: number;
  triggeredAction: ActionType | null;
}

export interface JoyConStatus {
  supported: boolean;
  leftConnected: boolean;
  rightConnected: boolean;
  statusText: string;
  leftAccMag: number; // linear G magnitude
  rightAccMag: number; // linear G magnitude
}

export interface HudSnapshot {
  phase: GamePhase;
  mode: TrackingMode;
  distance: number;
  score: number;
  bestScore: number;
  isNewRecord: boolean;
  coins: number;
  smashed: number;
  combo: number;
  lives: number;
  maxLives: number;
  speed: number;
  speedMultiplier: number;
  debugMode: boolean;
  debugHits: number;
  zone: ZoneType;
  lane: Lane;
  isDucking: boolean;
  isJumping: boolean;
  muted: boolean;
  cameraActive: boolean;
  cameraStatusText: string;
  joyConLeft: boolean;
  joyConRight: boolean;
  joyConStatusText: string;
  dtwEnabled: boolean;
  dtwTemplateCount: number;
}

// MediaPipe Pose landmark indices (33-point BlazePose topology)
export const POSE_LANDMARK = {
  NOSE: 0,
  LEFT_SHOULDER: 11,
  RIGHT_SHOULDER: 12,
  LEFT_ELBOW: 13,
  RIGHT_ELBOW: 14,
  LEFT_WRIST: 15,
  RIGHT_WRIST: 16,
  LEFT_HIP: 23,
  RIGHT_HIP: 24,
} as const;
