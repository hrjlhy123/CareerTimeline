import { isMobileProjectName, isParSeekerProjectName } from "./project-preview.js";

const thumbnailsByTitle = new Map([
    ["career timeline", "career-timeline.webp"],
    ["careertimeline", "career-timeline.webp"],
    ["onesketch — home design studio", "onesketch.webp"],
    ["medical device operations platform", "medical-device.webp"],
    ["tic-tac-toe game", "tic-tac-toe.webp"],
    ["tic-tac-toe 5×5", "tic-tac-toe.webp"],
    ["webgpu 3d gis dashboard", "webgpu-gis.webp"],
    ["webgpu-based 3d gis real estate dashboard", "webgpu-gis.webp"],
    ["3d campus modeling & vfx", "3d-campus-modeling-vfx.webp"],
    ["3d engagement ring configurator", "3d-engagement-ring-configurator.webp"],
    ["ai-assisted answer grading system", "ai-assisted-answer-grading-system.webp"],
    ["ai chatbot system implementation report", "ai-chatbot-system-implementation-report.webp"],
    ["aviva-cofco life customer notification pages", "aviva-cofco-life-customer-notification-pages.webp"],
    ["beijing hr association event sign-in pages", "beijing-hr-association-event-sign-in-pages.webp"],
    ["big data analytics course project report", "big-data-analytics-course-project-report.webp"],
    ["bonus claim verification flow (mobile)", "bonus-claim-verification-flow-mobile.webp"],
    ["chinese deal-finder homepage ui clone", "chinese-deal-finder-homepage-ui-clone.webp"],
    ["dicom-enabled remote surgical assistance platform", "dicom-enabled-remote-surgical-assistance-platform.webp"],
    ["duolingo english test score report", "duolingo-english-test-score-report.webp"],
    ["english learning & assessment web app", "english-learning-assessment-web-app.webp"],
    ["graph neural network implementation report", "graph-neural-network-implementation-report.webp"],
    ["graphics & design projects", "graphics-design-projects.webp"],
    ["hongkang life policy document reader (mobile)", "hongkang-life-policy-document-reader-mobile.webp"],
    ["huaxia insurance application workflow (mobile)", "huaxia-insurance-application-workflow-mobile.webp"],
    ["huaxia online insurance corporate site", "huaxia-online-insurance-corporate-site.webp"],
    ["individual artwork", "individual-artwork.webp"],
    ["insurance agent content publishing app (mobile)", "insurance-agent-content-publishing-app-mobile.webp"],
    ["insurance agent crm & marketing app (mobile)", "insurance-agent-crm-marketing-app-mobile.webp"],
    ["insurance agent training & meeting platform (mobile)", "insurance-agent-training-meeting-platform-mobile.webp"],
    ["insurance conference registration page (mobile)", "insurance-conference-registration-page-mobile.webp"],
    ["insurance sales campaign landing page (mobile)", "insurance-sales-campaign-landing-page-mobile.webp"],
    ["insurance sales support admin interface", "insurance-sales-support-admin-interface.webp"],
    ["insurance spin-to-win promotion (mobile)", "insurance-spin-to-win-promotion-mobile.webp"],
    ["life insurance campaign microsite", "life-insurance-campaign-microsite.webp"],
    ["long-form health food story page", "long-form-health-food-story-page.webp"],
    ["ocr accuracy evaluation: gpt-4o, tesseract & others", "ocr-accuracy-evaluation-gpt-4o-tesseract-others.webp"],
    ["personal portfolio v1.0", "personal-portfolio-v1-0.webp"],
    ["premium insurance product launch page", "premium-insurance-product-launch-page.webp"],
    ["public health data study: mask wearing and scarlet fever", "public-health-data-study-mask-wearing-and-scarlet-fever.webp"],
    ["real-time 3d cube rendering demo", "real-time-3d-cube-rendering-demo.webp"],
    ["real-time browser ray tracing demo", "real-time-browser-ray-tracing-demo.webp"],
    ["regional insurance agent onboarding portal (mobile)", "regional-insurance-agent-onboarding-portal-mobile.webp"],
    ["solo todo list web app (mobile)", "solo-todo-list-web-app-mobile.webp"],
    ["toefl score report", "toefl-score-report.webp"],
    ["who is the ai? multiplayer game", "who-is-the-ai-multiplayer-game.webp"],
    ["windows 10 ui clone demo", "windows-10-ui-clone-demo.webp"],
]);

function getProjectTitle(project) {
    return typeof project?.name === "string"
        ? project.name.trim().toLowerCase().replace(/\s*\(mobile\)$/, " (mobile)")
        : "";
}

export function getProjectThumbnail(project) {
    const filename = isParSeekerProjectName(project?.name) ? "par-seeker-mobile.webp" : thumbnailsByTitle.get(getProjectTitle(project));
    return filename ? `/resources/project-thumbnails/${filename}` : null;
}

export function getProjectThumbnailOrientation(project) {
    return isMobileProjectName(project?.name) ? "portrait" : "landscape";
}

const thumbnailGradients = new Map();

export function getProjectThumbnailGradient(image) {
    const source = image.currentSrc || image.src;
    const cached = thumbnailGradients.get(source);
    if (cached) return cached;

    const size = 24;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    // This tiny canvas is only used to read colours. Avoid waiting for a GPU
    // readback while the timeline is compiling shaders on the same device.
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return null;

    let pixels;
    try {
        context.drawImage(image, 0, 0, size, size);
        pixels = context.getImageData(0, 0, size, size).data;
    } catch {
        return null;
    }

    const portrait = image.naturalHeight > image.naturalWidth;
    const imageColor = [0, 0, 0, 0];
    const leadingColor = [0, 0, 0, 0];
    const trailingColor = [0, 0, 0, 0];
    for (let index = 0; index < pixels.length; index += 4) {
        // Give colored pixels more influence than white UI surfaces and dark text.
        const red = pixels[index];
        const green = pixels[index + 1];
        const blue = pixels[index + 2];
        const chroma = Math.max(red, green, blue) - Math.min(red, green, blue);
        const weight = (pixels[index + 3] / 255) * (1 + chroma / 32);
        const position = portrait ? (index / 4) % size : Math.floor(index / (size * 4));
        const edge = position < size / 4 ? leadingColor : position >= size * 3 / 4 ? trailingColor : null;

        imageColor[3] += weight;
        if (edge) edge[3] += weight;
        for (let channel = 0; channel < 3; channel++) {
            const value = pixels[index + channel] * weight;
            imageColor[channel] += value;
            if (edge) edge[channel] += value;
        }
    }
    if (!imageColor[3]) return null;

    function gradientStop(edge, tint) {
        const color = [0, 1, 2].map((channel) => {
            const main = imageColor[channel] / imageColor[3];
            const side = edge[3] ? edge[channel] / edge[3] : main;
            return Math.round((main * 0.55 + side * 0.45) * (1 - tint) + 255 * tint);
        });
        return `rgb(${color.join(" ")})`;
    }

    const gradient = `linear-gradient(${portrait ? "to right" : "to bottom"}, ${gradientStop(leadingColor, 0.18)}, ${gradientStop(trailingColor, 0.34)})`;
    thumbnailGradients.set(source, gradient);
    return gradient;
}
