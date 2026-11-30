/**
 * Offline unlock secret policy (ADR-005): Standard by default, High optional.
 *
 * Enrollment checks for the local PIN/passphrase that wraps the offline data
 * key. They follow NIST SP 800-63B: a minimum length, a blocklist of common,
 * patterned and personal values, and no composition rules. They only control
 * what a user may choose. They do not make a short secret resist offline
 * guessing once someone has a copy of the browser storage: see the WO-1
 * decision record for that threat.
 *
 * This module has no imports so it can run unchanged in a standalone harness
 * and under node --test.
 */

export const UNLOCK_POLICY_DEFAULTS = Object.freeze({
    // Standard: a 6+ digit PIN or an 8+ character passphrase.
    allowNumericPin: true,
    minPinDigits: 6,
    minPassphraseLength: 8,
});

export const UNLOCK_POLICY_HIGH = Object.freeze({
    // For shared desktops or regulated data: no numeric PINs.
    allowNumericPin: false,
    minPinDigits: 6,
    minPassphraseLength: 12,
});

const MAX_LENGTH = 128;

// Common PINs that the structural checks below don't already catch.
const COMMON_PINS = new Set([
    "101010",
    "102030",
    "110110",
    "112233",
    "121212",
    "123123",
    "123321",
    "123654",
    "123789",
    "131313",
    "147147",
    "147258",
    "147369",
    "147852",
    "159357",
    "159753",
    "202020",
    "212121",
    "232323",
    "252525",
    "258258",
    "258456",
    "321654",
    "369369",
    "420420",
    "456123",
    "456789",
    "520131",
    "520520",
    "696969",
    "741852",
    "741963",
    "789123",
    "789456",
    "852456",
    "963852",
    "987654",
    "11223344",
    "12341234",
    "12344321",
    "13579246",
    "14725836",
    "19283746",
    "20202020",
    "52013140",
    "5201314",
    "1314520",
    "7777777",
    "12121212",
    "11111111",
    "00000000",
]);

// Common passwords, compared after lowercasing and stripping trailing digits/symbols.
const COMMON_PASSPHRASES = new Set([
    "password",
    "passw0rd",
    "p@ssword",
    "p@ssw0rd",
    "qwerty",
    "qwertyuiop",
    "azerty",
    "letmein",
    "welcome",
    "iloveyou",
    "admin",
    "administrator",
    "changeme",
    "secret",
    "monkey",
    "dragon",
    "football",
    "baseball",
    "soccer",
    "sunshine",
    "princess",
    "starwars",
    "superman",
    "batman",
    "trustno1",
    "whatever",
    "freedom",
    "shadow",
    "master",
    "michael",
    "jennifer",
    "charlie",
    "abc123",
    "odoo",
    "odooodoo",
    "crm",
    "sales",
    "salesforce",
    "company",
    "summer",
    "winter",
    "spring",
    "autumn",
    "offline",
    "unlock",
    "mypassword",
    "mypin",
    "default",
    "test",
    "testing",
    "login",
]);

const KEYBOARD_ROWS = [
    "1234567890",
    "qwertyuiop",
    "asdfghjkl",
    "zxcvbnm",
    "azertyuiop",
    "qsdfghjklm",
    "wxcvbn",
    "qwertzuiop",
    "yxcvbnm",
    "abcdefghijklmnopqrstuvwxyz",
];

function isRepeatedBlock(value) {
    // "000000", "121212", "123123", "abcabcabc": the secret is one short block repeated.
    for (let size = 1; size <= Math.floor(value.length / 2); size++) {
        if (
            value.length % size === 0 &&
            value.slice(0, size).repeat(value.length / size) === value
        ) {
            return true;
        }
    }
    return false;
}

function isDigitProgression(digits) {
    // Constant step modulo 10: "123456", "654321", "890123", "135791", "246802".
    const step = (Number(digits[1]) - Number(digits[0]) + 10) % 10;
    for (let i = 2; i < digits.length; i++) {
        if ((Number(digits[i]) - Number(digits[i - 1]) + 10) % 10 !== step) {
            return false;
        }
    }
    return true;
}

function isMirrored(value) {
    // "123321", "112211", "1234554321".
    return value.length >= 4 && value === [...value].reverse().join("");
}

function isKeyboardRun(value) {
    const lower = value.toLowerCase();
    if (lower.length < 6) {
        return false;
    }
    return KEYBOARD_ROWS.some((row) => {
        const reversed = [...row].reverse().join("");
        return row.includes(lower) || reversed.includes(lower);
    });
}

function looksLikeDate(digits) {
    const valid = (d, m) => d >= 1 && d <= 31 && m >= 1 && m <= 12;
    const n = (s) => Number(s);
    if (digits.length === 6) {
        const [a, b, c] = [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4, 6)];
        // DDMMYY, MMDDYY, YYMMDD
        return valid(n(a), n(b)) || valid(n(b), n(a)) || valid(n(c), n(b));
    }
    if (digits.length === 8) {
        const year = (y) => n(y) >= 1900 && n(y) <= 2099;
        const [d1, m1, y1] = [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4)];
        const [y2, m2, d2] = [digits.slice(0, 4), digits.slice(4, 6), digits.slice(6)];
        // DDMMYYYY, MMDDYYYY, YYYYMMDD
        return (
            (year(y1) && (valid(n(d1), n(m1)) || valid(n(m1), n(d1)))) ||
            (year(y2) && valid(n(d2), n(m2)))
        );
    }
    return false;
}

const WORD_SEPARATOR = /[^\p{L}\p{N}]+/u;

/**
 * The owner's own identifiers: the login's local part (not the email domain,
 * whose labels such as "com" would reject ordinary words), the name and the
 * database, each whole and split into words of 3+ characters.
 */
function personalTokens({ login, name, db } = {}) {
    const normalize = (text) => String(text).normalize("NFKC").toLowerCase();
    const loginName = login ? normalize(login).split("@")[0] : "";
    const tokens = new Set();
    for (const source of [loginName, name && normalize(name), db && normalize(db)]) {
        if (source) {
            tokens.add(source);
            source.split(WORD_SEPARATOR).forEach((part) => tokens.add(part));
        }
    }
    return { loginName, tokens: [...tokens].filter((t) => t.length >= 3) };
}

function containsPersonalInfo(lower, kind, context) {
    const { loginName, tokens } = personalTokens(context);
    if (kind === "pin") {
        return tokens.some((token) => lower.includes(token) || token.includes(lower));
    }
    // The login name anywhere ("jsmith2024"); other identifiers as whole words,
    // ignoring trailing digits ("acme2024"), so "product" passes on database "prod".
    if (loginName.length >= 3 && lower.includes(loginName)) {
        return true;
    }
    const words = lower.split(WORD_SEPARATOR).map((word) => word.replace(/\d+$/u, ""));
    return words.some((word) => tokens.includes(word));
}

/**
 * Check a candidate unlock secret at enrollment (first setup, PIN reset, PIN
 * change). Unlock attempts are never checked: the stored wrap decides.
 *
 * @param {string} secret the candidate as typed
 * @param {object} [policy] UNLOCK_POLICY_DEFAULTS, UNLOCK_POLICY_HIGH or a
 *   server-configured variant with the same keys
 * @param {{login?: string, name?: string, db?: string}} [context] the owner's
 *   own identifiers, which must not appear in the secret
 * @returns {{ok: boolean, kind: "pin"|"passphrase", errors: string[], warnings: string[]}}
 */
export function checkUnlockSecret(secret, policy = UNLOCK_POLICY_DEFAULTS, context = {}) {
    const value = String(secret ?? "").normalize("NFKC");
    const kind = /^\d+$/.test(value) ? "pin" : "passphrase";
    const errors = [];
    const warnings = [];

    if (value !== value.trim()) {
        errors.push("surrounding_whitespace");
    }
    if (value.length > MAX_LENGTH) {
        errors.push("too_long");
    }

    if (kind === "pin") {
        if (!policy.allowNumericPin) {
            errors.push("numeric_pin_not_allowed");
        }
        if (value.length < policy.minPinDigits) {
            errors.push("too_short");
        }
        if (isRepeatedBlock(value)) {
            errors.push("repeated");
        } else if (value.length >= 3 && isDigitProgression(value)) {
            errors.push("sequence");
        } else if (isMirrored(value)) {
            errors.push("mirrored");
        }
        if (COMMON_PINS.has(value)) {
            errors.push("common");
        }
        if (looksLikeDate(value)) {
            // A warning, not an error: about 9% of 6-digit PINs parse as a
            // date, and rejecting them all surprises users more than it helps.
            warnings.push("date");
        }
    } else {
        if ([...value].length < policy.minPassphraseLength) {
            errors.push("too_short");
        }
        const lower = value.toLowerCase();
        if (isRepeatedBlock(lower)) {
            errors.push("repeated");
        }
        if (isKeyboardRun(lower)) {
            errors.push("sequence");
        }
        const base = lower.replace(/[\d\W_]+$/u, "");
        if (COMMON_PASSPHRASES.has(lower) || COMMON_PASSPHRASES.has(base)) {
            errors.push("common");
        }
    }

    if (containsPersonalInfo(value.toLowerCase(), kind, context)) {
        errors.push("personal_info");
    }

    return { ok: errors.length === 0, kind, errors: [...new Set(errors)], warnings };
}
