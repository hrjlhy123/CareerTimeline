const zoomLevels = [1, 1.5, 2, 3, 4, 6, 8, 16, 32, 64, 128, 256, 512, 1024];
const outlineMaxLevel = zoomLevels.indexOf(8);
const svgNamespace = "http://www.w3.org/2000/svg";
const imageryUrl = "https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile";
const tilePixels = 256;
const mercatorLimit = 85.0511287798066;

function mercatorY(latitude, size) {
    const radians = Math.max(-mercatorLimit, Math.min(mercatorLimit, latitude)) * Math.PI / 180;
    return (1 - Math.asinh(Math.tan(radians)) / Math.PI) * size / 2;
}

function createTile(size, row, column) {
    const image = document.createElementNS(svgNamespace, "image");
    image.setAttribute("width", size);
    image.setAttribute("height", size);
    image.setAttribute("x", column * size);
    image.setAttribute("y", row * size);
    return image;
}

function renderTiles(layer, tiles, view, pixels, worldSize) {
    const zoom = Math.max(0, Math.round(Math.log2(pixels * worldSize / (view.width * tilePixels))));
    const visible = new Set();
    if (zoom > 0) {
        const tilesPerSide = 2 ** zoom;
        const size = worldSize / tilesPerSide;
        const lastRow = Math.min(tilesPerSide, Math.ceil((view.y + view.height) / size));
        const lastColumn = Math.min(tilesPerSide, Math.ceil((view.x + view.width) / size));
        for (let row = Math.floor(view.y / size); row < lastRow; row++) {
            for (let column = Math.floor(view.x / size); column < lastColumn; column++) {
                const key = `${zoom}/${row}/${column}`;
                visible.add(key);
                if (tiles.has(key)) continue;
                const image = createTile(size, row, column);
                image.setAttribute("href", `${imageryUrl}/${key}`);
                layer.append(image);
                tiles.set(key, image);
            }
        }
    }
    for (const [key, image] of tiles) {
        if (visible.has(key)) continue;
        image.remove();
        tiles.delete(key);
    }
}

export function initMapView({ map, zoomIn, zoomOut, reset, onImageryReady }) {
    const { width, height } = map.viewBox.baseVal;
    const imagery = map.querySelector("#geo-satellite-tiles");
    const outline = map.querySelector("#geo-outline-map");
    const imageryHomeTop = mercatorY(24, width) - height / 2;
    const tiles = new Map();
    let level = 0;
    let left = 0;
    let top = 0;
    let drag;
    let imageryStarted = false;
    let satellite = false;
    let tileFrame = 0;

    function scheduleTiles() {
        if (!satellite || tileFrame) return;
        tileFrame = requestAnimationFrame(() => {
            tileFrame = 0;
            if (map.clientWidth) renderTiles(imagery, tiles, map.viewBox.baseVal, map.clientWidth, width);
        });
    }

    function positionPin(pin) {
        const latitude = Number(pin.dataset.latitude);
        const longitude = Number(pin.dataset.longitude);
        const x = (longitude + 180) * width / 360;
        const y = satellite ? mercatorY(latitude, width) : (90 - latitude) * height / 180;
        pin.setAttribute("transform", `translate(${x} ${y})`);
    }

    const maxLevel = () => satellite ? zoomLevels.length - 1 : outlineMaxLevel;
    const homeTop = () => satellite ? imageryHomeTop : 0;

    function moveTo(x, y) {
        const zoom = zoomLevels[level];
        const viewWidth = width / zoom;
        const viewHeight = height / zoom;
        left = Math.max(0, Math.min(x, width - viewWidth));
        top = Math.max(0, Math.min(y, (satellite ? width : height) - viewHeight));
        map.setAttribute("viewBox", `${left} ${top} ${viewWidth} ${viewHeight}`);
        reset.disabled = level === 0 && top === homeTop();
        scheduleTiles();
    }

    function setLevel(next, x = 0.5, y = 0.5) {
        const zoom = zoomLevels[level];
        level = Math.max(0, Math.min(next, maxLevel()));
        const nextZoom = zoomLevels[level];
        const scaleChange = 1 / zoom - 1 / nextZoom;
        moveTo(left + x * width * scaleChange, level ? top + y * height * scaleChange : homeTop());
        map.classList.toggle("is-zoomed", level !== 0);
        map.style.setProperty("--geo-pin-scale", String(1 / nextZoom));
        zoomIn.disabled = level === maxLevel();
        zoomOut.disabled = level === 0;
        reset.textContent = Math.round(nextZoom * 100) + "%";
    }

    function loadImagery() {
        if (imageryStarted) return;
        imageryStarted = true;
        // Keep the outline map until the satellite overview has loaded. The overview also fills
        // gaps while higher-resolution tiles are loading or temporarily unavailable.
        const overview = createTile(width, 0, 0);
        overview.addEventListener("load", () => {
            const halfHeight = height / zoomLevels[level] / 2;
            const centerLatitude = 90 - (top + halfHeight) * 180 / height;
            satellite = true;
            map.classList.add("has-satellite");
            outline.setAttribute("visibility", "hidden");
            imagery.removeAttribute("visibility");
            for (const pin of map.querySelectorAll(".geo-pin")) positionPin(pin);
            zoomIn.disabled = level === maxLevel();
            moveTo(left, level ? mercatorY(centerLatitude, width) - halfHeight : homeTop());
            onImageryReady();
        }, { once: true });
        overview.setAttribute("href", `${imageryUrl}/0/0/0`);
        imagery.append(overview);
    }

    zoomIn.addEventListener("click", () => setLevel(level + 1));
    zoomOut.addEventListener("click", () => setLevel(level - 1));
    reset.addEventListener("click", () => setLevel(0));
    map.addEventListener("wheel", (event) => {
        if (!event.ctrlKey || !event.deltaY) return;
        event.preventDefault();
        const bounds = map.getBoundingClientRect();
        setLevel(level - Math.sign(event.deltaY), (event.clientX - bounds.left) / bounds.width,
            (event.clientY - bounds.top) / bounds.height);
    }, { passive: false });

    map.addEventListener("pointerdown", (event) => {
        if ((!level && (!satellite || event.pointerType === "touch")) || !event.isPrimary ||
            event.button !== 0 || event.target.closest(".geo-pin")) return;
        drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left, top };
        map.setPointerCapture(event.pointerId);
        map.classList.add("is-panning");
    });
    map.addEventListener("pointermove", (event) => {
        if (drag?.id !== event.pointerId) return;
        const view = map.viewBox.baseVal;
        moveTo(drag.left - (event.clientX - drag.x) * view.width / map.clientWidth,
            drag.top - (event.clientY - drag.y) * view.height / map.clientHeight);
    });
    map.addEventListener("lostpointercapture", () => {
        drag = undefined;
        map.classList.remove("is-panning");
    });

    const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    map.addEventListener("keydown", (event) => {
        if ((!level && !satellite) || event.target !== map || !Object.hasOwn(arrows, event.key)) return;
        event.preventDefault();
        const [x, y] = arrows[event.key];
        moveTo(left + x * width / zoomLevels[level] * 0.2, top + y * height / zoomLevels[level] * 0.2);
    });
    map.addEventListener("focusin", (event) => {
        const pin = event.target.closest(".geo-pin");
        if ((!level && !satellite) || !pin) return;
        const { e: x, f: y } = pin.transform.baseVal.getItem(0).matrix;
        const view = map.viewBox.baseVal;
        if (x < left || x > left + view.width || y < top || y > top + view.height) {
            moveTo(x - view.width / 2, y - view.height / 2);
        }
    });

    new ResizeObserver(scheduleTiles).observe(map);
    return { reset: () => setLevel(0), positionPin, loadImagery };
}
