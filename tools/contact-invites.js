const messages = {
    A: ["Like what you see?", "Let's Connect"],
    B: ["Want me to reach out?", "Leave Your Details"],
    C: ["Think we’d be a good fit?", "Let's Talk"],
    AB: ["Want me to tell you more?", "Let's Chat"],
    AC: ["What could we build together?", "Let's Find Out"],
    BC: ["Have a role in mind?", "Let's Talk Details"],
    ABC: ["Did we just click?", "Let's Build Together"],
};
const remaining = [];

function setInvite(bubble, types) {
    const [question, action] = messages[types];
    bubble.dataset.invite = types;
    bubble.querySelector(".line").textContent = question;
    const button = bubble.querySelector("button");
    button.textContent = action;
    button.setAttribute("aria-label", action);
    return button;
}

// Draw each question and its matching action once per shuffled group.
export function renderContactInvite(bubble) {
    if (!remaining.length) remaining.push("A", "B", "C");
    const index = Math.floor(Math.random() * remaining.length);
    bubble.classList.add("contact-surface");
    bubble.innerHTML = '<div class="inner" lang="en"><p class="line"></p>' +
        '<button type="button" aria-expanded="false"></button></div><form hidden></form>';
    return setInvite(bubble, remaining.splice(index, 1)[0]);
}

// Keep the existing button, form and listeners. Only distinct types advance the invitation.
export function mergeContactInvites(bubble, incoming) {
    const types = [...new Set(bubble.dataset.invite + incoming.dataset.invite)].sort().join("");
    if (types === bubble.dataset.invite) return false;
    setInvite(bubble, types);
    return true;
}
