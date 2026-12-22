import { isValidContact } from "./contact-validation.js";
import { createContactBubbles } from "./contact-bubbles.js";
import { renderContactInvite } from "./contact-invites.js";

const INVITE_INTERVAL = 40_000;
const MOBILE_REPEAT_INTERVAL = 20_000;

const copy = navigator.language.toLowerCase().startsWith("zh") ? {
    label: "请留下您的邮箱/电话",
    hint: "离开输入框即提交，同时记录 IP 地址。",
    invalid: "请检查邮箱或电话号码。",
    sending: "正在提交…",
    failed: "提交失败，请重试。",
    limited: "提交次数过多，请稍后再试。",
    thanks: "谢谢，稍后我会联系你。",
} : {
    label: "Your email or phone number",
    hint: "Leaving the field sends your details and IP address.",
    invalid: "Check your email or phone number.",
    sending: "Sending…",
    failed: "Couldn’t send. Please try again.",
    limited: "Too many attempts. Try again later.",
    thanks: "Thank you! I’ll be in touch soon.",
};

// Count time in the gallery, including previews, but not time spent in a background tab.
function scheduleInvites(invite, mobileMedia) {
    let timer, started = 0, remaining = INVITE_INTERVAL;
    function resume() {
        if (document.hidden) {
            clearTimeout(timer);
            remaining -= performance.now() - started;
            return;
        }
        started = performance.now();
        timer = setTimeout(() => {
            if (document.hidden) return;
            invite();
            remaining = mobileMedia.matches ? MOBILE_REPEAT_INTERVAL : INVITE_INTERVAL;
            resume();
        }, remaining);
    }
    if (!document.hidden) {
        remaining -= performance.now();
        resume();
    }
    document.addEventListener("visibilitychange", resume);
    return () => {
        clearTimeout(timer);
        document.removeEventListener("visibilitychange", resume);
    };
}

// A click on the film belongs to the bubble, even above a clickable project.
function onBubbleDismiss(bubble, dismiss) {
    bubble.addEventListener("click", event => {
        event.stopPropagation();
        if (event.target.closest("a, button, form") || bubble.inert || bubble.classList.contains("is-busy")) return;
        dismiss(bubble);
    });
}

export function initContactPrompts({ popBubble, mobileMedia }) {
    const mailbox = document.querySelector(".concept-mailbox");
    const mailboxForm = document.querySelector(".mailbox-form");
    const dialog = document.querySelector(".mobile-project-dialog");
    const dock = document.createElement("div");
    dock.className = "contact-dock";
    // Native modal dialogs make the rest of the page inert.
    const mount = () => (dialog.open ? dialog : document.body).append(dock);
    mount();
    new MutationObserver(mount).observe(dialog, { attributes: true, attributeFilter: ["open"] });

    let sending = false, complete = false;
    let fieldNumber = 0;
    const motion = createContactBubbles(dock, mobileMedia, bubble => {
        bubble.inert = true;
        popBubble(bubble, () => bubble.remove());
    });
    const stopInvites = window === window.top ? scheduleInvites(invite, mobileMedia) : () => {};

    function finish(surface) {
        complete = true;
        stopInvites();
        // A later firework can still show the name, email and phone bubbles.
        motion.clear();
        const thanks = document.createElement("span");
        thanks.setAttribute("role", "status");
        thanks.textContent = copy.thanks;
        const film = surface.querySelector(".bubble-film");
        surface.replaceChildren(...(film ? [film, thanks] : [thanks]));

        // Start with the bubble that received the submission, then follow the stack.
        const first = surface.closest(".bubble");
        const bubbles = new Set(first ? [first] : []);
        for (const bubble of dock.children) {
            if (!bubble.inert && !bubble.classList.contains("is-popping")) bubbles.add(bubble);
        }
        [...bubbles].forEach((bubble, i) => {
            if (bubble !== first) bubble.inert = true;
            setTimeout(() => {
                bubble.inert = true;
                popBubble(bubble, () => bubble.remove());
            }, 500 + i * 180);
        });
        if (surface !== mailboxForm) closeMailbox();
        else setTimeout(() => surface.classList.remove("is-busy"), 1500);
    }

    async function submit(surface, input, status) {
        const contact = input.value.trim();
        if (sending || complete || !contact) return;
        if (!isValidContact(contact)) {
            input.setAttribute("aria-invalid", "true");
            status.textContent = copy.invalid;
            return;
        }
        sending = true;
        surface.classList.add("is-busy");
        input.readOnly = true;
        status.textContent = copy.sending;
        try {
            const response = await fetch("/ws/analytics/contacts", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ contact }),
            });
            if (response.status === 204) {
                finish(surface);
                return;
            }
            status.textContent = response.status === 429 ? copy.limited : copy.failed;
        } catch {
            status.textContent = copy.failed;
        } finally {
            sending = false;
            if (!complete) {
                surface.classList.remove("is-busy");
                input.readOnly = false;
                surface.dispatchEvent(new Event("contact-error"));
            }
        }
    }

    function closeMailbox() {
        if (mailboxForm.hidden) return;
        mailboxForm.replaceChildren();
        mailboxForm.hidden = true;
        mailboxForm.classList.remove("is-editing");
        mailbox.setAttribute("aria-expanded", "false");
    }

    // Each entry point uses the same single input. Only an intentional blur or
    // Enter submits it. Removing a bubble or cancelling must not post a draft.
    function edit(surface, trigger) {
        if (complete || sending) return;
        const form = surface === mailboxForm ? surface : surface.querySelector("form");
        form.innerHTML = '<label><span></span><input type="text" maxlength="254" required ' +
            'autocapitalize="none" spellcheck="false" enterkeyhint="send"></label><small role="status"></small>';
        const input = form.querySelector("input");
        const status = form.querySelector("small");
        status.id = "contact-hint-" + ++fieldNumber;
        input.setAttribute("aria-describedby", status.id);
        form.querySelector("span").textContent = copy.label;
        status.textContent = copy.hint;
        surface.classList.add("is-editing");
        motion.edit(surface, true);
        form.hidden = false;
        trigger.setAttribute("aria-expanded", "true");
        function cancel() {
            input.onblur = null;
            form.replaceChildren();
            form.hidden = true;
            surface.classList.remove("is-editing");
            motion.edit(surface, false);
            trigger.setAttribute("aria-expanded", "false");
        }
        input.oninput = () => {
            input.removeAttribute("aria-invalid");
            status.textContent = copy.hint;
        };
        input.onkeydown = event => {
            if (event.key !== "Escape" || event.isComposing || sending) return;
            event.preventDefault();
            cancel();
            trigger.focus({ preventScroll: true });
        };
        input.onblur = () => {
            if (!input.isConnected || document.hidden || document.activeElement === input || complete || sending) return;
            if (input.value.trim()) void submit(surface, input, status);
            else cancel();
        };
        form.onsubmit = event => {
            event.preventDefault();
            if (input.value.trim()) void submit(surface, input, status);
        };
        input.focus({ preventScroll: true });
    }

    function protect(element) {
        for (const type of ["click", "keydown"]) {
            element.addEventListener(type, event => event.stopPropagation());
        }
    }

    protect(mailbox);
    protect(mailboxForm);
    mailbox.title = copy.label;
    mailbox.setAttribute("aria-label", copy.label);
    mailbox.onclick = () => {
        if (complete) {
            mailboxForm.hidden = false;
            mailboxForm.textContent = copy.thanks;
            mailbox.setAttribute("aria-expanded", "true");
        } else if (mailboxForm.hidden) edit(mailboxForm, mailbox);
        else mailboxForm.querySelector("input")?.focus();
    };
    const sheet = document.querySelector(".mailboxSlot");
    new MutationObserver(() => {
        if (!sheet.classList.contains("is-revealing")) closeMailbox();
    }).observe(sheet, { attributes: true, attributeFilter: ["class"] });

    function attach(bubble) {
        const button = renderContactInvite(bubble);
        button.onclick = () => {
            if (sending || complete) return;
            const draft = dock.querySelector("input");
            if (draft) return draft.focus({ preventScroll: true });
            edit(bubble, button);
        };
        bubble.addEventListener("keydown", event => event.stopPropagation());
    }

    function addBubble(bubble, origin) {
        onBubbleDismiss(bubble, motion.dismiss);
        motion.add(bubble, origin);
    }

    function invite() {
        const bubble = document.createElement("div");
        bubble.className = "bubble show timed-invite";
        attach(bubble);
        addBubble(bubble);
    }

    return { attach, addBubble, get available() { return !complete && window === window.top; } };
}
