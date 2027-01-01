import { MIN_LETTERS, RANDOM_THRESHOLD, nameLikeness } from "./username-randomness";

/**
 * Lightweight spam/bot detection for usernames and names.
 * Returns { spam: boolean, reason?: string }
 */

// Common spam patterns
const SPAM_USERNAME_PATTERNS = [
  /^[a-z]{2,4}\d{5,}$/i,          // ab12345, xyz99999
  /^user\d{4,}$/i,                  // user12345
  /^[a-z]+_[a-z]+\d{3,}$/i,        // first_last123
  /\d{8,}/,                          // 8+ consecutive digits
  /^[a-z0-9]{20,}$/,                // 20+ random alphanumeric
  /(.)\1{4,}/,                       // 5+ repeated chars: aaaaa
  /^(buy|sell|cheap|free|promo|discount|crypto|nft|airdrop|casino|poker|viagra|cialis)/i,
  /(seo|marketing|agency|boost|traffic|followers|likes)\d*$/i,
];

const SPAM_NAME_PATTERNS = [
  /^[A-Z][a-z]+ [A-Z][a-z]+\d+$/,  // "John Smith123"
  /(.)\1{3,}/,                       // 4+ repeated chars
  // 4+ digits in name: checked separately, see nameDigitsAreForeign()
  /^[^\p{L}\s\-'.]+$/u,          // no letters (in any script) at all
  /(http|www\.|\.com|\.net|\.org)/i, // URLs in name
  /^(admin|moderator|support|helpdesk|official)/i,
  /[^\x00-\x7F]{10,}/,              // 10+ non-ASCII (excessive unicode)
];

// Keyboard-mash detection: check consonant clusters
function isKeyboardMash(str: string): boolean {
  const lower = str.toLowerCase().replace(/[^a-z]/g, "");
  if (lower.length < 6) return false;
  // Count vowels
  const vowels = lower.replace(/[^aeiou]/g, "").length;
  const ratio = vowels / lower.length;
  // Normal English ~38% vowels; below 10% is suspicious
  return ratio < 0.1 && lower.length > 8;
}

// Entropy check: random strings have high entropy
function shannonEntropy(str: string): number {
  const freq: Record<string, number> = {};
  for (const c of str) freq[c] = (freq[c] || 0) + 1;
  const len = str.length;
  return -Object.values(freq).reduce((sum, f) => {
    const p = f / len;
    return sum + p * Math.log2(p);
  }, 0);
}

// Corroborating randomness signals for the entropy check. Each is deliberately
// weaker than the standalone patterns above and is never used on its own -- they
// only gate the entropy branch. Generated strings are unbroken tokens that are
// consonant-heavy, randomly cased, or carry capital runs; names a human picked use
// separators or read as words.
function looksGenerated(str: string): boolean {
  const hasSeparator = /[_.\-]/.test(str);
  const lower = str.toLowerCase();
  const letters = lower.replace(/[^a-z]/g, "");
  const vowelRatio = letters.length
    ? letters.replace(/[^aeiou]/g, "").length / letters.length
    : 1;

  // Case flips between adjacent letters: random generators flip constantly,
  // CamelCase flips once per word.
  let caseSwitches = 0;
  for (let i = 1; i < str.length; i++) {
    const prev = str[i - 1];
    const curr = str[i];
    if (
      /[a-zA-Z]/.test(prev) &&
      /[a-zA-Z]/.test(curr) &&
      (prev === prev.toUpperCase()) !== (curr === curr.toUpperCase())
    ) {
      caseSwitches++;
    }
  }
  const caseSwitchRatio = caseSwitches / str.length;

  const longestRun = (s: string, re: RegExp) =>
    (s.match(re) ?? []).reduce((max, run) => Math.max(max, run.length), 0);
  // Run over the full string so separators and digits break clusters, matching
  // check_username_spam() in SQL. 'y' is excluded as a semivowel: counting it turns
  // readable compounds into false clusters ("watchingmyhuman" -> "ngmyh").
  const maxConsonantRun = longestRun(lower, /[bcdfghjklmnpqrstvwxz]+/g);
  const maxUpperRun = longestRun(str, /[A-Z]+/g);

  return (
    (!hasSeparator && caseSwitchRatio > 0.25) ||
    (!hasSeparator && vowelRatio < 0.25) ||
    // 6 rather than 5 because real compounds reach 5 ("northstar" -> "rthst").
    maxConsonantRun >= 6 ||
    (!hasSeparator && /[a-z]/.test(str) && maxUpperRun >= 3)
  );
}

/**
 * A run of 4+ digits in the display name is a spam signal only when it is not
 * part of the username: agents default their name to their handle
 * ("shuangxue9991-pixel (AI agent)"), which the username rules already judged.
 * Mirrors check_username_spam() (20270101120000).
 */
function nameDigitsAreForeign(fullName: string, username: string): boolean {
  const runs = fullName.match(/\d{4,}/g);
  return !!runs && runs.some((run) => !username.includes(run));
}

export function checkSpam(
  username: string,
  fullName?: string | null
): { spam: boolean; reason?: string } {
  // Username checks
  for (const pattern of SPAM_USERNAME_PATTERNS) {
    if (pattern.test(username)) {
      return { spam: true, reason: "Username matches spam pattern" };
    }
  }

  if (isKeyboardMash(username)) {
    return { spam: true, reason: "Username appears to be random characters" };
  }

  // High entropy on its own is not evidence of a bot: entropy grows with length and
  // character diversity, so a long descriptive name scores as high as a generated
  // one. Require a corroborating randomness signal. Thresholds match
  // check_username_spam() in SQL, which is what actually sets profiles.is_spam.
  if (
    username.length > 10 &&
    shannonEntropy(username) > 3.8 &&
    looksGenerated(username)
  ) {
    return { spam: true, reason: "Username appears randomly generated" };
  }

  // Name checks
  if (fullName) {
    if (nameDigitsAreForeign(fullName, username)) {
      return { spam: true, reason: "Name matches spam pattern" };
    }
    for (const pattern of SPAM_NAME_PATTERNS) {
      if (pattern.test(fullName)) {
        return { spam: true, reason: "Name matches spam pattern" };
      }
    }

    if (isKeyboardMash(fullName.replace(/\s/g, ""))) {
      return { spam: true, reason: "Name appears to be random characters" };
    }
  }

  return { spam: false };
}

// Common disposable/throwaway email domains
const DISPOSABLE_DOMAINS = new Set([
  "tempmail.com", "throwaway.email", "guerrillamail.com", "guerrillamail.net",
  "mailinator.com", "yopmail.com", "sharklasers.com", "guerrillamailblock.com",
  "grr.la", "dispostable.com", "mailnesia.com", "maildrop.cc", "discard.email",
  "tempail.com", "tempr.email", "temp-mail.org", "fakeinbox.com", "trashmail.com",
  "trashmail.net", "trashmail.me", "mohmal.com", "getnada.com", "emailondeck.com",
  "10minutemail.com", "minutemail.com", "tempinbox.com", "binkmail.com",
  "mailcatch.com", "mailexpire.com", "mailmoat.com", "mailnull.com",
  "mytrashmail.com", "spamfree24.org", "spamgourmet.com", "spamhereplease.com",
  "throwam.com", "trash-mail.at", "trashymail.com", "yopmail.fr", "yopmail.net",
  "jetable.org", "guerrillamail.info", "guerrillamail.biz", "guerrillamail.de",
  "guerrillamail.org", "harakirimail.com", "mailforspam.com",
]);

/**
 * Local parts that are random rather than chosen.
 *
 * There used to be a second rule here, `/^[a-z]{2,3}\d{6,}@/i`, meant to catch
 * `ab123456@`. It caught people instead. Initials followed by digits is one of
 * the most ordinary ways a real address is formed — a birth year, a phone
 * fragment, digits of pi — and the shape alone says nothing about who typed it.
 * It blocked a reporter's long-established personal Gmail address with nothing
 * but "Email matches spam pattern" and no route back in.
 *
 * Unlike a username, an email address is not something a blocked signup can
 * simply pick differently, so a false positive here is a closed door rather than
 * an inconvenience. The same reasoning retired the plus-tag length rule below,
 * and corroboration replaced shape in checkSpam (#531): what marks a generated
 * address is randomness, which the length rule already covers, not the presence
 * of digits after letters.
 */
const SPAM_EMAIL_PATTERNS: RegExp[] = [];

/**
 * An EVM wallet address used as the mailbox name: `0x` + 40 hex digits.
 *
 * Wallet-identity mail services (BaseMail, EtherMail and others) assign the
 * address from the wallet an agent logs in with, so the local part is the
 * wallet itself and the owner cannot pick a different one. It is 42 hex
 * characters, which the randomness rule below reads as noise, and an agent
 * signing up from `0x...@basemail.ai` was refused as "Email matches spam
 * pattern". The address is random because it is a key, not because a bot
 * generated a throwaway inbox: the mailbox only exists for a wallet that
 * signed in, so it is not the cheap mass-signup signal the rule hunts for.
 */
export function isWalletAddressLocalPart(localPart: string): boolean {
  return /^0x[0-9a-f]{40}$/i.test(localPart);
}

/**
 * A long unbroken local part whose letters read as random typing.
 *
 * This was `/^[a-z0-9]{20,}@/i` on its own, which is length, not randomness:
 * `datagatestudio261016@proton.me` is a project name plus a date, exactly 20
 * characters, and was refused as "Email matches spam pattern". Length now only
 * decides which addresses get looked at; the letter-trigram model from
 * username-randomness.ts (#610) decides whether they read as words or noise.
 * Digits are dropped before scoring, so `x7f2q9k1m4z8p3w6r5t0` is judged on
 * `xfqkmzpwrt`. A local part with too few letters to judge stays blocked.
 */
export function looksRandomLocalPart(localPart: string): boolean {
  if (isWalletAddressLocalPart(localPart)) return false;
  if (!/^[a-z0-9]{20,}$/i.test(localPart)) return false;
  const letters = localPart.toLowerCase().replace(/[^a-z]/g, "");
  if (letters.length < MIN_LETTERS) return true;
  return nameLikeness(letters) <= RANDOM_THRESHOLD;
}

/**
 * The tag in `name+tag@host`, or null when there is no plus-address.
 *
 * Plus-addressing used to be rejected outright once the tag reached ten
 * characters, on the theory that it meant mass signups. It does not: tagging a
 * address per service is what the feature is for, and the tag people choose is
 * the name of the service they are signing up to — which is usually longer
 * than ten characters. It turned away someone registering as `3F Rapid Ops`
 * with a Gmail plus-address, told them "Email matches spam pattern", and left
 * them no legitimate route in.
 *
 * What actually distinguishes a mass signup is a *random* tag, not a long one,
 * so that is what the rule below looks for.
 */
export function plusTag(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at < 0) return null;
  const local = email.slice(0, at);
  const plus = local.indexOf("+");
  return plus < 0 ? null : local.slice(plus + 1);
}

/**
 * A tag that looks generated rather than chosen.
 *
 * Long, unbroken, and with no vowels to speak of: `+x7f2q9k1m4z8` rather than
 * `+threefrapidops` or `+ugig-signup`. Anything with a separator in it is
 * something a person typed.
 */
export function looksGeneratedTag(tag: string): boolean {
  if (tag.length < 12) return false;
  if (/[.\-_]/.test(tag)) return false;
  const vowels = (tag.match(/[aeiou]/gi) ?? []).length;
  const letters = (tag.match(/[a-z]/gi) ?? []).length;
  // A word-like tag is roughly a quarter vowels; a random string is far below.
  if (letters > 0 && vowels / Math.max(letters, 1) >= 0.2) return false;
  return /\d/.test(tag) || letters === 0 || vowels === 0;
}

export function checkEmail(email: string): { spam: boolean; reason?: string } {
  const [localPart, domain] = email.toLowerCase().split("@");
  if (!localPart || !domain) return { spam: true, reason: "Invalid email" };

  if (DISPOSABLE_DOMAINS.has(domain)) {
    return { spam: true, reason: "Disposable email addresses are not allowed" };
  }

  for (const pattern of SPAM_EMAIL_PATTERNS) {
    if (pattern.test(email)) {
      return { spam: true, reason: "Email matches spam pattern" };
    }
  }

  if (looksRandomLocalPart(localPart)) {
    return { spam: true, reason: "Email matches spam pattern" };
  }

  const tag = plusTag(email.toLowerCase());
  if (tag !== null && looksGeneratedTag(tag)) {
    return { spam: true, reason: "Email matches spam pattern" };
  }

  return { spam: false };
}
