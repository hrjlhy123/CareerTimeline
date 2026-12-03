let renderer;
let nextDiagramId = 0;
const diagrams = new Map();

function loadRenderer() {
    renderer ??= import("mermaid").then(({ default: mermaid }) => {
        mermaid.initialize({
            startOnLoad: false,
            securityLevel: "strict",
            theme: "base",
            themeVariables: { fontFamily: "monospace" },
            flowchart: {
                htmlLabels: true,
                curve: "basis",
                useMaxWidth: true,
                nodeSpacing: 45,
                rankSpacing: 60,
            },
        });
        return mermaid;
    }).catch((error) => {
        renderer = undefined;
        throw error;
    });
    return renderer;
}

export function renderArchitectureSvg(source) {
    if (!diagrams.has(source)) {
        const diagram = loadRenderer().then(async (mermaid) => {
            const result = await mermaid.render(`architecture-bg-${++nextDiagramId}`, source);
            return result.svg;
        }).catch((error) => {
            diagrams.delete(source);
            throw error;
        });
        diagrams.set(source, diagram);
        if (diagrams.size > 64) diagrams.delete(diagrams.keys().next().value);
    }
    return diagrams.get(source);
}
