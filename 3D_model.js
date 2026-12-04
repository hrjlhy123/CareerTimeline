import { find_components } from "./tools/find.js";
import { geometryData } from "./read_dae.js"
import { mat4 } from "gl-matrix";
import { createTimelineSlots, getMobileTimelinePlateVisibility, getTimelinePhase, updateTimelineSlots } from "./tools/timeline-layout.js";
import { createTimelineFrameScheduler, fetchTimelineText } from "./tools/timeline-render-runtime.js";

"use strict";
export const MOBILE_TIMELINE_QUERY = "(max-width: 767px), (max-height: 767px) and (pointer: coarse) and (orientation: landscape)";

// 3D component states
let results, modelStates, matrix_view, matrix_projection, matrix_transform, matrix_world, canvas
let timelineScrollPixels = 0;
let mobileTimelineDegrees = 0;
let degreesPerLap = 0;
let timelineSlots = [];
let timelineMotionSign = 0;
let pendingTimelineMotionStop = false;
let wakeTimelineRenderer = () => {};
let timelineVersion = 0;
let timelineReady = false;
let timelineFallback = false;
let timelineMoving = false;
let timelineHorizontal = false;
const timelineSubscribers = new Set();

function timelineFrameState(reason) {
    return {
        version: timelineVersion, ready: timelineReady, fallback: timelineFallback,
        moving: timelineMoving, horizontal: timelineHorizontal, reason,
    };
}

function publishTimelineFrame(reason) {
    const state = timelineFrameState(reason);
    for (const subscriber of timelineSubscribers) {
        try { subscriber(state); } catch (error) { console.error("Timeline subscriber failed:", error); }
    }
}

export function subscribeTimelineFrame(subscriber) {
    timelineSubscribers.add(subscriber);
    subscriber(timelineFrameState("subscribe"));
    return () => timelineSubscribers.delete(subscriber);
}

export function queueTimelineScroll(deltaY = 0) {
    if (!Number.isFinite(deltaY)) return;

    const MAX_PENDING_SCROLL = 600;

    timelineScrollPixels += deltaY;
    timelineScrollPixels = Math.max(
        -MAX_PENDING_SCROLL,
        Math.min(MAX_PENDING_SCROLL, timelineScrollPixels)
    );
    if (deltaY) wakeTimelineRenderer();
}

export function queueMobileTimelineTravel(degrees) {
    if (!timelineHorizontal || !Number.isFinite(degrees) || !degrees) return;
    const limit = degreesPerLap || 360;
    mobileTimelineDegrees = Math.max(-limit, Math.min(limit, mobileTimelineDegrees + degrees));
    wakeTimelineRenderer();
}

export function clearTimelineScrollQueue({ stopMotion = false } = {}) {
    timelineScrollPixels = 0;
    mobileTimelineDegrees = 0;
    if (stopMotion) {
        pendingTimelineMotionStop = true;
        wakeTimelineRenderer();
    }
}
window.addEventListener("DOMContentLoaded", async () => {
    let context, adapter, device, canvasFormat, alphaMode, dpr;
    let contextConfigured = false;
    let rendererDisposed = false;
    let renderDirty = true;
    let frameScheduler = null;
    let timelineResizeObserver = null;
    let yawRaf = null;
    const resources = new Set();
    const listeners = new AbortController();
    const listen = (target, type, callback, options = {}) =>
        target?.addEventListener(type, callback, {
            ...(typeof options === "boolean" ? { capture: options } : options),
            signal: listeners.signal,
        });
    const invalidateTimeline = () => {
        if (rendererDisposed) return;
        renderDirty = true;
        frameScheduler?.request();
    };
    wakeTimelineRenderer = invalidateTimeline;

    const destroyResource = (resource) => {
        if (!resource) return;
        resources.delete(resource);
        resource.destroy();
    };
    const createBuffer = (descriptor) => {
        if (rendererDisposed) throw new Error("Timeline renderer is unavailable");
        const resource = device.createBuffer(descriptor);
        resources.add(resource);
        return resource;
    };
    const createTexture = (descriptor) => {
        if (rendererDisposed) throw new Error("Timeline renderer is unavailable");
        const resource = device.createTexture(descriptor);
        resources.add(resource);
        return resource;
    };
    function disposeRenderer() {
        if (rendererDisposed) return;
        rendererDisposed = true;
        frameScheduler?.dispose();
        if (yawRaf !== null) cancelAnimationFrame(yawRaf);
        timelineResizeObserver?.disconnect();
        listeners.abort();
        for (const resource of resources) {
            try { resource.destroy(); } catch { /* Device may already be lost. */ }
        }
        resources.clear();
        try { context?.unconfigure(); } catch { /* Context may already be lost. */ }
        device?.destroy();
        wakeTimelineRenderer = () => {};
        timelineReady = false;
        timelineMoving = false;
    }
    function enableNoWebGPULayout(reason = "WebGPU unavailable") {
        if (timelineFallback) return;
        console.warn(reason);
        disposeRenderer();
        document.documentElement.classList.add("no-webgpu");
        window.__NO_WEBGPU__ = true;
        timelineFallback = true;
        publishTimelineFrame(String(reason));
    }
    let resizeCanvasBackingStore = () => false;
    let recreateRenderTargets = () => {};
    let updateProjectionForResize = () => {};
    let resizeTimelineGPU = () => {};
    let updateCameraView = () => {};
    const mobileLayout = window.matchMedia?.(MOBILE_TIMELINE_QUERY);
    timelineHorizontal = Boolean(mobileLayout?.matches);
    if (mobileLayout?.addEventListener) {
        listen(mobileLayout, "change", ({ matches }) => {
            timelineHorizontal = matches;
            clearTimelineScrollQueue({ stopMotion: true });
            updateCameraView();
        });
    }

    try {
    {
        if (window.__NO_WEBGPU__ || document.documentElement.classList.contains("no-webgpu")) {
            enableNoWebGPULayout("WebGPU disabled by compatibility fallback");
            return;
        }

        if (!navigator.gpu) {
            enableNoWebGPULayout("WebGPU not supported");
            return;
        }

        canvas = document.querySelector("canvas.timelineBelt");

        if (!canvas) {
            enableNoWebGPULayout("Could not access timeline canvas");
            return;
        }

        context = canvas.getContext("webgpu");

        if (!context) {
            enableNoWebGPULayout("Could not obtain WebGPU context");
            return;
        }

        adapter = await navigator.gpu.requestAdapter();

        if (!adapter) {
            enableNoWebGPULayout("No GPU adapter found");
            return;
        }

        console.log("Supported features:");
        for (const feature of adapter.features) {
            console.log("  →", feature);
        }

        try {
            device = await adapter.requestDevice();
        } catch (error) {
            enableNoWebGPULayout("Failed to create a GPU device");
            return;
        }

        device.lost.then((info) => {
            if (!rendererDisposed) enableNoWebGPULayout(
                new Error(`Timeline GPU device lost: ${info.message || info.reason}`)
            );
        });
        listen(device, "uncapturederror", (event) => {
            event.preventDefault();
            enableNoWebGPULayout(event.error);
        });
        listen(window, "pagehide", (event) => {
            if (!event.persisted) disposeRenderer();
        });
        listen(window, "pageshow", (event) => {
            if (event.persisted) invalidateTimeline();
        });
        canvasFormat = navigator.gpu.getPreferredCanvasFormat();

        alphaMode = `premultiplied`;

        resizeCanvasBackingStore = () => {
            dpr = Math.min(2, window.devicePixelRatio || 1);

            const cssWidth = canvas.clientWidth;
            const cssHeight = canvas.clientHeight;

            if (cssWidth <= 0 || cssHeight <= 0) {
                return false;
            }

            const width = Math.max(2, Math.floor(cssWidth * dpr));
            const height = Math.max(2, Math.floor(cssHeight * dpr));

            if (contextConfigured && canvas.width === width && canvas.height === height) {
                return false;
            }

            canvas.width = width;
            canvas.height = height;

            context.configure({
                device,
                format: canvasFormat,
                alphaMode,

            });

            contextConfigured = true;

            return true;
        };

        resizeCanvasBackingStore();
    }

    // === Prepare data ===
    let cameraUniformBuffer, transformStorageBuffer, identityBuffer,
        globalBindGroupLayout, globalBindGroup,
        modelBindGroupLayout, identityBindGroup
    let compositeBindGroupLayout, compositeBindGroup
    let modelTransformNodeNames, modelTransformNodeElements
    {
        // === Prepare model data ===
        {
            const scrollModelUrl = new URL("./resources/scroll bar_4.dae", import.meta.url).href;

            results = await geometryData(scrollModelUrl, { signal: listeners.signal });
            // console.log(`results: ${JSON.stringify(results)}`)
            // console.log(`results.size: ${results.size}`)
            // console.log(`results.center: ${results.center}`)
        }

        // === Prepare camera/transform buffer/bindGroup/bindGroupLayout ===
        {
            cameraUniformBuffer = createBuffer({
                size: 128, // 2 * mat4x4<f32>
                usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
            })
            transformStorageBuffer = createBuffer({
                size: 64, // 1 * mat4x4<f32>
                usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
            })

            identityBuffer = createBuffer({
                size: 64,
                usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
            })

            globalBindGroupLayout = device.createBindGroupLayout({
                entries: [
                    {
                        binding: 0, // @binding(0)
                        visibility: GPUShaderStage.VERTEX,
                        buffer: {
                            type: `uniform`,
                        }
                    },
                    {
                        binding: 1, // @binding(1)
                        visibility: GPUShaderStage.VERTEX,
                        buffer: {
                            type: `read-only-storage`,
                        }
                    },
                ]
            })

            globalBindGroup = device.createBindGroup({
                layout: globalBindGroupLayout,
                entries: [
                    {
                        binding: 0,
                        resource: {
                            buffer: cameraUniformBuffer,
                        }
                    },
                    {
                        binding: 1,
                        resource: {
                            buffer: transformStorageBuffer,
                        }
                    },
                ]
            })

            modelBindGroupLayout = device.createBindGroupLayout({
                entries: [
                    {
                        binding: 0, // @binding(0)
                        visibility: GPUShaderStage.VERTEX,
                        buffer: {
                            type: `uniform`,
                        }
                    },
                ]
            })

            device.queue.writeBuffer(identityBuffer, 0, mat4.create());
            identityBindGroup = device.createBindGroup({
                layout: modelBindGroupLayout,
                entries: [{ binding: 0, resource: { buffer: identityBuffer } }],
            })
        }

        // === Control 3D components (visible) ===
        {
            let nodes
            nodes = await find_components(results, `Board_Set`)
            // console.log(`nodes:`, nodes)
            nodes.forEach(node => {
                node.visible = true;
            });
            // console.log(`nodes:`, nodes)
        }

        // === Prepare model transform buffer/bindGroup/bindGroupLayout ===
        {
            let modelTransformNodes
            modelTransformNodeNames = [`Board_Set`]
            modelTransformNodes = []
            // console.log(`modelTransformNodes:`, modelTransformNodes)
            for (const modelTransformNodeName of modelTransformNodeNames) {
                modelTransformNodeElements = await find_components(results, modelTransformNodeName)
                modelTransformNodes.push(modelTransformNodeElements)
            }
            console.log(`modelTransformNodes:`, modelTransformNodes)
            modelStates = []
            modelTransformNodes.forEach((modelTransformNodeElements) => {
                // console.log(`modelTransformNodeElements:`, modelTransformNodeElements)
                // console.log(`modelTransformNodeElements[0].name:`, modelTransformNodeElements[0].name)
                if (modelTransformNodeElements[0]) {
                    modelTransformNodeElements.forEach((node, index) => {
                        node.transformIndex = index;
                        node.modelMatrix = mat4.create();
                        node.localMatrix = mat4.create();
                        node.uploadedMatrix = new Float32Array(16).fill(NaN);
                        node.modelTransformBuffer = createBuffer({
                            size: 64,
                            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
                        });
                        node.modelTransformBindGroup = device.createBindGroup({
                            layout: modelBindGroupLayout,
                            entries: [{ binding: 0, resource: { buffer: node.modelTransformBuffer } }],
                        });
                        console.log(`node.id:`, node.id)
                        let correction = {
                            x: 0, y: 0, z: 0,
                            r: 0
                        }
                        if (index == 0) {
                            correction.r = Math.PI / 180 * 210
                            correction.y = (-0.005 / 0.0254) * 0.5
                            correction.z = (-0.005 / 0.0254) * Math.sqrt(3)
                        } else if (index == 1) {
                            correction.r = Math.PI / 180 * 330
                            correction.y = (-0.005 / 0.0254) * 0.5
                            correction.z = (0.005 / 0.0254) * Math.sqrt(3)
                        } else if (index == 2 || index == 3 || index == 4) {
                            correction.z = 0.005 / 0.0254
                        } else if (index == 5) {
                            correction.r = Math.PI / 180 * 90
                            correction.y = (0.005 / 0.0254)
                        } else if (index == 6 || index == 7 || index == 8) {
                            correction.r = Math.PI / 180 * 180
                            correction.z = -0.005 / 0.0254
                        }
                        const board = node.meshes.find((child) => child.name === "Board");
                        modelStates.push({
                            angle: { rx: 0, ry: 0, rz: 0 },
                            center: { x: node.center[0] + correction.x, y: node.center[1] + correction.y, z: node.center[2] + correction.z },
                            translation: { x: 0, y: 0, z: 0 },
                            direction: { x: 1, y: 1, z: 1 },
                            deltaAngle: { rx: correction.r, ry: 0, rz: 0 },
                            frameCount: 0,
                            boardPositions: board?.meshes?.find((mesh) => mesh.componentName === "Board")?.positions,
                            boardMatrix: node.localMatrix,
                        })
                    })
                    console.log(`modelStates:`, modelStates)
                }
            });
        }
    }

    // === Prepare buffer ===
    let vertexBufferLayout
    // matrix_projection, matrix_transform
    // matrix_view

    {
        // === Prepare buffer data ===
        {
            console.log(`meshes (tree):`, results.meshes)
            // === Write model data ===
            {
                const prepareBufferRecursive = (group, device) => {
                    if (!group.meshes) return;

                    for (const child of group.meshes) {
                        if (child.positions instanceof Float32Array) {
                            child.vertexBuffer = createBuffer({
                                label: `vertex buffer for ${child.name}`,
                                size: child.positions.byteLength,
                                usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
                            })
                            device.queue.writeBuffer(child.vertexBuffer, 0, child.positions)

                            child.normalDirBuffer = createBuffer({
                                label: `normal buffer for ${child.name}`,
                                size: child.normals.byteLength,
                                usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
                            })
                            device.queue.writeBuffer(child.normalDirBuffer, 0, child.normals)

                            child.indexBuffer = createBuffer({
                                label: `index buffer for ${child.name}`,
                                size: child.indices.byteLength,
                                usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
                            })
                            device.queue.writeBuffer(child.indexBuffer, 0, child.indices)

                            child.indexCount = child.indices.length

                            child.visible ??= true;
                        } else {
                            // console.log(`child:`, child)
                            prepareBufferRecursive(child, device)
                        }
                    }
                }
                prepareBufferRecursive(results, device)
            }
            // === Write camera/transform data ===
            let fov, aspect, near, far, f
            {
                // Perspective projection matrix
                {
                    fov = 30 * Math.PI / 180
                    aspect = canvas.width / canvas.height
                    near = 1
                    far = 1000
                    // f = 1 / Math.tan(fov / 2)
                    matrix_projection = mat4.create()

                    mat4.perspective(matrix_projection, fov, aspect, near, far)

                    updateProjectionForResize = () => {
                        if (!matrix_projection || !cameraUniformBuffer) return;

                        aspect = canvas.width / canvas.height;

                        mat4.perspective(
                            matrix_projection,
                            fov,
                            aspect,
                            near,
                            far
                        );

                        device.queue.writeBuffer(cameraUniformBuffer, 0, matrix_projection);
                        if (timelineHorizontal) updateCameraView();
                    };
                }

                const desktopDistance = Math.max(...results.size) * 2;
                const [modelWidth, modelHeight, modelDepth] = results.size;
                matrix_view = mat4.create();
                updateCameraView = () => {
                    let distance = desktopDistance;
                    if (timelineHorizontal) {
                        // The front-facing roll swaps the bounds in the image plane.
                        // Fit the nearest face and leave room for plates turning at the ends.
                        const viewHalfHeight = Math.max(modelHeight / aspect, modelWidth) / 2;
                        distance = viewHalfHeight / (Math.tan(fov / 2) * 0.9) + modelDepth / 2;
                    }
                    mat4.lookAt(matrix_view, [0, 0, -distance], [0, 0, 0], [0, 1, 0]);
                    device.queue.writeBuffer(cameraUniformBuffer, 64, matrix_view);
                };

                // Transform matrix
                let center
                {
                    matrix_transform = mat4.create()
                    center = results.center.map(value => -value)
                    mat4.translate(matrix_transform, matrix_transform, center)
                }

                device.queue.writeBuffer(cameraUniformBuffer, 0, matrix_projection)
                updateCameraView();
                device.queue.writeBuffer(transformStorageBuffer, 0, matrix_transform)
            }
        }

        // === Prepare buffer layout ===
        vertexBufferLayout = {
            position: {},
            normal: {},
        }

        {
            vertexBufferLayout.position = {
                arrayStride: 3 * 4, // 3 * float32 = 32 bytes
                attributes: [
                    {
                        shaderLocation: 0,
                        offset: 0,
                        format: `float32x3`
                    }
                ]
            }

            vertexBufferLayout.normal = {
                arrayStride: 3 * 4, // 3 * float32 = 32 bytes
                attributes: [
                    {
                        shaderLocation: 1,
                        offset: 0,
                        format: `float32x3`
                    }
                ]
            }
        }
    }

    // Fetch and validate every shader before constructing pipelines.
    async function loadShader(url, label) {
        const code = await fetchTimelineText(url, { signal: listeners.signal });
        if (rendererDisposed) throw new Error("Timeline renderer is unavailable");
        const module = device.createShaderModule({ label, code });
        const compilation = await module.getCompilationInfo();
        const errors = compilation.messages.filter((message) => message.type === "error");
        if (errors.length) throw new Error(`${label}: ${errors.map((message) => message.message).join("; ")}`);
        return module;
    }
    const [vertex3DModule, fragmentModule, vertex2DModule, compositeModule] = await Promise.all([
        loadShader(new URL("./vertex3D.wgsl", import.meta.url).href, "timeline vertex shader"),
        loadShader(new URL("./fragment.wgsl", import.meta.url).href, "timeline fragment shader"),
        loadShader(new URL("./vertex2D.wgsl", import.meta.url).href, "timeline composite vertex shader"),
        loadShader(new URL("./composite.wgsl", import.meta.url).href, "timeline composite shader"),
    ]);

    // === Prepare texture ===
    let MSAATexture, colorResolvedTexture, depthTexture, alphaAccumTexture, alphaResolvedTexture;
    let msaaView, colorView, depthView, alphaView, resolvedAlphaView;
    {
        compositeBindGroupLayout = device.createBindGroupLayout({
            entries: [
                {
                    binding: 0,
                    visibility: GPUShaderStage.FRAGMENT,
                    texture: {},
                },
                {
                    binding: 1,
                    visibility: GPUShaderStage.FRAGMENT,
                    texture: {},
                }
            ]
        });

        recreateRenderTargets = () => {
            destroyResource(MSAATexture);
            destroyResource(colorResolvedTexture);
            destroyResource(depthTexture);
            destroyResource(alphaAccumTexture);
            destroyResource(alphaResolvedTexture);

            const size = [canvas.width, canvas.height];

            MSAATexture = createTexture({
                size,
                format: canvasFormat,
                sampleCount: 4,
                usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
            });

            colorResolvedTexture = createTexture({
                size,
                format: canvasFormat,
                sampleCount: 1,
                usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
            });

            depthTexture = createTexture({
                size,
                format: `depth24plus`,
                sampleCount: 4,
                usage: GPUTextureUsage.RENDER_ATTACHMENT,
            });

            alphaAccumTexture = createTexture({
                size,
                format: `rgba16float`,
                sampleCount: 4,
                usage: GPUTextureUsage.RENDER_ATTACHMENT,
            });

            alphaResolvedTexture = createTexture({
                size,
                format: `rgba16float`,
                sampleCount: 1,
                usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
            });

            msaaView = MSAATexture.createView();
            colorView = colorResolvedTexture.createView();
            depthView = depthTexture.createView();
            alphaView = alphaAccumTexture.createView();
            resolvedAlphaView = alphaResolvedTexture.createView();
            compositeBindGroup = device.createBindGroup({
                layout: compositeBindGroupLayout,
                entries: [
                    {
                        binding: 0,
                        resource: colorView,
                    },
                    {
                        binding: 1,
                        resource: resolvedAlphaView,
                    },
                ],
            });
        };

        recreateRenderTargets();
    }

    {
        resizeTimelineGPU = () => {
            const changed = resizeCanvasBackingStore();

            if (!changed) return;

            updateProjectionForResize();
            recreateRenderTargets();
            invalidateTimeline();
        };

        timelineResizeObserver = new ResizeObserver(invalidateTimeline);

        timelineResizeObserver.observe(canvas);

        listen(window, "resize", invalidateTimeline);

        // 等 CSS / grid / --u 完成布局后再检查一次
        invalidateTimeline();
    }

    // === Prepare pipeline layout ===
    let pipelineLayout
    {
        pipelineLayout = device.createPipelineLayout({
            bindGroupLayouts: [globalBindGroupLayout, modelBindGroupLayout]
        })
    }

    // === Prepare render pipeline ===
    let renderPipeline, mobileRenderPipeline, compositePipeline, mobileCompositePipeline;
    {
        const sceneVertex = {
            module: vertex3DModule,
            entryPoint: `vertexMain`,
            buffers: [vertexBufferLayout.position, vertexBufferLayout.normal],
        };
        renderPipeline = device.createRenderPipeline({
            layout: pipelineLayout,
            vertex: sceneVertex,
            /* transparent */
            fragment: {
                module: fragmentModule,
                entryPoint: `fragmentMain`,
                targets: [
                    {
                        format: canvasFormat,
                        blend: {
                            color: {
                                srcFactor: `one`,
                                dstFactor: `zero`,
                                operation: `add`,
                            },
                            alpha: {
                                srcFactor: `one`,
                                dstFactor: `one-minus-src-alpha`,
                                operation: `add`,
                            }
                        }
                    },
                    {
                        format: `rgba16float`,
                        blend: {
                            color: {
                                srcFactor: `one`,
                                dstFactor: `zero`,
                                operation: `add`,
                            },
                            alpha: {
                                srcFactor: `one`,
                                dstFactor: `one-minus-src-alpha`,
                                operation: `add`,
                            }
                        }
                    }
                ]
            },
            depthStencil: {
                format: `depth24plus`,
                depthWriteEnabled: false,
                depthCompare: `less`,
            },
            /* opaque */
            // fragment: {
            //     module: fragmentModule,
            //     entryPoint: `fragmentMain`,
            //     targets: [
            //         {
            //             format: canvasFormat,
            //         },
            //         {
            //             format: `rgba16float`,
            //         }
            //     ]
            // },
            // depthStencil: {
            //     format: `depth24plus`,
            //     depthWriteEnabled: true,
            //     depthCompare: `less`,
            // },
            multisample: {
                count: 4,
            }
        })

        // A nearest-surface pass keeps rails and rear geometry from showing through the frosted boards.
        mobileRenderPipeline = device.createRenderPipeline({
            layout: pipelineLayout,
            vertex: sceneVertex,
            fragment: {
                module: fragmentModule,
                entryPoint: "fragmentMobile",
                targets: [{ format: canvasFormat }],
            },
            depthStencil: { format: "depth24plus", depthWriteEnabled: true, depthCompare: "less" },
            multisample: { count: 4 },
        });

        const compositor = {
            layout: device.createPipelineLayout({
                bindGroupLayouts: [compositeBindGroupLayout]
            }),
            vertex: {
                module: vertex2DModule,
                entryPoint: `vertexMain`,
            },
            fragment: {
                module: compositeModule,
                entryPoint: `compositeMain`,
                targets: [{
                    format: canvasFormat
                }]
            },
            primitive: {
                topology: `triangle-list`
            },
        };
        compositePipeline = device.createRenderPipeline(compositor);
        mobileCompositePipeline = device.createRenderPipeline({
            ...compositor,
            fragment: { ...compositor.fragment, entryPoint: "compositeMobile" },
        });
    }

    // Rotate about the same model pivot without allocating temporary matrices.
    const modelTransform = (matrix, center, angles, translation) => {
        mat4.fromXRotation(matrix, angles.rx);
        mat4.rotateY(matrix, matrix, angles.ry);
        mat4.rotateZ(matrix, matrix, angles.rz);
        matrix[12] = translation.x + center[0] - (matrix[0] * center[0] + matrix[4] * center[1] + matrix[8] * center[2]);
        matrix[13] = translation.y + center[1] - (matrix[1] * center[0] + matrix[5] * center[1] + matrix[9] * center[2]);
        matrix[14] = translation.z + center[2] - (matrix[2] * center[0] + matrix[6] * center[1] + matrix[10] * center[2]);
        return matrix;
    };

    // === Bind Mouse Control ===
    let yaw, globalRotate, deltaAngle, scrollSpeed, rangeAngle
    let lastX = null;
    deltaAngle = 0
    scrollSpeed = 0.01
    rangeAngle = [-10, 10]

    const MAX_SCROLL_PIXELS_PER_FRAME = 90;
    const MAX_SCROLL_SPEED = 20;
    const INITIAL_BELT_OFFSET_DEGREES = 18;

    function consumeTimelineScrollQueue() {
        if (pendingTimelineMotionStop) {
            deltaAngle = 0;
            pendingTimelineMotionStop = false;
        }
        if (Math.abs(timelineScrollPixels) < 0.01) {
            timelineScrollPixels = 0;
            return;
        }

        const take =
            Math.sign(timelineScrollPixels) *
            Math.min(Math.abs(timelineScrollPixels), MAX_SCROLL_PIXELS_PER_FRAME);

        timelineScrollPixels -= take;

        deltaAngle -= take * scrollSpeed;

        deltaAngle = Math.max(
            -MAX_SCROLL_SPEED,
            Math.min(MAX_SCROLL_SPEED, deltaAngle)
        );
    }

    {
        yaw = 0
        listen(canvas, `mousemove`, (e) => {
            if (!timelineHorizontal && e.buttons == 1) {
                yaw += e.movementX * 0.005;
                invalidateTimeline();
                // console.log(`yaw:`, yaw)
            }
        })

        // 把所有鼠标位移统一进队列，逐帧消化
        let pending = 0;
        let animating = false;

        const speed = 0.00035;   // 像素 → 弧度 的比例
        const maxPerFrame = 75;  // 每帧最多消化多少像素（平滑关键参数）
        const minYaw = 0;
        const maxYaw = Math.PI / 6;

        function clamp(v, lo, hi) {
            return Math.max(lo, Math.min(hi, v));
        }

        function step() {
            yawRaf = null;
            if (rendererDisposed) return;
            if (timelineHorizontal || Math.abs(pending) < 0.01) { // 足够小就停
                pending = 0;
                animating = false;
                return;
            }

            // 本帧拿一小口像素量来转
            const take = Math.sign(pending) * Math.min(Math.abs(pending), maxPerFrame);
            pending -= take;

            // 方向：向右移动 → yaw 减小（你之前的反向规则）
            const previousYaw = yaw;
            yaw = clamp(yaw - take * speed, minYaw, maxYaw);
            if (yaw !== previousYaw) invalidateTimeline();

            yawRaf = requestAnimationFrame(step);
        }

        function kick() {
            if (!animating) {
                animating = true;
                yawRaf = requestAnimationFrame(step);
            }
        }

        listen(document.body, 'mousemove', (e) => {
            if (timelineHorizontal) {
                lastX = null;
                return;
            }
            if (lastX !== null) {
                const dx = e.clientX - lastX;

                // 统一进队列；想“只对>100的做平滑”也行：
                // if (Math.abs(dx) > 100) pending += dx; else yaw -= dx * speed;
                pending += dx;

                kick();
            }
            lastX = e.clientX;
        });

        listen(document.body, 'mouseleave', () => {
            lastX = null; // 防止回到页面时第一下跳变
        });
        // // update your global model→world transform first:
        // globalRotate = mat4.create();
        // mat4.fromYRotation(globalRotate, yaw);
        // const worldMatrix = mat4.create();
        // mat4.multiply(worldMatrix, globalRotate, matrix_transform);
        // device.queue.writeBuffer(transformStorageBuffer, 0, new Float32Array(worldMatrix));

        const hotzoneList = document.querySelector('.hotzone-list');
        const timelineBelt = document.querySelector("div.timelineBelt");

        function wheelCssPixels(delta, mode, element, axis, style) {
            if (!Number.isFinite(delta) || !delta) return 0;
            if (mode === 1) {
                style ??= getComputedStyle(element);
                const lineHeight = Number.parseFloat(style.lineHeight);
                const fontSize = Number.parseFloat(style.fontSize) || 16;
                return delta * (lineHeight > 0 ? lineHeight : fontSize * 1.2);
            }
            if (mode === 2) {
                const page = axis === "x" ? element.clientWidth : element.clientHeight;
                return delta * page;
            }
            return delta;
        }

        listen(window, "wheel", (event) => {
            // Pinch-to-zoom is delivered as ctrl+wheel by desktop trackpads.
            if (timelineHorizontal || event.ctrlKey || event.target?.closest?.('.hotzone-list')) return;
            queueTimelineScroll(wheelCssPixels(
                event.deltaY, event.deltaMode, timelineBelt || canvas, "y"
            ));
        }, { passive: true });

        listen(hotzoneList, 'wheel', (event) => {
            if (timelineHorizontal || event.ctrlKey) return;
            const style = getComputedStyle(hotzoneList);
            const scrollX = hotzoneList.scrollWidth - hotzoneList.clientWidth;
            const scrollY = hotzoneList.scrollHeight - hotzoneList.clientHeight;
            const canScrollX = scrollX > 1 && /^(auto|scroll|overlay)$/.test(style.overflowX);
            const canScrollY = scrollY > 1 && /^(auto|scroll|overlay)$/.test(style.overflowY);
            const vertical = canScrollY && (!canScrollX || style.flexDirection?.startsWith("column"));
            const axis = vertical ? "y" : "x";
            if (vertical ? !canScrollY : !canScrollX) return;

            const deltaX = Number.isFinite(event.deltaX) ? event.deltaX : 0;
            const deltaY = Number.isFinite(event.deltaY) ? event.deltaY : 0;
            // Preserve horizontal trackpad input; map a vertical mouse wheel
            // to horizontal only while this list actually has that layout.
            const delta = vertical ? deltaY : Math.abs(deltaX) > Math.abs(deltaY) ? deltaX : deltaY;
            const pixels = wheelCssPixels(delta, event.deltaMode, hotzoneList, axis, style);
            if (!pixels) return;
            event.preventDefault();
            event.stopPropagation();
            if (vertical) hotzoneList.scrollTop += pixels;
            else hotzoneList.scrollLeft += pixels;
        }, { passive: false });

        let timelineTouch = null;
        let suppressTimelineClickUntil = 0;

        const TOUCH_SCROLL_MULTIPLIER = 2.2;
        const TOUCH_DRAG_THRESHOLD = 4;

        listen(timelineBelt, "pointerdown", (event) => {
            if (timelineHorizontal || (event.pointerType !== "touch" && event.pointerType !== "pen")) return;
            if (event.isPrimary === false || event.button > 0 || timelineTouch) return;
            if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
            timelineTouch = {
                pointerId: event.pointerId,
                startX: event.clientX,
                startY: event.clientY,
                lastY: event.clientY,
                axis: null,
            };
            // A new tap is intentional, even shortly after a previous drag.
            suppressTimelineClickUntil = 0;
            // Leave a tap's native click target on its year label. Taking
            // parent capture here would retarget that click to the belt.
        }, { passive: false });

        listen(timelineBelt, "pointermove", (event) => {
            const touch = timelineTouch;
            if (timelineHorizontal || !touch || event.pointerId !== touch.pointerId) return;
            if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
            const totalX = event.clientX - touch.startX;
            const totalY = event.clientY - touch.startY;
            if (touch.axis === null) {
                if (Math.max(Math.abs(totalX), Math.abs(totalY)) <= TOUCH_DRAG_THRESHOLD) return;
                touch.axis = Math.abs(totalY) >= Math.abs(totalX) ? "y" : "x";
                if (touch.axis === "y") {
                    try { timelineBelt.setPointerCapture?.(touch.pointerId); } catch { /* Pointer may have been cancelled. */ }
                }
            }
            if (touch.axis !== "y") return;
            // lastY stays at the start while waiting for the threshold, so the
            // first drag step consumes every subpixel move accumulated so far.
            const dy = event.clientY - touch.lastY;
            touch.lastY = event.clientY;
            queueTimelineScroll(dy * TOUCH_SCROLL_MULTIPLIER);
            event.preventDefault();
        }, { passive: false });

        function endTimelineTouch(event, cancelled = false) {
            const touch = timelineTouch;
            if (!touch || event.pointerId !== touch.pointerId) return;
            timelineTouch = null;
            if (touch.axis === "y") {
                suppressTimelineClickUntil = performance.now() + 350;
                event.preventDefault?.();
                if (cancelled) clearTimelineScrollQueue({ stopMotion: true });
            }
            try {
                if (timelineBelt.hasPointerCapture?.(touch.pointerId)) {
                    timelineBelt.releasePointerCapture(touch.pointerId);
                }
            } catch { /* Cancellation can release capture before this handler. */ }
        }

        listen(timelineBelt, "pointerup", endTimelineTouch);
        listen(timelineBelt, "pointercancel", (event) => endTimelineTouch(event, true));
        listen(timelineBelt, "lostpointercapture", (event) => {
            // Touch starts with implicit capture on its year label. Its lost
            // event bubbles here when we take parent capture for a drag.
            if (event.target === timelineBelt) endTimelineTouch(event, true);
        });
        listen(timelineBelt, "pointerleave", (event) => {
            if (!timelineBelt.hasPointerCapture?.(event.pointerId)) endTimelineTouch(event, true);
        });
        listeners.signal.addEventListener("abort", () => {
            if (timelineTouch) {
                endTimelineTouch({ pointerId: timelineTouch.pointerId }, true);
            }
        }, { once: true });

        // 防止拖动年份牌之后，又误触发 li click
        listen(timelineBelt, "click", (event) => {
            if (timelineHorizontal || event.detail === 0) return;
            if (performance.now() > suppressTimelineClickUntil) return;

            event.preventDefault();
            event.stopPropagation();
        }, true);
    }
    const wheelResistance = () => {
        if (Math.abs(deltaAngle) < 0.01) {
            deltaAngle = 0
            return
        }
        deltaAngle *= 0.95  // 每帧逐渐衰减
    }

    // Geometry is already baked into world coordinates by the COLLADA loader.
    // Static descendants inherit the current bind group without rewriting a
    // shared identity buffer. Animated board matrices are uploaded only on change.
    function renderRecursive(renderPass, group, parentMatrix, parentBindGroup, plateVisibility = 0) {
        if (!group.meshes) return;
        let localMatrix = parentMatrix;
        let useBindGroup = parentBindGroup;
        if (group.modelTransformBuffer) {
            const state = modelStates[group.transformIndex];
            if (timelineHorizontal) {
                plateVisibility = Math.round(255 * getMobileTimelinePlateVisibility(state.angle.rx - state.deltaAngle.rx));
                if (!plateVisibility) return;
            }
            modelTransform(group.modelMatrix, group.center, state.angle, state.translation);
            localMatrix = group.localMatrix;
            mat4.multiply(localMatrix, parentMatrix, group.modelMatrix);
            if (localMatrix.some((value, index) => value !== group.uploadedMatrix[index])) {
                device.queue.writeBuffer(group.modelTransformBuffer, 0, localMatrix);
                group.uploadedMatrix.set(localMatrix);
            }
            useBindGroup = group.modelTransformBindGroup;
        }
        renderPass.setBindGroup(1, useBindGroup);
        for (const child of group.meshes) {
            if (child.visible === false) continue;
            if (child.positions instanceof Float32Array) {
                renderPass.setVertexBuffer(0, child.vertexBuffer);
                renderPass.setVertexBuffer(1, child.normalDirBuffer);
                renderPass.setIndexBuffer(child.indexBuffer, "uint32");
                // Instance zero is hardware. The original board meshes carry their turn visibility instead.
                const board = child.componentName === "Board" ? plateVisibility : 0;
                renderPass.drawIndexed(child.indexCount, 1, 0, 0, board);
            } else {
                renderRecursive(renderPass, child, localMatrix, useBindGroup, plateVisibility);
            }
        }
    }
    const sceneIdentity = mat4.create();
    globalRotate = mat4.create();
    matrix_world = mat4.create();
    let lastRenderedYaw = NaN;
    let lastRenderedHorizontal;

    let render,
        y_top, y_bottom, y_top_change, y_bottom_change,
        z_left, z_right, z_middle,
        circleCenter, circleRadius, circumference

    y_top = 43.06108856201172 - 0.005 / 0.0254
    y_bottom = -4.872117042541504 + 0.005 / 0.0254
    y_top_change = 36.811031341552734
    y_bottom_change = 1.377947449684143
    z_left = -37.759029388427734 + 0.005 / 0.0254
    z_right = -25.258892059326172 - 0.005 / 0.0254
    z_middle = -31.50895881652832
    circleRadius = (Math.abs(y_top - y_top_change) + Math.abs(y_bottom - y_bottom_change) + Math.abs(z_left - z_middle) + Math.abs(z_right - z_middle)) / 4

    const timelineTrack = {
        top: y_top_change,
        bottom: y_bottom_change,
        middleZ: z_middle,
        radius: circleRadius,
    };
    const straightLength = y_top_change - y_bottom_change;
    const halfArc = Math.PI * circleRadius;
    const lapLength = 2 * (straightLength + halfArc);
    const rearSeam = 1.5 * straightLength + halfArc;
    degreesPerLap = 360 + 2 * straightLength / (circleRadius * Math.PI / 180);
    timelineSlots = createTimelineSlots(
        modelStates.map((state) => getTimelinePhase(state, timelineTrack)),
        undefined,
        { centerLatest: timelineHorizontal },
    );

    function advanceMobileTimeline(advanceDegrees) {
        if (!advanceDegrees) return;
        modelStates.forEach((state, index) => {
            const position = timelineSlots[index].phase + advanceDegrees / degreesPerLap;
            const distance = ((position * lapLength + rearSeam) % lapLength + lapLength) % lapLength;
            let angle, y;
            if (distance <= straightLength) {
                angle = 0;
                y = y_bottom_change + distance;
            } else if (distance <= straightLength + halfArc) {
                angle = (distance - straightLength) / circleRadius;
                y = y_top_change + circleRadius * Math.sin(angle);
            } else if (distance <= 2 * straightLength + halfArc) {
                angle = Math.PI;
                y = y_top_change - (distance - straightLength - halfArc);
            } else {
                angle = Math.PI + (distance - 2 * straightLength - halfArc) / circleRadius;
                y = y_bottom_change + circleRadius * Math.sin(angle);
            }
            state.translation.y = y - state.center.y;
            state.translation.z = z_middle - circleRadius * Math.cos(angle) - state.center.z;
            state.angle.rx = angle + state.deltaAngle.rx;
            state.direction.y = Math.cos(angle);
            state.direction.z = Math.sin(angle);
            state.frameCount = (state.frameCount - advanceDegrees) % degreesPerLap;
        });
    }

    // top - top_change: 6.0532068267581985984251968503937
    // bottom - bottom_change: -6.0532140985248595984251968503937
    // left - middle: -6.0532201781986265984251968503937
    // right - middle: 6.0532163635013605984251968503937
    render = (advanceDegrees) => {
        // === Control 3D components (Rotate, translate, and scale) ===
        if (timelineHorizontal) {
            advanceMobileTimeline(advanceDegrees);
        } else {
            let r, d,
                rotateSpeed, deltaAngleRad, totalFrames
            r = {
                x: 0,
                y: 0,
                z: 0,
            }
            d = {
                x: 0,
                y: 0,
                z: 0,
            }
            // index == 0

            // results.center[1] = 18.876420974731445
            // state.center.y = -23.03149712085724
            // bottom = results.center[1] - Math.abs(state.center.y) = -4.155076146125795

            // index == 2

            // results.center[1] = 18.876420974731445
            // state.center.y = 42.34403991699219
            // top = state.center.y = 42.34403991699219

            // Guide_Wheel_Set (top/bottom)

            // state.center.y_Guilde_Wheel_Set_top = 36.811017990112305
            // state.center.y_Guilde_Wheel_Set_bottom = 1.3779478073120117
            // top_change_z = state.center.y_Guilde_Wheel_Set_top = 36.811017990112305
            // bottom_change_z = state.center.y_Guilde_Wheel_Set_bottom = 1.3779478073120117

            // index = 1

            // results.center[2] = -31.508955001831055
            // state.center.z = -37.04197692871094
            // right = results.center[2] + Math.abs(state.center.z) + results.center[2] = -25.97593307495117
            // left = results.center[2] - Math.abs(state.center.z) + results.center[2] = -37.04197692871094



            // circleCenter = [
            //     { y: y_top_change, z: z_middle },
            //     { y: y_bottom_change, z: z_middle },
            // ];
            // circumference = Math.PI * circleRadius * 2
            // console.log(circleRadius * Math.PI / (y_top_change - y_bottom_change))

            // rotateSpeed = 90
            // deltaAngle = 1
            // deltaAngle = rotateSpeed * deltaTime
            deltaAngleRad = advanceDegrees * Math.PI / 180
            d.y = circleRadius * deltaAngleRad
            d.z = circleRadius * deltaAngleRad

            totalFrames = Math.round(360 + 2 * (y_top_change - y_bottom_change) / (circleRadius * Math.PI / 180))

            modelStates.forEach((state, index) => {
                // if (index == 1) {
                // state.time = (state.time || 0) + deltaTime
                if ((state.translation.y + state.center.y >= y_bottom) && (state.translation.y + state.center.y <= y_top)) {
                    if (state.translation.y + state.center.y > y_top_change) {
                        // console.log(1)
                        state.angle.rx += deltaAngleRad
                        state.direction.y = Math.cos(state.angle.rx - state.deltaAngle.rx)
                        if (state.translation.y + d.y * state.direction.y + state.center.y >= y_top) {
                            // console.log(1.1)
                            state.direction.y = 0
                        }
                        // state.translation.y += d.y * state.direction.y
                        state.direction.z = Math.sin(state.angle.rx - state.deltaAngle.rx)
                    } else if (state.translation.y + state.center.y < y_bottom_change) {
                        // console.log(2)
                        state.angle.rx += deltaAngleRad
                        state.direction.y = Math.cos(state.angle.rx - state.deltaAngle.rx)
                        if (state.translation.y + d.y * state.direction.y + state.center.y <= y_bottom) {
                            // console.log(2.1)
                            state.direction.y = 0
                        }
                        // state.translation.y += d.y * state.direction.y
                        state.direction.z = Math.sin(state.angle.rx - state.deltaAngle.rx)
                    } else {
                        // console.log(3)
                        if (state.translation.z + state.center.z >= z_middle) {
                            // console.log(3.1)
                            state.angle.rx = Math.PI / 180 * 180 + state.deltaAngle.rx
                            // state.translation.y += d.y * state.direction.y
                            state.translation.z = z_right - state.center.z
                            state.direction.y = -1
                        } else {
                            // console.log(3.2)
                            state.angle.rx = Math.PI / 180 * 0 + state.deltaAngle.rx
                            // state.translation.y += d.y * state.direction.y
                            state.translation.z = z_left - state.center.z
                            state.direction.y = 1
                        }
                    }
                } else {
                    // console.log(4)
                    // if (state.translation.y + state.center.y > y_top) {
                    //     console.log(4.1)
                    //     state.translation.y = y_top - state.center.y
                    //     state.angle.rx = Math.PI / 180 * 90 + state.deltaAngle.rx
                    //     state.direction.y = Math.cos(state.angle.rx - state.deltaAngle.rx)
                    //     state.direction.z = 0
                    // } else if (state.translation.y + state.center.y < y_bottom) {
                    //     console.log(4.2)
                    //     state.translation.y = y_bottom - state.center.y
                    //     state.angle.rx = Math.PI / 180 * 270 + state.deltaAngle.rx
                    //     state.direction.y = Math.cos(state.angle.rx - state.deltaAngle.rx)
                    //     state.direction.z = 0
                    // }
                }
                state.translation.y += d.y * state.direction.y
                state.translation.z += d.z * state.direction.z

                let moved
                moved = d.y * state.direction.y !== 0 || d.z * state.direction.z !== 0
                if (moved) {
                    state.frameCount = (state.frameCount || 0) - advanceDegrees
                }
                // console.log(`state.frameCount:totalFrames:`, state.frameCount, `:`, totalFrames)
                if (state.frameCount >= totalFrames || state.frameCount <= -totalFrames || state.frameCount == 0) {
                    // console.log(`correct ${index}:`, state.frameCount, totalFrames)
                    state.translation.y = 0
                    state.translation.z = 0
                    state.angle.rx = 0
                    state.frameCount = 0
                }
                // }
            });
        }
        const motionSign = updateTimelineSlots(
            timelineSlots,
            modelStates.map((state) => getTimelinePhase(state, timelineTrack))
        );
        if (motionSign && (timelineReady || deltaAngle)) timelineMotionSign = motionSign;

        let encoder, renderPass, compositePass
        encoder = device.createCommandEncoder()
        renderPass = encoder.beginRenderPass({
            colorAttachments: [
                {
                    view: msaaView,
                    resolveTarget: colorView,
                    loadOp: `clear`,
                    clearValue: {
                        r: 0.0,
                        g: 0.0,
                        b: 0.0,
                        a: 0.0
                    },
                    storeOp: `store`,
                },
                ...(!timelineHorizontal ? [{
                    view: alphaView,
                    resolveTarget: resolvedAlphaView,
                    loadOp: `clear`,
                    clearValue: {
                        r: 0.0,
                        g: 0.0,
                        b: 0.0,
                        a: 0.0,
                    },
                    storeOp: `store`,
                }] : []),
            ],
            depthStencilAttachment: {
                view: depthView,
                depthClearValue: 1.0,
                depthLoadOp: `clear`,
                depthStoreOp: `store`,
            }
        })

        renderPass.setPipeline(timelineHorizontal ? mobileRenderPipeline : renderPipeline)
        renderPass.setBindGroup(0, globalBindGroup)

        const renderYaw = timelineHorizontal ? 0 : yaw;
        if (lastRenderedHorizontal !== timelineHorizontal || lastRenderedYaw !== renderYaw) {
            // Roll in the image plane to keep the broad faces pointing at the camera.
            if (timelineHorizontal) mat4.fromZRotation(globalRotate, -Math.PI / 2);
            else mat4.fromYRotation(globalRotate, renderYaw);
            mat4.multiply(matrix_world, globalRotate, matrix_transform);
            device.queue.writeBuffer(transformStorageBuffer, 0, matrix_world);
            lastRenderedYaw = renderYaw;
            lastRenderedHorizontal = timelineHorizontal;
        }
        renderRecursive(renderPass, results, sceneIdentity, identityBindGroup);

        renderPass.end()

        compositePass = encoder.beginRenderPass({
            colorAttachments: [{
                view: context.getCurrentTexture().createView(),
                loadOp: `clear`,
                storeOp: `store`,
                clearValue: {
                    r: 1.0,
                    g: 1.0,
                    b: 1.0,
                    a: 1.0,
                }
            }]
        })

        compositePass.setPipeline(timelineHorizontal ? mobileCompositePipeline : compositePipeline)
        compositePass.setBindGroup(0, compositeBindGroup)
        compositePass.draw(6)
        compositePass.end()

        device.queue.submit([encoder.finish()])
    }

    // Input, resize and inertia wake this pump. Once motion settles there are
    // no GPU submits or idle animation frames until another change arrives.
    frameScheduler = createTimelineFrameScheduler(() => {
        if (rendererDisposed) return false;
        resizeTimelineGPU();
        consumeTimelineScrollQueue();
        wheelResistance();
        const MAX_TRAVEL_DEGREES_PER_FRAME = 10;
        const mobileTravel = Math.sign(mobileTimelineDegrees) *
            Math.min(Math.abs(mobileTimelineDegrees), MAX_TRAVEL_DEGREES_PER_FRAME);
        mobileTimelineDegrees -= mobileTravel;
        const hadMotion = deltaAngle !== 0 || mobileTravel !== 0;
        const wasMoving = timelineMoving;
        timelineMoving = hadMotion || Math.abs(timelineScrollPixels) >= 0.01;
        if (renderDirty || hadMotion || !timelineReady) {
            renderDirty = false;
            const firstFrame = !timelineReady;
            // Start with the next year just visible on the lower turn.
            render(deltaAngle + mobileTravel + (firstFrame ? INITIAL_BELT_OFFSET_DEGREES : 0));
            timelineReady = true;
            timelineVersion++;
            publishTimelineFrame(firstFrame ? "ready" : "render");
        } else if (wasMoving && !timelineMoving) {
            publishTimelineFrame("settled");
        }
        return timelineMoving;
    }, { onError: enableNoWebGPULayout });
    frameScheduler.request();
    } catch (error) {
        enableNoWebGPULayout(error);
    }
});

// === export data ===
export function getData() {
    let data = {
        results: results,
        modelStates: modelStates,
        timelineSlots,
        timelineMotionSign,
        version: timelineVersion,
        ready: timelineReady,
        fallback: timelineFallback,
        moving: timelineMoving,
        horizontal: timelineHorizontal,
        degreesPerLap,
        matrix_view: matrix_view,
        matrix_projection: matrix_projection,
        matrix_transform: matrix_transform,
        matrix_world: matrix_world,
        canvas: canvas,
    }
    // console.log(`data:`, data)
    return data
}
