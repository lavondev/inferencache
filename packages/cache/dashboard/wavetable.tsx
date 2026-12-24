import { type MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Euler,
  Group,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  PerspectiveCamera,
  Plane,
  Quaternion,
  Raycaster,
  Scene,
  ShaderMaterial,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "three";
import { Line2 } from "three/examples/jsm/lines/Line2.js";
import { LineGeometry } from "three/examples/jsm/lines/LineGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { cn } from "@/lib/utils";
import { type Ridge, Ridgeline, readCurve, sampleCurve } from "./chart";

// The scene, in world units: time runs along x, context up y, sessions back into z.
const W = 15;
const H = 3.6;
const SAMPLES = 160;
const FOV = 24;
// Seen from the front left and a little above, so the stack recedes up and to the right.
const YAW = 0.3;
const ELEV = 0.46;
const RISE_TIME = 0.75;
const RISE_STAGGER = 0.055;
const GLOW_TIME = 0.11;

interface Palette {
  ink: Color;
  pick: Color;
  card: Color;
  dark: boolean;
}

interface Frame {
  z: number;
  /** Heights from 0 to 1, evenly spaced along the session. */
  heights: number[];
  group: Group;
  curtain: Mesh<BufferGeometry, ShaderMaterial>;
  line: Line2;
  rise: number;
  glow: number;
}

interface Gl {
  renderer: WebGLRenderer;
  scene: Scene;
  camera: PerspectiveCamera;
  frames: Frame[];
  floor: LineSegments<BufferGeometry, LineBasicMaterial>;
  depth: number;
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
const easeOut = (t: number) => 1 - (1 - t) ** 3;

function supportsWebGl() {
  try {
    const gl = document.createElement("canvas").getContext("webgl2");
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    return Boolean(gl);
  } catch {
    return false;
  }
}

function readPalette(node: HTMLElement): Palette {
  const style = getComputedStyle(node);
  const read = (name: string) => style.getPropertyValue(name).trim() || "#888888";
  const ink = new Color(read("--wave-ink"));
  return {
    ink,
    pick: new Color(read("--wave-pick")),
    card: new Color(read("--wave-card")),
    dark: ink.getHSL({ h: 0, s: 0, l: 0 }).l > 0.5,
  };
}

// The fill under each wave fades from the line down to its floor.
const CURTAIN_VERTEX = /* glsl */ `
attribute float aTop;
varying float vTop;
void main() {
  vTop = aTop;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;
const CURTAIN_FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform float uAlpha;
uniform float uFalloff;
varying float vTop;
void main() {
  gl_FragColor = vec4(uColor, uAlpha * (0.06 + 0.94 * pow(vTop, uFalloff)));
  #include <colorspace_fragment>
}
`;

function makeLine(points: number[], shades: number[], order: number) {
  const geometry = new LineGeometry();
  geometry.setPositions(points);
  geometry.setColors(shades);
  const material = new LineMaterial({ vertexColors: true, transparent: true, depthWrite: false, linewidth: 1 });
  const line = new Line2(geometry, material);
  line.renderOrder = order;
  return line;
}

function createGl(canvas: HTMLCanvasElement, ridges: readonly Ridge[]): { gl: Gl; dispose: () => void } {
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "low-power" });
  renderer.setClearColor(0x000000, 0);
  const scene = new Scene();
  const camera = new PerspectiveCamera(FOV, 1, 0.1, 500);

  const n = ridges.length;
  const depth = clamp(n * 0.7, 2.4, 7.5);
  const gap = n > 1 ? depth / (n - 1) : 0;
  const peak = Math.max(1, ...ridges.flatMap((r) => r.curve));

  const frames = ridges.map((ridge, i): Frame => {
    const heights = sampleCurve(ridge.curve, SAMPLES).map((v) => clamp(v / peak, 0, 1));
    const z = -i * gap;
    const group = new Group();
    group.position.z = z;
    // Front ones last, so each fill tints the lines behind it.
    const order = (n - i) * 3;

    const position = new Float32Array(SAMPLES * 2 * 3);
    const top = new Float32Array(SAMPLES * 2);
    const index: number[] = [];
    heights.forEach((h, k) => {
      const x = (k / (SAMPLES - 1)) * W;
      position.set([x, h * H, 0, x, 0, 0], k * 6);
      top.set([1, 0], k * 2);
      if (k > 0) {
        const a = (k - 1) * 2;
        index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    });
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(position, 3));
    geometry.setAttribute("aTop", new BufferAttribute(top, 1));
    geometry.setIndex(index);
    const curtain = new Mesh(
      geometry,
      new ShaderMaterial({
        vertexShader: CURTAIN_VERTEX,
        fragmentShader: CURTAIN_FRAGMENT,
        uniforms: { uColor: { value: new Color() }, uAlpha: { value: 0 }, uFalloff: { value: 1.8 } },
        transparent: true,
        depthWrite: false,
      })
    );
    curtain.renderOrder = order;

    const points = heights.flatMap((h, k) => [(k / (SAMPLES - 1)) * W, h * H, 0]);
    // The line brightens toward its crests.
    const shades = heights.flatMap((h) => {
      const v = 0.55 + 0.45 * h;
      return [v, v, v];
    });
    const line = makeLine(points, shades, order + 1);
    group.add(curtain, line);
    scene.add(group);
    return { z, heights, group, curtain, line, rise: 0, glow: 0 };
  });

  // A floor under the stack: each session's baseline, and lines through time.
  const floorPoints: number[] = [];
  for (const frame of frames) floorPoints.push(0, 0, frame.z, W, 0, frame.z);
  for (let t = 0; t <= 4; t++) floorPoints.push((t / 4) * W, 0, 0.25, (t / 4) * W, 0, -depth - 0.25);
  const floorGeometry = new BufferGeometry();
  floorGeometry.setAttribute("position", new BufferAttribute(new Float32Array(floorPoints), 3));
  const floor = new LineSegments(floorGeometry, new LineBasicMaterial({ transparent: true, depthWrite: false }));
  floor.renderOrder = 0;
  scene.add(floor);

  const gl: Gl = { renderer, scene, camera, frames, floor, depth };
  const dispose = () => {
    for (const frame of frames) {
      frame.curtain.geometry.dispose();
      frame.curtain.material.dispose();
      frame.line.geometry.dispose();
      frame.line.material.dispose();
    }
    floorGeometry.dispose();
    floor.material.dispose();
    renderer.dispose();
  };
  return { gl, dispose };
}

const TURN = new Euler(0, 0, 0, "YXZ");
const INVERSE = new Quaternion();
const CENTER = new Vector3();
const CORNERS = Array.from({ length: 8 }, () => new Vector3());

/** Aims the camera along the fixed view, at the distance that fits the whole stack, centred. */
function aim(camera: PerspectiveCamera, depth: number, width: number, height: number) {
  TURN.set(-ELEV, YAW, 0, "YXZ");
  camera.quaternion.setFromEuler(TURN);
  INVERSE.copy(camera.quaternion).invert();
  CENTER.set(W / 2, H / 2, -depth / 2);
  let i = 0;
  for (const x of [0, W]) for (const y of [0, H]) for (const z of [0, -depth]) CORNERS[i++].set(x, y, z).sub(CENTER).applyQuaternion(INVERSE);
  const tan = Math.tan((FOV * Math.PI) / 360);
  const roomX = width - 8;
  const roomY = height - 16;
  const bounds = { minX: 0, maxX: 0, minY: 0, maxY: 0 };
  const measure = (d: number) => {
    bounds.minX = bounds.minY = Number.POSITIVE_INFINITY;
    bounds.maxX = bounds.maxY = Number.NEGATIVE_INFINITY;
    for (const p of CORNERS) {
      const k = height / 2 / ((d - p.z) * tan);
      bounds.minX = Math.min(bounds.minX, p.x * k);
      bounds.maxX = Math.max(bounds.maxX, p.x * k);
      bounds.minY = Math.min(bounds.minY, p.y * k);
      bounds.maxY = Math.max(bounds.maxY, p.y * k);
    }
    return bounds.maxX - bounds.minX <= roomX && bounds.maxY - bounds.minY <= roomY;
  };
  let near = Math.max(...CORNERS.map((p) => p.z)) + 0.5;
  let far = near + 2000;
  for (let step = 0; step < 32; step++) {
    const mid = (near + far) / 2;
    if (measure(mid)) far = mid;
    else near = mid;
  }
  measure(far);
  camera.aspect = width / height;
  camera.near = Math.max(0.1, far - 40);
  camera.far = far + 40;
  camera.setViewOffset(width, height, (bounds.minX + bounds.maxX) / 2, -(bounds.minY + bounds.maxY) / 2, width, height);
  camera.position.set(0, 0, far).applyQuaternion(camera.quaternion).add(CENTER);
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
}

/** A frame's height, 0 to 1, a share of the way along it. */
function heightAt(frame: Frame, share: number) {
  const x = clamp(share, 0, 1) * (SAMPLES - 1);
  const k = Math.min(SAMPLES - 2, Math.floor(x));
  return frame.heights[k] + (frame.heights[k + 1] - frame.heights[k]) * (x - k);
}

/**
 * Every session's context as a wavetable: one wave behind the other in depth, the picked one lit in colour. Move
 * along it to read it, click another wave to pick it. The list beside it does the same job for a keyboard.
 */
export function Wavetable({
  ridges,
  selected,
  onSelect,
  onScrub,
  className,
}: {
  ridges: readonly Ridge[];
  selected: string;
  onSelect: (key: string) => void;
  /** How far along the picked session the pointer is, 0 to 1, and its context there. */
  onScrub: (at: { share: number; value: number } | null) => void;
  className?: string;
}) {
  const [webGl, setWebGl] = useState(supportsWebGl);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dotRef = useRef<HTMLSpanElement>(null);
  const dropRef = useRef<SVGLineElement>(null);
  const glRef = useRef<Gl | null>(null);
  const paletteRef = useRef<Palette | null>(null);
  const index = Math.max(0, ridges.findIndex((r) => r.key === selected));
  const view = useRef({
    selected: index,
    hovered: -1,
    share: null as number | null,
    width: 0,
    height: 0,
    raf: 0,
    last: 0,
    // When the waves started to rise, in seconds; null until they're on screen. They rise once per mount.
    start: null as number | null,
    visible: false,
    reduceMotion: false,
  });
  const raycaster = useMemo(() => new Raycaster(), []);

  const draw = useRef<(now: number) => boolean>(() => false);
  draw.current = (now: number) => {
    const v = view.current;
    const g = glRef.current;
    const canvas = canvasRef.current;
    if (!(g && canvas && v.width && v.height)) return false;
    paletteRef.current ??= readPalette(canvas);
    const { ink, pick, card, dark } = paletteRef.current;
    const dt = v.last ? Math.min((now - v.last) / 1000, 1 / 20) : 1 / 60;
    v.last = now;
    const time = now / 1000;
    let moving = false;
    const n = g.frames.length;
    g.frames.forEach((frame, i) => {
      const target = i === v.selected ? 1 : 0;
      if (v.reduceMotion) {
        frame.rise = 1;
        frame.glow = target;
      } else {
        frame.rise = v.start === null ? 0 : clamp((time - v.start - i * RISE_STAGGER) / RISE_TIME, 0, 1);
        frame.glow += (target - frame.glow) * (1 - Math.exp(-dt / GLOW_TIME));
        if (Math.abs(target - frame.glow) < 0.002) frame.glow = target;
        moving ||= frame.rise < 1 || frame.glow !== target;
      }
      frame.group.scale.y = Math.max(0.001, easeOut(frame.rise));
      const g1 = frame.glow;
      // Further back, fainter, as if seen through haze.
      const far = n > 1 ? i / (n - 1) : 0;
      const near = 1 - 0.6 * far;
      const hover = i === v.hovered && i !== v.selected ? 1 : 0;
      // Solid lines, mixed against the card, so the joints of a fat line don't
      // show through each other.
      const line = frame.line.material;
      line.color
        .copy(card)
        .lerp(ink, (0.34 + 0.4 * hover) * near)
        .lerp(pick, g1);
      line.linewidth = 1.1 + 1.5 * g1 + 0.3 * hover;
      line.resolution.set(v.width, v.height);
      const curtain = frame.curtain.material.uniforms;
      curtain.uColor.value.copy(ink).lerp(pick, g1);
      curtain.uAlpha.value = (dark ? 0.055 : 0.04) * near * (1 - g1) + (dark ? 0.5 : 0.28) * g1;
      curtain.uFalloff.value = 1.8 + 1.4 * g1;
    });
    g.floor.material.color.copy(ink);
    g.floor.material.opacity = dark ? 0.1 : 0.12;
    aim(g.camera, g.depth, v.width, v.height);
    g.renderer.render(g.scene, g.camera);
    placeScrub();
    return moving;
  };

  // The dot and its drop line, on the picked wave where the pointer is.
  const placeScrub = () => {
    const v = view.current;
    const g = glRef.current;
    const dot = dotRef.current;
    const drop = dropRef.current;
    if (!(g && dot && drop)) return;
    const frame = g.frames[v.selected];
    if (v.share === null || !frame) {
      dot.style.opacity = "0";
      drop.style.opacity = "0";
      return;
    }
    const x = v.share * W;
    const top = new Vector3(x, heightAt(frame, v.share) * H * frame.group.scale.y, frame.z).project(g.camera);
    const foot = new Vector3(x, 0, frame.z).project(g.camera);
    const sx = (p: Vector3) => ((p.x + 1) / 2) * v.width;
    const sy = (p: Vector3) => ((1 - p.y) / 2) * v.height;
    dot.style.opacity = "1";
    dot.style.transform = `translate(${sx(top)}px, ${sy(top)}px)`;
    drop.style.opacity = "1";
    drop.setAttribute("x1", String(sx(top)));
    drop.setAttribute("y1", String(sy(top)));
    drop.setAttribute("x2", String(sx(foot)));
    drop.setAttribute("y2", String(sy(foot)));
  };

  const loop = useRef<FrameRequestCallback>(() => undefined);
  loop.current = (now) => {
    const v = view.current;
    v.raf = 0;
    if (draw.current(now) && v.visible) v.raf = requestAnimationFrame(loop.current);
    else v.last = 0;
  };
  const wake = () => {
    const v = view.current;
    if (!v.raf && v.visible) v.raf = requestAnimationFrame(loop.current);
    else if (!v.visible) draw.current(performance.now());
  };
  const wakeRef = useRef(wake);
  wakeRef.current = wake;

  useEffect(() => {
    view.current.selected = index;
    wakeRef.current();
  }, [index]);

  // Every background refresh brings new arrays, mostly with the same figures. Only new figures redraw the waves.
  const figures = useMemo(() => JSON.stringify(ridges), [ridges]);
  useEffect(() => {
    const v = view.current;
    const canvas = canvasRef.current;
    if (!canvas) return;
    let made: ReturnType<typeof createGl>;
    try {
      made = createGl(canvas, ridges);
    } catch {
      queueMicrotask(() => setWebGl(false));
      return;
    }
    glRef.current = made.gl;
    paletteRef.current = null;
    // New figures for waves already up: the picked one stays lit instead of fading in again.
    if (v.start !== null) made.gl.frames.forEach((frame, i) => (frame.glow = i === v.selected ? 1 : 0));
    v.reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const lost = (event: Event) => {
      event.preventDefault();
      setWebGl(false);
    };
    canvas.addEventListener("webglcontextlost", lost);

    const resize = new ResizeObserver(([entry]) => {
      v.width = entry.contentRect.width;
      v.height = entry.contentRect.height;
      made.gl.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      made.gl.renderer.setSize(v.width, v.height, false);
      draw.current(performance.now());
    });
    resize.observe(canvas);

    let onScreen = false;
    const update = () => {
      v.visible = onScreen && !document.hidden;
      if (v.visible) {
        v.start ??= performance.now() / 1000;
        wakeRef.current();
      } else if (v.raf) {
        cancelAnimationFrame(v.raf);
        v.raf = 0;
        v.last = 0;
      }
    };
    const intersection = new IntersectionObserver(([entry]) => {
      onScreen = entry.isIntersecting;
      update();
    });
    intersection.observe(canvas);
    document.addEventListener("visibilitychange", update);

    const repaint = () => {
      paletteRef.current = null;
      draw.current(performance.now());
    };
    const theme = new MutationObserver(repaint);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-theme"] });
    const scheme = window.matchMedia("(prefers-color-scheme: dark)");
    scheme.addEventListener("change", repaint);

    return () => {
      resize.disconnect();
      intersection.disconnect();
      theme.disconnect();
      scheme.removeEventListener("change", repaint);
      document.removeEventListener("visibilitychange", update);
      canvas.removeEventListener("webglcontextlost", lost);
      cancelAnimationFrame(v.raf);
      v.raf = 0;
      glRef.current = null;
      made.dispose();
    };
  }, [figures]);

  const rayFrom = (event: MouseEvent<HTMLCanvasElement>) => {
    const v = view.current;
    const g = glRef.current;
    if (!(g && v.width && v.height)) return null;
    const box = event.currentTarget.getBoundingClientRect();
    raycaster.setFromCamera(
      new Vector2(((event.clientX - box.left) / v.width) * 2 - 1, 1 - ((event.clientY - box.top) / v.height) * 2),
      g.camera
    );
    return g;
  };

  // The wave whose fill is under the pointer, front ones first.
  const frameAt = (g: Gl) => {
    const hit = new Vector3();
    for (let i = 0; i < g.frames.length; i++) {
      const frame = g.frames[i];
      if (!raycaster.ray.intersectPlane(new Plane(new Vector3(0, 0, 1), -frame.z), hit)) continue;
      if (hit.x < 0 || hit.x > W) continue;
      if (hit.y >= -0.08 && hit.y <= heightAt(frame, hit.x / W) * H * frame.group.scale.y + 0.14) return i;
    }
    return -1;
  };

  const handleMove = (event: MouseEvent<HTMLCanvasElement>) => {
    const v = view.current;
    const g = rayFrom(event);
    const frame = g?.frames[v.selected];
    if (!(g && frame)) return;
    const hit = new Vector3();
    if (raycaster.ray.intersectPlane(new Plane(new Vector3(0, 0, 1), -frame.z), hit)) {
      v.share = clamp(hit.x / W, 0, 1);
      const ridge = ridges[v.selected];
      if (ridge) onScrub({ share: v.share, value: readCurve(ridge.curve, v.share) });
    }
    v.hovered = frameAt(g);
    event.currentTarget.style.cursor = v.hovered >= 0 && v.hovered !== v.selected ? "pointer" : "crosshair";
    wake();
  };

  const handleLeave = () => {
    const v = view.current;
    v.share = null;
    v.hovered = -1;
    onScrub(null);
    wake();
  };

  const handleClick = (event: MouseEvent<HTMLCanvasElement>) => {
    const g = rayFrom(event);
    if (!g) return;
    const i = frameAt(g);
    if (i >= 0 && ridges[i]) onSelect(ridges[i].key);
  };

  if (!webGl) {
    return <Ridgeline ridges={ridges} selected={selected} onSelect={onSelect} onScrub={onScrub} className={className} />;
  }

  return (
    <div
      aria-hidden="true"
      className={cn(
        "relative touch-pan-y select-none",
        "[--wave-card:var(--card)] [--wave-ink:var(--ink)] [--wave-pick:var(--signal)]",
        className
      )}
    >
      <canvas
        ref={canvasRef}
        className="block size-full cursor-crosshair"
        onPointerMove={handleMove}
        onPointerLeave={handleLeave}
        onClick={handleClick}
      />
      <svg className="pointer-events-none absolute inset-0 size-full overflow-visible">
        <line ref={dropRef} className="stroke-[var(--wave-pick)] opacity-0" strokeWidth="1" strokeDasharray="2 3" />
      </svg>
      <span
        ref={dotRef}
        className="pointer-events-none absolute top-0 left-0 -mt-[5px] -ml-[5px] size-2.5 rounded-full bg-[var(--wave-pick)] opacity-0 ring-[3px] ring-card"
      />
    </div>
  );
}
