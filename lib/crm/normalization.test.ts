import { describe, expect, it } from "vitest";

import { detectPlatform, normalizeCapturedProfile, normalizeProfileUrl } from "./normalization";

describe("CRM social identity normalization", () => {
  it("canonicalizes Instagram URLs without tracking data", () => {
    expect(normalizeProfileUrl("instagram", "https://WWW.Instagram.com/Marc.Lefebvre/?igsh=abc#bio")).toBe("https://instagram.com/marc.lefebvre");
  });

  it("canonicalizes LinkedIn profile paths", () => {
    expect(normalizeProfileUrl("linkedin", "https://www.linkedin.com/in/Marc-Lefebvre/?trk=feed")).toBe("https://linkedin.com/in/marc-lefebvre");
  });

  it("accepts accented LinkedIn handles while retaining the existing CRM identity", () => {
    const canonicalProfileUrl = "https://linkedin.com/in/fr%c3%a9d%c3%a9ric-chaussadas-4b70a757";
    const encodedHandle = "fr%c3%a9d%c3%a9ric-chaussadas-4b70a757";
    const readableHandle = "frédéric-chaussadas-4b70a757";
    expect(normalizeCapturedProfile({
      profileUrl: "https://www.linkedin.com/in/fr%C3%A9d%C3%A9ric-chaussadas-4b70a757/",
      handle: readableHandle,
      displayName: "Frédéric Chaussadas",
    })).toMatchObject({ canonicalProfileUrl, normalizedHandle: encodedHandle, displayName: "Frédéric Chaussadas", firstName: "Frédéric" });
    expect(normalizeCapturedProfile({
      platform: "linkedin",
      handle: encodedHandle,
      displayName: encodedHandle,
      firstName: encodedHandle,
    })).toMatchObject({ canonicalProfileUrl, normalizedHandle: encodedHandle, displayName: readableHandle, firstName: readableHandle });
  });

  it.each([
    ["l%E2%80%99iarchitect-agence-conseils-ia-2043bb38b", "l’iarchitect-agence-conseils-ia-2043bb38b", "l%e2%80%99iarchitect-agence-conseils-ia-2043bb38b"],
    ["o%27connor", "o'connor", "o%27connor"],
  ])("normalizes LinkedIn profile %s with an apostrophe", (encoded, readable, canonical) => {
    for (const handle of [encoded, readable]) {
      expect(normalizeCapturedProfile({
        profileUrl: `https://www.linkedin.com/in/${encoded}/?trk=profile`,
        handle,
      })).toMatchObject({
        canonicalProfileUrl: `https://linkedin.com/in/${canonical}`,
        normalizedHandle: canonical,
        displayName: readable,
      });
    }
  });

  it("accepts the other profile platforms", () => {
    expect(normalizeProfileUrl("tiktok", "https://www.tiktok.com/@Marc.Lefebvre?lang=fr")).toBe("https://tiktok.com/@marc.lefebvre");
    expect(normalizeProfileUrl("x", "https://x.com/Marc.Lefebvre?lang=fr")).toBe("https://x.com/marc.lefebvre");
  });

  it("rejects non-profile routes and unsupported hosts", () => {
    expect(normalizeProfileUrl("instagram", "https://instagram.com/explore")).toBeNull();
    expect(normalizeProfileUrl("linkedin", "https://example.com/in/marc")).toBeNull();
    expect(normalizeProfileUrl("linkedin", "https://www.linkedin.com/in/fr%2fderic")).toBeNull();
    expect(normalizeProfileUrl("linkedin", "https://www.linkedin.com/in/fr%c3")).toBeNull();
    expect(detectPlatform("https://example.com/marc")).toBeNull();
  });

  it("keeps message and capture timestamps separate", () => {
    expect(
      normalizeCapturedProfile({
        profileUrl: "https://instagram.com/marc.lefebvre?utm_source=crm",
        displayName: "Marc Lefebvre",
        messageOccurredAt: "2026-09-01T08:00:00.000Z",
        capturedAt: "2026-09-01T10:00:00.000Z",
      })
    ).toMatchObject({
      normalizedHandle: "marc.lefebvre",
      firstName: "Marc",
      lastName: "Lefebvre",
      messageOccurredAt: "2026-09-01T08:00:00.000Z",
      capturedAt: "2026-09-01T10:00:00.000Z",
    });
  });

  it("rejects generic profile actions and falls back to the normalized handle", () => {
    expect(normalizeCapturedProfile({
      profileUrl: "https://instagram.com/claire.handle",
      displayName: "Voir Profil",
      firstName: "Voir",
      lastName: "Profil",
    })).toMatchObject({
      displayName: "claire.handle",
      firstName: "claire.handle",
      lastName: "",
    });
  });

  it("keeps a corrected display name as the canonical profile identity", () => {
    expect(normalizeCapturedProfile({
      profileUrl: "https://linkedin.com/in/claire-martin",
      displayName: "Claire Martin",
      firstName: "Claire",
      lastName: "Martin",
    })).toMatchObject({
      displayName: "Claire Martin",
      firstName: "Claire",
      lastName: "Martin",
    });
  });

  it("keeps non-profile channels usable without inventing a profile URL", () => {
    expect(normalizeCapturedProfile({ platform: "whatsapp", handle: "14 Geraldo", displayName: "14 Geraldo" })).toMatchObject({
      platform: "whatsapp",
      canonicalProfileUrl: null,
      normalizedHandle: "14 geraldo",
    });
  });

  it("recovers the phone identity from a legacy WhatsApp URL", () => {
    expect(normalizeCapturedProfile({ platform: "whatsapp", profileUrl: "https://wa.me/33687880310", displayName: "Alexandre Mepuis" })).toMatchObject({
      platform: "whatsapp",
      canonicalProfileUrl: "https://wa.me/33687880310",
      normalizedHandle: "33687880310",
      phone: "+33687880310",
    });
  });
});
