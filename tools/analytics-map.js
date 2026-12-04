const zoomLevels = [1, 1.5, 2, 3, 4, 6, 8];

export function initMapView({ map, zoomIn, zoomOut, reset }) {
    const { width, height } = map.viewBox.baseVal;
    let level = 0;
    let left = 0;
    let top = 0;
    let drag;

    function moveTo(x, y) {
        const zoom = zoomLevels[level];
        const viewWidth = width / zoom;
        const viewHeight = height / zoom;
        left = Math.max(0, Math.min(x, width - viewWidth));
        top = Math.max(0, Math.min(y, height - viewHeight));
        map.setAttribute("viewBox", `${left} ${top} ${viewWidth} ${viewHeight}`);
    }

    function setLevel(next, x = 0.5, y = 0.5) {
        const zoom = zoomLevels[level];
        level = Math.max(0, Math.min(next, zoomLevels.length - 1));
        const nextZoom = zoomLevels[level];
        moveTo(left + x * width * (1 / zoom - 1 / nextZoom), top + y * height * (1 / zoom - 1 / nextZoom));
        map.classList.toggle("is-zoomed", level !== 0);
        map.style.setProperty("--geo-pin-scale", String(1 / nextZoom));
        zoomIn.disabled = level === zoomLevels.length - 1;
        zoomOut.disabled = reset.disabled = level === 0;
        reset.textContent = Math.round(nextZoom * 100) + "%";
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
        if (!level || !event.isPrimary || event.button !== 0 || event.target.closest(".geo-pin")) return;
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
        if (!level || event.target !== map || !Object.hasOwn(arrows, event.key)) return;
        event.preventDefault();
        const [x, y] = arrows[event.key];
        moveTo(left + x * width / zoomLevels[level] * 0.2, top + y * height / zoomLevels[level] * 0.2);
    });
    map.addEventListener("focusin", (event) => {
        const pin = event.target.closest(".geo-pin");
        if (!level || !pin) return;
        const { e: x, f: y } = pin.transform.baseVal.getItem(0).matrix;
        const view = map.viewBox.baseVal;
        if (x < left || x > left + view.width || y < top || y > top + view.height) {
            moveTo(x - view.width / 2, y - view.height / 2);
        }
    });

    return () => setLevel(0);
}
