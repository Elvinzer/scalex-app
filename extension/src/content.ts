let minalyActiveBusinessId: string | null = null;
let minalyActiveBusinessName: string | null = null;

type MinalyExtensionPlatform = "instagram" | "linkedin";
type MinalyExtensionState = "closed" | "loading" | "session" | "unknown" | "known" | "ambiguous" | "success" | "unavailable" | "connection-error" | "error";
type MinalyMessageTestStatus = "active" | "paused" | null;
type MinalyMessageTestAssignment = {
  id: string;
  testId: string;
  channel: "instagram" | "linkedin";
  variant: "A" | "B";
  messageSnapshot: string;
  status: "active" | "paused" | "ended";
  assignedAt: string;
  copiedAt: string | null;
  sentAt: string | null;
};

type MinalyExtensionProfile = {
  platform: MinalyExtensionPlatform;
  canonicalProfileUrl: string;
  normalizedHandle: string;
  displayName: string;
  firstName: string;
  lastName: string;
  messageOccurredAt: string | null;
  capturedAt: string;
  sourceEventKey: string;
};

type MinalyQualification = {
  offers: Array<{ id: string; name: string }>;
  defaultOfferId: string | null;
  sources: string[];
  stages: string[];
  columns?: Array<{ id: string; name: string | null; role: "sold" | "lost" | null; stage: string | null }>;
  pipelineConfigRevision?: number;
  responsible: { id: string; name: string } | null;
};

type MinalyExtensionLead = {
  id: string;
  displayName: string;
  canonicalProfileUrl: string | null;
  profiles: Array<{ platform: string; canonicalProfileUrl: string | null; normalizedHandle: string; displayName: string | null }>;
  whatsappHref: string | null;
  matchSignals: string[];
  matchScore: number | null;
  stage: string;
  pipelineColumnId?: string | null;
  pipelinePlacementRevision?: number;
  pipelineConfigRevision?: number;
  outcome: string;
  contactState: "new" | "contacted";
  messageOccurredAt: string | null;
  messageTestAssignment: MinalyMessageTestAssignment | null;
  respondedAt: string | null;
  responsibleSetterName: string | null;
  nextAction: { title: string; dueAt: string } | null;
};

type MinalyExtensionResolution =
  | { kind: "unknown"; profile: MinalyExtensionProfile; qualification: MinalyQualification | null }
  | { kind: "known"; lead: MinalyExtensionLead; columns?: MinalyQualification["columns"] }
  | { kind: "ambiguous"; profile: MinalyExtensionProfile; candidates: MinalyExtensionLead[] };

type MinalyCaptureSelection = {
  leadId?: string;
  separateFromCandidates?: boolean;
  displayName?: string;
  firstName?: string;
  lastName?: string;
  offerId?: string | null;
  source?: string;
  stage?: string;
  columnId?: string;
  expectedConfigRevision?: number;
};

type MinalyUpdateInput = {
  leadId: string;
  responseOccurredAt?: string;
  stage?: string;
  columnId?: string;
  expectedColumnId?: string;
  expectedLeadRevision?: number;
  expectedConfigRevision?: number;
  displayName?: string;
  note?: string;
  action?: { category: "prospecting" | "sales" | "appointment"; type: string; title: string; dueAt: string; priority: number };
};

type MinalyExtensionUpdate = {
  latestVersion: string;
  updateUrl: string | null;
  distribution: "web_store" | "pilot_package";
  downloaded: boolean;
};

const minalyReservedInstagramPaths = new Set(["accounts", "explore", "direct", "reels", "p", "stories"]);
const minalyDefaultStages = ["first_message_sent", "conversation_in_progress", "value_content_sent", "call_proposed", "call_booked"];
const minalyDefaultSources = ["instagram", "linkedin", "tiktok", "youtube", "x", "facebook", "email_newsletter", "ads", "bouche_a_oreille", "autre"];
const minalyResolutionCacheTtlMs = 30_000;
const minalyConversationIdentityWaitMs = 2_000;
const minalyMessagePlaceholderPattern = /message|mensaje|mensaj|nachricht|messagg|mensagem|メッセージ|訊息|消息|сообщен/i;
const minalyMessageComposerSelector = 'textarea, [contenteditable="true"], [role="textbox"]';
const minalyLinkedInConversationSelector = ".msg-thread, .msg-overlay-conversation-bubble";

function minalyIsRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function minalySplitName(displayName: string): { firstName: string; lastName: string } {
  const parts = displayName.trim().split(/\s+/).filter(Boolean);
  return { firstName: parts[0] ?? displayName, lastName: parts.slice(1).join(" ") };
}

function minalyLinkedInHandle(segment: string): string | null {
  try {
    const handle = decodeURIComponent(segment).normalize("NFC").toLowerCase();
    return /^[\p{L}\p{M}\p{N}_'’-]+$/u.test(handle) ? handle : null;
  } catch {
    return null;
  }
}

function minalyProfilePath(platform: MinalyExtensionPlatform, rawPath: string): { path: string; handle: string } | null {
  const parts = rawPath.split("/").filter(Boolean);
  if (platform === "instagram") {
    const handle = parts[0]?.toLowerCase();
    if (!handle || minalyReservedInstagramPaths.has(handle)) return null;
    return { path: `/${handle}`, handle };
  }
  const section = parts[0]?.toLowerCase();
  const handle = minalyLinkedInHandle(parts[1] ?? "");
  if (section !== "in" || !handle) return null;
  return { path: `/${section}/${encodeURIComponent(handle).replace(/'/g, "%27").toLowerCase()}`, handle };
}

function minalyProfileAnchorPath(anchor: HTMLAnchorElement, hostname: string, platform: MinalyExtensionPlatform): { path: string; handle: string } | null {
  const href = anchor.getAttribute("href");
  if (!href || (!anchor.textContent?.trim() && !anchor.getAttribute("aria-label"))) return null;
  try {
    const url = new URL(href, window.location.origin);
    const anchorHost = url.hostname.toLowerCase().replace(/^www\./, "");
    if (anchorHost !== hostname) return null;
    return minalyProfilePath(platform, url.pathname);
  } catch {
    return null;
  }
}

function minalyVisibleProfileHref(hostname: string): { path: string; handle: string } | null {
  const selector = 'a[href^="/"], a[href*="instagram.com/"]';
  for (const anchor of Array.from(document.querySelectorAll<HTMLAnchorElement>(selector))) {
    const result = minalyProfileAnchorPath(anchor, hostname, "instagram");
    if (result) return result;
  }
  return null;
}

function minalyIsMessagingRoute(platform: MinalyExtensionPlatform): boolean {
  const pathname = window.location.pathname.toLowerCase();
  return platform === "instagram" ? /^\/direct(?:\/|$)/.test(pathname) : /^\/messaging(?:\/|$)/.test(pathname);
}

function minalyIsVisibleElement(element: HTMLElement): boolean {
  const rect = element.getBoundingClientRect();
  const style = window.getComputedStyle(element);
  return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
}

function minalyHasVisibleMessageComposer(): boolean {
  return Array.from(document.querySelectorAll<HTMLElement>(minalyMessageComposerSelector))
    .some((composer) => minalyIsVisibleElement(composer) && minalyHasMessagePlaceholder(composer));
}

function minalyHasMessagePlaceholder(composer: HTMLElement): boolean {
  const label = [composer.getAttribute("aria-label"), composer.getAttribute("placeholder"), composer.getAttribute("data-placeholder")].filter(Boolean).join(" ");
  return minalyMessagePlaceholderPattern.test(label);
}

function minalyIsConversationSurface(platform: MinalyExtensionPlatform): boolean {
  if (platform === "linkedin" && minalyProfilePath(platform, window.location.pathname)) return false;
  return minalyIsMessagingRoute(platform)
    || minalyHasVisibleMessageComposer();
}

type MinalyConversationProfile = { path: string; handle: string; element: HTMLElement };

function minalyVisibleLinkedInConversationProfile(): MinalyConversationProfile | null {
  if (minalyProfilePath("linkedin", window.location.pathname)) return null;
  const scopeSelector = minalyIsMessagingRoute("linkedin") ? ".msg-thread" : ".msg-overlay-conversation-bubble";
  const profiles = new Map<string, MinalyConversationProfile>();

  for (const scope of Array.from(document.querySelectorAll<HTMLElement>(scopeSelector))) {
    const hasComposer = Array.from(scope.querySelectorAll<HTMLElement>(minalyMessageComposerSelector)).some((composer) =>
      composer.closest(minalyLinkedInConversationSelector) === scope
      && minalyIsVisibleElement(composer)
      && (composer.closest(".msg-form") || minalyHasMessagePlaceholder(composer)),
    );
    if (!hasComposer) continue;

    for (const anchor of Array.from(scope.querySelectorAll<HTMLAnchorElement>('a[href*="/in/"]'))) {
      if (anchor.closest(minalyLinkedInConversationSelector) !== scope || !minalyIsReliableProfileNameElement(anchor)) continue;
      const header = anchor.closest(".msg-title-bar, .msg-overlay-conversation-bubble__title, header");
      if (!anchor.matches(".msg-thread__link-to-profile") && !(header && scope.contains(header))) continue;
      const profile = minalyProfileAnchorPath(anchor, "linkedin.com", "linkedin");
      if (profile && !profiles.has(profile.path)) profiles.set(profile.path, { ...profile, element: anchor });
    }
  }

  // Distinct recipient links can belong to a group or to multiple open chats.
  return profiles.size === 1 ? profiles.values().next().value ?? null : null;
}

function minalyVisibleConversationProfile(platform: MinalyExtensionPlatform): MinalyConversationProfile | null {
  if (platform === "linkedin") return minalyVisibleLinkedInConversationProfile();
  const hostname = window.location.hostname.toLowerCase().replace(/^www\./, "");
  const selector = 'a[href^="/"], a[href*="instagram.com/"]';
  const anchors = Array.from(document.querySelectorAll<HTMLAnchorElement>(selector));
  const composers = Array.from(document.querySelectorAll<HTMLElement>(minalyMessageComposerSelector))
    .filter((composer) => minalyIsVisibleElement(composer) && (minalyIsMessagingRoute(platform) || minalyHasMessagePlaceholder(composer)));

  let best: { path: string; handle: string; element: HTMLElement; score: number } | null = null;
  for (const composer of composers) {
    const composerRect = composer.getBoundingClientRect();
    if (composerRect.width < 80 || composerRect.bottom < window.innerHeight * 0.4) continue;
    let scope = composer.parentElement;
    let depth = 0;
    while (scope && scope !== document.body && depth < 24) {
      const scopedCandidates: Array<{ path: string; handle: string; element: HTMLElement; score: number }> = [];
      for (const anchor of anchors) {
        if (!scope.contains(anchor) || !minalyIsVisibleElement(anchor)) continue;
        const profile = minalyProfileAnchorPath(anchor, hostname, platform);
        if (!profile) continue;
        const anchorRect = anchor.getBoundingClientRect();
        if (anchorRect.bottom > composerRect.top + 24) continue;
        const horizontalGap = Math.max(anchorRect.left - composerRect.right, composerRect.left - anchorRect.right, 0);
        const allowedGap = Math.max(16, Math.min(72, composerRect.width * 0.08));
        if (horizontalGap > allowedGap) continue;

        // Prefer the closest shared panel, then its highest profile link in the composer column.
        scopedCandidates.push({ ...profile, element: anchor, score: depth * 500 + anchorRect.top + horizontalGap * 4 });
      }
      if (scopedCandidates.length > 0) {
        scopedCandidates.sort((left, right) => left.score - right.score);
        const candidate = scopedCandidates[0];
        if (candidate && (!best || candidate.score < best.score)) best = candidate;
        break;
      }
      scope = scope.parentElement;
      depth += 1;
    }
  }
  return best ? { path: best.path, handle: best.handle, element: best.element } : null;
}

function minalyProfileUrl(): { platform: MinalyExtensionPlatform; url: string; handle: string; nameElement?: HTMLElement } | null {
  const hostname = window.location.hostname.toLowerCase().replace(/^www\./, "");
  if (hostname === "instagram.com") {
    const conversation = minalyVisibleConversationProfile("instagram");
    if (conversation) return { platform: "instagram", url: `https://instagram.com${conversation.path}`, handle: conversation.handle, nameElement: conversation.element };
    if (minalyIsConversationSurface("instagram")) return null;
    const result = minalyProfilePath("instagram", window.location.pathname) ?? minalyVisibleProfileHref(hostname);
    return result ? { platform: "instagram", url: `https://instagram.com${result.path}`, handle: result.handle } : null;
  }
  if (hostname === "linkedin.com") {
    const result = minalyProfilePath("linkedin", window.location.pathname);
    if (result) return { platform: "linkedin", url: `https://linkedin.com${result.path}`, handle: result.handle };
    const conversation = minalyVisibleConversationProfile("linkedin");
    return conversation ? { platform: "linkedin", url: `https://linkedin.com${conversation.path}`, handle: conversation.handle, nameElement: conversation.element } : null;
  }
  return null;
}

function minalyNormalizeProfileLabel(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^\p{L}\p{N}@]+/gu, " ").trim();
}

const minalyGenericProfileActionLabels = new Set([
  "voir profil",
  "voir le profil",
  "view profile",
  "view the profile",
  "view this profile",
  "show profile",
  "open profile",
  "ver perfil",
  "ver el perfil",
  "ver o perfil",
  "profil ansehen",
  "profil anzeigen",
  "visualizza profilo",
  "visualizza il profilo",
  "visualizar perfil",
  "profiel bekijken",
  "profiel weergeven",
  "message",
  "send message",
  "envoyer message",
  "envoyer un message",
  "follow",
  "suivre",
  "connect",
  "se connecter",
  "more",
  "plus",
  "options",
  "profile actions",
  "actions du profil",
]);

function minalyIsGenericProfileActionLabel(value: string): boolean {
  const label = minalyNormalizeProfileLabel(value);
  return minalyGenericProfileActionLabels.has(label)
    || /^(?:view|see|open|visit|show|voir|afficher|ouvrir|consulter|acceder|ver|mostrar|abrir|visualizza|visualizar)(?: (?:the|this|el|o|le|la|les|un|une|il))? (?:profile|profil|perfil)(?: .+)?$/.test(label)
    || /^(?:profil|profile|perfil)(?: ansehen| anzeigen| bekijken| weergeven)$/.test(label)
    || /^(?:profile|profil)(?: (?:of|for|de|du|des) .+)?$/.test(label);
}

function minalyIsReliableProfileNameElement(element: HTMLElement): boolean {
  if (!element.isConnected || !minalyIsVisibleElement(element)) return false;
  const text = element.textContent?.trim().replace(/\s+/g, " ") ?? "";
  return Boolean(text && !minalyIsGenericProfileActionLabel(text));
}

function minalyVisibleNameHeading(preferredElement?: HTMLElement): HTMLElement | null {
  if (preferredElement && minalyIsReliableProfileNameElement(preferredElement)) return preferredElement;
  const hostname = window.location.hostname.toLowerCase().replace(/^www\./, "");
  const platform = hostname === "linkedin.com" ? "linkedin" : "instagram";
  if (minalyIsConversationSurface(platform)) return null;

  if (platform === "linkedin") {
    const currentProfile = minalyProfilePath("linkedin", window.location.pathname);
    if (currentProfile) {
      let otherProfileNameVisible = false;
      const verificationKey = "ProfileVerificationTriggerRef-";
      const verificationTriggers = document.querySelectorAll<HTMLAnchorElement>('a[componentkey^="ProfileVerificationTriggerRef-"][aria-haspopup="dialog"]');
      for (const trigger of Array.from(verificationTriggers)) {
        const name = trigger.querySelector<HTMLElement>("h1, h2, [role=heading]");
        if (!name || !minalyIsReliableProfileNameElement(name)) continue;
        const key = trigger.getAttribute("componentkey") ?? "";
        if (minalyLinkedInHandle(key.slice(verificationKey.length)) === currentProfile.handle) return name;
        otherProfileNameVisible = true;
      }
      const nameLinks = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="/in/"]'))
        .filter((anchor) => {
          if (!minalyIsVisibleElement(anchor)) return false;
          const linkedProfile = minalyProfileAnchorPath(anchor, hostname, platform);
          if (!linkedProfile) return false;
          const name = anchor.querySelector<HTMLElement>(".text-heading-xlarge, h1, h2");
          const label = anchor.textContent?.trim().replace(/\s+/g, " ") ?? "";
          const hasVerificationLabel = /voir les vérifications de|see .* verification/i.test(label);
          if (!name && !hasVerificationLabel) return false;
          if (linkedProfile.path === currentProfile.path) return true;
          if (hasVerificationLabel || anchor.querySelector("h1")) otherProfileNameVisible = true;
          return false;
        })
        .sort((left, right) => left.getBoundingClientRect().top - right.getBoundingClientRect().top);
      const firstNameLink = nameLinks[0];
      if (firstNameLink) {
        const name = firstNameLink.querySelector<HTMLElement>(".text-heading-xlarge, h1, h2");
        return name && minalyIsReliableProfileNameElement(name) ? name : firstNameLink;
      }
      if (otherProfileNameVisible) return null;
    }
  }

  const identitySelector = platform === "linkedin"
    ? 'main [data-view-name="profile-top-card"] h1, main .top-card-layout__title, main h1, [role="main"] h1, .pv-text-details__left-panel .text-heading-xlarge, .text-heading-xlarge, h1'
    : "main header h1, main header h2, [role=main] header h1, [role=main] header h2";
  return Array.from(document.querySelectorAll<HTMLElement>(identitySelector)).find(minalyIsReliableProfileNameElement) ?? null;
}

function minalyVisibleName(handle: string, preferredElement?: HTMLElement): string {
  const normalizedHandle = handle.trim().replace(/^@+/, "").toLowerCase();
  const rawText = minalyVisibleNameHeading(preferredElement)?.textContent?.trim().replace(/\s+/g, " ");
  const hostname = window.location.hostname.toLowerCase().replace(/^www\./, "");
  const text = hostname === "linkedin.com" ? rawText?.replace(/\s+(?:Voir les vérifications de|See .* verification).*$/i, "") : rawText;
  if (!text) return normalizedHandle;
  return hostname === "instagram.com" && minalyNormalizeProfileLabel(text) === minalyNormalizeProfileLabel(normalizedHandle)
    ? normalizedHandle
    : text;
}

function minalyVisibleMessageTime(platform: MinalyExtensionPlatform): string | null {
  if (!minalyIsMessagingRoute(platform)) return null;

  for (const node of Array.from(document.querySelectorAll("[data-timestamp]"))) {
    const raw = node.getAttribute("datetime") ?? node.getAttribute("data-timestamp");
    if (!raw) continue;
    const date = new Date(raw);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  for (const node of Array.from(document.querySelectorAll("time[datetime]"))) {
    const raw = node.getAttribute("datetime");
    if (!raw) continue;
    const date = new Date(raw);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  return null;
}

function minalyProfile(detected = minalyProfileUrl()): MinalyExtensionProfile | null {
  if (!detected) return null;
  const displayName = minalyVisibleName(detected.handle, detected.nameElement);
  const names = minalySplitName(displayName);
  const messageOccurredAt = minalyVisibleMessageTime(detected.platform);
  const capturedAt = new Date().toISOString();
  return {
    platform: detected.platform,
    canonicalProfileUrl: detected.url,
    normalizedHandle: detected.handle,
    displayName,
    firstName: names.firstName,
    lastName: names.lastName,
    messageOccurredAt,
    capturedAt,
    sourceEventKey: `extension:${detected.platform}:${detected.url}:${messageOccurredAt ?? "profile"}`,
  };
}

function minalyApiProfile(profile: MinalyExtensionProfile): Record<string, unknown> {
  return { ...profile, profileUrl: profile.canonicalProfileUrl, handle: profile.normalizedHandle };
}

function minalyProfileWithDisplayName(profile: MinalyExtensionProfile, rawDisplayName: string): MinalyExtensionProfile {
  const candidate = rawDisplayName.trim().replace(/\s+/g, " ");
  const displayName = candidate && !minalyIsGenericProfileActionLabel(candidate) ? candidate : profile.normalizedHandle;
  const names = minalySplitName(displayName);
  return { ...profile, displayName, firstName: names.firstName, lastName: names.lastName };
}

async function minalyRequest(path: string, payload: unknown): Promise<{ status: number; body: unknown }> {
  try {
    const result: unknown = await chrome.runtime.sendMessage({ type: "minaly-api-request", path, payload });
    if (!minalyIsRecord(result) || typeof result.status !== "number") return { status: 503, body: null };
    if (typeof result.businessId === "string" && /^[0-9a-f-]{36}$/i.test(result.businessId)) minalyActiveBusinessId = result.businessId;
    if (typeof result.businessName === "string" && result.businessName.trim()) minalyActiveBusinessName = result.businessName.trim().slice(0, 200);
    return { status: result.status, body: result.body ?? null };
  } catch {
    return { status: 503, body: { error: "network_error" } };
  }
}

function minalyReadUpdate(value: unknown): MinalyExtensionUpdate | null {
  if (!minalyIsRecord(value) || typeof value.latestVersion !== "string" || !/^(?:\d{1,4})(?:\.\d{1,4}){0,3}$/.test(value.latestVersion)) return null;
  const distribution = value.distribution === "web_store" || value.distribution === "pilot_package" ? value.distribution : null;
  const downloaded = value.downloaded === true;
  const updateUrl = typeof value.updateUrl === "string" && value.updateUrl.length > 0 ? value.updateUrl : null;
  if (!distribution || (!downloaded && !updateUrl)) return null;
  return { latestVersion: value.latestVersion, updateUrl, distribution, downloaded };
}

async function minalyCheckUpdate(): Promise<MinalyExtensionUpdate | null> {
  try {
    const result: unknown = await chrome.runtime.sendMessage({ type: "minaly-check-update" });
    if (!minalyIsRecord(result) || result.ok !== true) return null;
    return minalyReadUpdate(result.update);
  } catch {
    return null;
  }
}

function minalyApiErrorMessage(body: unknown): string {
  const code = minalyIsRecord(body) && typeof body.error === "string" ? body.error : null;
  if (code === "extension_not_configured") return "L’extension n’est pas encore configurée côté serveur.";
  if (code === "network_error") return "Minaly n’a pas pu contacter le CRM. Vérifie ta connexion puis réessaie.";
  if (code === "rate_limited") return "Trop de tentatives rapprochées. Attends quelques secondes puis réessaie.";
  return "Impossible de joindre le CRM pour le moment.";
}

function minalyIsConnectionError(status: number, body: unknown): boolean {
  return status === 503 && (!minalyIsRecord(body) || body.error === "network_error");
}

function minalyReadQualification(value: unknown): MinalyQualification | null {
  if (!minalyIsRecord(value)) return null;
  const offers = Array.isArray(value.offers) ? value.offers.flatMap((item) => minalyIsRecord(item) && typeof item.id === "string" && typeof item.name === "string" ? [{ id: item.id, name: item.name }] : []) : [];
  const defaultOfferId = typeof value.defaultOfferId === "string" && offers.some((offer) => offer.id === value.defaultOfferId) ? value.defaultOfferId : offers.length === 1 ? offers[0].id : null;
  const sources = Array.isArray(value.sources) ? value.sources.filter((item): item is string => typeof item === "string") : minalyDefaultSources;
  const stages = Array.isArray(value.stages) ? value.stages.filter((item): item is string => typeof item === "string") : minalyDefaultStages;
  const columns = Array.isArray(value.columns) ? value.columns.flatMap((item): NonNullable<MinalyQualification["columns"]> => {
    if (!minalyIsRecord(item) || typeof item.id !== "string") return [];
    const role: "sold" | "lost" | null = item.role === "sold" || item.role === "lost" ? item.role : null;
    return [{
      id: item.id,
      name: typeof item.name === "string" ? item.name : null,
      role,
      stage: typeof item.stage === "string" ? item.stage : null,
    }];
  }) : undefined;
  const responsible = minalyIsRecord(value.responsible) && typeof value.responsible.id === "string" && typeof value.responsible.name === "string" ? { id: value.responsible.id, name: value.responsible.name } : null;
  return { offers, defaultOfferId, sources, stages, columns, pipelineConfigRevision: typeof value.pipelineConfigRevision === "number" ? value.pipelineConfigRevision : undefined, responsible };
}

function minalyReadMessageTestAssignment(value: unknown): MinalyMessageTestAssignment | null {
  if (!minalyIsRecord(value)
    || typeof value.id !== "string"
    || typeof value.testId !== "string"
    || (value.channel !== "instagram" && value.channel !== "linkedin")
    || (value.variant !== "A" && value.variant !== "B")
    || typeof value.messageSnapshot !== "string"
    || (value.status !== "active" && value.status !== "paused" && value.status !== "ended")
    || typeof value.assignedAt !== "string") return null;
  return {
    id: value.id,
    testId: value.testId,
    channel: value.channel,
    variant: value.variant,
    messageSnapshot: value.messageSnapshot,
    status: value.status,
    assignedAt: value.assignedAt,
    copiedAt: typeof value.copiedAt === "string" ? value.copiedAt : null,
    sentAt: typeof value.sentAt === "string" ? value.sentAt : null,
  };
}

function minalyReadLead(value: unknown, fallbackMessageTestAssignment?: unknown): MinalyExtensionLead | null {
  if (!minalyIsRecord(value) || typeof value.id !== "string" || typeof value.displayName !== "string" || typeof value.stage !== "string" || typeof value.outcome !== "string") return null;
  const nextAction = minalyIsRecord(value.nextAction) && typeof value.nextAction.title === "string" && typeof value.nextAction.dueAt === "string" ? { title: value.nextAction.title, dueAt: value.nextAction.dueAt } : null;
  const profiles = Array.isArray(value.profiles) ? value.profiles.flatMap((item) => {
    if (!minalyIsRecord(item) || typeof item.platform !== "string" || typeof item.normalizedHandle !== "string") return [];
    const handle = item.platform === "linkedin" ? minalyLinkedInHandle(item.normalizedHandle) ?? item.normalizedHandle : item.normalizedHandle;
    const name = typeof item.displayName === "string" ? item.displayName : null;
    return [{ platform: item.platform, canonicalProfileUrl: typeof item.canonicalProfileUrl === "string" ? item.canonicalProfileUrl : null, normalizedHandle: handle, displayName: name?.toLowerCase() === item.normalizedHandle.toLowerCase() && name.includes("%") ? handle : name }];
  }) : [];
  const displayName = value.displayName.includes("%") ? minalyLinkedInHandle(value.displayName) : null;
  const isEncodedLinkedInName = displayName !== null && (
    (value.platform === "linkedin" && typeof value.normalizedHandle === "string" && minalyLinkedInHandle(value.normalizedHandle) === displayName)
    || profiles.some((profile) => profile.platform === "linkedin" && profile.normalizedHandle === displayName)
  );
  const matchSignals = Array.isArray(value.matchSignals) ? value.matchSignals.filter((item): item is string => typeof item === "string") : [];
  const messageTestAssignment = minalyReadMessageTestAssignment(value.messageTestAssignment) ?? minalyReadMessageTestAssignment(fallbackMessageTestAssignment);
  return { id: value.id, displayName: isEncodedLinkedInName ? displayName : value.displayName, canonicalProfileUrl: typeof value.canonicalProfileUrl === "string" ? value.canonicalProfileUrl : null, profiles, whatsappHref: typeof value.whatsappHref === "string" ? value.whatsappHref : null, matchSignals, matchScore: typeof value.matchScore === "number" ? value.matchScore : null, stage: value.stage, pipelineColumnId: typeof value.pipelineColumnId === "string" ? value.pipelineColumnId : null, pipelinePlacementRevision: typeof value.pipelinePlacementRevision === "number" ? value.pipelinePlacementRevision : undefined, pipelineConfigRevision: typeof value.pipelineConfigRevision === "number" ? value.pipelineConfigRevision : undefined, outcome: value.outcome, contactState: value.contactState === "contacted" ? "contacted" : "new", messageOccurredAt: typeof value.messageOccurredAt === "string" ? value.messageOccurredAt : null, messageTestAssignment, respondedAt: typeof value.respondedAt === "string" ? value.respondedAt : null, responsibleSetterName: typeof value.responsibleSetterName === "string" ? value.responsibleSetterName : null, nextAction };
}

function minalyReadCrmUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase();
    const isMinalyHost = hostname === "minaly.io" || hostname.endsWith(".minaly.io");
    const isPreviewHost = hostname.endsWith(".vercel.app");
    const isLocalHost = hostname === "localhost" || hostname === "127.0.0.1";
    const isAllowedProtocol = url.protocol === "https:" || (url.protocol === "http:" && isLocalHost);
    return isAllowedProtocol && (isMinalyHost || isPreviewHost || isLocalHost) && !url.username && !url.password ? url.origin : null;
  } catch {
    return null;
  }
}

function minalyReadResolution(body: unknown): { resolution: MinalyExtensionResolution; qualification: MinalyQualification | null; accountId: string | null; crmUrl: string | null; messageTestStatus: MinalyMessageTestStatus } | null {
  if (!minalyIsRecord(body)) return null;
  const data = minalyIsRecord(body.data) ? body.data : body;
  const raw = minalyIsRecord(body.resolution) ? body.resolution : data;
  const crmUrl = minalyReadCrmUrl(data.crmUrl ?? body.crmUrl);
  const messageTestStatus = data.messageTestStatus === "active" || data.messageTestStatus === "paused" ? data.messageTestStatus : null;
  const kind = raw.kind ?? raw.state;
  if (kind === "unknown" && minalyIsRecord(raw.profile)) {
    const profile = raw.profile;
    const parsedProfile: MinalyExtensionProfile = {
      platform: profile.platform === "linkedin" ? "linkedin" : "instagram",
      canonicalProfileUrl: typeof profile.canonicalProfileUrl === "string" ? profile.canonicalProfileUrl : "",
      normalizedHandle: typeof profile.normalizedHandle === "string" ? profile.normalizedHandle : "",
      displayName: typeof profile.displayName === "string" ? profile.displayName : "",
      firstName: typeof profile.firstName === "string" ? profile.firstName : "",
      lastName: typeof profile.lastName === "string" ? profile.lastName : "",
      messageOccurredAt: typeof profile.messageOccurredAt === "string" ? profile.messageOccurredAt : null,
      capturedAt: typeof profile.capturedAt === "string" ? profile.capturedAt : new Date().toISOString(),
      sourceEventKey: typeof profile.sourceEventKey === "string" ? profile.sourceEventKey : "",
    };
    const qualification = minalyReadQualification(data.qualification);
    return { resolution: { kind: "unknown", profile: parsedProfile, qualification }, qualification, accountId: typeof data.accountId === "string" ? data.accountId : typeof body.accountId === "string" ? body.accountId : null, crmUrl, messageTestStatus };
  }
  if (kind === "known") {
    const lead = minalyReadLead(raw.lead);
    const pipeline = minalyReadQualification({ columns: data.pipelineColumns })?.columns;
    return lead ? { resolution: { kind: "known", lead, columns: pipeline }, qualification: null, accountId: typeof data.accountId === "string" ? data.accountId : typeof body.accountId === "string" ? body.accountId : null, crmUrl, messageTestStatus } : null;
  }
  if (kind === "ambiguous" && minalyIsRecord(raw.profile) && Array.isArray(raw.candidates)) {
    const candidates = raw.candidates.flatMap((candidate) => {
      const lead = minalyReadLead(candidate);
      return lead ? [lead] : [];
    });
    const profile = minalyProfile();
    return profile ? { resolution: { kind: "ambiguous", profile, candidates }, qualification: null, accountId: typeof data.accountId === "string" ? data.accountId : typeof body.accountId === "string" ? body.accountId : null, crmUrl, messageTestStatus } : null;
  }
  return null;
}

function minalyStageLabel(stage: string): string {
  return ({ first_message_sent: "1er message envoyé", conversation_in_progress: "Conversation en cours", value_content_sent: "Contenu de valeur envoyé", call_proposed: "Appel proposé", call_booked: "Appel booké" } as Record<string, string>)[stage] ?? stage;
}

function minalyStageSelect(currentStage: string, columns?: MinalyQualification["columns"]): HTMLSelectElement {
  const select = document.createElement("select");
  select.className = "minaly-field";
  const options = columns?.length ? columns.map((column) => ({ id: column.id, label: column.name ?? (column.stage ? minalyStageLabel(column.stage) : column.id), role: column.role })) : minalyDefaultStages.map((stage) => ({ id: stage, label: minalyStageLabel(stage), role: null }));
  for (const item of options) {
    const option = minalyElement("option", item.role ? `${item.label} · ${item.role === "sold" ? "Deal gagné" : "Deal perdu"}` : item.label);
    option.value = item.id;
    option.selected = item.id === currentStage;
    select.append(option);
  }
  return select;
}

function minalyStageUpdateControls(
  lead: MinalyExtensionLead,
  onUpdate: (input: MinalyUpdateInput) => void,
  columns?: MinalyQualification["columns"],
  crmUrl?: string | null,
): [HTMLLabelElement, HTMLButtonElement] {
  const currentColumnId = lead.pipelineColumnId ?? lead.stage;
  const stage = minalyStageSelect(currentColumnId, columns);
  const save = minalyButton("Enregistrer les changements", "minaly-primary");
  save.addEventListener("click", () => {
    const selected = columns?.find((column) => column.id === stage.value);
    if (stage.value !== currentColumnId && selected?.role) {
      minalyLeadLink(lead.id, crmUrl ?? null)?.click();
      return;
    }
    onUpdate({
      leadId: lead.id,
      ...(stage.value !== currentColumnId
        ? selected ? {
          columnId: stage.value,
          expectedColumnId: currentColumnId,
          ...(lead.pipelinePlacementRevision !== undefined ? { expectedLeadRevision: lead.pipelinePlacementRevision } : {}),
          ...(lead.pipelineConfigRevision !== undefined ? { expectedConfigRevision: lead.pipelineConfigRevision } : {}),
        } : { stage: stage.value }
        : {}),
    });
  });
  return [minalyLabeledField(stage, "Étape"), save];
}

function minalyStageImpliesResponse(stage: string): boolean {
  return minalyDefaultStages.indexOf(stage) > minalyDefaultStages.indexOf("first_message_sent");
}

function minalyOutcomeLabel(outcome: string): string {
  return ({ none: "En cours", no_show: "No-show", lost: "Perdu", sold: "Vendu" } as Record<string, string>)[outcome] ?? outcome;
}

function minalyFormatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat(document.documentElement.lang || "fr-FR", { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function minalyPlatformLabel(platform: MinalyExtensionPlatform): string {
  return platform === "linkedin" ? "LinkedIn" : "Instagram";
}

function minalySourceLabel(source: string): string {
  return ({ instagram: "Instagram", linkedin: "LinkedIn", tiktok: "TikTok", youtube: "YouTube", x: "X", facebook: "Facebook", email_newsletter: "Newsletter", ads: "Publicité", bouche_a_oreille: "Bouche-à-oreille", autre: "Autre" } as Record<string, string>)[source] ?? source;
}

function minalyInitials(name: string): string {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
  return initials || "L";
}

function minalyIcon(name: "check" | "close" | "external" | "lock" | "refresh"): SVGSVGElement {
  const paths = { check: "M5 12.5 9.5 17 19 7", close: "M6 6 18 18M18 6 6 18", external: "M14 5h5v5M19 5 11 13M17 13v5H5V6h5", lock: "M7 10V8a5 5 0 0 1 10 0v2M6 10h12v9H6z", refresh: "M20 11a8 8 0 1 0 2 5M20 5v6h-6" } as const;
  const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("aria-hidden", "true");
  icon.setAttribute("focusable", "false");
  icon.classList.add("minaly-icon");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", paths[name]);
  icon.append(path);
  return icon;
}

function minalyButton(label: string, className: "minaly-primary" | "minaly-secondary"): HTMLButtonElement {
  const button = minalyElement("button", label);
  button.type = "button";
  button.className = className;
  return button;
}

function minalyLabeledField(control: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, labelText: string): HTMLLabelElement {
  const label = document.createElement("label");
  label.className = "minaly-field-label";
  const text = minalyElement("span", labelText);
  text.className = "minaly-label-text";
  label.append(text, control);
  return label;
}

function minalyDetail(labelText: string, valueText: string, noteText?: string): HTMLDivElement {
  const detail = document.createElement("div");
  detail.className = "minaly-detail";
  const label = minalyElement("span", labelText);
  label.className = "minaly-detail-label";
  const value = minalyElement("strong", valueText);
  detail.append(label, value);
  if (noteText) {
    const note = minalyElement("small", noteText);
    note.className = "minaly-detail-note";
    detail.append(note);
  }
  return detail;
}

function minalyStatusBlock(eyebrow: string, title: string, description: string, statusClass: string): HTMLDivElement {
  const block = document.createElement("div");
  block.className = `minaly-status-block ${statusClass}`;
  const eyebrowNode = minalyElement("span", eyebrow);
  eyebrowNode.className = "minaly-eyebrow";
  const titleNode = minalyElement("h2", title);
  const descriptionNode = minalyElement("p", description);
  block.append(eyebrowNode, titleNode, descriptionNode);
  return block;
}

function minalyProfileCard(displayName: string, secondary: string, profileUrl: string | null = null): HTMLDivElement {
  const card = document.createElement("div");
  card.className = "minaly-profile-card";
  const avatar = minalyElement("span", minalyInitials(displayName));
  avatar.className = "minaly-avatar";
  const identity = document.createElement("div");
  identity.className = "minaly-profile-identity";
  identity.append(minalyElement("strong", displayName), minalyElement("span", secondary));
  card.append(avatar, identity);
  const profileLink = minalyProfileLink(profileUrl);
  if (profileLink) card.append(profileLink);
  return card;
}

function minalyProfileUrlLabel(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.hostname.replace(/^www\./, "") !== "linkedin.com") return url;
    const profile = minalyProfilePath("linkedin", parsed.pathname);
    if (!profile) return url;
    const path = parsed.pathname.replace(/^\/in\/[^/]+/i, () => `/in/${profile.handle}`);
    return `${parsed.origin}${path}${parsed.search}${parsed.hash}`;
  } catch {
    return url;
  }
}

function minalyProfileLink(url: string | null, label = "Ouvrir le profil"): HTMLAnchorElement | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname.toLowerCase().replace(/^www\./, "");
    const allowedHosts = new Set(["instagram.com", "linkedin.com", "tiktok.com", "youtube.com", "x.com", "facebook.com"]);
    if ((parsed.protocol !== "https:" && parsed.protocol !== "http:") || !allowedHosts.has(hostname)) return null;
  } catch {
    return null;
  }
  const link = document.createElement("a");
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.className = "minaly-profile-link";
  link.title = minalyProfileUrlLabel(url);
  link.append(minalyElement("span", label), minalyIcon("external"));
  return link;
}

function minalyWhatsappLink(url: string | null): HTMLAnchorElement | null {
  if (!url || !/^https:\/\/wa\.me\/[1-9]\d{6,14}$/.test(url)) return null;
  const link = document.createElement("a");
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.className = "minaly-profile-link";
  link.title = url;
  link.append(minalyElement("span", "Ouvrir WhatsApp"), minalyIcon("external"));
  return link;
}

function minalyLeadProfiles(lead: MinalyExtensionLead): HTMLDivElement | null {
  if (lead.profiles.length === 0 && !lead.whatsappHref) return null;
  const wrapper = document.createElement("div");
  wrapper.className = "minaly-profile-links";
  for (const profile of lead.profiles) {
    const link = minalyProfileLink(profile.canonicalProfileUrl, `${profile.platform} · Ouvrir le profil`);
    if (link) wrapper.append(link);
  }
  const whatsapp = minalyWhatsappLink(lead.whatsappHref);
  if (whatsapp) wrapper.append(whatsapp);
  return wrapper.childElementCount > 0 ? wrapper : null;
}

function minalyLeadLink(leadId: string, crmUrl: string | null): HTMLAnchorElement | null {
  const origin = minalyReadCrmUrl(crmUrl);
  if (!origin) return null;
  const link = document.createElement("a");
  link.href = new URL((minalyActiveBusinessId ? "/b/" + minalyActiveBusinessId : "") + "/crm/leads/" + encodeURIComponent(leadId), origin).toString();
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.className = "minaly-secondary minaly-link";
  link.append(minalyElement("span", "Ouvrir la fiche lead"), minalyIcon("external"));
  return link;
}

function minalyCallout(eyebrow: string, text: string, className: string): HTMLDivElement {
  const callout = document.createElement("div");
  callout.className = `minaly-callout ${className}`;
  const label = minalyElement("strong", eyebrow);
  const content = minalyElement("p", text);
  callout.append(label, content);
  return callout;
}

function minalyUpdateCallout(update: MinalyExtensionUpdate, onApplyUpdate: () => void): HTMLDivElement {
  const description = update.downloaded
    ? `La version ${update.latestVersion} est prête. Recharge l’extension quand ta capture est terminée.`
    : `La version ${update.latestVersion} est disponible. Ouvre le lien pour la télécharger.`;
  const callout = minalyCallout("MISE À JOUR DISPONIBLE", description, "minaly-callout-neutral");
  callout.setAttribute("role", "status");
  const action = minalyButton(update.downloaded ? "Redémarrer et mettre à jour" : "Voir la mise à jour", "minaly-secondary");
  action.prepend(minalyIcon(update.downloaded ? "refresh" : "external"));
  action.addEventListener("click", onApplyUpdate);
  callout.append(action);
  return callout;
}

function minalyBuildPanel(
  shadow: ShadowRoot,
  state: MinalyExtensionState,
  resolution: MinalyExtensionResolution | null,
  profile: MinalyExtensionProfile | null,
  message: string | null,
  messageTestStatus: MinalyMessageTestStatus,
  successLeadUrl: string | null,
  crmUrl: string | null,
  extensionUpdate: MinalyExtensionUpdate | null,
  manualSearchCandidates: MinalyExtensionLead[] | null,
  captureDraft: MinalyCaptureSelection | null,
  onClose: () => void,
  onOpenAuth: () => void,
  onRetry: () => void,
  onCapture: (selection: MinalyCaptureSelection) => void,
  onUpdate: (input: MinalyUpdateInput) => void,
  onSearch: (query: string) => void,
  onApplyUpdate: () => void,
  onCopyMessage: (assignmentId: string, text: string) => void,
): void {
  const panel = shadow.querySelector(".minaly-panel");
  if (!(panel instanceof HTMLElement)) return;
  panel.replaceChildren();
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "false");
  panel.setAttribute("aria-labelledby", "minaly-panel-title");

  const header = document.createElement("header");
  header.className = "minaly-header";
  const brand = document.createElement("div");
  brand.className = "minaly-brand";
  const mark = minalyElement("span", "m");
  mark.className = "minaly-mark";
  const brandCopy = document.createElement("div");
  brandCopy.className = "minaly-brand-copy";
  const title = minalyElement("strong", "Minaly CRM");
  title.id = "minaly-panel-title";
  const businessLabel = minalyActiveBusinessName ? document.createElement("button") : minalyElement("span", "Capture depuis ton profil");
  if (businessLabel instanceof HTMLButtonElement) {
    businessLabel.type = "button";
    businessLabel.className = "minaly-business-switch";
    businessLabel.textContent = minalyActiveBusinessName;
    businessLabel.append(minalyIcon("refresh"));
    businessLabel.addEventListener("click", onOpenAuth);
  }
  businessLabel.title = minalyActiveBusinessName ?? "";
  brandCopy.append(title, businessLabel);
  brand.append(mark, brandCopy);
  const close = document.createElement("button");
  close.type = "button";
  close.className = "minaly-close";
  close.setAttribute("aria-label", "Fermer");
  close.append(minalyIcon("close"));
  let closeHandled = false;
  const handleClose = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    if (closeHandled) return;
    closeHandled = true;
    onClose();
  };
  close.addEventListener("pointerdown", handleClose, { capture: true });
  close.addEventListener("click", handleClose, { capture: true });
  header.append(brand, close);

  const body = document.createElement("div");
  body.className = "minaly-body";
  body.setAttribute("aria-live", "polite");
  panel.append(header, body);

  if (extensionUpdate && state !== "loading") body.append(minalyUpdateCallout(extensionUpdate, onApplyUpdate));

  if (state === "loading") {
    body.append(minalyStatusBlock("VÉRIFICATION", "Analyse du profil", "Je vérifie s’il existe déjà dans ton CRM.", "minaly-status-loading"));
    const progress = document.createElement("div");
    progress.className = "minaly-progress";
    progress.append(document.createElement("span"), document.createElement("span"), document.createElement("span"));
    body.append(progress);
    return;
  }

  if (state === "session") {
    const status = minalyStatusBlock("CONNEXION REQUISE", "Connecte-toi à Minaly", "La capture utilisera ton compte et attribuera le lead à ton identité.", "minaly-status-session");
    status.prepend(minalyIcon("lock"));
    body.append(status);
    const login = minalyButton("Se connecter à Minaly", "minaly-primary");
    login.addEventListener("click", onOpenAuth);
    const retry = minalyButton("J’ai terminé, vérifier", "minaly-secondary");
    retry.addEventListener("click", onRetry);
    body.append(login, retry, minalyElement("p", "La connexion s’ouvre dans un nouvel onglet."));
    body.lastElementChild?.classList.add("minaly-helper");
    return;
  }

  if (state === "unavailable") {
    body.append(minalyStatusBlock("CRM INDISPONIBLE", "Le CRM n’est pas accessible", "Vérifie que le module CRM est activé pour ce compte Minaly.", "minaly-status-error"));
    const retry = minalyButton("Réessayer", "minaly-secondary");
    retry.prepend(minalyIcon("refresh"));
    retry.addEventListener("click", onRetry);
    body.append(retry);
    return;
  }

  if (state === "connection-error") {
    body.append(minalyStatusBlock("ERREUR DE CONNEXION", "Connexion impossible", message ?? "Minaly n’a pas pu contacter le CRM.", "minaly-status-error"));
    const retry = minalyButton("Réessayer", "minaly-secondary");
    retry.prepend(minalyIcon("refresh"));
    retry.addEventListener("click", onRetry);
    body.append(retry);
    return;
  }

  if (state === "error") {
    body.append(minalyStatusBlock("UNE ERREUR EST SURVENUE", "Profil non vérifié", message ?? "Impossible de lire ce profil pour le moment.", "minaly-status-error"));
    const retry = minalyButton("Réessayer", "minaly-secondary");
    retry.prepend(minalyIcon("refresh"));
    retry.addEventListener("click", onRetry);
    body.append(retry);
    return;
  }

  if (state === "known" && profile && resolution?.kind === "known" && resolution.lead.messageTestAssignment) {
    const lead = resolution.lead;
    const assignment = lead.messageTestAssignment;
    if (!assignment) return;
    body.append(minalyProfileCard(lead.displayName, `@${profile.normalizedHandle} · ${minalyPlatformLabel(profile.platform)}`, profile.canonicalProfileUrl));
    if (message === "Modification enregistrée.") {
      body.append(minalyStatusBlock("MODIFICATION ENREGISTRÉE", message, minalyStageLabel(lead.stage), "minaly-status-success"));
    } else if (message) {
      body.append(minalyCallout("ACTION REQUISE", message, "minaly-callout-warning"));
    }
    body.append(minalyCallout("VARIANTE ATTRIBUÉE", `Variante ${assignment.variant}`, "minaly-callout-known"));
    if (assignment.copiedAt) {
      body.append(minalyStatusBlock("COPIE COMPTABILISÉE", "Copie comptabilisée", `${minalyFormatDate(assignment.copiedAt)} · Variante ${assignment.variant}`, "minaly-status-success"));
      body.append(minalyElement("p", "Les réponses seront suivies pendant 7 jours."));
    } else if (assignment.sentAt) {
      body.append(minalyStatusBlock("ENVOI ENREGISTRÉ", "Envoi enregistré", `${minalyFormatDate(assignment.sentAt)} · Variante ${assignment.variant}`, "minaly-status-success"));
      body.append(minalyElement("p", "Les réponses seront suivies pendant 7 jours."));
    } else if (assignment.status === "ended") {
      body.append(minalyStatusBlock("HISTORIQUE", "Test terminé", "Cette variante reste dans l’historique. Le message n’a pas été confirmé et ne peut plus être copié.", "minaly-status-session"));
      const preview = minalyElement("div", assignment.messageSnapshot);
      preview.className = "minaly-context";
      body.append(preview);
    } else if (lead.contactState === "contacted" || lead.messageOccurredAt) {
      body.append(minalyStatusBlock("DÉJÀ CONTACTÉ", "Envoi non disponible", "Un premier message a déjà été enregistré hors de ce test. Cette variante ne peut pas être copiée ni comptabilisée.", "minaly-status-session"));
      const preview = minalyElement("div", assignment.messageSnapshot);
      preview.className = "minaly-context";
      body.append(preview);
    } else {
      body.append(minalyElement("h2", `Message — Variante ${assignment.variant}`));
      const preview = minalyElement("div", assignment.messageSnapshot);
      preview.className = "minaly-context";
      body.append(preview, minalyElement("p", `${assignment.messageSnapshot.length} caractères`));
      if (assignment.status === "paused") {
        body.append(minalyCallout("TEST EN PAUSE", "Cette variante reste disponible pour les leads déjà attribués.", "minaly-callout-warning"));
      }
      const copy = minalyButton("Copier le message", "minaly-primary");
      copy.addEventListener("click", () => onCopyMessage(assignment.id, assignment.messageSnapshot));
      body.append(copy);
    }
    body.append(...minalyStageUpdateControls(lead, onUpdate, resolution?.kind === "known" ? resolution.columns : undefined, crmUrl));
    const leadLink = minalyLeadLink(lead.id, crmUrl);
    if (leadLink) body.append(leadLink);
    return;
  }

  if (state === "success") {
    const status = minalyStatusBlock("CAPTURE TERMINÉE", "Lead enregistré", message ?? "Le lead est maintenant dans ton CRM.", "minaly-status-success");
    status.prepend(minalyIcon("check"));
    body.append(status);
    if (successLeadUrl) {
      const link = document.createElement("a");
      link.href = successLeadUrl;
      link.target = "_blank";
      link.rel = "noreferrer";
      link.className = "minaly-secondary minaly-link";
      link.append(minalyElement("span", "Ouvrir la fiche lead"), minalyIcon("external"));
      body.append(link);
    }
    return;
  }

  if (!resolution || !profile) return;

  const candidateCards = (candidates: MinalyExtensionLead[]): HTMLDivElement => {
    const cards = document.createElement("div");
    cards.className = "minaly-candidates";
    for (const candidate of candidates) {
      const candidateCard = document.createElement("div");
      candidateCard.className = "minaly-candidate-card";
      const choose = document.createElement("button");
      choose.type = "button";
      choose.className = "minaly-candidate";
      const candidateIdentity = document.createElement("span");
      candidateIdentity.className = "minaly-candidate-identity";
      const signalText = candidate.matchSignals.length > 0 ? ` · ${candidate.matchSignals.join(", ")}` : "";
      candidateIdentity.append(minalyElement("strong", candidate.displayName), minalyElement("span", `${minalyStageLabel(candidate.stage)} · ${minalyOutcomeLabel(candidate.outcome)}${signalText}`));
      const candidateMeta = minalyElement("span", candidate.responsibleSetterName ?? "Non assigné");
      candidateMeta.className = "minaly-candidate-meta";
      choose.append(candidateIdentity, candidateMeta);
      choose.addEventListener("click", () => onCapture({ leadId: candidate.id }));
      candidateCard.append(choose);
      const leadLink = minalyLeadLink(candidate.id, crmUrl);
      if (leadLink) candidateCard.append(leadLink);
      const profileLinks = minalyLeadProfiles(candidate);
      if (profileLinks) candidateCard.append(profileLinks);
      cards.append(candidateCard);
    }
    return cards;
  };

  const manualSearch = document.createElement("div");
  manualSearch.className = "minaly-manual-search";
  const manualSearchLabel = minalyElement("span", "Rechercher une fiche existante");
  manualSearchLabel.className = "minaly-section-title";
  const manualSearchRow = document.createElement("div");
  manualSearchRow.className = "minaly-search-row";
  const manualSearchInput = document.createElement("input");
  manualSearchInput.className = "minaly-field";
  manualSearchInput.placeholder = "Nom, pseudo, email ou téléphone";
  manualSearchInput.value = profile.displayName;
  const manualSearchButton = minalyButton("Rechercher", "minaly-secondary");
  manualSearchButton.addEventListener("click", () => onSearch(manualSearchInput.value.trim()));
  manualSearchRow.append(manualSearchInput, manualSearchButton);
  manualSearch.append(manualSearchLabel, manualSearchRow);
  if (manualSearchCandidates) {
    manualSearch.append(manualSearchCandidates.length > 0 ? candidateCards(manualSearchCandidates) : minalyCallout("AUCUNE CORRESPONDANCE", "Aucune fiche ne correspond dans ton compte.", "minaly-callout-neutral"));
  }

  if (resolution.kind === "unknown") {
    const qualification = resolution.qualification;
    body.append(minalyProfileCard(profile.displayName, `@${profile.normalizedHandle} · ${minalyPlatformLabel(profile.platform)}`, profile.canonicalProfileUrl));
    body.append(minalyCallout("NOUVEAU LEAD", "Ce profil n’existe pas encore dans ton CRM.", "minaly-callout-neutral"));
    if (messageTestStatus === "active") body.append(minalyCallout("TEST A/B ACTIF", "Une variante sera attribuée à la création du lead. Tu pourras copier le message ici avant de l’envoyer.", "minaly-callout-known"));
    if (messageTestStatus === "paused") body.append(minalyCallout("TEST EN PAUSE", "Aucune variante ne sera attribuée aux nouveaux leads sur ce canal.", "minaly-callout-warning"));
    if (messageTestStatus === null) body.append(minalyCallout("AUCUN TEST ACTIF", "Crée un test depuis le CRM pour comparer les premiers messages sur ce canal.", "minaly-callout-neutral"));
    body.append(manualSearch);

    const sectionTitle = minalyElement("h2", "Informations du lead");
    sectionTitle.className = "minaly-section-title";
    body.append(sectionTitle);
    const displayName = document.createElement("input");
    displayName.className = "minaly-field";
    displayName.value = captureDraft?.displayName ?? (profile.displayName || profile.normalizedHandle);
    displayName.autocomplete = "name";
    body.append(minalyLabeledField(displayName, "Nom affiché"));

    const offer = document.createElement("select");
    offer.className = "minaly-field";
    const offers = qualification?.offers ?? [];
    if (offers.length !== 1) {
      const noOffer = minalyElement("option", offers.length > 1 ? "Choisir un produit" : "Aucun produit configuré");
      noOffer.value = "";
      noOffer.selected = true;
      noOffer.disabled = offers.length === 0;
      offer.append(noOffer);
    }
    for (const item of offers) {
      const option = minalyElement("option", item.name);
      option.value = item.id;
      option.selected = item.id === (captureDraft?.offerId ?? qualification?.defaultOfferId);
      offer.append(option);
    }

    const source = document.createElement("select");
    source.className = "minaly-field";
    for (const item of qualification?.sources ?? minalyDefaultSources) {
      const option = minalyElement("option", minalySourceLabel(item));
      option.value = item;
      option.selected = item === (captureDraft?.source ?? profile.platform);
      source.append(option);
    }

    const stage = minalyStageSelect(captureDraft?.columnId ?? captureDraft?.stage ?? "first_message_sent", qualification?.columns);
    const qualificationGrid = document.createElement("div");
    qualificationGrid.className = "minaly-field-grid";
    qualificationGrid.append(minalyLabeledField(offer, "Produit"), minalyLabeledField(source, "Source"));
    body.append(qualificationGrid, minalyLabeledField(stage, "Étape de départ"));

    const responsible = qualification?.responsible?.name ?? "À définir";
    const details = document.createElement("div");
    details.className = "minaly-details-grid";
    details.append(minalyDetail("Responsable", responsible, "Depuis ta session"), minalyDetail("Profil", minalyProfileUrlLabel(profile.canonicalProfileUrl), "Lecture seule"));
    body.append(details);

    const context = document.createElement("div");
    context.className = "minaly-context";
    context.append(minalyElement("span", `Message détecté : ${profile.messageOccurredAt ? minalyFormatDate(profile.messageOccurredAt) : "non détecté"}`), minalyElement("span", `Capturé : ${minalyFormatDate(profile.capturedAt)}`));
    body.append(context);

    const add = minalyButton(messageTestStatus === "active" ? "Créer le lead et afficher le message" : "Ajouter le lead", "minaly-primary");
    const syncDisplayNameValidity = () => {
      const value = displayName.value.trim();
      const invalid = !value || minalyIsGenericProfileActionLabel(value);
      displayName.setAttribute("aria-invalid", String(invalid));
      add.disabled = invalid;
    };
    displayName.addEventListener("input", syncDisplayNameValidity);
    syncDisplayNameValidity();
    add.addEventListener("click", () => {
      const selectedColumn = qualification?.columns?.find((column) => column.id === stage.value);
      onCapture({
        displayName: displayName.value.trim(),
        offerId: offer.value || null,
        source: source.value,
        stage: selectedColumn?.stage ?? (qualification?.columns?.length ? "first_message_sent" : stage.value),
        columnId: selectedColumn?.role ? undefined : selectedColumn?.id,
        expectedConfigRevision: selectedColumn?.role ? undefined : qualification?.pipelineConfigRevision,
      });
    });
    body.append(add);
    return;
  }

  if (resolution.kind === "known") {
    body.append(minalyProfileCard(resolution.lead.displayName, `Lead existant · ${minalyOutcomeLabel(resolution.lead.outcome)}`, profile.canonicalProfileUrl));
    if (resolution.lead.contactState === "new" && !resolution.lead.messageTestAssignment && messageTestStatus === "active") {
      body.append(minalyCallout("AUCUN MESSAGE ATTRIBUÉ", "Les variantes sont attribuées à la création d’un lead pendant un test actif. Cette fiche n’a pas de message à copier.", "minaly-callout-warning"));
    }
    if (resolution.lead.contactState === "new" && !resolution.lead.messageTestAssignment && messageTestStatus === "paused") {
      body.append(minalyCallout("TEST EN PAUSE", "Aucune variante ne sera attribuée aux nouveaux leads sur ce canal.", "minaly-callout-warning"));
    }
    if (resolution.lead.contactState === "new" && !resolution.lead.messageTestAssignment && messageTestStatus === null) {
      body.append(minalyCallout("AUCUN TEST ACTIF", "Crée un test depuis le CRM pour comparer les premiers messages sur ce canal.", "minaly-callout-neutral"));
    }
    if (resolution.lead.contactState === "contacted" && !resolution.lead.messageTestAssignment) {
      body.append(minalyCallout("LEAD DÉJÀ CONTACTÉ", `Ce lead est déjà marqué comme contacté dans le CRM${resolution.lead.messageOccurredAt ? ` depuis le ${minalyFormatDate(resolution.lead.messageOccurredAt)}` : ""}.`, "minaly-callout-known"));
    }
    const knownProfiles = minalyLeadProfiles(resolution.lead);
    if (knownProfiles) body.append(knownProfiles);
    body.append(minalyCallout("DÉJÀ DANS LE CRM", "Tu peux mettre à jour les informations et la prochaine action depuis cette fiche.", "minaly-callout-known"));
    const leadLink = minalyLeadLink(resolution.lead.id, crmUrl);
    if (leadLink) body.append(leadLink);
    const details = document.createElement("div");
    details.className = "minaly-details-grid";
    details.append(minalyDetail("Responsable", resolution.lead.responsibleSetterName ?? "Non assigné"), minalyDetail("Étape actuelle", minalyStageLabel(resolution.lead.stage)));
    if (!minalyStageImpliesResponse(resolution.lead.stage)) {
      details.append(minalyDetail("Réponse", resolution.lead.respondedAt ? minalyFormatDate(resolution.lead.respondedAt) : "Pas encore"));
    }
    body.append(details);

    if (!minalyStageImpliesResponse(resolution.lead.stage) && !resolution.lead.respondedAt) {
      const response = minalyButton("A répondu", "minaly-secondary");
      response.addEventListener("click", () => onUpdate({ leadId: resolution.lead.id, responseOccurredAt: new Date().toISOString() }));
      body.append(response);
    }

    const displayName = document.createElement("input");
    displayName.className = "minaly-field";
    displayName.value = resolution.lead.displayName;
    displayName.autocomplete = "name";
    body.append(minalyLabeledField(displayName, "Nom affiché"));

    const currentColumnId = resolution.lead.pipelineColumnId ?? resolution.lead.stage;
    const stage = minalyStageSelect(currentColumnId, resolution.columns);
    body.append(minalyLabeledField(stage, "Étape"));

    const note = document.createElement("textarea");
    note.className = "minaly-field";
    note.rows = 3;
    body.append(minalyLabeledField(note, "Note d’équipe"));

    const actionTitle = document.createElement("input");
    actionTitle.className = "minaly-field";
    actionTitle.autocomplete = "off";
    const actionDue = document.createElement("input");
    actionDue.className = "minaly-field";
    actionDue.type = "datetime-local";
    const actionGrid = document.createElement("div");
    actionGrid.className = "minaly-field-grid";
    actionGrid.append(minalyLabeledField(actionTitle, "Prochaine action"), minalyLabeledField(actionDue, "Échéance"));
    body.append(actionGrid);

    const save = minalyButton("Enregistrer les changements", "minaly-primary");
    save.addEventListener("click", () => {
      const selectedColumn = resolution.columns?.find((column) => column.id === stage.value);
      if (stage.value !== currentColumnId && selectedColumn?.role) {
        minalyLeadLink(resolution.lead.id, crmUrl)?.click();
        return;
      }
      const action = actionTitle.value.trim() && actionDue.value ? { category: "prospecting" as const, type: "follow_up", title: actionTitle.value.trim(), dueAt: new Date(actionDue.value).toISOString(), priority: 0 } : undefined;
      onUpdate({
        leadId: resolution.lead.id,
        ...(stage.value !== currentColumnId
          ? selectedColumn
            ? {
              columnId: stage.value,
              expectedColumnId: currentColumnId,
              ...(resolution.lead.pipelinePlacementRevision !== undefined ? { expectedLeadRevision: resolution.lead.pipelinePlacementRevision } : {}),
              ...(resolution.lead.pipelineConfigRevision !== undefined ? { expectedConfigRevision: resolution.lead.pipelineConfigRevision } : {}),
            }
            : { stage: stage.value }
          : {}),
        displayName: displayName.value.trim(),
        note: note.value.trim() || undefined,
        action,
      });
    });
    body.append(save);
    return;
  }

  body.append(minalyProfileCard(profile.displayName, `@${profile.normalizedHandle} · ${minalyPlatformLabel(profile.platform)}`, profile.canonicalProfileUrl));
  body.append(minalyCallout("CORRESPONDANCE À VÉRIFIER", "Une ou plusieurs fiches correspondent à ce profil. Choisis la bonne fiche avant de continuer.", "minaly-callout-warning"));
  body.append(candidateCards(resolution.candidates), manualSearch);
  const separate = minalyButton("Créer un nouveau lead séparé", "minaly-secondary");
  separate.addEventListener("click", () => onCapture({ separateFromCandidates: true }));
  body.append(separate);
}

function minalyElement<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  return element;
}

function minalyConversationPositionElement(handle: string): HTMLElement | null {
  const hostname = window.location.hostname.toLowerCase().replace(/^www\./, "");
  const platform = hostname === "linkedin.com" ? "linkedin" : "instagram";
  const conversation = minalyVisibleConversationProfile(platform);
  return conversation?.handle === handle.trim().replace(/^@+/, "").toLowerCase() ? conversation.element : null;
}

function minalyPositionHost(host: HTMLElement, handle: string): boolean {
  const heading = minalyVisibleNameHeading() ?? minalyConversationPositionElement(handle);
  if (!heading) {
    host.classList.add("minaly-floating");
    if (host.parentElement !== document.documentElement) {
      host.remove();
      document.documentElement.append(host);
    }
    return false;
  }

  const interactiveHeading = heading.closest("a, button");
  const reference = interactiveHeading instanceof HTMLElement ? interactiveHeading : heading;
  const parent = reference.parentElement;
  if (!parent) return false;
  if (host.parentElement === parent && host.previousElementSibling === reference) {
    host.classList.remove("minaly-floating");
    return true;
  }

  host.classList.remove("minaly-floating");
  host.remove();
  if (!reference.insertAdjacentElement("afterend", host)) {
    host.classList.add("minaly-floating");
    document.documentElement.append(host);
    return false;
  }
  return true;
}

function minalyWatchHostPosition(host: HTMLElement, handle: string): () => void {
  minalyPositionHost(host, handle);
  if (!document.body) return () => undefined;

  let scheduled = false;
  const observer = new MutationObserver(() => {
    if (scheduled) return;
    scheduled = true;
    window.setTimeout(() => {
      scheduled = false;
      if (host.isConnected) minalyPositionHost(host, handle);
    }, 50);
  });
  observer.observe(document.body, { childList: true, subtree: true });
  const timeout = window.setTimeout(() => observer.disconnect(), 15_000);
  const retryInterval = window.setInterval(() => {
    if (host.classList.contains("minaly-floating")) minalyPositionHost(host, handle);
  }, 1_000);
  return () => {
    observer.disconnect();
    window.clearTimeout(timeout);
    window.clearInterval(retryInterval);
  };
}

function minalyShouldWaitForConversationIdentity(input: {
  urlChanged: boolean;
  previousConversationSurface: boolean;
  conversationSurface: boolean;
  previousProfileKey: string | null;
  profileKey: string | null;
}): boolean {
  return input.urlChanged
    && input.previousConversationSurface
    && input.conversationSurface
    && input.previousProfileKey === input.profileKey;
}

function minalyShouldReconcileProfileNavigation(input: {
  urlChanged: boolean;
  awaitingProfile: boolean;
  previousConversationSurface: boolean;
  conversationSurface: boolean;
  previousProfileKey: string | null;
  profileKey: string | null;
  launcherMounted: boolean;
}): boolean {
  return input.urlChanged
    || input.awaitingProfile
    || input.previousConversationSurface
    || input.conversationSurface
    || input.profileKey !== input.previousProfileKey
    || (!input.launcherMounted && input.profileKey !== null);
}

function minalyShouldKeepWaitingForConversationIdentity(input: {
  awaitingProfile: boolean;
  profileKeyBeforeWait: string | null;
  profileKey: string | null;
  waitElapsedMs: number;
  platform: MinalyExtensionPlatform;
}): boolean {
  return input.awaitingProfile
    && input.profileKey === input.profileKeyBeforeWait
    && (input.platform === "linkedin" || input.waitElapsedMs < minalyConversationIdentityWaitMs);
}

function minalyNavigationKey(platform: MinalyExtensionPlatform): string {
  if (platform !== "linkedin") return window.location.href;
  return window.location.pathname.match(/^\/messaging\/thread\/[^/]+/i)?.[0]
    ?? window.location.pathname.replace(/\/$/, "");
}

function minalyIsCurrentLinkedInProfile(profile: MinalyExtensionProfile, navigationKey: string): boolean {
  return profile.platform !== "linkedin" || (
    minalyNavigationKey("linkedin") === navigationKey
    && minalyProfileUrl()?.url === profile.canonicalProfileUrl
  );
}

let minalyUnmount: (() => void) | null = null;

function minalyMount(): void {
  if (document.getElementById("minaly-crm-extension")) return;
  const detected = minalyProfileUrl();
  const initialProfile = minalyProfile(detected);
  if (!initialProfile) return;
  let profile = initialProfile;
  const navigationKey = minalyNavigationKey(profile.platform);
  const host = document.createElement("div");
  host.id = "minaly-crm-extension";
  const shadow = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = `
:host {
  --minaly-accent: var(--accent, #e8663c);
  --minaly-accent-hover: var(--accent-hover, #d55830);
  --minaly-accent-soft: var(--accent-soft, #fdf1ec);
  --minaly-accent-text: var(--accent-text, #712b13);
  --minaly-accent-2: var(--accent-2, #6d5cf6);
  --minaly-accent-2-soft: var(--accent-2-soft, #f1efff);
  --minaly-surface: Canvas;
  --minaly-surface-muted: color-mix(in srgb, CanvasText 4%, Canvas);
  --minaly-text: CanvasText;
  --minaly-text-muted: color-mix(in srgb, CanvasText 64%, Canvas);
  --minaly-border: color-mix(in srgb, CanvasText 16%, Canvas);
  --minaly-success: #276b3b;
  --minaly-success-soft: #e4f2e7;
  --minaly-warning: #8a4d00;
  --minaly-warning-soft: #fff4df;
  --minaly-danger: #a72d2d;
  --minaly-danger-soft: #fbe9e9;
  --minaly-shadow: color-mix(in srgb, CanvasText 18%, transparent);
  all: initial;
  display: inline-flex;
  vertical-align: middle;
  margin-inline-start: 8px;
  font-family: Inter, ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color-scheme: light;
}
:host(.minaly-floating) { position: fixed; right: max(16px, env(safe-area-inset-right)); bottom: max(16px, env(safe-area-inset-bottom)); z-index: 2147483647; margin-inline-start: 0; }
* { box-sizing: border-box; }
.minaly-panel { position: fixed; z-index: 2147483647; inset: auto; margin: 0; }
.minaly-panel[hidden] { display: none; }
.minaly-button, .minaly-panel { font-family: Inter, ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
.minaly-panel button, .minaly-panel input, .minaly-panel select, .minaly-panel textarea { font-family: inherit; }
.minaly-button { min-height: 36px; padding: 0 14px; border: 0; border-radius: 999px; background: var(--minaly-accent); color: var(--minaly-accent-text); font-size: 13px; font-weight: 750; letter-spacing: -0.01em; box-shadow: 0 8px 20px var(--minaly-shadow); cursor: pointer; touch-action: manipulation; transition: transform 180ms ease, background-color 180ms ease, box-shadow 180ms ease; }
.minaly-button:hover { background: var(--minaly-accent-hover); box-shadow: 0 14px 32px var(--minaly-shadow); transform: translateY(-1px); }
.minaly-button:active { transform: translateY(0); }
.minaly-chat-crm-link { display: inline-grid; width: 34px; height: 34px; flex: 0 0 auto; place-items: center; border: 1px solid color-mix(in srgb, CanvasText 18%, Canvas); border-radius: 50%; background: Canvas; color: color-mix(in srgb, CanvasText 82%, Canvas); text-decoration: none; cursor: pointer; }
.minaly-chat-crm-link[hidden] { display: none; }
.minaly-chat-crm-link:hover { background: color-mix(in srgb, CanvasText 5%, Canvas); color: CanvasText; }
.minaly-chat-crm-link:focus-visible { outline: 2px solid var(--minaly-accent); outline-offset: 2px; }
.minaly-chat-crm-link .minaly-icon { width: 16px; height: 16px; }
.minaly-panel { right: max(16px, env(safe-area-inset-right)); bottom: max(80px, calc(env(safe-area-inset-bottom) + 64px)); display: flex; width: min(390px, calc(100vw - 32px)); max-height: min(720px, calc(100dvh - 32px)); overflow: hidden; flex-direction: column; border: 1px solid var(--minaly-border); border-radius: 20px; background: var(--minaly-surface); color: var(--minaly-text); box-shadow: 0 24px 64px var(--minaly-shadow); font-size: 14px; line-height: 1.4; }
.minaly-header { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 16px; border-bottom: 1px solid var(--minaly-border); }
.minaly-brand { display: flex; min-width: 0; align-items: center; gap: 10px; }
.minaly-mark { display: grid; width: 30px; height: 30px; flex: 0 0 auto; place-items: center; border-radius: 10px; background: var(--minaly-accent); color: var(--minaly-accent-text); font-size: 17px; font-weight: 800; }
.minaly-brand-copy { display: grid; min-width: 0; gap: 1px; }
.minaly-brand-copy strong { font-size: 14px; letter-spacing: -0.01em; }
.minaly-brand-copy span, .minaly-helper { color: var(--minaly-text-muted); font-size: 11px; }
.minaly-business-switch { display: flex; align-items: center; gap: 5px; max-width: 100%; padding: 2px 0; border: 0; background: transparent; color: var(--minaly-text-muted); font-size: 11px; text-align: left; cursor: pointer; }
.minaly-business-switch:hover { color: var(--minaly-text); text-decoration: underline; }
.minaly-business-switch:focus-visible { outline: 2px solid var(--minaly-accent); outline-offset: 2px; }
.minaly-business-switch svg { width: 12px; height: 12px; flex-shrink: 0; }
.minaly-close { display: grid; width: 44px; height: 44px; flex: 0 0 auto; place-items: center; border: 0; border-radius: 12px; background: transparent; color: var(--minaly-text-muted); cursor: pointer; touch-action: manipulation; transition: background-color 180ms ease, color 180ms ease; }
.minaly-close:hover { background: var(--minaly-surface-muted); color: var(--minaly-text); }
.minaly-body { display: grid; gap: 12px; min-height: 0; overflow-y: auto; padding: 18px 16px 16px; overscroll-behavior: contain; }
.minaly-body > p { margin: 0; }
.minaly-icon { width: 18px; height: 18px; flex: 0 0 auto; fill: none; stroke: currentColor; stroke-linecap: round; stroke-linejoin: round; stroke-width: 1.8; }
.minaly-status-block { position: relative; display: grid; gap: 6px; padding: 4px 0 3px 34px; }
.minaly-status-block > .minaly-icon { position: absolute; top: 3px; left: 0; width: 22px; height: 22px; }
.minaly-status-block h2 { margin: 0; font-size: 18px; line-height: 1.15; letter-spacing: -0.03em; }
.minaly-status-block p { margin: 0; color: var(--minaly-text-muted); line-height: 1.5; }
.minaly-eyebrow, .minaly-section-title, .minaly-label-text, .minaly-detail-label { color: var(--minaly-text-muted); font-size: 11px; font-weight: 750; letter-spacing: 0.06em; text-transform: uppercase; }
.minaly-status-session { color: var(--minaly-accent-text); }
.minaly-status-session p, .minaly-status-error p { color: var(--minaly-text-muted); }
.minaly-status-error { color: var(--minaly-danger); }
.minaly-status-success { color: var(--minaly-success); }
.minaly-progress { display: grid; gap: 7px; padding: 7px 0 4px; }
.minaly-progress span { display: block; height: 8px; border-radius: 999px; background: var(--minaly-surface-muted); animation: minaly-pulse 1.2s ease-in-out infinite; }
.minaly-progress span:nth-child(1) { width: 82%; }
.minaly-progress span:nth-child(2) { width: 64%; animation-delay: 120ms; }
.minaly-progress span:nth-child(3) { width: 44%; animation-delay: 240ms; }
@keyframes minaly-pulse { 0%, 100% { opacity: .48; } 50% { opacity: 1; } }
.minaly-primary, .minaly-secondary, .minaly-link { display: flex; min-height: 46px; width: 100%; align-items: center; justify-content: center; gap: 8px; border-radius: 12px; padding: 10px 14px; font-size: 13px; font-weight: 750; line-height: 1.2; text-align: center; text-decoration: none; cursor: pointer; touch-action: manipulation; transition: transform 180ms ease, background-color 180ms ease, border-color 180ms ease, box-shadow 180ms ease; }
.minaly-primary { border: 1px solid var(--minaly-accent); background: var(--minaly-accent); color: var(--minaly-accent-text); box-shadow: 0 8px 18px color-mix(in srgb, var(--minaly-accent) 28%, transparent); }
.minaly-primary:hover { border-color: var(--minaly-accent-hover); background: var(--minaly-accent-hover); transform: translateY(-1px); }
.minaly-secondary, .minaly-link { border: 1px solid var(--minaly-border); background: var(--minaly-surface); color: var(--minaly-text); }
.minaly-secondary:hover, .minaly-link:hover { border-color: color-mix(in srgb, var(--minaly-accent) 42%, var(--minaly-border)); background: var(--minaly-surface-muted); transform: translateY(-1px); }
.minaly-primary:active, .minaly-secondary:active, .minaly-link:active { transform: translateY(0); }
.minaly-profile-card { display: flex; flex-wrap: wrap; align-items: center; gap: 11px; padding: 12px; border: 1px solid var(--minaly-border); border-radius: 14px; background: var(--minaly-surface-muted); }
.minaly-avatar { display: grid; width: 38px; height: 38px; flex: 0 0 auto; place-items: center; border-radius: 12px; background: var(--minaly-accent-soft); color: var(--minaly-accent-text); font-size: 12px; font-weight: 800; }
.minaly-profile-identity, .minaly-candidate-identity { display: grid; min-width: 0; gap: 2px; }
.minaly-profile-identity { flex: 1 1 0; }
.minaly-profile-identity strong { overflow: hidden; font-size: 14px; text-overflow: ellipsis; white-space: nowrap; }
.minaly-profile-identity span { overflow: hidden; color: var(--minaly-text-muted); font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
.minaly-profile-link { display: inline-flex; min-height: 40px; flex-basis: 100%; align-items: center; justify-content: space-between; gap: 8px; overflow: hidden; border-top: 1px solid var(--minaly-border); padding-top: 9px; color: var(--minaly-accent-text); font-size: 12px; font-weight: 750; text-decoration: none; }
.minaly-profile-link span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.minaly-profile-link:hover { text-decoration: underline; }
.minaly-profile-links { display: grid; flex-basis: 100%; gap: 6px; width: 100%; }
.minaly-search-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; align-items: center; }
.minaly-search-row .minaly-secondary { width: auto; min-height: 44px; }
.minaly-callout { display: grid; gap: 3px; padding: 11px 12px; border: 1px solid transparent; border-radius: 12px; }
.minaly-callout strong { font-size: 11px; letter-spacing: 0.06em; }
.minaly-callout p { margin: 0; color: var(--minaly-text-muted); font-size: 13px; line-height: 1.4; }
.minaly-callout-neutral { border-color: var(--minaly-border); background: var(--minaly-surface-muted); }
.minaly-callout-known { border-color: color-mix(in srgb, var(--minaly-accent-2) 26%, var(--minaly-border)); background: var(--minaly-accent-2-soft); }
.minaly-callout-known strong { color: var(--minaly-accent-2); }
.minaly-callout-warning { border-color: color-mix(in srgb, var(--minaly-warning) 28%, var(--minaly-border)); background: var(--minaly-warning-soft); }
.minaly-callout-warning strong { color: var(--minaly-warning); }
.minaly-section-title { margin: 3px 0 -3px; }
.minaly-field-grid, .minaly-details-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.minaly-field-label { display: grid; min-width: 0; gap: 6px; }
.minaly-field { min-height: 44px; width: 100%; min-width: 0; border: 1px solid var(--minaly-border); border-radius: 10px; background: var(--minaly-surface); color: var(--minaly-text); padding: 10px 11px; font-size: 14px; line-height: 1.25; outline: none; }
textarea.minaly-field { min-height: 72px; resize: vertical; }
.minaly-field:focus-visible, .minaly-primary:focus-visible, .minaly-secondary:focus-visible, .minaly-close:focus-visible, .minaly-link:focus-visible, .minaly-profile-link:focus-visible, .minaly-candidate:focus-visible { outline: 3px solid color-mix(in srgb, var(--minaly-accent) 60%, transparent); outline-offset: 2px; }
.minaly-field:disabled { cursor: not-allowed; opacity: .52; }
.minaly-detail { display: grid; min-width: 0; gap: 3px; padding: 10px; border: 1px solid var(--minaly-border); border-radius: 10px; background: var(--minaly-surface-muted); }
.minaly-detail strong { overflow: hidden; font-size: 13px; text-overflow: ellipsis; white-space: nowrap; }
.minaly-detail-note { color: var(--minaly-text-muted); font-size: 11px; }
.minaly-context { display: grid; gap: 4px; color: var(--minaly-text-muted); font-size: 11px; }
.minaly-candidates { display: grid; gap: 8px; }
.minaly-candidate-card { display: grid; gap: 0; overflow: hidden; border: 1px solid var(--minaly-border); border-radius: 12px; background: var(--minaly-surface); }
.minaly-candidate { display: flex; min-height: 60px; width: 100%; align-items: center; justify-content: space-between; gap: 12px; border: 1px solid var(--minaly-border); border-radius: 12px; background: var(--minaly-surface); color: var(--minaly-text); padding: 10px 12px; text-align: left; cursor: pointer; touch-action: manipulation; transition: background-color 180ms ease, border-color 180ms ease, transform 180ms ease; }
.minaly-candidate-card .minaly-candidate { border: 0; border-radius: 0; }
.minaly-candidate-card .minaly-profile-link { border-top-color: var(--minaly-border); padding: 8px 12px; }
.minaly-candidate:hover { border-color: color-mix(in srgb, var(--minaly-accent) 42%, var(--minaly-border)); background: var(--minaly-surface-muted); transform: translateY(-1px); }
.minaly-candidate-identity strong { overflow: hidden; font-size: 13px; text-overflow: ellipsis; white-space: nowrap; }
.minaly-candidate-identity span, .minaly-candidate-meta { color: var(--minaly-text-muted); font-size: 11px; }
.minaly-candidate-meta { flex: 0 0 auto; text-align: right; }
@media (max-width: 420px) { .minaly-panel { right: 10px; bottom: max(68px, calc(env(safe-area-inset-bottom) + 52px)); width: calc(100vw - 20px); border-radius: 18px; } }
@media (orientation: landscape) and (max-height: 480px) { .minaly-panel { bottom: 8px; max-height: calc(100dvh - 16px); } }
@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation-duration: 0.01ms !important; animation-iteration-count: 1 !important; scroll-behavior: auto !important; transition-duration: 0.01ms !important; } }
`;
  shadow.append(style);
  const button = minalyElement("button", "Minaly");
  button.className = "minaly-button";
  button.type = "button";
  button.setAttribute("aria-expanded", "false");
  const chatCrmLink = minalyElement("a");
  chatCrmLink.className = "minaly-chat-crm-link";
  chatCrmLink.setAttribute("aria-label", "Ouvrir la fiche lead dans le CRM");
  chatCrmLink.title = "Ouvrir la fiche lead dans le CRM";
  chatCrmLink.target = "_blank";
  chatCrmLink.rel = "noopener noreferrer";
  chatCrmLink.hidden = true;
  chatCrmLink.append(minalyIcon("external"));
  const panel = minalyElement("div");
  panel.className = "minaly-panel";
  panel.setAttribute("popover", "manual");
  panel.hidden = true;
  shadow.append(button, chatCrmLink, panel);
  document.documentElement.append(host);
  const stopHostPositionWatch = minalyWatchHostPosition(host, profile.normalizedHandle);

  let state: MinalyExtensionState = "closed";
  let resolution: MinalyExtensionResolution | null = null;
  let captureDraft: MinalyCaptureSelection | null = null;
  let resolutionCrmUrl: string | null = null;
  let resolutionAccountId: string | null = null;
  let manualSearchCandidates: MinalyExtensionLead[] | null = null;
  let resolvedAt = 0;
  let message: string | null = null;
  let messageTestStatus: MinalyMessageTestStatus = null;
  let successLeadUrl: string | null = null;
  let extensionUpdate: MinalyExtensionUpdate | null = null;
  let operationId = 0;
  const isLinkedInChat = profile.platform === "linkedin" && Boolean(detected?.nameElement);
  const ensureCurrentProfile = () => {
    if (minalyIsCurrentLinkedInProfile(profile, navigationKey)) return true;
    minalyReconcileProfileNavigation();
    return false;
  };
  chatCrmLink.addEventListener("click", (event) => {
    if (!ensureCurrentProfile()) event.preventDefault();
  });
  const syncChatCrmLink = () => {
    if (!isLinkedInChat || resolution?.kind !== "known") {
      chatCrmLink.hidden = true;
      chatCrmLink.removeAttribute("href");
      return;
    }
    const leadLink = minalyLeadLink(resolution.lead.id, resolutionCrmUrl);
    if (!leadLink) {
      chatCrmLink.hidden = true;
      chatCrmLink.removeAttribute("href");
      return;
    }
    chatCrmLink.href = leadLink.href;
    chatCrmLink.hidden = false;
  };
  const resolveChatCrmLink = async () => {
    if (!isLinkedInChat) return;
    const requestId = operationId;
    const result = await minalyRequest("/api/crm/extension/resolve", minalyApiProfile(profile));
    if (requestId !== operationId || !ensureCurrentProfile() || result.status < 200 || result.status >= 300) return;
    const parsed = minalyReadResolution(result.body);
    if (!parsed || parsed.resolution.kind !== "known") return;
    resolutionAccountId = parsed.accountId;
    resolutionCrmUrl = parsed.crmUrl;
    resolution = parsed.resolution;
    messageTestStatus = parsed.messageTestStatus;
    resolvedAt = Date.now();
    syncChatCrmLink();
  };
  const close = () => {
    operationId += 1;
    state = "closed";
    draw();
    if (document.activeElement === host || host.contains(document.activeElement)) button.focus({ preventScroll: true });
  };
  const openAuth = () => { void chrome.runtime.sendMessage({ type: "minaly-open-auth" }); };
  const applyUpdate = () => {
    if (state === "loading") return;
    void chrome.runtime.sendMessage({ type: "minaly-apply-update" }).catch(() => undefined);
  };
  const copyMessage = async (assignmentId: string, text: string) => {
    if (!ensureCurrentProfile()) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      message = "Impossible de copier le message. Réessaie depuis le panneau.";
      draw();
      return;
    }
    if (!ensureCurrentProfile()) return;
    const requestId = ++operationId;
    state = "loading";
    message = null;
    draw();
    const result = await minalyRequest("/api/crm/extension/message-tests/record-copy", { assignmentId });
    if (requestId !== operationId) return;
    if (result.status === 401) { state = "session"; draw(); return; }
    if (result.status === 403) { state = "unavailable"; draw(); return; }
    if (result.status === 503) { state = minalyIsConnectionError(result.status, result.body) ? "connection-error" : "error"; message = minalyApiErrorMessage(result.body); draw(); return; }
    if (result.status === 409) {
      const errorCode = minalyIsRecord(result.body) && typeof result.body.error === "string" ? result.body.error : "";
      if (!(await resolve(requestId)) || requestId !== operationId) return;
      message = errorCode === "test_ended" ? "Le test est terminé. Cette copie ne peut plus être comptabilisée." : "Ce lead a déjà été marqué comme contacté.";
      draw();
      return;
    }
    const data = minalyIsRecord(result.body) && minalyIsRecord(result.body.assignment) ? result.body.assignment : null;
    const assignment = minalyReadMessageTestAssignment(data);
    if (result.status < 200 || result.status >= 300 || !assignment || resolution?.kind !== "known") {
      state = "known";
      message = "Message copié, mais la copie n’a pas été comptabilisée. Copie-le à nouveau pour réessayer.";
      draw();
      return;
    }
    resolution = {
      kind: "known",
      lead: { ...resolution.lead, messageTestAssignment: assignment },
    };
    state = "known";
    draw();
  };
  const draw = () => {
    syncChatCrmLink();
    if (state === "closed") {
      if (panel.matches(":popover-open")) panel.hidePopover();
      panel.hidden = true;
    } else {
      panel.hidden = false;
      if (!panel.matches(":popover-open")) panel.showPopover();
    }
    button.setAttribute("aria-expanded", String(state !== "closed"));
    minalyBuildPanel(shadow, state, resolution, profile, message, messageTestStatus, successLeadUrl, resolutionCrmUrl, extensionUpdate, manualSearchCandidates, captureDraft, close, openAuth, () => void resolveAndDraw(true), (selection) => void capture(selection), (input) => void update(input), (query) => void search(query), applyUpdate, (assignmentId, text) => void copyMessage(assignmentId, text));
  };
  const resolve = async (requestId: number): Promise<boolean> => {
    const result = await minalyRequest("/api/crm/extension/resolve", minalyApiProfile(profile));
    if (requestId !== operationId || !ensureCurrentProfile()) return false;
    if (result.status === 401) { resolutionCrmUrl = null; resolvedAt = 0; state = "session"; return true; }
    if (result.status === 403) { resolutionCrmUrl = null; resolvedAt = 0; state = "unavailable"; return true; }
    if (result.status === 503) { resolutionCrmUrl = null; resolvedAt = 0; state = minalyIsConnectionError(result.status, result.body) ? "connection-error" : "error"; message = minalyApiErrorMessage(result.body); return true; }
    if (result.status < 200 || result.status >= 300) { resolutionCrmUrl = null; resolvedAt = 0; state = "error"; message = "Impossible de lire ce profil."; return true; }
    const parsed = minalyReadResolution(result.body);
    if (!parsed) { resolvedAt = 0; state = "error"; message = "Réponse CRM invalide."; return true; }
    if (resolutionAccountId && parsed.accountId && resolutionAccountId !== parsed.accountId) {
      resolution = null;
      manualSearchCandidates = null;
      captureDraft = null;
    }
    resolutionAccountId = parsed.accountId;
    resolutionCrmUrl = parsed.crmUrl;
    resolution = parsed.resolution;
    messageTestStatus = parsed.messageTestStatus;
    manualSearchCandidates = null;
    resolvedAt = Date.now();
    state = parsed.resolution.kind;
    return true;
  };
  const resolveAndDraw = async (force = false) => {
    if (!ensureCurrentProfile()) return;
    if (!force && resolution && Date.now() - resolvedAt < minalyResolutionCacheTtlMs) {
      state = resolution.kind;
      message = null;
      draw();
      return;
    }
    const requestId = ++operationId;
    resolution = null;
    manualSearchCandidates = null;
    resolvedAt = 0;
    state = "loading";
    message = null;
    draw();
    if (await resolve(requestId) && requestId === operationId) draw();
  };
  const capture = async (selection: MinalyCaptureSelection) => {
    if (!ensureCurrentProfile()) return;
    captureDraft = selection;
    const requestId = ++operationId;
    resolution = null;
    manualSearchCandidates = null;
    resolvedAt = 0;
    state = "loading";
    message = null;
    draw();
    const selectedProfile = selection.displayName === undefined ? profile : minalyProfileWithDisplayName(profile, selection.displayName);
    const result = await minalyRequest("/api/crm/extension/capture", { decision: selection.leadId ? "confirm_match" : "create_new", candidateLeadId: selection.leadId, separateFromCandidates: selection.separateFromCandidates, idempotencyKey: profile.sourceEventKey, profile: minalyApiProfile(selectedProfile), qualification: { offerId: selection.offerId ?? null, source: selection.source ?? profile.platform, stage: selection.stage ?? "first_message_sent", columnId: selection.columnId, expectedConfigRevision: selection.expectedConfigRevision } });
    if (requestId !== operationId) return;
    if (result.status === 401) { state = "session"; draw(); return; }
    if (result.status === 403) { state = "unavailable"; draw(); return; }
    if (result.status === 503) { state = minalyIsConnectionError(result.status, result.body) ? "connection-error" : "error"; message = minalyApiErrorMessage(result.body); draw(); return; }
    if (result.status === 409) {
      const errorCode = minalyIsRecord(result.body) && typeof result.body.error === "string" ? result.body.error : "";
      if (errorCode === "pipeline_column_conflict" || errorCode === "pipeline_config_stale") {
        if (!(await resolve(requestId)) || requestId !== operationId) return;
        message = "Les étapes ont changé dans le CRM. La liste a été actualisée; vérifie l’étape avant de réessayer.";
        draw();
        return;
      }
      state = "ambiguous";
      message = "Une décision explicite est nécessaire.";
      draw();
      return;
    }
    if (requestId !== operationId) return;
    if (result.status < 200 || result.status >= 300 || !minalyIsRecord(result.body)) { message = "Impossible d’enregistrer ce profil."; state = "error"; draw(); return; }
    const data = minalyIsRecord(result.body.data) ? result.body.data : result.body;
    captureDraft = null;
    const leadId = typeof data.leadId === "string" ? data.leadId : null;
    if (!leadId) { message = "Réponse CRM invalide."; state = "error"; draw(); return; }
    const origin = minalyReadCrmUrl(data.crmUrl) ?? "https://www.minaly.io";
    successLeadUrl = `${origin}${minalyActiveBusinessId ? "/b/" + minalyActiveBusinessId : ""}/crm/leads/${leadId}`;
    const savedLead = minalyReadLead(data.lead, data.messageTestAssignment);
    if (savedLead) resolution = { kind: "known", lead: savedLead };
    if (messageTestStatus === "active" && !savedLead?.messageTestAssignment) {
      if (await resolve(requestId) && requestId === operationId) draw();
      return;
    }
    state = savedLead ? "known" : "success";
    message = savedLead?.messageTestAssignment ? null : "Le lead est maintenant dans ton CRM.";
    draw();
  };
  const search = async (query: string) => {
    if (query.length < 2) { message = "Saisis au moins deux caractères."; draw(); return; }
    const requestId = ++operationId;
    message = null;
    const result = await minalyRequest("/api/crm/extension/search", { query });
    if (requestId !== operationId) return;
    if (result.status === 401) { state = "session"; resolutionAccountId = null; manualSearchCandidates = null; draw(); return; }
    if (result.status < 200 || result.status >= 300 || !minalyIsRecord(result.body)) { message = minalyApiErrorMessage(result.body); manualSearchCandidates = []; draw(); return; }
    const data = minalyIsRecord(result.body.data) ? result.body.data : result.body;
    const candidates = Array.isArray(data.candidates) ? data.candidates.flatMap((candidate) => { const lead = minalyReadLead(candidate); return lead ? [lead] : []; }) : [];
    if (typeof data.accountId === "string") resolutionAccountId = data.accountId;
    manualSearchCandidates = candidates;
    draw();
  };
  const update = async (input: MinalyUpdateInput) => {
    if (!ensureCurrentProfile()) return;
    const requestId = ++operationId;
    state = "loading";
    message = null;
    draw();
    const result = await minalyRequest("/api/crm/extension/update", { ...input, idempotencyKey: `${profile.sourceEventKey}:${Date.now()}` });
    if (requestId !== operationId) return;
    if (result.status === 401) { state = "session"; draw(); return; }
    if (result.status === 403) { state = "unavailable"; draw(); return; }
    if (result.status === 503) { state = minalyIsConnectionError(result.status, result.body) ? "connection-error" : "error"; message = minalyApiErrorMessage(result.body); draw(); return; }
    if (result.status === 409 && minalyIsRecord(result.body) && result.body.error === "pipeline_column_conflict") {
      if (!(await resolve(requestId)) || requestId !== operationId) return;
      state = resolution?.kind ?? "known";
      message = "Cette étape a changé dans le CRM. La fiche a été actualisée. Vérifie l’étape avant de réessayer.";
      draw();
      return;
    }
    if (result.status < 200 || result.status >= 300) { message = "Impossible d’enregistrer la modification."; state = "error"; draw(); return; }
    if (!(await resolve(requestId)) || requestId !== operationId) return;
    message = "Modification enregistrée.";
    draw();
  };
  const handleRuntimeMessage = (messageValue: unknown): void => {
    if (!minalyIsRecord(messageValue)) return;
    if (messageValue.type === "minaly-update-available") {
      const updateInfo = minalyReadUpdate(messageValue.update);
      if (updateInfo) {
        extensionUpdate = updateInfo;
        if (state !== "closed" && state !== "loading") draw();
      }
      return;
    }
    if (messageValue.type === "minaly-authenticated") {
      operationId += 1;
      resolution = null;
      captureDraft = null;
      resolutionCrmUrl = null;
      resolutionAccountId = null;
      manualSearchCandidates = null;
      resolvedAt = 0;
      state = "session";
      draw();
      void resolveAndDraw(true);
      return;
    }
    if (state !== "session") return;
    if (messageValue.type === "minaly-auth-failed") {
      const error = typeof messageValue.error === "string" ? messageValue.error : "auth_failed";
      state = error === "crm_unavailable" ? "unavailable" : "error";
      message = error === "extension_not_configured" ? "L’extension n’est pas encore configurée côté serveur." : "La connexion Minaly n’a pas pu être finalisée.";
      draw();
    }
  };
  chrome.runtime.onMessage.addListener(handleRuntimeMessage);
  const refreshUpdate = async () => {
    const updateInfo = await minalyCheckUpdate();
    if (!updateInfo) return;
    extensionUpdate = updateInfo;
    if (state !== "closed" && state !== "loading") draw();
  };
  void refreshUpdate();
  const updateCheckInterval = window.setInterval(() => { void refreshUpdate(); }, 5 * 60_000);
  void resolveChatCrmLink();
  button.addEventListener("click", () => {
    if (state !== "closed") { close(); return; }
    if (!ensureCurrentProfile()) return;
    const current = minalyProfile();
    if (current?.canonicalProfileUrl === profile.canonicalProfileUrl
      && current.displayName !== profile.displayName && current.displayName !== current.normalizedHandle) {
      profile = { ...profile, displayName: current.displayName, firstName: current.firstName, lastName: current.lastName };
      resolvedAt = 0;
    }
    void resolveAndDraw();
  });
  const unmount = () => {
    operationId += 1;
    stopHostPositionWatch();
    window.clearInterval(updateCheckInterval);
    chrome.runtime.onMessage.removeListener(handleRuntimeMessage);
    host.remove();
    if (minalyUnmount === unmount) minalyUnmount = null;
  };
  minalyUnmount = unmount;
}

minalyMount();

const minalyLastDetectedProfile = minalyProfileUrl();
let minalyLastProfileKey = minalyLastDetectedProfile?.url ?? null;
const minalyLastHostname = window.location.hostname.toLowerCase().replace(/^www\./, "");
const minalyPlatform = minalyLastHostname === "linkedin.com" ? "linkedin" : "instagram";
let minalyLastUrl = minalyNavigationKey(minalyPlatform);
let minalyLastConversationSurface = minalyIsConversationSurface(minalyPlatform) || Boolean(minalyLastDetectedProfile?.nameElement);
let minalyAwaitingProfile = false;
let minalyProfileKeyBeforeNavigationWait: string | null = null;
let minalyLastLinkedInConversationUrl: string | null = minalyLastConversationSurface && minalyPlatform === "linkedin" ? minalyLastUrl : null;
let minalyProfileWaitStartedAt: number | null = null;
let minalyConversationFallbackTimer: number | null = null;
let minalyNavigationCheckScheduled = false;

const minalyReconcileProfileNavigation = () => {
  const currentUrl = minalyNavigationKey(minalyPlatform);
  const urlChanged = currentUrl !== minalyLastUrl;
  const detected = minalyProfileUrl();
  const conversationSurfaceVisible = minalyIsConversationSurface(minalyPlatform) || Boolean(detected?.nameElement);
  const profileKey = detected?.url ?? null;
  const launcherMounted = document.getElementById("minaly-crm-extension")?.isConnected === true;
  if (!minalyShouldReconcileProfileNavigation({
    urlChanged,
    awaitingProfile: minalyAwaitingProfile,
    previousConversationSurface: minalyLastConversationSurface,
    conversationSurface: conversationSurfaceVisible,
    previousProfileKey: minalyLastProfileKey,
    profileKey,
    launcherMounted,
  })) return;

  if (minalyShouldKeepWaitingForConversationIdentity({
    awaitingProfile: minalyAwaitingProfile && conversationSurfaceVisible && currentUrl !== minalyLastLinkedInConversationUrl,
    profileKeyBeforeWait: minalyProfileKeyBeforeNavigationWait,
    profileKey,
    waitElapsedMs: minalyProfileWaitStartedAt === null ? 0 : Date.now() - minalyProfileWaitStartedAt,
    platform: minalyPlatform,
  })) return;
  if (minalyShouldWaitForConversationIdentity({
    urlChanged,
    previousConversationSurface: minalyLastConversationSurface && currentUrl !== minalyLastLinkedInConversationUrl,
    conversationSurface: conversationSurfaceVisible,
    previousProfileKey: minalyLastProfileKey,
    profileKey,
  })) {
    minalyLastUrl = currentUrl;
    minalyLastConversationSurface = conversationSurfaceVisible;
    minalyAwaitingProfile = true;
    minalyProfileWaitStartedAt = Date.now();
    minalyProfileKeyBeforeNavigationWait = minalyLastProfileKey;
    minalyUnmount?.();
    if (minalyPlatform === "linkedin") return;
    if (minalyConversationFallbackTimer !== null) window.clearTimeout(minalyConversationFallbackTimer);
    minalyConversationFallbackTimer = window.setTimeout(() => {
      minalyConversationFallbackTimer = null;
      if (!minalyAwaitingProfile) return;
      const settledProfile = minalyProfileUrl();
      if (!settledProfile) return;
      minalyAwaitingProfile = false;
      minalyProfileWaitStartedAt = null;
      minalyProfileKeyBeforeNavigationWait = null;
      minalyLastProfileKey = settledProfile.url;
      minalyUnmount?.();
      minalyMount();
    }, minalyConversationIdentityWaitMs);
    return;
  }

  if (!detected) {
    if (urlChanged || conversationSurfaceVisible || minalyAwaitingProfile) {
      if (!minalyAwaitingProfile || urlChanged) {
        minalyProfileWaitStartedAt = Date.now();
        minalyProfileKeyBeforeNavigationWait = minalyLastProfileKey;
        if (minalyConversationFallbackTimer !== null) {
          window.clearTimeout(minalyConversationFallbackTimer);
          minalyConversationFallbackTimer = null;
        }
      }
      minalyLastUrl = currentUrl;
      minalyLastConversationSurface = conversationSurfaceVisible;
      minalyAwaitingProfile = true;
      minalyUnmount?.();
    }
    return;
  }

  if (!urlChanged && profileKey === minalyLastProfileKey && conversationSurfaceVisible === minalyLastConversationSurface && !minalyAwaitingProfile && launcherMounted) return;

  minalyLastUrl = currentUrl;
  minalyLastProfileKey = profileKey;
  minalyLastConversationSurface = conversationSurfaceVisible;
  if (minalyPlatform === "linkedin") minalyLastLinkedInConversationUrl = conversationSurfaceVisible ? currentUrl : null;
  minalyAwaitingProfile = false;
  minalyProfileWaitStartedAt = null;
  minalyProfileKeyBeforeNavigationWait = null;
  if (minalyConversationFallbackTimer !== null) {
    window.clearTimeout(minalyConversationFallbackTimer);
    minalyConversationFallbackTimer = null;
  }
  minalyUnmount?.();
  minalyMount();
};

const minalyScheduleNavigationCheck = () => {
  if (minalyNavigationCheckScheduled) return;
  minalyNavigationCheckScheduled = true;
  window.setTimeout(() => {
    minalyNavigationCheckScheduled = false;
    minalyReconcileProfileNavigation();
  }, 120);
};

const minalyNavigationObserver = new MutationObserver(() => {
  const currentUrl = minalyNavigationKey(minalyPlatform);
  const launcherMounted = document.getElementById("minaly-crm-extension")?.isConnected === true;
  if (minalyShouldReconcileProfileNavigation({
    urlChanged: currentUrl !== minalyLastUrl,
    awaitingProfile: minalyAwaitingProfile,
    previousConversationSurface: minalyLastConversationSurface,
    conversationSurface: minalyLastConversationSurface,
    previousProfileKey: minalyLastProfileKey,
    profileKey: minalyLastProfileKey,
    launcherMounted,
  })) {
    minalyScheduleNavigationCheck();
  }
});
minalyNavigationObserver.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["href"] });
window.addEventListener("popstate", minalyScheduleNavigationCheck);
window.addEventListener("hashchange", minalyScheduleNavigationCheck);
window.setInterval(minalyReconcileProfileNavigation, 1000);
