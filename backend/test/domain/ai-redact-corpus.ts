/**
 * Synthetic redaction corpus (STH-29). No real personal data.
 * Mix of English + Hebrew OTPs, cards, IBANs, emails, digit runs, and negatives.
 */

export type CorpusKind =
  | "otp"
  | "card"
  | "iban"
  | "email"
  | "number"
  | "negative_order"
  | "negative_price"
  | "negative_date"
  | "negative_phone_context"
  | "negative_plain";

export type CorpusSample = {
  id: string;
  kind: CorpusKind;
  text: string;
  /** Placeholders that must appear after redaction (for positive cases). */
  expect?: Array<"[OTP]" | "[CARD]" | "[IBAN]" | "[EMAIL]" | "[NUMBER]">;
  /** Original secret substring(s) that must be ABSENT after redaction. */
  secrets?: string[];
  /** Substrings that must remain (negatives / non-sensitive). */
  keep?: string[];
};

/** Well-known Luhn-valid test PANs (not real cards). */
const TEST_VISA = "4111111111111111";
const TEST_VISA_SPACED = "4111 1111 1111 1111";
const TEST_VISA_DASHED = "4111-1111-1111-1111";
const TEST_MC = "5555555555554444";
const TEST_AMEX = "378282246310005";

/** Synthetic IBANs (mod-97 valid). */
const TEST_IBAN_IL = "IL030108000000009999999";
const TEST_IBAN_IL_SPACED = "IL03 0108 0000 0000 9999 999";
const TEST_IBAN_DE = "DE89370400440532013000";

function otpEn(id: string, text: string, secret: string): CorpusSample {
  return { id, kind: "otp", text, expect: ["[OTP]"], secrets: [secret] };
}
function otpHe(id: string, text: string, secret: string): CorpusSample {
  return { id, kind: "otp", text, expect: ["[OTP]"], secrets: [secret] };
}
function card(id: string, text: string, secret: string): CorpusSample {
  return { id, kind: "card", text, expect: ["[CARD]"], secrets: [secret] };
}
function iban(id: string, text: string, secret: string): CorpusSample {
  return { id, kind: "iban", text, expect: ["[IBAN]"], secrets: [secret] };
}
function email(id: string, text: string, secret: string): CorpusSample {
  return { id, kind: "email", text, expect: ["[EMAIL]"], secrets: [secret] };
}
function number(id: string, text: string, secret: string): CorpusSample {
  return { id, kind: "number", text, expect: ["[NUMBER]"], secrets: [secret] };
}

export const REDACTION_CORPUS: CorpusSample[] = [
  // English OTPs
  otpEn("otp-en-01", "Your verification code is 482913", "482913"),
  otpEn("otp-en-02", "OTP: 123456. Do not share.", "123456"),
  otpEn("otp-en-03", "Use passcode 998877 to continue", "998877"),
  otpEn("otp-en-04", "Your one-time password is 445566", "445566"),
  otpEn("otp-en-05", "Security code 120045 expires in 5 minutes", "120045"),
  otpEn("otp-en-06", "Auth code: 7788", "7788"),
  otpEn("otp-en-07", "Enter PIN 334455 for login", "334455"),
  otpEn("otp-en-08", "2FA code 55667788 is valid for 10 min", "55667788"),
  otpEn("otp-en-09", "Your code is 12-34-56", "12-34-56"),
  otpEn("otp-en-10", "Bank OTP 847291 — never forward this SMS", "847291"),
  otpEn("otp-en-11", "Delivery verification code: 3901", "3901"),
  otpEn("otp-en-12", "Your authentication code 672345", "672345"),
  otpEn("otp-en-13", "Password reset code: 918273", "918273"),
  otpEn("otp-en-14", "Please enter the code 404040 to verify", "404040"),
  otpEn("otp-en-15", "TOTP 819273 for your account", "819273"),
  otpEn("otp-en-16", "Hotp token 223344", "223344"),
  otpEn("otp-en-17", "one time code 100200", "100200"),
  otpEn("otp-en-18", "Your Chase verification code is 583920", "583920"),
  otpEn("otp-en-19", "Google code: 746291", "746291"),
  otpEn("otp-en-20", "WhatsApp code 839201. Don't share.", "839201"),
  otpEn("otp-en-21", "Apple ID verification code: 441122", "441122"),
  otpEn("otp-en-22", "PayPal security code 229988", "229988"),
  otpEn("otp-en-23", "Login code 5555 for NetBank", "5555"),
  otpEn("otp-en-24", "Your passcode is 777888", "777888"),
  otpEn("otp-en-25", "SMS code 909090 for device pairing", "909090"),

  // Hebrew OTPs
  otpHe("otp-he-01", "קוד האימות שלך הוא 582913", "582913"),
  otpHe("otp-he-02", "קוד: 123456 לכניסה", "123456"),
  otpHe("otp-he-03", "סיסמה חד פעמית 998877", "998877"),
  otpHe("otp-he-04", "קוד אימות 445566 בתוקף ל-5 דקות", "445566"),
  otpHe("otp-he-05", "הקוד שלך 120045", "120045"),
  otpHe("otp-he-06", "לאימות הזן קוד 778899", "778899"),
  otpHe("otp-he-07", "בנק הפועלים: קוד 334455", "334455"),
  otpHe("otp-he-08", "לאומי: סיסמת חד פעמית 556677", "556677"),
  otpHe("otp-he-09", "קוד חד פעמי 847291", "847291"),
  otpHe("otp-he-10", "אימות דו-שלבי: 390182", "390182"),
  otpHe("otp-he-11", "הסיסמה שלך לקוד חד פעמי היא 672345", "672345"),
  otpHe("otp-he-12", "קוד אימות למשלוח: 9182", "9182"),
  otpHe("otp-he-13", "נא להזין את הקוד 404040", "404040"),
  otpHe("otp-he-14", "קוד אבטחה 819273", "819273"),
  otpHe("otp-he-15", "חד פעמית: 223344", "223344"),
  otpHe("otp-he-16", "קוד כניסה 100200 לאפליקציה", "100200"),
  otpHe("otp-he-17", "שלום, קוד האימות הוא 583920", "583920"),
  otpHe("otp-he-18", "WhatsApp קוד 839201", "839201"),
  otpHe("otp-he-19", "קוד: 44-11-22", "44-11-22"),
  otpHe("otp-he-20", "סיסמה 229988 לאימות", "229988"),

  // Cards
  card("card-01", `Card ending alert: ${TEST_VISA} charged $12.00`, TEST_VISA),
  card("card-02", `Your card ${TEST_VISA_SPACED} was used`, TEST_VISA_SPACED),
  card("card-03", `PAN ${TEST_VISA_DASHED} declined`, TEST_VISA_DASHED),
  card("card-04", `Mastercard ${TEST_MC} payment approved`, TEST_MC),
  card("card-05", `Amex ${TEST_AMEX} auth code pending`, TEST_AMEX),
  card("card-06", `Suspicious activity on ${TEST_VISA}`, TEST_VISA),
  card("card-07", `Card number: ${TEST_VISA_SPACED}. Call us.`, TEST_VISA_SPACED),
  card("card-08", `חיוב בכרטיס ${TEST_VISA} בוצע`, TEST_VISA),
  card("card-09", `כרטיס ${TEST_MC} נחסם זמנית`, TEST_MC),
  card("card-10", `Transaction on card ${TEST_VISA_DASHED}`, TEST_VISA_DASHED),
  card("card-11", `New device used card ${TEST_VISA}`, TEST_VISA),
  card("card-12", `Refund to ${TEST_VISA_SPACED} complete`, TEST_VISA_SPACED),
  card("card-13", `Limit raised for ${TEST_MC}`, TEST_MC),
  card("card-14", `3DS challenge for ${TEST_AMEX}`, TEST_AMEX),
  card("card-15", `Card ${TEST_VISA} expiring soon`, TEST_VISA),
  card("card-16", `Payment method ${TEST_VISA_DASHED} updated`, TEST_VISA_DASHED),
  card("card-17", `Failed charge ${TEST_MC}`, TEST_MC),
  card("card-18", `כרטיס אשראי ${TEST_VISA} זוהה`, TEST_VISA),
  card("card-19", `Online purchase ${TEST_VISA_SPACED}`, TEST_VISA_SPACED),
  card("card-20", `Card present ${TEST_AMEX} at POS`, TEST_AMEX),

  // IBANs
  iban("iban-01", `Transfer to ${TEST_IBAN_IL} completed`, TEST_IBAN_IL),
  iban("iban-02", `IBAN ${TEST_IBAN_IL_SPACED} credited`, TEST_IBAN_IL_SPACED),
  iban("iban-03", `Wire sent to ${TEST_IBAN_DE}`, TEST_IBAN_DE),
  iban("iban-04", `העברה ל-${TEST_IBAN_IL} בוצעה`, TEST_IBAN_IL),
  iban("iban-05", `Beneficiary IBAN: ${TEST_IBAN_DE}`, TEST_IBAN_DE),
  iban("iban-06", `Please confirm IBAN ${TEST_IBAN_IL}`, TEST_IBAN_IL),
  iban("iban-07", `Deposit from ${TEST_IBAN_IL_SPACED}`, TEST_IBAN_IL_SPACED),
  iban("iban-08", `חשבון IBAN ${TEST_IBAN_IL}`, TEST_IBAN_IL),

  // Emails
  email("email-01", "Reply to support@example.com for help", "support@example.com"),
  email("email-02", "Invoice sent to user.name+tag@mail-test.org", "user.name+tag@mail-test.org"),
  email("email-03", "צור קשר: helpdesk@bank-example.co.il", "helpdesk@bank-example.co.il"),
  email("email-04", "Confirm at verify@otp-test.net within 1 hour", "verify@otp-test.net"),

  // Long digit runs
  number("num-01", "Reference 123456789012 for your claim", "123456789012"),
  // Non-Luhn digit runs so the long-number path (not card) claims them.
  number("num-02", "Tracking 1111111111111 shipped", "1111111111111"),
  number("num-03", "Account 102030405060708 locked", "102030405060708"),

  // Negatives — order numbers, prices, dates, phones in normal text
  {
    id: "neg-01",
    kind: "negative_order",
    text: "Order #A-1042 is ready for pickup",
    keep: ["A-1042"],
  },
  {
    id: "neg-02",
    kind: "negative_order",
    text: "Your order 88421 ships tomorrow",
    keep: ["88421"],
  },
  {
    id: "neg-03",
    kind: "negative_price",
    text: "Total due: $42.50 before Friday",
    keep: ["42.50"],
  },
  {
    id: "neg-04",
    kind: "negative_price",
    text: "חיוב בסך 89.90 ש״ח בוצע בהצלחה",
    keep: ["89.90"],
  },
  {
    id: "neg-05",
    kind: "negative_date",
    text: "Appointment on 2026-03-15 at 14:30",
    keep: ["2026-03-15"],
  },
  {
    id: "neg-06",
    kind: "negative_date",
    text: "תור ב-15/03/2026 בשעה 10:00",
    keep: ["15/03/2026"],
  },
  {
    id: "neg-07",
    kind: "negative_phone_context",
    text: "Call us at +1-555-0100 for support hours",
    keep: ["support"],
  },
  {
    id: "neg-08",
    kind: "negative_phone_context",
    text: "מספר התמיכה 03-1234567 זמין עד 18:00",
    keep: ["18:00"],
  },
  {
    id: "neg-09",
    kind: "negative_plain",
    text: "Package left at the front desk. Have a nice day!",
    keep: ["front desk"],
  },
  {
    id: "neg-10",
    kind: "negative_plain",
    text: "תזכורת: הפגישה מחר במשרד הראשי",
    keep: ["הפגישה"],
  },
  {
    id: "neg-11",
    kind: "negative_order",
    text: "Ticket TCK-9081 confirmed",
    keep: ["TCK-9081"],
  },
  {
    id: "neg-12",
    kind: "negative_price",
    text: "Balance is 120 NIS — no action needed",
    keep: ["120"],
  },
  {
    id: "neg-13",
    kind: "negative_plain",
    text: "Welcome to SMS Gateway notifications",
    keep: ["SMS Gateway"],
  },
  {
    id: "neg-14",
    kind: "negative_order",
    text: "Shipment 7 of 12 for PO-441",
    keep: ["PO-441"],
  },
  {
    id: "neg-15",
    kind: "negative_date",
    text: "Valid through Mar 2027",
    keep: ["2027"],
  },

  // Extra OTP/card mix for recall volume
  otpEn("otp-en-26", "Your Discord code is 371829", "371829"),
  otpEn("otp-en-27", "Steam Guard code: 882211", "882211"),
  otpEn("otp-en-28", "Bank of America code 661122", "661122"),
  otpEn("otp-en-29", "Verification passcode 9091", "9091"),
  otpEn("otp-en-30", "Enter the OTP 135790 to confirm wire", "135790"),
  otpHe("otp-he-21", "קוד אימות דיגיטלי 246800", "246800"),
  otpHe("otp-he-22", "הקוד החד פעמי שלך: 1357", "1357"),
  otpHe("otp-he-23", "לצורך אימות הזן 86420", "86420"),
  otpHe("otp-he-24", "קוד אבטחה מהבנק: 777666", "777666"),
  otpHe("otp-he-25", "סיסמה חד פעמית לכניסה 321098", "321098"),
  card("card-21", `Retry payment with ${TEST_VISA}`, TEST_VISA),
  card("card-22", `כרטיס ${TEST_VISA_SPACED} לא אושר`, TEST_VISA_SPACED),
  card("card-23", `Authorized ${TEST_MC} for ride share`, TEST_MC),
  card("card-24", `Card ${TEST_AMEX} added to wallet`, TEST_AMEX),
  card("card-25", `Fraud check on ${TEST_VISA_DASHED}`, TEST_VISA_DASHED),
  iban("iban-09", `Refund IBAN ${TEST_IBAN_DE} processed`, TEST_IBAN_DE),
  iban("iban-10", `פרטי IBAN ${TEST_IBAN_IL} עודכנו`, TEST_IBAN_IL),
  email("email-05", "CC finance.ops@corp-example.com on reply", "finance.ops@corp-example.com"),
  number("num-04", "IMEI-like id 111111111111111 check", "111111111111111"),
  {
    id: "neg-16",
    kind: "negative_plain",
    text: "Thanks for riding with us. Rate your trip.",
    keep: ["Rate your trip"],
  },
  {
    id: "neg-17",
    kind: "negative_order",
    text: "Table 12 ready — show this SMS",
    keep: ["Table 12"],
  },
  {
    id: "neg-18",
    kind: "negative_price",
    text: "You saved 15% on today's order",
    keep: ["15%"],
  },
];
