"use client";

/**
 * @author: @dorianbaffier
 * @description: Activity Terrain
 * @version: 1.0.0
 * @date: 2026-10-14
 * @license: MIT
 * @website: https://kokonutui.com
 * @github: https://github.com/kokonut-labs/kokonutui
 *
 * The 3D view is drawn with three.js: bevelled columns stretched in the vertex
 * shader, lit by a soft key light and a room environment, with cast shadows.
 */

import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Box3,
  Color,
  DirectionalLight,
  Euler,
  HemisphereLight,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshDepthMaterial,
  MeshStandardMaterial,
  NeutralToneMapping,
  PCFShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  Quaternion,
  Raycaster,
  Scene,
  ShadowMaterial,
  type Texture,
  Vector2,
  Vector3,
  type WebGLProgramParametersWithUniforms,
  WebGLRenderer,
} from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { cn } from "@/lib/utils";

const GAP = 0.18;
// Bevel on each column's edges, in cells.
const RADIUS = 0.085;
// Vertical field of view: enough perspective to give depth, not so much that
// the far end shrinks away.
const FOV = 20;
// Tallest column, in cells. The terrain picks a height in this range that
// fills its canvas.
const MIN_PEAK = 2.6;
const MAX_PEAK = 7;
// Of the height that would just fill the canvas, the share the tallest column
// takes, leaving a little air above it.
const PEAK_FILL = 0.88;
// The plinth reaches this far past the board on every side, in cells.
const LIP = 0.32;
const PLINTH = 0.22;
const FLOOR = 0.06;
const DEG = Math.PI / 180;
// Tilt of the terrain view; flat is looking straight down.
const PITCH_TERRAIN = 52 * DEG;
const YAW_TERRAIN = 18 * DEG;
// A long, thin board sits squarer on, so it doesn't run off down a slope.
const YAW_LONG = 9 * DEG;
// How far it turns before the edges start pulling back.
const YAW_LIMIT = 38 * DEG;
const PITCH_LIMIT = 66 * DEG;
// Drag, in radians per px.
const DRAG_YAW = 0.32 * DEG;
const DRAG_PITCH = 0.36 * DEG;
// Spin keeps going after a flick and slows on this half-life, in seconds.
const SPIN_HALF_LIFE = 0.16;
// Springs, per second squared and per second.
const PITCH_STIFFNESS = 140;
const PITCH_DAMPING = 2 * Math.sqrt(PITCH_STIFFNESS);
const EDGE_STIFFNESS = 180;
const BUMP_STIFFNESS = 400;
const BUMP_DAMPING = 2 * Math.sqrt(BUMP_STIFFNESS) * 0.7;
const BUMP = 0.45;
// Columns rise in a wave from where you grabbed; the far end lags by this
// share of the whole rise.
const WAVE = 0.7;
const PADDING = 30;
const PADDING_NARROW = 16;
const paddingFor = (width: number) => (width < 480 ? PADDING_NARROW : PADDING);
const REST_EPSILON = 0.0005;

export interface TerrainCell {
  row: number;
  col: number;
  value: number;
  /** The part of the value drawn in the accent color. */
  marked: number;
}

export interface ActivityTerrainProps {
  /** One value per column, for each row. */
  grid: readonly (readonly number[])[];
  /** The part of each value to cap in the accent color. */
  marked?: readonly (readonly number[])[];
  rowLabels: readonly string[];
  /** An empty string leaves a column without a label. */
  columnLabels: readonly string[];
  /** Says what the terrain shows, for a screen reader. */
  label: string;
  /** Gives each row its own shade in the terrain view, rather than shading by value. */
  shadeRows?: boolean;
  /** Start in the flat, heatmap view. */
  defaultFlat?: boolean;
  /** The figures above the terrain, for the cell under the pointer or for all of it. */
  readout: (cell: TerrainCell | null) => ReactNode;
  /** Anything else for the top right, before the view switch. */
  controls?: ReactNode;
  canvasClassName?: string;
  className?: string;
}

interface Cell extends TerrainCell {
  index: number;
  level: number;
  /** Share of the largest value, eased so small values still read. */
  tone: number;
  /** Share of the tallest column. */
  height: number;
  /** Share of this column that is marked. */
  share: number;
}

interface Palette {
  levels: Color[];
  accent: Color;
  dark: boolean;
}

interface Gl {
  renderer: WebGLRenderer;
  scene: Scene;
  camera: PerspectiveCamera;
  mesh: InstancedMesh;
  material: MeshStandardMaterial;
  heights: InstancedBufferAttribute;
  shares: InstancedBufferAttribute;
  key: DirectionalLight;
  fill: HemisphereLight;
  ground: Mesh<PlaneGeometry, ShadowMaterial>;
  plinth: Mesh<RoundedBoxGeometry, MeshStandardMaterial>;
  uniforms: {
    uAccent: { value: Color };
    uAo: { value: number };
    uGlow: { value: number };
    uRise: { value: number };
    uRadius: { value: number };
    uSize: { value: Vector2 };
  };
}

const LEVEL_FILL = [
  "bg-[var(--terrain-0)]",
  "bg-[var(--terrain-1)]",
  "bg-[var(--terrain-2)]",
  "bg-[var(--terrain-3)]",
  "bg-[var(--terrain-4)]",
];

const clamp = (v: number, min: number, max: number) =>
  Math.min(max, Math.max(min, v));

// A gentle overshoot, so each column pops as it lands.
function easeOutBack(t: number) {
  const c = 1.4;
  const u = t - 1;
  return 1 + (c + 1) * u * u * u + c * u * u;
}

// Resistance past an edge: the further out, the less it moves.
function rubber(value: number, min: number, max: number) {
  if (value < min) {
    return min - 0.18 * (1 - Math.exp((value - min) / 0.18));
  }
  if (value > max) {
    return max + 0.18 * (1 - Math.exp((max - value) / 0.18));
  }
  return value;
}

function buildCells(
  grid: readonly (readonly number[])[],
  marked: readonly (readonly number[])[] | undefined
) {
  const max = Math.max(1e-9, ...grid.flat());
  return grid
    .flatMap((values, row) =>
      values.map((value, col) => {
        const norm = value / max;
        const part = Math.min(value, marked?.[row]?.[col] ?? 0);
        return {
          index: 0,
          col,
          row,
          value,
          marked: part,
          level: value <= 0 ? 0 : Math.max(1, Math.ceil(norm ** 0.7 * 4)),
          tone: value <= 0 ? 0 : norm ** 0.7,
          height: value <= 0 ? 0 : 0.03 + 0.97 * norm ** 0.8,
          share: value > 0 ? part / value : 0,
        };
      })
    )
    .map((cell, index): Cell => ({ ...cell, index }));
}

/** How deep a row is, in columns. A few rows over many columns stretch, so each one can be told apart. */
const depthFor = (cols: number, rows: number) =>
  clamp(cols / Math.max(1, rows) / 4.5, 1, 2.2);

const restingYaw = (cols: number, rows: number) =>
  cols > rows * 6 ? YAW_LONG : YAW_TERRAIN;

/** Space for the longest row label, at the size it is drawn. */
const gutterFor = (labels: readonly string[]) =>
  Math.max(0, ...labels.map((text) => text.length)) * 6.2;

function hexToRgb(value: string) {
  const hex = value.trim().replace("#", "");
  const n = Number.parseInt(
    hex.length === 3 ? hex.replace(/./g, "$&$&") : hex,
    16
  );
  return [Math.floor(n / 65_536) % 256, Math.floor(n / 256) % 256, n % 256];
}

function readPalette(node: HTMLElement): Palette {
  const style = getComputedStyle(node);
  const read = (name: string) =>
    style.getPropertyValue(name).trim() || "#888888";
  const [r, g, b] = hexToRgb(read("--terrain-0"));
  return {
    levels: [0, 1, 2, 3, 4].map((l) => new Color(read(`--terrain-${l}`))),
    accent: new Color(read("--terrain-accent")),
    dark: (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.5,
  };
}

/** A smooth ramp through the four lit shades, for a value from 0 to 1. */
function ramp(levels: Color[], t: number, out: Color) {
  const x = clamp(t, 0, 1) * 3;
  const i = Math.min(2, Math.floor(x));
  return out.lerpColors(levels[1 + i], levels[2 + i], x - i);
}

function supportsWebGl() {
  if (typeof document === "undefined") {
    return true;
  }
  try {
    const gl = document.createElement("canvas").getContext("webgl2");
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    return Boolean(gl);
  } catch {
    return false;
  }
}

// Columns are one unit tall in the geometry; the vertex shader stretches the
// straight middle to the column's height and keeps the bevels round.
const STRETCH_HEAD = /* glsl */ `
attribute float aHeight;
attribute float aShare;
uniform float uRadius;
varying float vLocalY;
varying float vHeight;
varying float vShare;
`;
const STRETCH = /* glsl */ `
#include <begin_vertex>
{
  float t = position.y + 0.5;
  float k = min(1.0, aHeight / (2.0 * uRadius));
  float y;
  if (t < uRadius) {
    y = t * k;
  } else if (t > 1.0 - uRadius) {
    y = aHeight - (1.0 - t) * k;
  } else {
    y = mix(uRadius * k, aHeight - uRadius * k, (t - uRadius) / (1.0 - 2.0 * uRadius));
  }
  transformed.y = y;
  vLocalY = y;
  vHeight = aHeight;
  vShare = aShare;
}
`;

function stretchVertex(shader: WebGLProgramParametersWithUniforms) {
  shader.vertexShader = shader.vertexShader
    .replace("#include <common>", `#include <common>\n${STRETCH_HEAD}`)
    .replace("#include <begin_vertex>", STRETCH);
}

function createGl(
  canvas: HTMLCanvasElement,
  cells: readonly Cell[],
  weeks: number,
  deep: number,
  span: number
): { gl: Gl; dispose: () => void } {
  const renderer = new WebGLRenderer({
    canvas,
    antialias: true,
    alpha: true,
    powerPreference: "low-power",
  });
  renderer.setClearColor(0x000000, 0);
  renderer.toneMapping = NeutralToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;

  const scene = new Scene();
  const camera = new PerspectiveCamera(FOV, 1, 0.1, 1000);

  const pmrem = new PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const env: Texture = pmrem.fromScene(room, 0.04).texture;
  room.dispose();
  pmrem.dispose();

  const uniforms = {
    uAccent: { value: new Color() },
    uAo: { value: 0.6 },
    uGlow: { value: 0 },
    uRise: { value: 0 },
    uRadius: { value: RADIUS },
    uSize: { value: new Vector2(1 - GAP, deep - GAP) },
  };

  const geometry = new RoundedBoxGeometry(
    1 - GAP,
    1,
    deep - GAP,
    4,
    RADIUS
  );
  const heights = new InstancedBufferAttribute(
    new Float32Array(cells.length),
    1
  );
  const shares = new InstancedBufferAttribute(
    new Float32Array(cells.length),
    1
  );
  geometry.setAttribute("aHeight", heights);
  geometry.setAttribute("aShare", shares);

  const material = new MeshStandardMaterial({
    roughness: 0.58,
    metalness: 0,
    envMap: env,
  });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    stretchVertex(shader);
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        "#include <common>\nvarying float vUp;\nvarying vec2 vFoot;\nuniform vec2 uSize;"
      )
      .replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nvUp = normal.y;\nvFoot = position.xz / uSize;"
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
uniform vec3 uAccent;
uniform float uAo;
uniform float uGlow;
uniform float uRise;
varying float vLocalY;
varying float vHeight;
varying float vShare;
varying float vUp;
varying vec2 vFoot;`
      )
      .replace(
        "#include <color_fragment>",
        /* glsl */ `#include <color_fragment>
float onTop = smoothstep(0.55, 0.95, vUp);
// The marked part is the top floors of the walls; seen flat, the roof shows a panel
// with the same share of its area, so the heatmap agrees.
float panel = step(max(abs(vFoot.x), abs(vFoot.y)), 0.5 * sqrt(vShare));
float walls = step(vHeight * (1.0 - vShare), vLocalY);
// Standing up, the band on the walls carries the share, and the roof only
// takes a tint, so a big roof doesn't overstate a small part.
float roof = mix(panel, 0.3, smoothstep(0.35, 0.9, uRise));
float marked = vShare > 0.0 ? mix(walls, roof, onTop) : 0.0;
diffuseColor.rgb = mix(diffuseColor.rgb, uAccent, marked);
// Darker toward the foot of each wall, as light can't reach it, so tall
// columns shade up from the board.
float foot = mix(uAo, 1.0, smoothstep(0.0, max(1.2, vHeight * 0.85), vLocalY));
diffuseColor.rgb *= mix(foot, 1.0, onTop);`
      )
      .replace(
        "#include <emissivemap_fragment>",
        /* glsl */ `#include <emissivemap_fragment>
totalEmissiveRadiance += diffuseColor.rgb * uGlow * onTop * smoothstep(0.3, 1.0, vHeight / 6.0);`
      );
  };
  material.customProgramCacheKey = () => "terrain-column";

  const depth = new MeshDepthMaterial();
  depth.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    stretchVertex(shader);
  };
  depth.customProgramCacheKey = () => "terrain-column-depth";

  const mesh = new InstancedMesh(geometry, material, cells.length);
  mesh.customDepthMaterial = depth;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  // The geometry's bounds don't know about the stretch.
  mesh.frustumCulled = false;
  const at = new Matrix4();
  for (const cell of cells) {
    at.makeTranslation(
      cell.col - weeks / 2 + (1 - GAP) / 2,
      0,
      cell.row * deep - span / 2 + (deep - GAP) / 2
    );
    mesh.setMatrixAt(cell.index, at);
    mesh.setColorAt(cell.index, new Color());
  }
  scene.add(mesh);

  const ground = new Mesh(
    new PlaneGeometry(400, 400),
    new ShadowMaterial({ opacity: 0.2 })
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  // A low slab under the board, so it reads as one object and the columns'
  // shadows have somewhere to land.
  const plinth = new Mesh(
    new RoundedBoxGeometry(
      weeks - GAP + LIP * 2,
      PLINTH,
      span - GAP + LIP * 2,
      4,
      0.1
    ),
    new MeshStandardMaterial({ roughness: 0.85, metalness: 0, envMap: env })
  );
  plinth.position.set(-GAP / 2, -PLINTH / 2, -GAP / 2);
  plinth.receiveShadow = true;
  plinth.castShadow = true;
  scene.add(plinth);
  ground.position.y = -PLINTH;

  // Key light from high on the front left, so walls facing the viewer are lit
  // and shadows fall short, back and away.
  const key = new DirectionalLight(0xffffff, 2.4);
  key.position.set(-0.45, 1.3, 0.6).normalize().multiplyScalar(60);
  key.castShadow = true;
  const reach = Math.hypot(weeks, span) / 2 + 2;
  Object.assign(key.shadow.camera, {
    left: -reach,
    right: reach,
    top: reach,
    bottom: -reach,
    near: 1,
    far: 160,
  });
  key.shadow.camera.updateProjectionMatrix();
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.radius = 4;
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.02;
  scene.add(key);

  const fill = new HemisphereLight(0xffffff, 0x000000, 0.8);
  scene.add(fill);

  const gl: Gl = {
    renderer,
    scene,
    camera,
    mesh,
    material,
    heights,
    shares,
    key,
    fill,
    ground,
    plinth,
    uniforms,
  };
  const dispose = () => {
    geometry.dispose();
    material.dispose();
    depth.dispose();
    ground.geometry.dispose();
    ground.material.dispose();
    plinth.geometry.dispose();
    plinth.material.dispose();
    env.dispose();
    mesh.dispose();
    key.dispose();
    renderer.dispose();
  };
  return { gl, dispose };
}

function applyTheme(gl: Gl, palette: Palette) {
  gl.uniforms.uAccent.value.copy(palette.accent);
  gl.plinth.material.color
    .copy(palette.levels[0])
    .lerp(palette.levels[palette.dark ? 1 : 0], palette.dark ? 0.12 : 0)
    .multiplyScalar(palette.dark ? 0.82 : 1.04);
  gl.plinth.material.envMapIntensity = palette.dark ? 0.4 : 0.7;
  if (palette.dark) {
    gl.key.intensity = 2.1;
    gl.fill.intensity = 0.45;
    gl.material.envMapIntensity = 0.55;
    gl.ground.material.opacity = 0.45;
    gl.uniforms.uAo.value = 0.42;
    gl.uniforms.uGlow.value = 0.12;
  } else {
    gl.key.intensity = 2.2;
    gl.fill.intensity = 0.9;
    gl.material.envMapIntensity = 0.75;
    gl.ground.material.opacity = 0.06;
    gl.uniforms.uAo.value = 0.62;
    gl.uniforms.uGlow.value = 0;
  }
}

const TURN = new Euler(0, 0, 0, "YXZ");
const INVERSE = new Quaternion();
const POINT = new Vector3();
const CORNERS = Array.from({ length: 8 }, () => new Vector3());

/**
 * Points the camera at the board for the current turn and tilt, at the
 * distance that fits the whole board, then shifts it to sit left of the row
 * labels.
 */
function aim(
  camera: PerspectiveCamera,
  s: {
    yaw: number;
    pitch: number;
    peak: number;
    width: number;
    height: number;
    gutter: number;
  },
  weeks: number,
  span: number
) {
  const lift = clamp(s.pitch / PITCH_TERRAIN, 0, 1.2);
  const top = s.peak * Math.min(lift, 1) + FLOOR;
  TURN.set(-(Math.PI / 2 - s.pitch), s.yaw, 0, "YXZ");
  camera.quaternion.setFromEuler(TURN);
  INVERSE.copy(camera.quaternion).invert();
  let i = 0;
  for (const x of [-weeks / 2 - LIP, weeks / 2 + LIP - GAP]) {
    for (const y of [-PLINTH, top]) {
      for (const z of [-span / 2 - LIP, span / 2 + LIP - GAP]) {
        CORNERS[i++].set(x, y, z).applyQuaternion(INVERSE);
      }
    }
  }
  const tan = Math.tan((FOV * DEG) / 2);
  const half = s.height / 2;
  const roomX = s.width - paddingFor(s.width) * 2 - s.gutter;
  const roomY = s.height - PADDING * 2;
  const bounds = { minX: 0, maxX: 0, minY: 0, maxY: 0 };
  const measure = (d: number) => {
    bounds.minX = Number.POSITIVE_INFINITY;
    bounds.maxX = Number.NEGATIVE_INFINITY;
    bounds.minY = Number.POSITIVE_INFINITY;
    bounds.maxY = Number.NEGATIVE_INFINITY;
    for (const p of CORNERS) {
      const k = half / ((d - p.z) * tan);
      bounds.minX = Math.min(bounds.minX, p.x * k);
      bounds.maxX = Math.max(bounds.maxX, p.x * k);
      bounds.minY = Math.min(bounds.minY, p.y * k);
      bounds.maxY = Math.max(bounds.maxY, p.y * k);
    }
    return (
      bounds.maxX - bounds.minX <= roomX && bounds.maxY - bounds.minY <= roomY
    );
  };
  let near = Math.max(...CORNERS.map((p) => p.z)) + 1;
  let far = near + 4000;
  for (let step = 0; step < 32; step++) {
    const mid = (near + far) / 2;
    if (measure(mid)) {
      far = mid;
    } else {
      near = mid;
    }
  }
  const d = far;
  measure(d);
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;
  camera.aspect = s.width / s.height;
  camera.near = Math.max(0.1, d - 80);
  camera.far = d + 80;
  camera.setViewOffset(
    s.width,
    s.height,
    cx + s.gutter / 2,
    6 - cy,
    s.width,
    s.height
  );
  camera.position.set(0, 0, d).applyQuaternion(camera.quaternion);
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  return { lift, spare: roomY - (bounds.maxY - bounds.minY) };
}

/** The column height, in cells, that makes the resting terrain fill its canvas. */
function peakFor(
  s: Parameters<typeof aim>[1],
  weeks: number,
  rows: number,
  span: number
) {
  const camera = new PerspectiveCamera(FOV, 1);
  const rest = { ...s, yaw: restingYaw(weeks, rows), pitch: PITCH_TERRAIN };
  let low = 0;
  let high = MAX_PEAK / PEAK_FILL;
  for (let step = 0; step < 16; step++) {
    rest.peak = (low + high) / 2;
    if (aim(camera, rest, weeks, span).spare > 1) {
      low = rest.peak;
    } else {
      high = rest.peak;
    }
  }
  return clamp(low * PEAK_FILL, MIN_PEAK, MAX_PEAK);
}

/** A plain heatmap, for browsers that can't draw the 3D view. */
function FlatGrid({
  cells,
  weeks,
  hovered,
  onHover,
}: {
  cells: readonly Cell[];
  weeks: number;
  hovered: number;
  onHover: (cell: Cell | null) => void;
}) {
  return (
    <div
      className="grid gap-[3px] py-4"
      onPointerLeave={() => onHover(null)}
      style={{ gridTemplateColumns: `repeat(${weeks}, minmax(0, 1fr))` }}
    >
      {cells.map((cell) => (
        <span
          className={cn(
            "aspect-square rounded-[2px]",
            cell.share > 0 ? "bg-[var(--terrain-accent)]" : LEVEL_FILL[cell.level],
            hovered >= 0 && hovered !== cell.index && "opacity-50"
          )}
          key={cell.index}
          onPointerEnter={() => onHover(cell)}
        />
      ))}
    </div>
  );
}

export default function ActivityTerrain({
  grid,
  marked,
  rowLabels,
  columnLabels,
  label,
  shadeRows = false,
  defaultFlat = false,
  readout,
  controls,
  canvasClassName,
  className,
}: ActivityTerrainProps) {
  const cells = useMemo(() => buildCells(grid, marked), [grid, marked]);
  const rows = grid.length;
  const weeks = grid[0]?.length ?? 0;
  // Every row is `deep` cells from front to back.
  const deep = depthFor(weeks, rows);
  const span = rows * deep;
  const [flat, setFlat] = useState(defaultFlat);
  const [active, setActive] = useState<Cell | null>(null);
  const [dragging, setDragging] = useState(false);
  const [webGl, setWebGl] = useState(supportsWebGl);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const glRef = useRef<Gl | null>(null);
  const paletteRef = useRef<Palette | null>(null);
  const columnRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const rowRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const sim = useRef({
    yaw: 0,
    yawSpeed: 0,
    // The intro tilts it up from flat once it's on screen.
    pitch: 0,
    pitchSpeed: 0,
    pitchTarget: defaultFlat ? 0 : PITCH_TERRAIN,
    bumps: new Float64Array(cells.length),
    bumpSpeeds: new Float64Array(cells.length),
    hovered: -1,
    origin: { col: 0, row: 3 },
    peak: 4,
    // Room on the right for the row labels.
    gutter: 0,
    width: 0,
    height: 0,
    drag: null as null | {
      id: number;
      x: number;
      y: number;
      yaw: number;
      pitch: number;
      moved: boolean;
      samples: { t: number; x: number; y: number }[];
    },
    raf: 0,
    last: 0,
    visible: false,
    started: false,
    reduceMotion: false,
  });
  const cellsRef = useRef(cells);
  cellsRef.current = cells;
  if (sim.current.bumps.length !== cells.length) {
    sim.current.bumps = new Float64Array(cells.length);
    sim.current.bumpSpeeds = new Float64Array(cells.length);
  }

  // How tall each column stands right now: the rise travels as a wave out
  // from the origin, and each column overshoots a touch as it lands.
  const columnHeight = useCallback(
    (cell: Cell, lift: number) => {
      const s = sim.current;
      const span = Math.hypot(weeks, rows) || 1;
      const d =
        Math.hypot(cell.col - s.origin.col, cell.row - s.origin.row) / span;
      const local = clamp(lift * (1 + WAVE) - d * WAVE, 0, 1);
      return (
        FLOOR + cell.height * s.peak * easeOutBack(local) + s.bumps[cell.index]
      );
    },
    [weeks, rows]
  );

  // Columns are named along the front edge and rows along the right one, where
  // nothing stands in front of them at the resting turn.
  const placeLabels = useCallback(
    (camera: PerspectiveCamera) => {
      const s = sim.current;
      const toScreen = (x: number, y: number, z: number) => {
        POINT.set(x, y, z).project(camera);
        return [((POINT.x + 1) / 2) * s.width, ((1 - POINT.y) / 2) * s.height];
      };
      // A label that would run into the one before it is left out.
      let edge = Number.NEGATIVE_INFINITY;
      columnLabels.forEach((text, col) => {
        const el = columnRefs.current[col];
        if (!(text && el)) {
          return;
        }
        const [x, y] = toScreen(
          col + 0.41 - weeks / 2,
          -PLINTH,
          span / 2 + LIP - GAP
        );
        const half = el.offsetWidth / 2;
        const show = x - half > edge + 8;
        el.style.opacity = show ? "1" : "0";
        if (show) {
          el.style.transform = `translate(${x - half}px, ${y + 7}px)`;
          edge = x + half;
        }
      });
      edge = Number.NEGATIVE_INFINITY;
      rowLabels.forEach((text, row) => {
        const el = rowRefs.current[row];
        if (!(text && el)) {
          return;
        }
        const [x, y] = toScreen(
          weeks / 2 + LIP - GAP,
          0,
          (row + 0.5) * deep - GAP / 2 - span / 2
        );
        const show = y > edge + 13;
        el.style.opacity = show ? "1" : "0";
        if (show) {
          el.style.transform = `translate(${x + 9}px, ${y - el.offsetHeight / 2}px)`;
          edge = y;
        }
      });
    },
    [weeks, deep, span, rowLabels, columnLabels]
  );

  const draw = useCallback(() => {
    const s = sim.current;
    const g = glRef.current;
    const canvas = canvasRef.current;
    if (!(g && canvas && s.width && s.height)) {
      return;
    }
    // Colours come from CSS, read once per theme rather than every frame.
    if (!paletteRef.current) {
      paletteRef.current = readPalette(canvas);
      applyTheme(g, paletteRef.current);
    }
    const palette = paletteRef.current;
    const { lift } = aim(g.camera, s, weeks, span);
    const rise = clamp(lift, 0, 1);
    g.uniforms.uRise.value = rise;
    const color = new Color();
    const heights = g.heights.array as Float32Array;
    const shares = g.shares.array as Float32Array;
    for (const cell of cellsRef.current) {
      heights[cell.index] = columnHeight(cell, lift);
      shares[cell.index] = cell.share;
      if (cell.value <= 0) {
        color.copy(palette.levels[0]);
      } else {
        ramp(palette.levels, cell.tone, color);
        if (shadeRows) {
          // Seen from above the shade carries the value; standing up, the
          // height does, so the shade is free to tell the rows apart.
          color.lerp(palette.levels[4 - Math.min(cell.row, 3)], rise);
        }
      }
      if (cell.index === s.hovered) {
        color.copy(palette.levels[4]);
      } else if (s.hovered >= 0) {
        // Everything else steps back, so the one being read stands out.
        color.lerp(palette.levels[0], 0.5);
      }
      g.mesh.setColorAt(cell.index, color);
    }
    g.heights.needsUpdate = true;
    g.shares.needsUpdate = true;
    if (g.mesh.instanceColor) {
      g.mesh.instanceColor.needsUpdate = true;
    }
    g.renderer.render(g.scene, g.camera);
    placeLabels(g.camera);
  }, [columnHeight, placeLabels, weeks, span, shadeRows]);

  const raycaster = useMemo(() => new Raycaster(), []);
  const hitTest = useCallback(
    (x: number, y: number) => {
      const s = sim.current;
      const g = glRef.current;
      if (!(g && s.width && s.height)) {
        return null;
      }
      const { lift } = aim(g.camera, s, weeks, span);
      raycaster.setFromCamera(
        new Vector2((x / s.width) * 2 - 1, 1 - (y / s.height) * 2),
        g.camera
      );
      const box = new Box3();
      const hit = new Vector3();
      let best: Cell | null = null;
      let bestDistance = Number.POSITIVE_INFINITY;
      for (const cell of cellsRef.current) {
        const x0 = cell.col - weeks / 2;
        const z0 = cell.row * deep - span / 2;
        box.min.set(x0, 0, z0);
        box.max.set(x0 + 1 - GAP, columnHeight(cell, lift), z0 + deep - GAP);
        if (raycaster.ray.intersectBox(box, hit)) {
          const distance = hit.distanceToSquared(raycaster.ray.origin);
          if (distance < bestDistance) {
            bestDistance = distance;
            best = cell;
          }
        }
      }
      return best;
    },
    [columnHeight, raycaster, weeks, deep, span]
  );

  const stepSprings = useCallback((dt: number) => {
    const s = sim.current;
    let energy = 0;
    if (!s.drag) {
      // Spin coasts, then the edge pulls it back in range.
      s.yawSpeed *= 0.5 ** (dt / SPIN_HALF_LIFE);
      let target = s.yaw;
      if (s.pitchTarget === 0) {
        // Flat is always square on.
        target = 0;
      } else if (s.yaw > YAW_LIMIT) {
        target = YAW_LIMIT;
      } else if (s.yaw < -YAW_LIMIT) {
        target = -YAW_LIMIT;
      }
      if (target !== s.yaw) {
        s.yawSpeed +=
          ((target - s.yaw) * EDGE_STIFFNESS -
            s.yawSpeed * 2 * Math.sqrt(EDGE_STIFFNESS)) *
          dt;
      }
      s.yaw += s.yawSpeed * dt;
      energy = Math.max(energy, Math.abs(s.yawSpeed), Math.abs(target - s.yaw));

      const force =
        (s.pitchTarget - s.pitch) * PITCH_STIFFNESS -
        s.pitchSpeed * PITCH_DAMPING;
      s.pitchSpeed += force * dt;
      s.pitch += s.pitchSpeed * dt;
      energy = Math.max(
        energy,
        Math.abs(s.pitchSpeed),
        Math.abs(s.pitchTarget - s.pitch)
      );
    }
    for (let i = 0; i < s.bumps.length; i++) {
      const target = i === s.hovered && s.pitch > 0.1 ? BUMP : 0;
      s.bumpSpeeds[i] +=
        ((target - s.bumps[i]) * BUMP_STIFFNESS -
          s.bumpSpeeds[i] * BUMP_DAMPING) *
        dt;
      s.bumps[i] += s.bumpSpeeds[i] * dt;
      energy = Math.max(
        energy,
        Math.abs(s.bumpSpeeds[i]) * 0.1,
        Math.abs(target - s.bumps[i])
      );
    }
    return energy;
  }, []);

  // The next frame always runs the newest tick, so figures that change halfway
  // through a movement are drawn at once.
  const loop = useRef<FrameRequestCallback>(() => undefined);
  const tick = useCallback(
    (now: number) => {
      const s = sim.current;
      s.raf = 0;
      const dt = s.last ? Math.min((now - s.last) / 1000, 1 / 30) : 1 / 60;
      s.last = now;
      const energy = stepSprings(dt);
      draw();
      if ((s.drag || energy > REST_EPSILON) && s.visible) {
        s.raf = requestAnimationFrame(loop.current);
      } else {
        s.last = 0;
      }
    },
    [draw, stepSprings]
  );
  loop.current = tick;

  // New figures for the same grid: repaint in place.
  const wakeRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    if (cells.length > 0) {
      wakeRef.current();
    }
  }, [cells]);

  // Swing round from straight on as it tilts up, coasting to a stop at
  // the resting turn.
  const turnIn = useCallback(() => {
    const s = sim.current;
    if (Math.abs(s.yaw) > 2 * DEG) {
      return;
    }
    if (s.reduceMotion) {
      s.yaw = restingYaw(weeks, rows);
    } else {
      // The speed that coasts from straight on to the resting turn.
      s.yawSpeed = (restingYaw(weeks, rows) * Math.LN2) / SPIN_HALF_LIFE;
    }
  }, [weeks, rows]);

  const wake = useCallback(() => {
    const s = sim.current;
    if (s.reduceMotion) {
      // No travel: everything lands where it's going.
      s.pitch = s.pitchTarget;
      s.yaw = clamp(s.yaw, -YAW_LIMIT, YAW_LIMIT);
      s.pitchSpeed = 0;
      s.yawSpeed = 0;
      s.bumps.fill(0);
      draw();
      return;
    }
    if (!s.raf && s.visible) {
      s.raf = requestAnimationFrame(tick);
    }
  }, [draw, tick]);

  wakeRef.current = wake;

  useEffect(() => {
    const s = sim.current;
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    let made: ReturnType<typeof createGl>;
    try {
      made = createGl(canvas, cellsRef.current, weeks, deep, span);
    } catch {
      // Drawn as a plain heatmap instead, from the next render.
      queueMicrotask(() => setWebGl(false));
      return;
    }
    glRef.current = made.gl;
    paletteRef.current = null;
    const lost = (event: Event) => {
      event.preventDefault();
      setWebGl(false);
    };
    canvas.addEventListener("webglcontextlost", lost);

    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    s.reduceMotion = motion.matches;
    const resize = new ResizeObserver(([entry]) => {
      s.width = entry.contentRect.width;
      s.height = entry.contentRect.height;
      s.gutter = gutterFor(rowLabels);
      s.peak = peakFor(s, weeks, rows, span);
      made.gl.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      made.gl.renderer.setSize(s.width, s.height, false);
      draw();
    });
    resize.observe(canvas);

    let onScreen = false;
    const update = () => {
      s.visible = onScreen && !document.hidden;
      if (s.visible) {
        if (!s.started) {
          s.started = true;
          if (s.pitchTarget > 0) {
            turnIn();
          }
        }
        wake();
      } else if (s.raf) {
        cancelAnimationFrame(s.raf);
        s.raf = 0;
        s.last = 0;
      }
    };
    const intersection = new IntersectionObserver(([entry]) => {
      onScreen = entry.isIntersecting;
      update();
    });
    intersection.observe(canvas);
    document.addEventListener("visibilitychange", update);

    // Repaint when the theme flips, since the scene reads its colours.
    const repaint = () => {
      paletteRef.current = null;
      draw();
    };
    const theme = new MutationObserver(repaint);
    theme.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style", "data-theme"],
    });
    const scheme = window.matchMedia("(prefers-color-scheme: dark)");
    scheme.addEventListener("change", repaint);

    return () => {
      resize.disconnect();
      intersection.disconnect();
      theme.disconnect();
      scheme.removeEventListener("change", repaint);
      document.removeEventListener("visibilitychange", update);
      canvas.removeEventListener("webglcontextlost", lost);
      cancelAnimationFrame(s.raf);
      s.raf = 0;
      glRef.current = null;
      made.dispose();
    };
  }, [draw, turnIn, wake, weeks, rows, deep, span, rowLabels]);

  const setView = (
    nextFlat: boolean,
    origin?: { col: number; row: number }
  ) => {
    const s = sim.current;
    setFlat(nextFlat);
    s.origin = origin ?? { col: nextFlat ? weeks : 0, row: rows / 2 };
    s.pitchTarget = nextFlat ? 0 : PITCH_TERRAIN;
    s.yawSpeed = 0;
    if (!nextFlat) {
      turnIn();
    }
    wake();
  };

  const localPoint = (event: PointerEvent) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    return rect
      ? { x: event.clientX - rect.left, y: event.clientY - rect.top }
      : { x: 0, y: 0 };
  };

  const hover = (cell: Cell | null) => {
    const s = sim.current;
    const index = cell ? cell.index : -1;
    if (index !== s.hovered) {
      s.hovered = index;
      setActive(cell);
      if (s.reduceMotion) {
        draw();
      } else {
        wake();
      }
    }
  };

  const handlePointerDown = (event: PointerEvent<HTMLCanvasElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) {
      return;
    }
    const s = sim.current;
    const { x, y } = localPoint(event);
    event.currentTarget.setPointerCapture(event.pointerId);
    const cell = hitTest(x, y);
    if (cell) {
      s.origin = { col: cell.col, row: cell.row };
    }
    s.drag = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      yaw: s.yaw,
      pitch: s.pitch,
      moved: false,
      samples: [{ t: event.timeStamp, x: event.clientX, y: event.clientY }],
    };
    s.yawSpeed = 0;
    s.pitchSpeed = 0;
    setDragging(true);
    hover(cell);
    wake();
  };

  const handlePointerMove = (event: PointerEvent<HTMLCanvasElement>) => {
    const s = sim.current;
    const drag = s.drag;
    if (!drag || drag.id !== event.pointerId) {
      if (event.pointerType === "mouse") {
        const { x, y } = localPoint(event);
        hover(hitTest(x, y));
      }
      return;
    }
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) > 4) {
      drag.moved = true;
    }
    if (!drag.moved) {
      return;
    }
    s.yaw = rubber(drag.yaw + dx * DRAG_YAW, -YAW_LIMIT, YAW_LIMIT);
    s.pitch = rubber(drag.pitch + dy * DRAG_PITCH, 0, PITCH_LIMIT);
    drag.samples.push({
      t: event.timeStamp,
      x: event.clientX,
      y: event.clientY,
    });
    if (drag.samples.length > 5) {
      drag.samples.shift();
    }
    if (s.reduceMotion) {
      draw();
    } else {
      wake();
    }
  };

  const handlePointerUp = (event: PointerEvent<HTMLCanvasElement>) => {
    const s = sim.current;
    const drag = s.drag;
    if (!drag || drag.id !== event.pointerId) {
      return;
    }
    s.drag = null;
    setDragging(false);
    if (!drag.moved) {
      wake();
      return;
    }
    // Velocity from the last few samples, in px per second.
    const first = drag.samples[0];
    const lastSample = drag.samples.at(-1) ?? first;
    const dt = Math.max((lastSample.t - first.t) / 1000, 0.016);
    const vx = (lastSample.x - first.x) / dt;
    const vy = (lastSample.y - first.y) / dt;
    const recent = event.timeStamp - lastSample.t < 80;
    s.yawSpeed = recent ? vx * DRAG_YAW : 0;
    s.pitchSpeed = recent ? vy * DRAG_PITCH : 0;
    // Land on whichever view the throw is heading for.
    const projected = s.pitch + s.pitchSpeed * 0.15;
    const nextFlat = projected < PITCH_TERRAIN / 2;
    setFlat(nextFlat);
    s.pitchTarget = nextFlat ? 0 : PITCH_TERRAIN;
    wake();
  };

  const handlePointerLeave = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!sim.current.drag && event.pointerType === "mouse") {
      hover(null);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLCanvasElement>) => {
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const move = moves[event.key];
    if (!move) {
      return;
    }
    event.preventDefault();
    const list = cellsRef.current;
    const current = list[sim.current.hovered] ?? list.at(-1);
    if (!current) {
      return;
    }
    const col = current.col + move[0];
    const row = current.row + move[1];
    const next = list.find((c) => c.col === col && c.row === row);
    hover(next ?? current);
  };

  return (
    <div
      className={cn(
        "w-full select-none text-ink",
        "[--terrain-0:#e9e9e4] [--terrain-1:#d3d8de] [--terrain-2:#9cb6d3] [--terrain-3:#4f8ad6] [--terrain-4:#1f5fc4] [--terrain-accent:#cf4a43] [--terrain-text:#62625d]",
        "dark:[--terrain-0:#232321] dark:[--terrain-1:#34373a] dark:[--terrain-2:#4b5f73] dark:[--terrain-3:#3f86c9] dark:[--terrain-4:#86cbff] dark:[--terrain-accent:#eb6a63] dark:[--terrain-text:#9d9d97]",
        className
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div aria-live="polite" className="min-w-0">
          {readout(active)}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {controls}
          {webGl && (
            <div className="flex rounded-full bg-wash p-0.5 text-[13.5px]">
              {(
                [
                  ["3D", false],
                  ["Flat", true],
                ] as const
              ).map(([name, value]) => (
                <button
                  aria-pressed={flat === value}
                  className={cn(
                    "h-7 cursor-pointer rounded-full px-3 transition-colors duration-200 ease-out",
                    flat === value
                      ? "bg-ink font-medium text-paper"
                      : "text-muted hover:text-ink"
                  )}
                  key={name}
                  onClick={() => flat !== value && setView(value)}
                  type="button"
                >
                  {name}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {webGl ? (
        <div className="relative">
          <canvas
            aria-label={`${label}. Use the arrow keys to read each cell.`}
            className={cn(
              "block h-72 w-full touch-pan-y",
              dragging ? "cursor-grabbing" : "cursor-grab",
              canvasClassName
            )}
            onBlur={() => {
              // Keyboard reading ends with focus; don't leave a cell lit.
              if (!sim.current.drag) {
                hover(null);
              }
            }}
            onKeyDown={handleKeyDown}
            onLostPointerCapture={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onPointerDown={handlePointerDown}
            onPointerLeave={handlePointerLeave}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            ref={canvasRef}
            role="img"
            tabIndex={0}
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 overflow-hidden text-[12px] text-[var(--terrain-text)]"
          >
            {columnLabels.map((text, col) =>
              text ? (
                <span
                  className="absolute top-0 left-0 whitespace-nowrap opacity-0"
                  key={`c${col}`}
                  ref={(el) => {
                    columnRefs.current[col] = el;
                  }}
                >
                  {text}
                </span>
              ) : null
            )}
            {rowLabels.map((text, row) =>
              text ? (
                <span
                  className="absolute top-0 left-0 whitespace-nowrap opacity-0"
                  key={`r${row}`}
                  ref={(el) => {
                    rowRefs.current[row] = el;
                  }}
                >
                  {text}
                </span>
              ) : null
            )}
          </div>
        </div>
      ) : (
        <div aria-label={label} role="img">
          <FlatGrid
            cells={cells}
            hovered={active?.index ?? -1}
            onHover={(cell) => setActive(cell)}
            weeks={weeks}
          />
        </div>
      )}
    </div>
  );
}
