"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  Box,
  ChevronDown,
  ChevronUp,
  Download,
  Grid,
  Orbit,
  RotateCcw,
} from "lucide-react";
import { cn } from "@/lib/utils";

export interface Model3DOrbitViewerProps {
  url: string;
  title: string;
  fileName?: string | null;
}

type MaterialMode = "original" | "clay" | "normals";

interface MeshStats {
  triangles: number;
  vertices: number;
  meshes: number;
}

function detectFormat(url: string, fileName?: string | null): "glb" | "obj" | "stl" {
  const sample = `${fileName ?? ""} ${url}`.toLowerCase();
  if (/\.stl(?:$|\?|#|\s)/.test(sample)) return "stl";
  if (/\.obj(?:$|\?|#|\s)/.test(sample)) return "obj";
  return "glb";
}

function probeSoftwareWebGL(): boolean {
  try {
    const probe = document.createElement("canvas");
    const gl = probe.getContext("webgl2") || probe.getContext("webgl");
    if (!gl) return true;
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = ext
      ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) ?? "")
      : String(gl.getParameter(gl.RENDERER) ?? "");
    const loseExt = gl.getExtension("WEBGL_lose_context");
    loseExt?.loseContext();
    return /swiftshader|llvmpipe|software|mesa offscreen/i.test(renderer);
  } catch {
    return true;
  }
}

export function Model3DOrbitViewer({
  url,
  title,
  fileName,
}: Model3DOrbitViewerProps) {
  const mountRef = useRef<HTMLDivElement>(null);

  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [contextLost, setContextLost] = useState(false);
  const [stats, setStats] = useState<MeshStats | null>(null);
  const [wireframe, setWireframe] = useState(false);
  const [materialMode, setMaterialMode] = useState<MaterialMode>("original");
  const [showGrid, setShowGrid] = useState(true);
  const [autoOrbit, setAutoOrbit] = useState(false);
  const [dockOpen, setDockOpen] = useState(true);

  const controlsApiRef = useRef<{
    resetCamera: () => void;
    setWireframe: (v: boolean) => void;
    setMaterialMode: (m: MaterialMode) => void;
    setShowGrid: (v: boolean) => void;
    setAutoOrbit: (v: boolean) => void;
  } | null>(null);

  useEffect(() => {
    controlsApiRef.current?.setWireframe(wireframe);
  }, [wireframe]);

  useEffect(() => {
    controlsApiRef.current?.setMaterialMode(materialMode);
  }, [materialMode]);

  useEffect(() => {
    controlsApiRef.current?.setShowGrid(showGrid);
  }, [showGrid]);

  useEffect(() => {
    controlsApiRef.current?.setAutoOrbit(autoOrbit);
  }, [autoOrbit]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    let disposed = false;
    let rafId: number | null = null;
    let renderScheduled = false;
    let continuousLoop = false;
    let pendingAfterDraw = false;
    let resizeObserver: ResizeObserver | null = null;
    let cleanupFns: Array<() => void> = [];

    setStatus("loading");
    setErrorMsg(null);
    setContextLost(false);
    setStats(null);

    const init = async () => {
      try {
        const isSoftwareGl = probeSoftwareWebGL();
        const [
          THREE,
          { OrbitControls },
          { RoomEnvironment },
          { GLTFLoader },
          { OBJLoader },
          { STLLoader },
        ] = await Promise.all([
          import("three"),
          import("three/addons/controls/OrbitControls.js"),
          import("three/addons/environments/RoomEnvironment.js"),
          import("three/addons/loaders/GLTFLoader.js"),
          import("three/addons/loaders/OBJLoader.js"),
          import("three/addons/loaders/STLLoader.js"),
        ]);

        if (disposed || !mountRef.current) return;

        const width = Math.max(240, container.clientWidth);
        const height = Math.max(240, container.clientHeight);

        const renderer = new THREE.WebGLRenderer({
          antialias: !isSoftwareGl,
          alpha: true,
          powerPreference: "high-performance",
        });
        renderer.setPixelRatio(
          Math.min(window.devicePixelRatio || 1, isSoftwareGl ? 1 : 2)
        );
        renderer.setSize(width, height);
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.08;
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        container.appendChild(renderer.domElement);

        const scene = new THREE.Scene();

        // Neutral architectural studio IBL
        const pmrem = new THREE.PMREMGenerator(renderer);
        const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
        scene.environment = envTex;

        // 3-point gallery lighting
        const hemi = new THREE.HemisphereLight(0xf6f6f4, 0x50504e, 0.7);
        scene.add(hemi);
        const keyLight = new THREE.DirectionalLight(0xfffaf0, 1.35);
        keyLight.position.set(4.5, 6.5, 5.0);
        scene.add(keyLight);
        const rimLight = new THREE.DirectionalLight(0xdbe7f5, 0.65);
        rimLight.position.set(-4.5, 3.0, -4.0);
        scene.add(rimLight);

        const camera = new THREE.PerspectiveCamera(40, width / height, 0.01, 200);
        camera.position.set(2.6, 1.9, 3.2);

        const controls = new OrbitControls(camera, renderer.domElement);
        controls.enableDamping = !isSoftwareGl;
        controls.dampingFactor = 0.06;
        controls.enablePan = true;
        controls.minDistance = 0.4;
        controls.maxDistance = 30;
        controls.autoRotate = false;
        controls.autoRotateSpeed = 1.4;

        // Subtle monochrome architectural floor grid
        const gridHelper = new THREE.GridHelper(6, 16, 0x888888, 0x444444);
        const gridMats = Array.isArray(gridHelper.material)
          ? gridHelper.material
          : [gridHelper.material];
        for (const m of gridMats) {
          m.transparent = true;
          m.opacity = 0.24;
        }
        scene.add(gridHelper);

        // Soft grounding shadow disc under model
        const shadowGeo = new THREE.CircleGeometry(1.5, 48);
        const shadowMat = new THREE.MeshBasicMaterial({
          color: 0x000000,
          transparent: true,
          opacity: 0.08,
          depthWrite: false,
        });
        const shadowDisc = new THREE.Mesh(shadowGeo, shadowMat);
        shadowDisc.rotation.x = -Math.PI / 2;
        shadowDisc.position.y = 0.001;
        scene.add(shadowDisc);

        const clayMaterial = new THREE.MeshStandardMaterial({
          color: 0xd8d6d0,
          roughness: 0.62,
          metalness: 0.04,
        });
        const normalMaterial = new THREE.MeshNormalMaterial();

        const originalMaterials = new Map<
          import("three").Mesh,
          import("three").Material | import("three").Material[]
        >();
        let loadedRoot: import("three").Object3D | null = null;
        let currentWireframe = false;
        let currentMaterialMode: MaterialMode = "original";

        const applyMaterialState = () => {
          if (!loadedRoot) return;
          loadedRoot.traverse((obj) => {
            if (!(obj instanceof THREE.Mesh)) return;
            if (currentMaterialMode === "clay") {
              obj.material = clayMaterial;
            } else if (currentMaterialMode === "normals") {
              obj.material = normalMaterial;
            } else {
              const orig = originalMaterials.get(obj);
              if (orig) obj.material = orig;
            }
            const mats = Array.isArray(obj.material)
              ? obj.material
              : [obj.material];
            for (const m of mats) {
              if ("wireframe" in m) {
                (m as import("three").MeshStandardMaterial).wireframe =
                  currentWireframe;
              }
            }
          });
        };

        const drawFrame = () => {
          renderScheduled = false;
          if (disposed) return;
          controls.update();
          renderer.render(scene, camera);
          if (continuousLoop) {
            if (isSoftwareGl) {
              if (!pendingAfterDraw) {
                pendingAfterDraw = true;
                rafId = window.requestAnimationFrame(() => {
                  pendingAfterDraw = false;
                  requestRender();
                });
              }
            } else {
              rafId = window.requestAnimationFrame(drawFrame);
            }
          }
        };

        const requestRender = () => {
          if (disposed || renderScheduled) return;
          renderScheduled = true;
          rafId = window.requestAnimationFrame(drawFrame);
        };

        const onControlChange = () => {
          requestRender();
        };
        controls.addEventListener("change", onControlChange);

        const onContextLost = (e: Event) => {
          e.preventDefault();
          setContextLost(true);
        };
        const onContextRestored = () => {
          setContextLost(false);
          requestRender();
        };
        renderer.domElement.addEventListener("webglcontextlost", onContextLost);
        renderer.domElement.addEventListener(
          "webglcontextrestored",
          onContextRestored
        );

        const handleResize = () => {
          if (disposed || !mountRef.current) return;
          const w = Math.max(240, mountRef.current.clientWidth);
          const h = Math.max(240, mountRef.current.clientHeight);
          camera.aspect = w / h;
          camera.updateProjectionMatrix();
          renderer.setSize(w, h);
          requestRender();
        };

        if (typeof ResizeObserver !== "undefined") {
          resizeObserver = new ResizeObserver(handleResize);
          resizeObserver.observe(container);
        }

        const fitCameraToRoot = (root: import("three").Object3D) => {
          const box = new THREE.Box3().setFromObject(root);
          const size = box.getSize(new THREE.Vector3());
          const center = box.getCenter(new THREE.Vector3());
          const maxDim = Math.max(size.x, size.y, size.z, 0.001);
          const normScale = 2.2 / maxDim;
          root.scale.multiplyScalar(normScale);
          box.setFromObject(root);
          box.getCenter(center);
          root.position.sub(center);
          box.setFromObject(root);
          // Rest base of object on y = 0 floor plane
          root.position.y -= box.min.y;
          box.setFromObject(root);
          box.getCenter(center);
          box.getSize(size);

          shadowDisc.scale.setScalar(
            Math.max(0.5, Math.max(size.x, size.z) * 0.45)
          );
          camera.position.set(2.5, 1.7 + center.y * 0.4, 2.9);
          controls.target.set(0, center.y, 0);
          controls.update();
        };

        const resetCamera = () => {
          if (!loadedRoot) return;
          const box = new THREE.Box3().setFromObject(loadedRoot);
          const center = box.getCenter(new THREE.Vector3());
          camera.position.set(2.5, 1.7 + center.y * 0.4, 2.9);
          controls.target.set(0, center.y, 0);
          controls.update();
          requestRender();
        };

        controlsApiRef.current = {
          resetCamera,
          setWireframe: (v) => {
            currentWireframe = v;
            applyMaterialState();
            requestRender();
          },
          setMaterialMode: (m) => {
            currentMaterialMode = m;
            applyMaterialState();
            requestRender();
          },
          setShowGrid: (v) => {
            gridHelper.visible = v;
            shadowDisc.visible = v;
            requestRender();
          },
          setAutoOrbit: (v) => {
            const allowOrbit = v && !isSoftwareGl;
            controls.autoRotate = allowOrbit;
            continuousLoop = allowOrbit;
            requestRender();
          },
        };

        cleanupFns = [
          () => {
            controlsApiRef.current = null;
            controls.removeEventListener("change", onControlChange);
            controls.dispose();
            renderer.domElement.removeEventListener(
              "webglcontextlost",
              onContextLost
            );
            renderer.domElement.removeEventListener(
              "webglcontextrestored",
              onContextRestored
            );
            if (loadedRoot) {
              loadedRoot.traverse((obj) => {
                if (obj instanceof THREE.Mesh) {
                  obj.geometry?.dispose();
                  const orig = originalMaterials.get(obj);
                  const mats = orig
                    ? Array.isArray(orig)
                      ? orig
                      : [orig]
                    : [];
                  for (const m of mats) {
                    m.dispose();
                  }
                }
              });
            }
            clayMaterial.dispose();
            normalMaterial.dispose();
            shadowGeo.dispose();
            shadowMat.dispose();
            gridHelper.geometry.dispose();
            for (const m of gridMats) m.dispose();
            envTex.dispose();
            pmrem.dispose();
            renderer.dispose();
            if (renderer.domElement.parentNode === container) {
              container.removeChild(renderer.domElement);
            }
          },
        ];

        // Load asset based on format
        const format = detectFormat(url, fileName);
        let rootObj: import("three").Object3D;

        if (format === "stl") {
          const loader = new STLLoader();
          const geometry = await loader.loadAsync(url);
          geometry.computeVertexNormals();
          const mesh = new THREE.Mesh(geometry, clayMaterial.clone());
          rootObj = mesh;
        } else if (format === "obj") {
          const loader = new OBJLoader();
          rootObj = await loader.loadAsync(url);
          rootObj.traverse((obj) => {
            if (obj instanceof THREE.Mesh && !obj.material) {
              obj.material = clayMaterial.clone();
            }
          });
        } else {
          const loader = new GLTFLoader();
          const gltf = await loader.loadAsync(url);
          rootObj = gltf.scene;
        }

        if (disposed) return;

        let triangles = 0;
        let vertices = 0;
        let meshes = 0;

        rootObj.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            meshes++;
            originalMaterials.set(obj, obj.material);
            const geo = obj.geometry;
            const pos = geo.getAttribute("position");
            if (pos) vertices += pos.count;
            if (geo.index) {
              triangles += Math.floor(geo.index.count / 3);
            } else if (pos) {
              triangles += Math.floor(pos.count / 3);
            }
          }
        });

        loadedRoot = rootObj;
        scene.add(rootObj);
        fitCameraToRoot(rootObj);
        setStats({ triangles, vertices, meshes });
        setStatus("ready");
        requestRender();
      } catch {
        if (!disposed) {
          setStatus("error");
          setErrorMsg(
            "Unable to render this 3D asset in WebGL. Download the original file below."
          );
        }
      }
    };

    void init();

    return () => {
      disposed = true;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      for (const fn of cleanupFns) fn();
    };
  }, [fileName, url]);

  return (
    <div className="relative flex h-[56dvh] min-h-[320px] max-h-[680px] w-full max-w-4xl flex-col overflow-hidden border border-arena-border bg-arena-bg">
      {/* Dedicated Empty WebGL Mount Node (zero React children inside!) */}
      <div
        ref={mountRef}
        aria-label={`Interactive 3D viewer for ${title}`}
        className="h-full w-full flex-1 cursor-grab active:cursor-grabbing"
      />

      {/* Loading Overlay (Pure Matte, Zero Backdrop Blur Over WebGL) */}
      {status === "loading" && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-arena-bg/90 text-xs text-arena-fg-muted">
          <Box className="h-5 w-5" aria-hidden="true" />
          <span>Loading 3D geometry…</span>
        </div>
      )}

      {/* Error or Context Lost Fallback */}
      {(status === "error" || contextLost) && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-arena-bg p-6 text-center">
          <Box className="h-5 w-5 text-arena-fg-muted" aria-hidden="true" />
          <p className="text-sm font-medium text-arena-fg">{title}</p>
          <p className="max-w-sm text-xs text-arena-fg-muted">
            {contextLost
              ? "WebGL graphics context was interrupted."
              : errorMsg}
          </p>
          <a
            href={url}
            download={title}
            className="mt-1 inline-flex items-center gap-1.5 text-xs text-arena-fg hover:underline"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Download 3D file</span>
          </a>
        </div>
      )}

      {/* Collapsible Pure Matte Bottom Control Dock (ZERO backdrop-filter over WebGL) */}
      {status === "ready" && !contextLost && (
        <div className="pointer-events-none absolute inset-x-3 bottom-3 flex flex-col items-center gap-1.5">
          <div className="pointer-events-auto flex flex-wrap items-center justify-center gap-1.5 border border-arena-border bg-arena-bg/95 px-2.5 py-1.5 text-[11px] text-arena-fg-muted">
            <button
              type="button"
              onClick={() => setDockOpen((o) => !o)}
              aria-expanded={dockOpen}
              className="inline-flex cursor-pointer items-center gap-1 pr-1 text-arena-fg-muted hover:text-arena-fg"
            >
              {dockOpen ? (
                <ChevronDown className="h-3 w-3" aria-hidden="true" />
              ) : (
                <ChevronUp className="h-3 w-3" aria-hidden="true" />
              )}
              <span className="arena-mono-axis">
                {stats
                  ? `${stats.triangles.toLocaleString()} tris · ${stats.vertices.toLocaleString()} verts`
                  : "3D"}
              </span>
            </button>

            {dockOpen && (
              <>
                <span aria-hidden="true" className="h-3.5 w-px bg-arena-border" />
                <div className="inline-flex border border-arena-border">
                  {(["original", "clay", "normals"] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setMaterialMode(m)}
                      className={cn(
                        "cursor-pointer border-r border-arena-border px-2 py-0.5 capitalize last:border-r-0",
                        materialMode === m
                          ? "bg-arena-surface font-medium text-arena-fg"
                          : "hover:text-arena-fg"
                      )}
                    >
                      {m}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => setWireframe((w) => !w)}
                  aria-pressed={wireframe}
                  className={cn(
                    "cursor-pointer border px-2 py-0.5",
                    wireframe
                      ? "border-arena-fg bg-arena-surface font-medium text-arena-fg"
                      : "border-arena-border hover:text-arena-fg"
                  )}
                >
                  Wire
                </button>

                <button
                  type="button"
                  onClick={() => setShowGrid((g) => !g)}
                  aria-pressed={showGrid}
                  title="Toggle floor grid"
                  className={cn(
                    "inline-flex cursor-pointer items-center gap-1 border px-2 py-0.5",
                    showGrid
                      ? "border-arena-fg bg-arena-surface text-arena-fg"
                      : "border-arena-border hover:text-arena-fg"
                  )}
                >
                  <Grid className="h-3 w-3" aria-hidden="true" />
                  <span>Grid</span>
                </button>

                <button
                  type="button"
                  onClick={() => setAutoOrbit((a) => !a)}
                  aria-pressed={autoOrbit}
                  title="Toggle auto-orbit"
                  className={cn(
                    "inline-flex cursor-pointer items-center gap-1 border px-2 py-0.5",
                    autoOrbit
                      ? "border-arena-fg bg-arena-surface text-arena-fg"
                      : "border-arena-border hover:text-arena-fg"
                  )}
                >
                  <Orbit className="h-3 w-3" aria-hidden="true" />
                  <span>Orbit</span>
                </button>

                <button
                  type="button"
                  onClick={() => controlsApiRef.current?.resetCamera()}
                  title="Reset camera"
                  aria-label="Reset camera"
                  className="cursor-pointer border border-arena-border p-1 hover:text-arena-fg"
                >
                  <RotateCcw className="h-3 w-3" aria-hidden="true" />
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
