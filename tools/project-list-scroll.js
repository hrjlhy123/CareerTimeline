const scrollableOverflow = /^(auto|scroll|overlay)$/;

export function wheelCssPixels(delta, mode, element, axis, style) {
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

export function scrollProjectListWithWheel(event, list) {
    if (event.ctrlKey) return;
    const style = getComputedStyle(list);
    const canScrollX = list.scrollWidth - list.clientWidth > 1 && scrollableOverflow.test(style.overflowX);
    const canScrollY = list.scrollHeight - list.clientHeight > 1 && scrollableOverflow.test(style.overflowY);
    const vertical = canScrollY && (!canScrollX || style.flexDirection?.startsWith("column"));
    if (!vertical && !canScrollX) return;

    const deltaX = Number.isFinite(event.deltaX) ? event.deltaX : 0;
    const deltaY = Number.isFinite(event.deltaY) ? event.deltaY : 0;
    // Preserve sideways trackpad gestures and map a mouse wheel to the list's axis.
    const delta = vertical || Math.abs(deltaY) >= Math.abs(deltaX) ? deltaY : deltaX;
    const pixels = wheelCssPixels(delta, event.deltaMode, list, vertical ? "y" : "x", style);
    if (!pixels) return;
    event.preventDefault();
    event.stopPropagation();
    if (vertical) list.scrollTop += pixels;
    else list.scrollLeft += pixels;
}

export function initProjectListEdgeScroll(host, list, bubble, desktopPreview) {
    let frame = 0;
    let previousFrame = null;
    let pendingPixels = 0;
    let speed = 0;

    function canScroll(direction) {
        const limit = list.scrollWidth - list.clientWidth;
        return direction < 0 ? list.scrollLeft > 0 : list.scrollLeft < limit - 0.5;
    }

    function stop() {
        if (!frame) return;
        cancelAnimationFrame(frame);
        frame = 0;
        previousFrame = null;
        pendingPixels = 0;
        speed = 0;
        delete host.dataset.scrollEdge;
    }

    function scrollStep(now) {
        if (!canScroll(speed)) {
            stop();
            return;
        }
        if (previousFrame !== null) {
            pendingPixels += speed * Math.min(32, now - previousFrame) / 1000;
            const pixels = Math.trunc(pendingPixels);
            if (pixels) {
                list.scrollLeft += pixels;
                pendingPixels -= pixels;
            }
        }
        previousFrame = now;
        frame = requestAnimationFrame(scrollStep);
    }

    function move(event) {
        if (!desktopPreview.matches || event.pointerType !== "mouse" || event.buttons ||
            !scrollableOverflow.test(getComputedStyle(list).overflowX)) {
            stop();
            return;
        }
        const bounds = list.getBoundingClientRect();
        const x = event.clientX - bounds.left;
        const edgeWidth = Math.min(88, Math.max(32, bounds.width * 0.07), bounds.width / 2);
        const distance = Math.min(x, bounds.width - x);
        const direction = x < bounds.width / 2 ? -1 : 1;
        if (event.clientY < bounds.top || event.clientY >= bounds.bottom ||
            distance < 0 || distance >= edgeWidth || !canScroll(direction)) {
            stop();
            return;
        }

        if (direction !== Math.sign(speed)) stop();
        speed = direction * (80 + 480 * (1 - distance / edgeWidth));
        host.dataset.scrollEdge = direction < 0 ? "left" : "right";
        if (!frame) frame = requestAnimationFrame(scrollStep);
    }

    function leave(event) {
        if (!host.contains(event.relatedTarget) && !bubble.contains(event.relatedTarget)) stop();
    }

    for (const target of [host, bubble]) {
        target.addEventListener("pointermove", move);
        target.addEventListener("pointerleave", leave);
        target.addEventListener("pointerdown", stop);
    }
    window.addEventListener("blur", stop);
    window.addEventListener("resize", stop);
    document.addEventListener("visibilitychange", stop);
    desktopPreview.addEventListener("change", stop);
    new MutationObserver(stop).observe(list, { childList: true });
}
