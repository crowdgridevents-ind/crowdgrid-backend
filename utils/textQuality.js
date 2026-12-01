/**
 * Spam and junk detection for free-text fields.
 *
 * The character rules in validate.js decide WHICH characters a field may hold;
 * this file decides whether the text looks like something a person meant to
 * write: not "WWWWWWW", "qwerty", "!!!!!!", "ram ram ram ram" or "8888888".
 *
 * Each kind of field gets its own profile, so a name is checked strictly and an
 * SOS note very loosely. Thresholds are deliberately generous:
 *   - letters may repeat ("Heeeelp", "Sooo crowded", "Mmm") up to the profile's limit;
 *   - vowel and keyboard checks only look at Latin letters, so Hindi and Marathi
 *     text (Devanagari) is never judged by English spelling rules;
 *   - short words in capitals (NDRF, CCTV, PWD) count as abbreviations;
 *   - emoji are neither letters nor symbols, so "Jai Shri Ram 🙏" is fine.
 *
 * The same file lives in crowdgrid-frontend/src/lib/textQuality.js (only the
 * export line differs), and both run the fixtures in text-quality-cases.json.
 */

const PROFILES = {
    // People's names and cities
    name: { letterRun: 4, digitRun: 0, unitRepeats: 4, keyRun: 5, madeUpNumber: 'any', noVowelWord: 5, consonantRun: 6, wordRepeat: 3, minLetters: 2, alwaysLetters: true, minWordLength: 2 },
    // Venues, addresses, organisations, camps
    // (one letter is enough: "A-12/3", "H-12"; phone numbers, PIN codes and dates are not counted as "mostly numbers")
    place: { letterRun: 5, digitRun: 7, unitRepeats: 4, keyRun: 5, madeUpNumber: 'whole', noVowelWord: 7, consonantRun: 6, wordRepeat: 3, minLetters: 1, alwaysLetters: true, symbolShare: 0.4, symbolRun: 4, mostlyDigits: { min: 8, perLetter: 2 } },
    // Titles of events, programmes, pilgrimages
    title: { letterRun: 5, digitRun: 6, unitRepeats: 4, keyRun: 5, madeUpNumber: 'any', noVowelWord: 7, consonantRun: 6, wordRepeat: 3, minLetters: 2, alwaysLetters: true, symbolShare: 0.4, symbolRun: 4, mostlyDigits: { min: 6, perLetter: 1 }, dominantWord: 0.7 },
    // Descriptions, notes, reasons, messages. Chants repeat words ("Radhe Radhe Radhe Radhe",
    // "Har Har Mahadev"), so only 6 of the same word in a row, or one word filling most of a long text, counts.
    text: { letterRun: 6, digitRun: 8, unitRepeats: 4, keyRun: 5, madeUpNumber: 'whole', noVowelWord: 7, consonantRun: 6, wordRepeat: 6, minLetters: 1, symbolShare: 0.4, symbolRun: 8, mostlyDigits: { min: 10, perLetter: 3 }, dominantWord: 0.7 },
    // SOS notes: someone in trouble may type fast. Nothing is ever dropped or refused here; this only
    // decides whether the note is marked "unclear" for the responders.
    lenient: { letterRun: 10, digitRun: 0, unitRepeats: 8, keyRun: 7, madeUpNumber: 0, noVowelWord: 0, consonantRun: 0, wordRepeat: 0, minLetters: 0, symbolShare: 0.7, symbolRun: 12 },
    // Registration numbers and similar codes: only runs of one character
    code: { letterRun: 6, digitRun: 8, unitRepeats: 0, keyRun: 0, noVowelWord: 0, consonantRun: 0, wordRepeat: 0, minLetters: 0 },
};

const KEY_ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm', 'abcdefghijklmnopqrstuvwxyz', '1234567890'];
const KEY_LINES = [...KEY_ROWS, ...KEY_ROWS.map((r) => [...r].reverse().join(''))];

// emoji, skin tones, joiners and variation selectors (an alternation: joiners inside [...] trip ESLint)
const EMOJI = /\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}]|\u200D|\uFE0F/gu;
const SYMBOL = /[^\p{L}\p{M}\p{N}\s]/u;
const show = (s) => (s.length > 12 ? `${s.slice(0, 12)}…` : s);

/** The keyboard-row or alphabet run of at least `min` characters inside `s`, or ''. */
const keyboardRun = (s, min) => {
    if (!min || s.length < min) return '';
    const onLine = (piece) => KEY_LINES.some((line) => line.includes(piece));
    for (let i = 0; i + min <= s.length; i++) {
        if (onLine(s.slice(i, i + min))) {
            let end = i + min;
            while (end < s.length && onLine(s.slice(i, end + 1))) end++;
            return s.slice(i, end);
        }
    }
    return '';
};

/**
 * Returns '' when the text reads like something a person meant to type, or a
 * sentence explaining what is wrong.
 */
const textQualityError = (value, label, profile = 'text') => {
    const p = typeof profile === 'string' ? PROFILES[profile] : profile;
    if (!p) return '';
    const v = String(value ?? '').normalize('NFC').trim();
    if (!v) return '';
    const lower = v.toLowerCase();
    const plain = v.replace(EMOJI, '');

    const letters = (plain.match(/\p{L}/gu) || []).length;
    const digits = (plain.match(/\p{N}/gu) || []).length;
    // phone numbers (+91 98220 12345, 0253-2345678), dates (12/08/2027), times (06:30): normal in notes
    const ordinaryNumbers = plain
        .replace(/\+?\d[\d\s-]{6,}\d/g, (m) => (m.replace(/\D/g, '').length <= 13 ? ' ' : m)) // up to 13 digits, as with a country code
        .replace(/\b\d{1,4}[/:.-]\d{1,2}(?:[/:.-]\d{2,4})?\b/g, ' ');
    const looseDigits = (ordinaryNumbers.match(/\p{N}/gu) || []).length;
    // a run of one symbol ("!!!", "...") counts once here; long runs have their own rule below
    const symbols = [...plain.replace(/([^\p{L}\p{M}\p{N}\s])\1+/gu, '$1')].filter((c) => SYMBOL.test(c)).length;

    // 1. some real letters
    // (a note that is only dates, times or a phone number is fine: "12/08 06:30", "98220 12345")
    const onlyOrdinaryNumbers = digits > 0 && !/\p{N}/u.test(ordinaryNumbers);
    if (p.minLetters && letters < p.minLetters && (p.alwaysLetters || (v.length > 6 && !onlyOrdinaryNumbers))) {
        return `${label} needs real words, not only numbers or symbols`;
    }

    // 2. one key held down (WWWWWW, 00000000, !!!!!!, ाााााा)
    if (p.letterRun) {
        const m = new RegExp(`([\\p{L}\\p{M}])\\1{${p.letterRun - 1},}`, 'u').exec(lower);
        if (m) return `${label} repeats "${v.slice(m.index, m.index + m[1].length)}" too many times in a row`;
    }
    if (p.digitRun) {
        const m = new RegExp(`(\\p{N})\\1{${p.digitRun - 1},}`, 'u').exec(v);
        if (m) return `${label} repeats the digit "${m[1]}" too many times in a row`;
    }
    if (p.symbolRun) {
        const m = new RegExp(`([^\\p{L}\\p{M}\\p{N}\\s])\\1{${p.symbolRun - 1},}`, 'u').exec(plain);
        if (m) return `${label} repeats "${m[1]}" too many times`;
        const mash = new RegExp(`[^\\p{L}\\p{M}\\p{N}\\s]{${p.symbolRun + 1},}`, 'u').exec(plain.replace(/\.{2,3}/g, '.'));
        if (mash) return `${label} has a string of symbols ("${show(mash[0])}"). Use words`;
    }

    // 3. too many symbols overall
    if (p.symbolShare && symbols >= 4 && symbols / (letters + digits + symbols) > p.symbolShare) {
        return `${label} has too many symbols. Use words`;
    }

    // 4. a short piece repeated inside one word (hahahahaha, asdasdasdasd, 1212121212)
    if (p.unitRepeats) {
        const unit = new RegExp(`(\\S{2,4}?)\\1{${p.unitRepeats - 1},}`, 'u');
        for (const w of lower.split(/\s+/)) {
            const m = unit.exec(w);
            if (m) return `${label} repeats "${m[1]}" over and over`;
        }
    }

    // 5. keys pressed in a row (qwerty, asdfgh) inside a word or as spaced letters, and numbers
    //    that are nothing but a count (123456, 987654). Digits inside a longer number are left
    //    alone: a real phone number such as 9812345678 holds "12345678".
    if (p.keyRun) {
        for (const w of lower.split(/[^a-z]+/)) {
            const run = keyboardRun(w, p.keyRun);
            if (run) return `${label} looks like keys pressed in a row ("${show(run)}"). Type real words`;
        }
        const run = keyboardRun(lower.replace(/[^a-z]/g, ''), Math.max(p.keyRun, 6));
        if (run) return `${label} looks like keys pressed in a row ("${show(run)}"). Type real words`;
    }
    // a number that is only a count (123456, 987654): anywhere in names and titles, but in notes and
    // addresses only when it is the whole entry, since real phone numbers can hold such a run
    if (p.madeUpNumber) {
        const nums = p.madeUpNumber === 'whole' ? (/^\d+$/.test(v) ? [v] : []) : lower.match(/\d+/g) || [];
        const count = nums.find((n) => n.length >= 6 && keyboardRun(n, n.length) === n);
        if (count) return `${label} has a made-up number ("${show(count)}")`;
    }

    // 6. Latin words nobody can pronounce (xkcdfgh); short all-capital words are abbreviations
    if (p.noVowelWord || p.consonantRun) {
        for (const w of v.split(/[^A-Za-z]+/)) {
            if (!w || (w === w.toUpperCase() && w.length <= 6)) continue;
            const lw = w.toLowerCase();
            const noVowel = p.noVowelWord && lw.length >= p.noVowelWord && !/[aeiouy]/.test(lw);
            const cluster = p.consonantRun && new RegExp(`[^aeiouy]{${p.consonantRun},}`).test(lw);
            if (noVowel || cluster) return `${label} has a word that does not look real ("${show(w)}"). Check the spelling`;
        }
    }

    // 7. the same word again and again
    const words = lower.match(/[\p{L}\p{M}\p{N}]+/gu) || [];
    if (p.wordRepeat && words.length >= p.wordRepeat) {
        let n = 1;
        for (let i = 1; i < words.length; i++) {
            n = words[i] === words[i - 1] ? n + 1 : 1;
            if (n >= p.wordRepeat) return `${label} repeats the word "${show(words[i])}" too many times`;
        }
    }
    if (p.dominantWord && words.length >= 8) {
        const counts = new Map();
        for (const w of words) if (w.length >= 2) counts.set(w, (counts.get(w) || 0) + 1);
        const [top, n] = [...counts].sort((a, b) => b[1] - a[1])[0] || [];
        if (n / words.length > p.dominantWord) return `${label} repeats the word "${show(top)}" too many times`;
    }

    // 8. mostly numbers where words are expected
    if (p.mostlyDigits && looseDigits >= p.mostlyDigits.min && looseDigits > letters * p.mostlyDigits.perLetter) {
        return `${label} is mostly numbers. Describe it in words`;
    }

    // 9. names: at least one word longer than an initial
    if (p.minWordLength && !words.some((w) => (w.match(/\p{L}/gu) || []).length >= p.minWordLength)) {
        return `${label} needs the full name, not only initials`;
    }
    return '';
};

module.exports = { PROFILES, textQualityError };
