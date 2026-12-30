import type { GameContext, System } from '../core/context';
import type { MovingObstacle } from '../core/types';
import * as THREE from 'three';
import { crashSound, impactFx } from '../core/impact';
import { vehicleBridge } from '../vehicles/bridge';
import { PlayerCombat } from '../combat';
import { CameraRig } from './cameraRig';
import { CharacterRig, GRIP, POSE_HIP_HEIGHT } from './character';
import { FOOT, accelerateVelocity, cameraRelative, clamp, dampAngle, footTargetSpeed, headingOf, smoothstep } from './math';

export { CharacterRig } from './character';

/**
 * Player system: on-foot movement, character visual, ctx.player upkeep, player obstacles, and the camera for every mode.
 * Update order: vehicles -> player, so the car has already moved when the camera reads it in lateUpdate.
 */
export function createPlayerSystem(): System {
  let rig: CharacterRig;
  const cam = new CameraRig();
  const combat = new PlayerCombat();

  // on-foot state
  let vx = 0, vz = 0, vy = 0;
  let facing = 0;
  let grounded = true;
  let groundY = 0;
  let coyote = 0;
  let jumpBuffer = 0;
  let lastX = 0, lastZ = 0, lastHeading = 0;
  let obsSpeed = 0;
  let accelFwd = 0;
  let safe = { x: 0, y: 0, z: 0 };
  let safeT = 0;
  let camSpeed = 0, camHeading = 0;

  const obsFoot: MovingObstacle = { id: 'player', x: 0, z: 0, radius: 0.4, vx: 0, vz: 0, kind: 'player' };
  const carObs: MovingObstacle[] = [];

  // Knocked down by a moving vehicle: thrown, lies, gets up (about 2 s). Input is ignored meanwhile.
  const KNOCK_TIME = 2;
  let knock: { t: number; vx: number; vz: number; vy: number; landed: boolean; yaw: number } | undefined;
  let knockTheta = 0;
  const KNOCK_MIN_SPEED = 4.2; // 15 km/h

  function stepKnock(dt: number, ctx: GameContext) {
    const k = knock!, pl = ctx.player, col = ctx.collision;
    k.t += dt;
    let { x, y, z } = pl.position;
    if (!k.landed) {
      k.vy -= FOOT.gravity * dt;
      y += k.vy * dt;
      const gh = col.groundAt(x, z, y, 0.1);
      if (y <= gh && k.vy < 0) { y = gh; k.landed = true; k.vx *= 0.5; k.vz *= 0.5; }
    } else y = col.groundAt(x, z, y, 0.6);
    const fr = Math.exp(-(k.landed ? 4 : 0.3) * dt);
    k.vx *= fr; k.vz *= fr;
    x += k.vx * dt; z += k.vz * dt;
    const r = col.resolveCircle(x, z, FOOT.radius, y + 0.05, 1.7);
    if (r.hit) { x = r.x; z = r.z; k.vx = k.vz = 0; }
    knockTheta = k.t < 1.5 ? (Math.PI / 2) * smoothstep(0, 0.45, k.t) : (Math.PI / 2) * (1 - smoothstep(1.5, KNOCK_TIME, k.t));
    pl.position.x = x; pl.position.y = y; pl.position.z = z;
    pl.velocity.x = pl.velocity.y = pl.velocity.z = 0;
    vx = vz = vy = 0;
    if (k.t >= KNOCK_TIME) { facing = k.yaw; knock = undefined; knockTheta = 0; grounded = true; }
    pl.heading = k.yaw;
  }

  function stepFoot(dt: number, ctx: GameContext) {
    const pl = ctx.player, inp = ctx.input;
    const col = ctx.collision;
    if (knock) { stepKnock(dt, ctx); return; }

    // Something else (interiors, teleport, vehicle exit) moved or turned us: adopt it.
    if (Math.hypot(pl.position.x - lastX, pl.position.z - lastZ) > 0.25) { vx = vz = 0; vy = 0; grounded = false; }
    if (Math.abs(pl.heading - lastHeading) > 1e-4) facing = pl.heading;
    // fighting: face the aim / the person being punched, move slower, step into punches
    const face = combat.faceYaw;
    if (face !== undefined) facing = dampAngle(facing, face, 22, dt);

    // --- horizontal intent (camera relative)
    const mx = Math.abs(inp.move.x) < 0.1 ? 0 : inp.move.x;
    const my = Math.abs(inp.move.y) < 0.1 ? 0 : inp.move.y;
    const mag = Math.hypot(mx, my);
    let tvx = 0, tvz = 0;
    if (mag > 0) {
      const [dx, dz] = cameraRelative(mx, my, cam.yaw);
      const dl = Math.hypot(dx, dz) || 1;
      const sp = footTargetSpeed(mag, inp.sprint && !combat.noSprint, inp.walk) * combat.speedScale;
      tvx = (dx / dl) * sp; tvz = (dz / dl) * sp;
      // Turn smoothly toward the move direction (cap rate so a 180 reads as a quick pivot, not a snap).
      const want = face ?? headingOf(tvx, tvz);
      const before = facing;
      facing = dampAngle(facing, want, 12, dt);
      const maxStep = 13 * dt;
      const d = facing - before;
      if (Math.abs(d) > maxStep) facing = before + Math.sign(d) * maxStep;
    }
    if (combat.lunge > 0) { tvx -= Math.sin(facing) * combat.lunge; tvz -= Math.cos(facing) * combat.lunge; }
    const prevSpeed = Math.hypot(vx, vz);
    [vx, vz] = accelerateVelocity(vx, vz, tvx, tvz, dt);
    const speed = Math.hypot(vx, vz);
    accelFwd = speed > 0.01 ? ((speed - prevSpeed) / Math.max(dt, 1e-3)) : 0;

    // --- jump
    jumpBuffer = inp.jump ? 0.12 : Math.max(0, jumpBuffer - dt);
    coyote = grounded ? 0.1 : Math.max(0, coyote - dt);
    if (jumpBuffer > 0 && coyote > 0) { vy = FOOT.jumpSpeed; grounded = false; coyote = 0; jumpBuffer = 0; }

    // --- horizontal move with sub-steps and collision
    let x = pl.position.x, z = pl.position.z, y = pl.position.y;
    const n = Math.max(1, Math.ceil((speed * dt) / 0.2));
    const sdt = dt / n;
    for (let i = 0; i < n; i++) {
      x += vx * sdt; z += vz * sdt;
      // Moving obstacles: vehicles are solid, pedestrians give way softly.
      for (const o of col.obstaclesNear(x, z, FOOT.radius, 'player')) {
        const dx = x - o.x, dz = z - o.z;
        const d = Math.hypot(dx, dz) || 1e-4;
        const overlap = o.radius + FOOT.radius - d;
        if (overlap <= 0) continue;
        const k = o.kind === 'pedestrian' ? 0.5 : 1;
        const nx = dx / d, nz = dz / d;
        const osp = Math.hypot(o.vx, o.vz);
        if (o.kind !== 'pedestrian' && osp > KNOCK_MIN_SPEED && o.vx * nx + o.vz * nz > 0) {
          knock = { t: 0, vx: o.vx * 0.6, vz: o.vz * 0.6, vy: 3 + osp * 0.12, landed: false, yaw: headingOf(o.vx, o.vz) + Math.PI };
          crashSound(0.3 + osp / 30);
          impactFx.shake = Math.max(impactFx.shake, 0.5);
          stepKnock(dt, ctx);
          return;
        }
        x += nx * overlap * k; z += nz * overlap * k;
        const vn = vx * nx + vz * nz;
        if (vn < 0 && k === 1) { vx -= vn * nx; vz -= vn * nz; }
      }
      const r = col.resolveCircle(x, z, FOOT.radius, y + 0.05, 1.7);
      if (r.hit) {
        x = r.x; z = r.z;
        const vn = vx * r.nx + vz * r.nz;
        if (vn < 0) { vx -= vn * r.nx; vz -= vn * r.nz; }
      }
    }

    // --- vertical: step up / down, gravity, landing
    if (grounded) {
      const gh = col.groundAt(x, z, y, 0.6);
      if (gh >= y - 0.45) y = gh;
      else { grounded = false; vy = 0; }
      groundY = gh;
    }
    if (!grounded) {
      const prevY = y;
      vy -= FOOT.gravity * dt;
      y += vy * dt;
      const gh = col.groundAt(x, z, Math.max(prevY, y), 0.1);
      groundY = gh;
      if (y <= gh && vy <= 0) { y = gh; vy = 0; grounded = true; }
    }

    // --- recover from invalid positions
    if (!Number.isFinite(x + y + z) || y < -30) {
      x = safe.x; y = safe.y; z = safe.z; vx = vz = vy = 0; grounded = false;
    } else if (grounded) {
      safeT += dt;
      if (safeT > 0.5 && !col.resolveCircle(x, z, FOOT.radius, y + 0.05, 1.7).hit) { safe = { x, y, z }; safeT = 0; }
    }

    pl.position.x = x; pl.position.y = y; pl.position.z = z;
    pl.velocity.x = vx; pl.velocity.y = vy; pl.velocity.z = vz;
    pl.heading = facing;
  }

  return {
    name: 'player',
    async init(ctx) {
      await CharacterRig.preload();
      rig = new CharacterRig();
      rig.root.name = 'player-rig';
      ctx.scene.add(rig.root);
      const pl = ctx.player;
      pl.position.y = ctx.collision.groundAt(pl.position.x, pl.position.z, pl.position.y, 0.6);
      groundY = pl.position.y;
      facing = pl.heading;
      lastX = pl.position.x; lastZ = pl.position.z; lastHeading = pl.heading;
      safe = { ...pl.position };
      cam.snapTo(pl.heading);
      camHeading = pl.heading;
      // Initial camera pose so the first frame is not at the origin.
      cam.update(0.016, ctx, 0, camHeading);
      combat.init(ctx);
      // knocked down by someone fighting back: thrown a little away from them, lies, gets up
      combat.onKnockdown = (fx, fz) => {
        if (knock || ctx.player.mode !== 'foot') return;
        const p = ctx.player.position;
        const dx = p.x - fx, dz = p.z - fz, d = Math.hypot(dx, dz) || 1;
        knock = { t: 0, vx: (dx / d) * 2.2, vz: (dz / d) * 2.2, vy: 2.2, landed: false, yaw: headingOf(-dx, -dz) };
      };
    },

    update(dt, ctx) {
      const pl = ctx.player;
      if (ctx.ui.state.mode !== pl.mode) ctx.ui.set({ mode: pl.mode });

      let poseSpeed = 0;
      let air = false;
      let sit = 0;
      combat.setDown(!!knock);
      combat.control(dt, cam, facing, pl.mode === 'foot' && !knock);
      if (pl.mode === 'foot') {
        stepFoot(dt, ctx);
        poseSpeed = Math.hypot(vx, vz);
        air = !grounded;
        camSpeed = poseSpeed;
        if (poseSpeed > 0.3) camHeading = headingOf(vx, vz);
        ctx.collision.setObstacles('player', [Object.assign(obsFoot, { x: pl.position.x, z: pl.position.z, vx, vz, kind: 'player' as const })]);
      } else {
        vx = vz = vy = 0; accelFwd = 0;
        grounded = true;
        facing = pl.heading;
        // Observed speed (entering / exiting walks) for the leg animation.
        const obs = Math.hypot(pl.position.x - lastX, pl.position.z - lastZ) / Math.max(dt, 1e-3);
        obsSpeed = obs > 30 ? 0 : obsSpeed + (obs - obsSpeed) * Math.min(1, dt * 14);
        camSpeed = 0;
        if (pl.mode === 'seated') {
          sit = 1;
          groundY = pl.position.y;
          ctx.collision.setObstacles('player', [Object.assign(obsFoot, { x: pl.position.x, z: pl.position.z, vx: 0, vz: 0, kind: 'player' as const })]);
        } else if (pl.mode === 'driving' && vehicleBridge.car) {
          const c = vehicleBridge.car;
          const fx = -Math.sin(c.heading), fz = -Math.cos(c.heading);
          c.circles.forEach((off, k) => {
            const o = (carObs[k] ??= { id: `player_car_${k}`, x: 0, z: 0, radius: 0, vx: 0, vz: 0, kind: 'player_vehicle' });
            Object.assign(o, { x: c.x + fx * off, z: c.z + fz * off, vx: c.vx, vz: c.vz, radius: c.radius });
          });
          carObs.length = c.circles.length;
          ctx.collision.setObstacles('player', carObs);
        } else {
          groundY = pl.position.y;
          ctx.collision.setObstacles('player', [Object.assign(obsFoot, { x: pl.position.x, z: pl.position.z, vx: 0, vz: 0, kind: 'player' as const })]);
        }
        poseSpeed = pl.mode === 'driving' ? 0 : obsSpeed;
      }

      // Driving: the character sits on the vehicle's seat (parented to it, so lean and slope carry over).
      const bc = vehicleBridge.car;
      const seated = pl.mode === 'driving' && !!bc;
      const wantParent: THREE.Object3D = seated ? bc!.object : ctx.scene;
      if (rig.root.parent !== wantParent) wantParent.add(rig.root);
      const visible = pl.mode !== 'entering_vehicle' || vehicleBridge.charVisible;
      rig.setVisible(visible && cam.distance > 0.85);
      let drive = 0, ride = 0, footDown = 0;
      if (seated) {
        const pose = bc!.pose;
        rig.root.position.set(bc!.seat.x, bc!.seat.y - POSE_HIP_HEIGHT[pose], bc!.seat.z);
        rig.root.rotation.set(0, 0, 0);
        if (pose === 'drive') drive = 1; else { ride = 1; footDown = bc!.speed < 1.5 ? 1 : 0; }
      } else {
        rig.root.position.set(pl.position.x, pl.position.y, pl.position.z);
        rig.root.rotation.set(0, knock ? knock.yaw : pl.mode === 'foot' ? facing : pl.heading, 0);
      }
      rig.shadow.visible = !seated;
      rig.update(dt, {
        speed: poseSpeed, air, vy, sit, accel: accelFwd, drive, ride, footDown, grip: bc && GRIP[bc.modelId],
        tumble: knock ? knockTheta / (Math.PI / 2) : 0,
        reach: pl.mode === 'entering_vehicle' && vehicleBridge.reach ? 1 : 0,
        seatHeight: pl.mode === 'seated' ? pl.position.y - ctx.collision.groundAt(pl.position.x, pl.position.z, pl.position.y - 0.25, 0) : undefined,
        groundAt: (x, z, y) => ctx.collision.groundAt(x, z, y, 0.1),
      });
      rig.shadow.position.y = groundY - pl.position.y + 0.04;
      combat.pose(rig.root.visible ? rig.person : undefined, cam);

      lastX = pl.position.x; lastZ = pl.position.z; lastHeading = pl.heading;
    },

    lateUpdate(dt, ctx) {
      cam.update(clamp(dt, 0, 0.1), ctx, camSpeed, camHeading);
      combat.late(dt, cam);
    },

    dispose() { rig?.dispose(); combat.dispose(); },
  };
}
