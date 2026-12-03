const ZOOM = 2.25;

const glass = `
  :host {
    position: absolute;
    inset: 0 auto auto 0;
    z-index: 2;
    inline-size: min(clamp(98px, 10vw, 148px), 65%);
    aspect-ratio: 1;
    border-radius: 50%;
    overflow: hidden;
    isolation: isolate;
    pointer-events: none;
    background: var(--architecture-lens-background, radial-gradient(
      circle at 31% 19%, rgb(251 253 255 / .99), rgb(225 235 249 / .97)
    ));
    box-shadow:
      0 12px 28px -10px rgb(30 43 69 / .44),
      0 3px 9px rgb(30 43 69 / .16),
      0 0 0 1px rgb(115 135 170 / .48);
  }

  :host([hidden]) {
    display: none;
  }

  .sample {
    position: absolute;
    top: 50%;
    left: 50%;
    transform-origin: 0 0;
  }

  svg {
    display: block;
    width: 100% !important;
    height: 100% !important;
    max-width: none !important;
    overflow: visible;
    filter: var(--architecture-diagram-filter, none);
  }

  svg > g {
    height: 100%;
  }

  .is-architecture-node-hover :is(rect, polygon, path) {
    stroke-width: 2px !important;
    filter: brightness(1.08);
  }

  .is-architecture-node-selected :is(rect, polygon, path) {
    stroke-width: 2.5px !important;
    filter: brightness(1.15) drop-shadow(0 0 4px rgb(255 255 255 / .7));
  }

  .rim {
    position: absolute;
    inset: 0;
    border-radius: inherit;
    background: radial-gradient(
      ellipse 76% 45% at 27% 6%, rgb(255 255 255 / .47), transparent 76%
    );
    box-shadow:
      inset 0 0 0 1px rgb(255 255 255 / .94),
      inset 0 0 0 3px rgb(var(--year-accent-rgb, 164 182 216) / .24),
      inset 0 4px 9px rgb(255 255 255 / .67),
      inset 0 -7px 14px rgb(57 77 120 / .17);
  }
`;

export function initArchitectureLens(panel) {
    const body = panel?.querySelector(".architecture-bg-body");
    if (!body) return;

    const lens = document.createElement("span");
    lens.className = "architecture-lens";
    lens.hidden = true;
    lens.inert = true;
    lens.setAttribute("aria-hidden", "true");

    // Keep the mirrored Mermaid IDs and marker references inside a separate tree.
    const shadow = lens.attachShadow({ mode: "open" });
    const styles = document.createElement("style");
    styles.textContent = glass;
    const sample = document.createElement("span");
    sample.className = "sample";
    const rim = document.createElement("span");
    rim.className = "rim";
    shadow.append(styles, sample, rim);
    panel.append(lens);

    let pointer = null;
    let frame = 0;
    let mirroredSvg = null;
    let needsCopy = true;

    function hide() {
        pointer = null;
        cancelAnimationFrame(frame);
        frame = 0;
        lens.hidden = true;
    }

    function render() {
        frame = 0;
        if (!pointer) return;

        const svg = body.querySelector("svg");
        if (!svg) {
            lens.hidden = true;
            sample.replaceChildren();
            mirroredSvg = null;
            return;
        }

        const card = panel.getBoundingClientRect();
        const rect = svg.getBoundingClientRect();
        const { x, y } = pointer;
        if (!panel.offsetWidth || !panel.offsetHeight ||
            x < Math.max(card.left, rect.left) || x >= Math.min(card.right, rect.right) ||
            y < Math.max(card.top, rect.top) || y >= Math.min(card.bottom, rect.bottom)) {
            lens.hidden = true;
            return;
        }

        const scaleX = card.width / panel.offsetWidth;
        const scaleY = card.height / panel.offsetHeight;
        const lensX = (x - card.left) / scaleX - panel.clientLeft;
        const lensY = (y - card.top) / scaleY - panel.clientTop;

        if (needsCopy || svg !== mirroredSvg) {
            sample.replaceChildren(svg.cloneNode(true));
            mirroredSvg = svg;
            needsCopy = false;
        }

        sample.style.width = (rect.width / scaleX) + "px";
        sample.style.height = (rect.height / scaleY) + "px";
        // Scaling about the sampled point keeps it centered under the cursor.
        const sampleX = (rect.left - x) / scaleX * ZOOM;
        const sampleY = (rect.top - y) / scaleY * ZOOM;
        sample.style.transform = "translate(" + sampleX + "px, " + sampleY + "px) scale(" + ZOOM + ")";
        lens.style.transform = "translate(" + lensX + "px, " + lensY + "px) translate(-50%, -50%)";
        lens.hidden = false;
    }

    function schedule() {
        if (pointer && !frame) frame = requestAnimationFrame(render);
    }

    body.addEventListener("pointermove", event => {
        if (event.pointerType !== "mouse") return;
        pointer = { x: event.clientX, y: event.clientY };
        schedule();
    }, { passive: true });
    body.addEventListener("pointerleave", hide);
    body.addEventListener("pointercancel", hide);
    panel.addEventListener("animationend", schedule);
    window.addEventListener("blur", hide);
    window.addEventListener("scroll", schedule, { capture: true, passive: true });

    new ResizeObserver(schedule).observe(body);

    function syncClass({ type, attributeName, target }) {
        if (type !== "attributes" || attributeName !== "class" || !mirroredSvg?.contains(target)) return false;
        const copy = target === mirroredSvg ? sample.firstElementChild : shadow.getElementById(target.id);
        if (!copy) return false;

        const className = target.getAttribute("class");
        if (className === null) copy.removeAttribute("class");
        else copy.setAttribute("class", className);
        return true;
    }

    new MutationObserver((changes) => {
        // Feedback follows the source node without waiting for a lens position update.
        if (!needsCopy && changes.every(syncClass)) return;
        needsCopy = true;
        schedule();
    }).observe(body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["class", "viewBox", "preserveAspectRatio"]
    });
}
