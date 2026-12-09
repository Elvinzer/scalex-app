import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";

import { describe, expect, it } from "vitest";

type FixtureRect = { left: number; right: number; top: number; bottom: number; width: number; height: number };
type FixtureNode = {
  textContent: string;
  parentElement: FixtureNode | null;
  children: FixtureNode[];
  isConnected: boolean;
  rect: FixtureRect;
  attributes: Record<string, string>;
  matches(selector: string): boolean;
  closest(selector: string): FixtureNode | null;
  querySelectorAll(selector: string): FixtureNode[];
  getAttribute(name: string): string | null;
  getBoundingClientRect(): FixtureRect;
  contains(node: FixtureNode): boolean;
};

const contentSource = readFileSync(new URL("./dist/content.js", import.meta.url), "utf8");

function fixtureNode(textContent: string, rect: FixtureRect, attributes: Record<string, string> = {}): FixtureNode {
  return {
    textContent,
    parentElement: null,
    children: [],
    isConnected: true,
    rect,
    attributes,
    matches(selector) {
      return selector.split(", ").some((part) => {
        if (part.startsWith(".")) return this.attributes.class?.split(" ").includes(part.slice(1));
        if (part.startsWith("a[")) return this.attributes.href?.includes("/in/");
        return this.attributes.tagName === part;
      });
    },
    closest(selector) {
      return this.matches(selector) ? this : this.parentElement?.closest(selector) ?? null;
    },
    querySelectorAll(selector) {
      return this.children.flatMap((child) => [
        ...(child.matches(selector) ? [child] : []),
        ...child.querySelectorAll(selector),
      ]);
    },
    getAttribute(name) { return this.attributes[name] ?? null; },
    getBoundingClientRect() { return this.rect; },
    contains(candidate) { return this.children.some((child) => child === candidate || child.contains(candidate)); },
  };
}

function append(parent: FixtureNode, child: FixtureNode): void {
  parent.children.push(child);
  child.parentElement = parent;
}

function detectProfileTarget(pathname: string, root: FixtureNode): unknown {
  const mountCode = contentSource.lastIndexOf("\nminalyMount();");
  if (mountCode < 0) throw new Error("The extension content script has no mount entry point.");
  const body = fixtureNode("", pageRect);
  append(body, root);
  const host = "www.linkedin.com";
  const window = {
    innerHeight: 1080,
    location: { hostname: host, origin: `https://${host}`, pathname, href: `https://${host}${pathname}` },
    getComputedStyle: () => ({ display: "block", visibility: "visible" }),
  };
  const document = {
    body,
    querySelectorAll: (selector: string) => body.querySelectorAll(selector),
  };
  const context = createContext({ window, document, URL });
  runInContext(contentSource.slice(0, mountCode), context);
  return runInContext("minalyProfileUrl()", context);
}

function property(value: unknown, name: string): unknown {
  return value !== null && typeof value === "object" ? Reflect.get(value, name) : undefined;
}

const pageRect = { left: 0, right: 2048, top: 0, bottom: 1080, width: 2048, height: 1080 };

describe("LinkedIn conversation targeting", () => {
  it("resolves the recipient from an open chat on the feed", () => {
    const app = fixtureNode("", pageRect);
    const selfLink = fixtureNode("Cédric Bernard", { left: 80, right: 230, top: 24, bottom: 52, width: 150, height: 28 }, { href: "/in/cedric-bernard/" });
    const chat = fixtureNode("", { left: 1100, right: 1900, top: 350, bottom: 1050, width: 800, height: 700 }, { class: "msg-overlay-conversation-bubble" });
    const header = fixtureNode("", { left: 1110, right: 1890, top: 360, bottom: 425, width: 780, height: 65 }, { class: "msg-overlay-conversation-bubble__title" });
    const recipientLink = fixtureNode("Jules Chenut", { left: 1160, right: 1280, top: 375, bottom: 405, width: 120, height: 30 }, { href: "/in/jules-chenut/" });
    const footer = fixtureNode("", { left: 1110, right: 1890, top: 970, bottom: 1040, width: 780, height: 70 });
    const composer = fixtureNode("", { left: 1120, right: 1880, top: 990, bottom: 1035, width: 760, height: 45 }, { tagName: "textarea", placeholder: "Rédigez un message…" });
    append(app, selfLink);
    append(app, chat);
    append(chat, header);
    append(header, recipientLink);
    append(chat, footer);
    append(footer, composer);

    const result = detectProfileTarget("/feed/", app);

    expect(property(result, "handle")).toBe("jules-chenut");
    expect(property(result, "url")).toBe("https://linkedin.com/in/jules-chenut");
    expect(property(result, "nameElement")).toBe(recipientLink);
    expect(detectProfileTarget("/in/claire-martin/details/about/", app)).toMatchObject({
      handle: "claire-martin",
      url: "https://linkedin.com/in/claire-martin",
    });
  });

  it("resolves the recipient on a full LinkedIn messaging route", () => {
    const conversation = fixtureNode("", pageRect, { class: "msg-thread" });
    const header = fixtureNode("", { left: 400, right: 2048, top: 0, bottom: 70, width: 1648, height: 70 }, { class: "msg-title-bar" });
    const recipientLink = fixtureNode("Jules Chenut", { left: 425, right: 570, top: 18, bottom: 45, width: 145, height: 27 }, { href: "/in/jules-chenut/" });
    const footer = fixtureNode("", { left: 400, right: 2048, top: 990, bottom: 1060, width: 1648, height: 70 });
    const composer = fixtureNode("", { left: 410, right: 2030, top: 1005, bottom: 1050, width: 1620, height: 45 }, { tagName: "textarea", placeholder: "Message" });
    append(conversation, header);
    append(header, recipientLink);
    append(conversation, footer);
    append(footer, composer);

    const result = detectProfileTarget("/messaging/thread/abc/", conversation);

    expect(property(result, "handle")).toBe("jules-chenut");
    expect(property(result, "nameElement")).toBe(recipientLink);
    append(header, fixtureNode("Claire Martin", recipientLink.rect, { href: "/in/claire-martin/" }));
    expect(detectProfileTarget("/messaging/thread/abc/", conversation)).toBeNull();
  });

  it("does not resolve the signed-in profile as the chat recipient when identity is missing", () => {
    const app = fixtureNode("", pageRect);
    const selfLink = fixtureNode("Cédric Bernard", { left: 80, right: 230, top: 24, bottom: 52, width: 150, height: 28 }, { href: "/in/cedric-bernard/" });
    const chat = fixtureNode("", { left: 1100, right: 1900, top: 350, bottom: 1050, width: 800, height: 700 }, { class: "msg-overlay-conversation-bubble" });
    const footer = fixtureNode("", { left: 1110, right: 1890, top: 970, bottom: 1040, width: 780, height: 70 });
    const composer = fixtureNode("", { left: 1120, right: 1880, top: 990, bottom: 1035, width: 760, height: 45 }, { tagName: "textarea", placeholder: "Rédigez un message…" });
    const messageAuthor = fixtureNode("Claire Martin", { left: 1160, right: 1280, top: 550, bottom: 580, width: 120, height: 30 }, { href: "/in/claire-martin/" });
    append(app, selfLink);
    append(app, chat);
    append(chat, messageAuthor);
    append(chat, footer);
    append(footer, composer);

    expect(detectProfileTarget("/feed/", app)).toBeNull();
  });

  it("keeps profile-page targeting unchanged when there is no open chat", () => {
    const result = detectProfileTarget("/in/jules-chenut/", fixtureNode("", pageRect));

    expect(property(result, "handle")).toBe("jules-chenut");
    expect(property(result, "url")).toBe("https://linkedin.com/in/jules-chenut");
  });
});
