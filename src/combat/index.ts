// Fists and guns: punches, the SMG, hits, health, blood and the effects around them. Built to be reused by game modes on top of the sandbox.
export { PlayerCombat, type Weapon } from './player';
export { combatHud, type CombatHudState } from './hud';
export { applyHit, newHealth, recover, resetHealth, type Health, type HitOutcome } from './health';
export { Gun, UZI, type GunSpec } from './weapon';
export { fistPose, flinchPose, deadPose, gunPose, PUNCH_HIT, PUNCH_TIME } from './poses';
export { play as playCombatSound, type SoundName } from './sound';
