import * as THREE from 'three';
import { CollisionWorld } from '../core/collision';
import { sharedUniforms, type GameContext, type System } from '../core/context';
import { InputManager } from '../core/input';
import { Interactions } from '../core/interaction';
import type { UiStore } from '../core/store';
import type { QualityTier, Road, RoadGraph, WorldManifest } from '../core/types';
import { createGameRenderer, type GameRenderer } from '../renderer';
import { createWorldSystem } from '../world';
import { createPlayerSystem } from '../player';
import { createVehiclesSystem } from '../vehicles';
import { createTrafficSystem } from '../traffic';
import { createPedestriansSystem } from '../pedestrians';
import { createInteriorsSystem } from '../interiors';
import { createEnvironmentSystem } from '../environment';
import { createTransitSystem } from '../transit';
import { createMinimapSystem } from '../minimap';
import { cullInstances } from '../renderer/instanceCulling';

export const QUALITY: Record<QualityTier['name'], QualityTier> = {
  // pixelScale is unused since the full-resolution renderer (kept: it is part of the QualityTier contract)
  low: { name: 'low', pixelScale: 1, drawDistance: 300, shadows: false, trafficCount: 24, pedestrianCount: 30 },
  medium: { name: 'medium', pixelScale: 1, drawDistance: 450, shadows: true, trafficCount: 90, pedestrianCount: 150 },
  high: { name: 'high', pixelScale: 1, drawDistance: 600, shadows: true, trafficCount: 140, pedestrianCount: 190 },
};

export function pickQuality(): QualityTier {
  const saved = localStorage.getItem('quality') as QualityTier['name'] | null;
  if (saved && QUALITY[saved]) return QUALITY[saved];
  const mobile = matchMedia('(pointer: coarse)').matches;
  return mobile ? QUALITY.low : QUALITY.medium;
}

export class Game {
  ctx!: GameContext;
  renderer!: GameRenderer;
  input!: InputManager;
  systems: System[] = [];
  private clock = new THREE.Clock();
  private frames = 0;
  private fpsTime = 0;
  private running = false;
  /**
   * Camera director (screenshots and cinematics only, set from the console; free roam leaves it undefined):
   * `before` runs after input is read (may steer), `after` after every system (may move the camera).
   */
  director?: { before?(dt: number, ctx: GameContext): void; after?(dt: number, ctx: GameContext): void };
  /** Fixed frame time for offline capture; undefined = real time. */
  fixedDt?: number;

  constructor(private canvas: HTMLCanvasElement, private ui: UiStore) {}

  async start() {
    const load = async <T,>(url: string): Promise<T> => {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`Failed to load ${url}: ${r.status}`);
      return r.json();
    };
    this.ui.set({ loading: { done: false, progress: 0.05, message: 'Loading map manifest' } });
    const [manifest, roads, graph] = await Promise.all([
      load<WorldManifest>('/world/manifest.json'),
      load<Road[]>('/world/roads.json'),
      load<RoadGraph>('/world/graph.json'),
    ]);

    const quality = pickQuality();
    this.renderer = createGameRenderer(this.canvas, quality);
    this.input = new InputManager(this.canvas);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, quality.drawDistance + 200);

    const debug = new URLSearchParams(location.search).has('debug');
    this.ctx = {
      scene, camera, canvas: this.canvas, manifest, roads, graph,
      input: this.input.state,
      player: {
        mode: 'foot',
        position: { x: manifest.spawn.x, y: 0, z: manifest.spawn.z },
        heading: manifest.spawn.heading,
        velocity: { x: 0, y: 0, z: 0 },
      },
      env: { time: 'day', rain: false },
      quality,
      collision: new CollisionWorld(),
      interactions: new Interactions(),
      ui: this.ui,
      debug,
      api: {},
    };
    this.ui.set({ debug, touch: matchMedia('(pointer: coarse)').matches });

    // Order matters: world first (colliders, ground), then actors, then interiors, then environment (lights/post).
    this.systems = [
      createWorldSystem(),
      createTransitSystem(),
      createEnvironmentSystem(),
      createInteriorsSystem(),
      createMinimapSystem(),
      createVehiclesSystem(),
      createPlayerSystem(),
      createTrafficSystem(),
      createPedestriansSystem(),
    ];
    let i = 0;
    for (const s of this.systems) {
      this.ui.set({ loading: { done: false, progress: 0.1 + (0.85 * i++) / this.systems.length, message: `Loading ${s.name}` } });
      await s.init(this.ctx);
    }
    window.addEventListener('resize', () => this.renderer.resize());
    this.ui.set({ loading: { done: true, progress: 1, message: 'Ready' } });
    this.running = true;
    this.clock.start();
    this.renderer.three.setAnimationLoop(() => this.frame());
  }

  private frame() {
    if (!this.running) return;
    const real = this.clock.getDelta();
    const dt = this.fixedDt ?? Math.min(real, 1 / 20);
    const ctx = this.ctx;
    ctx.input = this.input.update();
    this.director?.before?.(dt, ctx);
    sharedUniforms.uTime.value += dt;

    if (this.input.justPressed('F3') || this.input.justPressed('Backquote')) {
      ctx.debug = !ctx.debug;
      this.ui.set({ debug: ctx.debug });
    }

    for (const s of this.systems) s.update(dt, ctx);

    // Interaction prompt + trigger (core-owned so every system shares one button).
    const p = ctx.player.position;
    const it = ctx.interactions.pick(p.x, p.y, p.z);
    const prompt = it ? `${ctx.ui.state.touch ? '' : 'F  '}${it.label}` : undefined;
    if (prompt !== ctx.ui.state.prompt) ctx.ui.set({ prompt });
    if (it && ctx.input.interact) it.onInteract();

    for (const s of this.systems) s.lateUpdate?.(dt, ctx);
    this.director?.after?.(dt, ctx);

    if (ctx.debug) {
      const ray = new THREE.Ray(ctx.camera.position.clone(), ctx.camera.getWorldDirection(new THREE.Vector3()));
      const info = ctx.api.world?.inspect(ray);
      const cs = ctx.manifest.cellSize;
      const lines = [
        `pos x ${p.x.toFixed(1)} y ${p.y.toFixed(1)} z ${p.z.toFixed(1)}  cell ${Math.floor(p.x / cs)}_${Math.floor(p.z / cs)}`,
        `mode ${ctx.player.mode}${ctx.player.venueId ? '  venue ' + ctx.player.venueId + ' floor ' + ctx.player.floor : ''}${ctx.player.vehicleId ? '  vehicle ' + ctx.player.vehicleId : ''}`,
        `renderer ${this.renderer.backend} ${this.renderer.size().width}x${this.renderer.size().height}  draw calls ${this.renderer.three.info.render.calls}  tris ${this.renderer.three.info.render.triangles}`,
        `traffic ${ctx.api.traffic?.count() ?? 0}  quality ${ctx.quality.name}`,
      ];
      if (this.frames % 10 === 0) ctx.ui.set({ debugLines: lines, debugInfo: info });
    }

    // skip instanced copies that reach neither the screen nor a shadow in view (identical picture, less to draw)
    const uncull = cullInstances(ctx.scene, ctx.camera, this.renderer.three.shadowMap.enabled);
    this.renderer.render(ctx.scene, ctx.camera);
    uncull();

    this.frames++;
    this.fpsTime += dt;
    if (this.fpsTime > 0.5) {
      ctx.ui.set({ fps: Math.round(this.frames / this.fpsTime) });
      this.frames = 0;
      this.fpsTime = 0;
    }
  }

  /** Offline capture: stop the real-time loop and advance one frame per call (render included). */
  manual(on: boolean) { this.renderer.three.setAnimationLoop(on ? null : () => this.frame()); }
  step() { this.frame(); }

  setQuality(name: QualityTier['name']) {
    localStorage.setItem('quality', name);
    this.ctx.quality = QUALITY[name];
    this.renderer.setQuality(QUALITY[name]);
  }
}
