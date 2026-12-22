// The form and API accept the same single address or formatted phone number.
export function isValidContact(value) {
    if (typeof value !== "string" || value.length > 254 || /[\r\n]/.test(value)) return false;
    const contact = value.trim();
    if (!contact.includes("@")) {
        const phone = contact.replace(/\((\d+)\)/g, "$1");
        const digits = phone.replace(/\D/g, "");
        return digits.length >= 7 && digits.length <= 15 && /^\+?\d+(?:[ .-]\d+)*$/.test(phone);
    }

    const [local, domain, extra] = contact.split("@");
    if (extra !== undefined || local.length > 64 || !/^[\p{L}\p{N}.!#$%&'*+/=?^_`{|}~-]+$/u.test(local) ||
        local.startsWith(".") || local.endsWith(".") || local.includes("..")) return false;
    return domain.includes(".") && domain.split(".").every(label =>
        /^[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?$/u.test(label));
}
