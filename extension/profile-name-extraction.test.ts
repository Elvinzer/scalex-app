import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";

import { describe, expect, it } from "vitest";

type FixtureRect = { left: number; right: number; top: number; bottom: number; width: number; height: number };
type FixtureNode = {
  textContent: string;
  isConnected: boolean;
  rect: FixtureRect;
  getBoundingClientRect(): FixtureRect;
  querySelector?(selector: string): FixtureNode | null;
};

const contentSource = readFileSync(new URL("./dist/content.js", import.meta.url), "utf8");
const mountCode = contentSource.lastIndexOf("\nminalyMount();");
if (mountCode < 0) throw new Error("The extension content script has no mount entry point.");
const visibleRect = { left: 10, right: 210, top: 10, bottom: 40, width: 200, height: 30 };

function fixtureNode(textContent: string): FixtureNode {
  return {
    textContent,
    isConnected: true,
    rect: visibleRect,
    getBoundingClientRect() { return this.rect; },
  };
}

function extractVisibleName(input: {
  platform: "instagram" | "linkedin";
  handle: string;
  pathname: string;
  identityHeadings?: FixtureNode[];
  globalHeadings?: FixtureNode[];
  profileLinks?: FixtureNode[];
  verificationTriggers?: FixtureNode[];
  preferredElement?: FixtureNode;
}): { name: unknown; queriedSelectors: string[] } {
  const mountCode = contentSource.lastIndexOf("\nminalyMount();");
  if (mountCode < 0) throw new Error("The extension content script has no mount entry point.");

  const queriedSelectors: string[] = [];
  const identityHeadings = input.identityHeadings ?? [];
  const globalHeadings = input.globalHeadings ?? [];
  const profileLinks = input.profileLinks ?? [];
  const host = input.platform === "linkedin" ? "www.linkedin.com" : "www.instagram.com";
  const body = fixtureNode("");
  const window = {
    innerHeight: 1080,
    location: { hostname: host, origin: `https://${host}`, pathname: input.pathname, href: `https://${host}${input.pathname}` },
    getComputedStyle: () => ({ display: "block", visibility: "visible" }),
  };
  const document = {
    body,
    querySelectorAll(selector: string) {
      queriedSelectors.push(selector);
      if (selector.startsWith('a[href*="/in/')) return profileLinks;
      if (selector.startsWith("a[componentkey")) return input.verificationTriggers ?? [];
      if (selector === "h1, h2") return globalHeadings;
      if (selector.startsWith("textarea")) return [];
      if (selector.includes("main") || selector.includes("[role=main]")) return identityHeadings;
      return [];
    },
  };
  const context = createContext({ window, document, URL, testHandle: input.handle, preferredElement: input.preferredElement });
  runInContext(contentSource.slice(0, mountCode), context);

  return {
    name: runInContext("minalyVisibleName(testHandle, preferredElement)", context),
    queriedSelectors,
  };
}

function correctProfileName(input: { handle: string; displayName: string }): Record<string, unknown> {
  const mountCode = contentSource.lastIndexOf("\nminalyMount();");
  if (mountCode < 0) throw new Error("The extension content script has no mount entry point.");
  const context = createContext({});
  runInContext(contentSource.slice(0, mountCode), context);
  context.testProfile = {
    platform: "instagram",
    canonicalProfileUrl: `https://instagram.com/${input.handle}`,
    normalizedHandle: input.handle,
    displayName: "Voir Profil",
    firstName: "Voir",
    lastName: "Profil",
    messageOccurredAt: null,
    capturedAt: "2026-10-06T10:00:00.000Z",
    sourceEventKey: "fixture",
  };
  context.correctedName = input.displayName;
  return runInContext("minalyProfileWithDisplayName(testProfile, correctedName)", context) as Record<string, unknown>;
}

function extractLinkedInPath(pathname: string): unknown {
  const mountCode = contentSource.lastIndexOf("\nminalyMount();");
  if (mountCode < 0) throw new Error("The extension content script has no mount entry point.");
  const context = createContext({});
  runInContext(contentSource.slice(0, mountCode), context);
  return runInContext(`minalyProfilePath("linkedin", ${JSON.stringify(pathname)})`, context);
}

function attachLauncherAfterLateLinkedInHeading(): {
  initiallyFloating: boolean;
  attachedAfterRetry: boolean;
  retryCleared: boolean;
  observerDisconnected: boolean;
} {
  type Parent = { append?: (host: Host) => void };
  type Host = {
    classList: { add(value: string): void; remove(value: string): void; contains(value: string): boolean };
    parentElement: Parent | null;
    previousElementSibling: object | null;
    remove(): void;
  };

  const documentElement: Parent = { append(host) { host.parentElement = documentElement; } };
  const profileParent: Parent = {};
  const hostClasses = new Set<string>();
  const host: Host = {
    classList: {
      add(value) { hostClasses.add(value); },
      remove(value) { hostClasses.delete(value); },
      contains(value) { return hostClasses.has(value); },
    },
    parentElement: documentElement,
    previousElementSibling: null,
    remove() { this.parentElement = null; this.previousElementSibling = null; },
  };
  let headingAvailable = false;
  let observerDisconnected = false;
  let retryCleared = false;
  const retryCallbacks: Array<() => void> = [];
  const heading = {
    textContent: 'Henri "Hardisk" G.',
    isConnected: true,
    parentElement: profileParent,
    getBoundingClientRect: () => visibleRect,
    closest: () => null,
    insertAdjacentElement(_position: string, inserted: Host) {
      inserted.parentElement = profileParent;
      inserted.previousElementSibling = this;
      return inserted;
    },
  };
  const context = createContext({
    window: {
      innerHeight: 1080,
      location: { hostname: "www.linkedin.com", pathname: "/in/lehardisk/" },
      getComputedStyle: () => ({ display: "block", visibility: "visible" }),
      setTimeout: () => 1,
      clearTimeout: () => undefined,
      setInterval: (callback: () => void) => { retryCallbacks.push(callback); return 2; },
      clearInterval: () => { retryCleared = true; },
    },
    document: {
      body: {},
      documentElement,
      querySelectorAll(selector: string) {
        if (selector.startsWith('a[href*="/in/')) return [];
        return headingAvailable && selector.includes("h1") ? [heading] : [];
      },
    },
    HTMLElement: class {},
    MutationObserver: class { observe() {} disconnect() { observerDisconnected = true; } },
    testHost: host,
  });
  runInContext(contentSource.slice(0, mountCode), context);
  const stop = runInContext("minalyWatchHostPosition(testHost, \"lehardisk\")", context) as () => void;
  const initiallyFloating = host.classList.contains("minaly-floating");
  headingAvailable = true;
  retryCallbacks[0]?.();
  stop();

  return {
    initiallyFloating,
    attachedAfterRetry: host.parentElement === profileParent && host.previousElementSibling === heading,
    retryCleared,
    observerDisconnected,
  };
}

function extractMessageTime(input: {
  platform: "instagram" | "linkedin";
  pathname: string;
  timestamps?: string[];
  timeDates?: string[];
}): { messageTime: unknown; queriedSelectors: string[] } {
  const mountCode = contentSource.lastIndexOf("\nminalyMount();");
  if (mountCode < 0) throw new Error("The extension content script has no mount entry point.");

  const queriedSelectors: string[] = [];
  const timestampNodes = (input.timestamps ?? []).map((value) => ({ getAttribute: (name: string) => name === "data-timestamp" ? value : null }));
  const timeNodes = (input.timeDates ?? []).map((value) => ({ getAttribute: (name: string) => name === "datetime" ? value : null }));
  const context = createContext({
    window: { location: { pathname: input.pathname } },
    document: {
      querySelectorAll(selector: string) {
        queriedSelectors.push(selector);
        if (selector === "[data-timestamp]") return timestampNodes;
        if (selector === "time[datetime]") return timeNodes;
        return [];
      },
    },
    testPlatform: input.platform,
  });
  runInContext(contentSource.slice(0, mountCode), context);
  return { messageTime: runInContext("minalyVisibleMessageTime(testPlatform)", context), queriedSelectors };
}

describe("CRM extension profile name extraction", () => {
  it("accepts only personal LinkedIn profile routes", () => {
    expect(extractLinkedInPath("/in/jane-doe/")).toEqual({ path: "/in/jane-doe", handle: "jane-doe" });
    expect(extractLinkedInPath("/company/acme/")).toBeNull();
    expect(extractLinkedInPath("/search/results/people/")).toBeNull();
    expect(extractLinkedInPath("/messaging/thread/123/")).toBeNull();
  });

  it("keeps a readable LinkedIn handle and a valid, stable URL path", () => {
    for (const slug of ["frédéric-chaussadas-4b70a757", "fr%C3%A9d%C3%A9ric-chaussadas-4b70a757", "fre\u0301de\u0301ric-chaussadas-4b70a757"]) {
      expect(extractLinkedInPath(`/in/${slug}/`)).toEqual({
        path: "/in/fr%c3%a9d%c3%a9ric-chaussadas-4b70a757",
        handle: "frédéric-chaussadas-4b70a757",
      });
    }
    for (const slug of ["fr%C3", "fr%2Fderic", "fr%3Fderic", "fr%23deric", "fr%00deric", "fr%25C3%25A9deric"]) {
      expect(extractLinkedInPath(`/in/${slug}/`)).toBeNull();
    }
  });

  it.each([
    ["l%E2%80%99iarchitect-agence-conseils-ia-2043bb38b", "l’iarchitect-agence-conseils-ia-2043bb38b", "l%e2%80%99iarchitect-agence-conseils-ia-2043bb38b"],
    ["o%27connor", "o'connor", "o%27connor"],
  ])("recognizes LinkedIn profile %s with an apostrophe", (encoded, readable, canonical) => {
    for (const slug of [encoded, readable]) {
      expect(extractLinkedInPath(`/in/${slug}/`)).toEqual({ path: `/in/${canonical}`, handle: readable });
    }
  });

  it("uses the Instagram profile identity heading when it shows a display name", () => {
    const result = extractVisibleName({
      platform: "instagram",
      handle: "natgeo",
      pathname: "/natgeo/",
      identityHeadings: [fixtureNode("National Geographic")],
    });

    expect(result.name).toBe("National Geographic");
    expect(result.queriedSelectors).toContain("main header h1, main header h2, [role=main] header h1, [role=main] header h2");
  });

  it("uses LinkedIn's profile top-card heading instead of a sign-in prompt that mentions the company", () => {
    const result = extractVisibleName({
      platform: "linkedin",
      handle: "microsoft",
      pathname: "/company/microsoft/",
      identityHeadings: [fixtureNode("Microsoft")],
      globalHeadings: [fixtureNode("Identifiez-vous pour voir qui vous connaissez déjà chez Microsoft")],
    });

    expect(result.name).toBe("Microsoft");
    expect(result.queriedSelectors).toContain('main [data-view-name="profile-top-card"] h1, main .top-card-layout__title, main h1, [role="main"] h1, .pv-text-details__left-panel .text-heading-xlarge, .text-heading-xlarge, h1');
    expect(result.queriedSelectors).not.toContain("h1, h2");
  });

  it("uses the identity heading after skipping a generic profile action in that area", () => {
    const result = extractVisibleName({
      platform: "linkedin",
      handle: "jane-doe",
      pathname: "/in/jane-doe/",
      identityHeadings: [fixtureNode("Voir Profil"), fixtureNode("Jane Doe")],
    });

    expect(result.name).toBe("Jane Doe");
  });

  it("matches the current profile link even with a different encoding and an absolute href", () => {
    const profileLink = {
      ...fixtureNode("Frédéric Chaussadas Voir les vérifications de Frédéric"),
      getAttribute: (name: string) => name === "href" ? "https://www.linkedin.com/in/fr%C3%A9d%C3%A9ric-chaussadas-4b70a757/?trk=profile" : null,
      querySelector: () => null,
    };
    const otherProfileLink = {
      ...profileLink,
      textContent: "Autre personne Voir les vérifications de cette personne",
      getAttribute: () => "/in/frédéric-chaussadas-4b70a757-2/",
    };
    const result = extractVisibleName({
      platform: "linkedin",
      handle: "frédéric-chaussadas-4b70a757",
      pathname: "/in/fr%c3%a9d%c3%a9ric-chaussadas-4b70a757/",
      profileLinks: [otherProfileLink, profileLink],
    });

    expect(result.name).toBe("Frédéric Chaussadas");
    expect(result.queriedSelectors).toContain('a[href*="/in/"]');
  });

  it("reads the LinkedIn verification trigger tied to the accented profile handle", () => {
    const trigger = (name: string, slug: string) => ({
      ...fixtureNode(name),
      getAttribute: (attribute: string) => attribute === "componentkey" ? `ProfileVerificationTriggerRef-${slug}` : "https://www.linkedin.com/",
      querySelector: () => fixtureNode(name),
    });
    expect(extractVisibleName({
      platform: "linkedin",
      handle: "frédéric-chaussadas-4b70a757",
      pathname: "/in/fr%C3%A9d%C3%A9ric-chaussadas-4b70a757/",
      verificationTriggers: [
        trigger("Autre personne", "autre-personne"),
        trigger("Frédéric Chaussadas", "frédéric-chaussadas-4b70a757"),
      ],
    }).name).toBe("Frédéric Chaussadas");
  });

  it("moves the floating launcher beside a LinkedIn name that appears after initial load", () => {
    expect(attachLauncherAfterLateLinkedInHeading()).toEqual({
      initiallyFloating: true,
      attachedAfterRetry: true,
      retryCleared: true,
      observerDisconnected: true,
    });
  });

  it("skips an Instagram profile action next to the visible profile identity", () => {
    const result = extractVisibleName({
      platform: "instagram",
      handle: "natgeo",
      pathname: "/natgeo/",
      identityHeadings: [fixtureNode("Voir Profil"), fixtureNode("National Geographic")],
    });

    expect(result.name).toBe("National Geographic");
  });

  it("falls back to the normalized handle when an Instagram conversation link is a generic action", () => {
    const result = extractVisibleName({
      platform: "instagram",
      handle: "@Drolitoo",
      pathname: "/direct/t/thread-123/",
      preferredElement: fixtureNode("Voir Profil"),
      identityHeadings: [fixtureNode("Other conversation")],
    });

    expect(result.name).toBe("drolitoo");
  });

  it("uses a reliable visible name from a LinkedIn conversation profile link", () => {
    const result = extractVisibleName({
      platform: "linkedin",
      handle: "jane-doe",
      pathname: "/messaging/thread/123/",
      preferredElement: fixtureNode("Jane Doe"),
    });

    expect(result.name).toBe("Jane Doe");
  });

  it("falls back to the LinkedIn handle when a conversation has no reliable identity name", () => {
    const result = extractVisibleName({
      platform: "linkedin",
      handle: "jane-doe",
      pathname: "/messaging/thread/123/",
      identityHeadings: [fixtureNode("Voir Profil")],
    });

    expect(result.name).toBe("jane-doe");
  });

  it("sends a manually corrected display name and matching first and last names", () => {
    expect(correctProfileName({ handle: "claire-handle", displayName: "Claire Martin" })).toMatchObject({
      displayName: "Claire Martin",
      firstName: "Claire",
      lastName: "Martin",
    });
  });

  it("uses the handle if the manually entered name is still a generic action label", () => {
    expect(correctProfileName({ handle: "claire-handle", displayName: "Voir Profil" })).toMatchObject({
      displayName: "claire-handle",
      firstName: "claire-handle",
      lastName: "",
    });
  });

  it("normalizes the platform handle when it is the only visible Instagram identity", () => {
    const result = extractVisibleName({
      platform: "instagram",
      handle: "@NatGeo",
      pathname: "/natgeo/",
      identityHeadings: [fixtureNode("natgeo")],
    });

    expect(result.name).toBe("natgeo");
  });

  it("does not read a post timestamp as a message on a profile page", () => {
    const result = extractMessageTime({
      platform: "instagram",
      pathname: "/claire/",
      timestamps: ["2026-10-06T09:00:00.000Z"],
    });

    expect(result.messageTime).toBeNull();
    expect(result.queriedSelectors).not.toContain("[data-timestamp]");
  });

  it("reads a timestamp from the active Instagram conversation route", () => {
    const result = extractMessageTime({
      platform: "instagram",
      pathname: "/direct/t/thread-123/",
      timestamps: ["2026-10-06T09:00:00.000Z"],
    });

    expect(result.messageTime).toBe("2026-10-06T09:00:00.000Z");
  });
});
