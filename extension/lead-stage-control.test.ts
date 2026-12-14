import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";

import { describe, expect, it } from "vitest";

const contentSource = readFileSync(new URL("./dist/content.js", import.meta.url), "utf8");
const mountCode = contentSource.lastIndexOf("\nminalyMount();");
if (mountCode < 0) throw new Error("The extension content script has no mount entry point.");

type TestElement = {
  tagName: string;
  children: TestElement[];
  className: string;
  textContent: string;
  value: string;
  selected: boolean;
  disabled: boolean;
  type: string;
  append: (...children: TestElement[]) => void;
  addEventListener: (type: string, listener: () => void) => void;
  click: () => void;
};

function createElement(tagName: string): TestElement {
  const children: TestElement[] = [];
  const listeners = new Map<string, () => void>();
  let value = "";
  const element: TestElement = {
    tagName,
    children,
    className: "",
    textContent: "",
    get value() {
      if (tagName !== "select") return value;
      return children.find((child) => child.selected)?.value ?? "";
    },
    set value(nextValue: string) {
      value = nextValue;
      if (tagName === "select") {
        for (const child of children) child.selected = child.value === nextValue;
      }
    },
    selected: false,
    disabled: false,
    type: "",
    append: (...nodes) => children.push(...nodes),
    addEventListener: (type, listener) => listeners.set(type, listener),
    click: () => listeners.get("click")?.(),
  };
  return element;
}

describe("CRM extension lead stage control", () => {
  it("passes all configured CRM columns into the known-lead response", () => {
    const columns = [
      { id: "first_message_sent", name: "Premier contact", role: null, stage: "first_message_sent" },
      { id: "conversation_in_progress", name: "Conversation", role: null, stage: "conversation_in_progress" },
      { id: "column-demo", name: "Démo planifiée", role: null, stage: null },
      { id: "column-proposal", name: "Proposition envoyée", role: null, stage: null },
      { id: "column-won", name: "Clients", role: "sold", stage: null },
      { id: "column-lost", name: "Perdus", role: "lost", stage: null },
    ];
    const context = createContext({ URL });
    runInContext(contentSource.slice(0, mountCode), context);
    const response = {
      data: { kind: "known", accountId: "account-1", crmUrl: "https://www.minaly.io", pipelineColumns: columns },
      resolution: { kind: "known", lead: { id: "lead-1", displayName: "Elliot Parment", stage: "first_message_sent", outcome: "none" } },
    };

    const result = runInContext(`minalyReadResolution(${JSON.stringify(response)})`, context) as {
      resolution: { columns: unknown[] };
    };

    expect(result.resolution.columns).toEqual(columns);
  });

  it("saves the selected stage for an existing lead", () => {
    let update: unknown;
    const context = createContext({
      document: { createElement },
      lead: { id: "lead-1", stage: "first_message_sent" },
      onUpdate: (value: unknown) => { update = value; },
    });
    runInContext(contentSource.slice(0, mountCode), context);
    const controls = runInContext("minalyStageUpdateControls(lead, onUpdate)", context) as TestElement[];
    const stage = controls[0]?.children[1];
    const save = controls[1];

    expect(stage?.children.find((option) => option.value === "conversation_in_progress")?.textContent).toBe("Conversation en cours");
    if (!stage || !save) throw new Error("The extension stage controls were not created.");
    stage.value = "conversation_in_progress";
    save.click();

    expect(update).toMatchObject({ leadId: "lead-1", stage: "conversation_in_progress" });
  });

  it("shows configured columns and saves an explicit column choice", () => {
    const updates: unknown[] = [];
    const columns = [
      { id: "first_message_sent", name: "1er message envoyé", role: null, stage: "first_message_sent" },
      { id: "custom-demo", name: "Démo planifiée", role: null, stage: null },
      { id: "deal-won", name: "Clients", role: "sold", stage: null },
    ];
    const context = createContext({
      document: { createElement },
      lead: { id: "lead-2", stage: "first_message_sent", pipelineColumnId: "first_message_sent" },
      columns,
      onUpdate: (value: unknown) => { updates.push(value); },
    });
    runInContext(contentSource.slice(0, mountCode), context);
    const controls = runInContext("minalyStageUpdateControls(lead, onUpdate, columns)", context) as TestElement[];
    const stage = controls[0]?.children[1];
    const save = controls[1];

    expect(stage?.children.map(({ value, textContent }) => ({ value, textContent }))).toEqual([
      { value: "first_message_sent", textContent: "1er message envoyé" },
      { value: "custom-demo", textContent: "Démo planifiée" },
      { value: "deal-won", textContent: "Clients · Deal gagné" },
    ]);
    if (!stage || !save) throw new Error("The extension stage controls were not created.");
    stage.value = "custom-demo";
    save.click();

    expect(updates[0]).toEqual({ leadId: "lead-2", columnId: "custom-demo", expectedColumnId: "first_message_sent" });
    expect(stage.children[2]?.disabled).toBe(false);
    stage.value = "deal-won";
    save.click();
    expect(updates).toHaveLength(1);
  });

  it("keeps the effective configured column selected when its legacy stage differs", () => {
    const columns = [
      { id: "custom-follow-up", name: "Relance", role: null, stage: "conversation_in_progress" },
      { id: "first_message_sent", name: "Premier contact", role: null, stage: "first_message_sent" },
    ];
    const context = createContext({
      document: { createElement },
      lead: { id: "lead-3", stage: "conversation_in_progress", pipelineColumnId: "custom-follow-up" },
      columns,
      onUpdate: () => undefined,
    });
    runInContext(contentSource.slice(0, mountCode), context);
    const controls = runInContext("minalyStageUpdateControls(lead, onUpdate, columns)", context) as TestElement[];
    const stage = controls[0]?.children[1];

    expect(stage?.value).toBe("custom-follow-up");
  });
});
