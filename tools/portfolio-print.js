export function initPortfolioPrint({ getCurrentYear = () => "all", isMobileGallery = () => false } = {}) {
    const nativePrint = window.print.bind(window);
    const printView = document.createElement("article");
    printView.className = "portfolio-print";
    document.body.appendChild(printView);

    function populatePrintView() {
        // Preview theme follows the selected card, while this value describes
        // the project list actually being printed.
        const currentYear = getCurrentYear();
        const selectedYear = currentYear == null || currentYear === "all"
            ? null
            : String(currentYear);
        const title = document.createElement("h1");
        title.textContent = "Jack Hao | Project Portfolio";
        const subtitle = document.createElement("h2");
        subtitle.textContent = selectedYear ? `Projects from ${selectedYear}` : "Projects";
        const list = document.createElement("ol");
        const mobile = isMobileGallery();
        const projectList = mobile ? ".mobile-project-list" : ".hotzone-list";
        const projectLabel = mobile ? ".mobile-project-name" : ".project-label";
        for (const project of document.querySelectorAll(`${projectList} > li[data-year]`)) {
            if (selectedYear && project.dataset.year !== selectedYear) continue;
            const item = document.createElement("li");
            const name = project.querySelector(projectLabel)?.textContent.trim() || "";
            item.textContent = selectedYear ? name : `${project.dataset.year} · ${name}`;
            list.appendChild(item);
        }
        printView.replaceChildren(title, subtitle, list);
    }

    window.addEventListener("beforeprint", populatePrintView);

    let printing = false;
    async function printPortfolio() {
        if (printing) return;
        printing = true;
        let frame;
        try {
            if (isMobileGallery() || (getCurrentYear() != null && getCurrentYear() !== "all")) {
                populatePrintView();
                nativePrint();
                return;
            }
            const url = new URL("/index_old.html", location.origin);
            const response = await fetch(url, {
                method: "HEAD",
                signal: AbortSignal.timeout(2500),
            });
            if (!response.ok || !response.headers.get("content-type")?.includes("text/html")) {
                throw new Error("Printable portfolio unavailable");
            }

            url.searchParams.set("printSource", "modern");
            frame = document.createElement("iframe");
            frame.className = "legacy-print-frame";
            frame.title = "Legacy printable portfolio";
            frame.setAttribute("aria-hidden", "true");
            frame.tabIndex = -1;
            frame.src = url.href;

            await new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error("Print preview timed out")), 3500);
                frame.addEventListener("load", () => {
                    clearTimeout(timer);
                    resolve();
                }, { once: true });
                document.body.appendChild(frame);
            });

            const legacyDocument = frame.contentDocument;
            if (!legacyDocument?.body || legacyDocument.querySelector(".mainFrame > .projectShowcase")) {
                throw new Error("Printable portfolio unavailable");
            }
            frame.contentWindow.focus();
            frame.contentWindow.print();
        } catch {
            populatePrintView();
            nativePrint();
        } finally {
            frame?.remove();
            printing = false;
        }
    }

    window.print = printPortfolio;
    document.addEventListener("keydown", (event) => {
        if (!(event.ctrlKey || event.metaKey) || event.key?.toLowerCase() !== "p") return;
        event.preventDefault();
        printPortfolio();
    }, true);
}
