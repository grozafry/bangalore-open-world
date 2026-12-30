// Realistic people (Microsoft Rocketbox avatars, MIT): loading, spawning, animation, crowd LOD.
export { characters } from './library';
export type { CharacterTemplate } from './library';
export { CharacterInstance, HIGH_SEAT, type PlayOptions, type PoseLayers } from './instance';
export { FarCrowd, farFrame, selectNear } from './lod';
export * from './catalog';
