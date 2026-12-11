"use client";

import { useState, useTransition, type FormEvent } from "react";
import { ArrowDown, ArrowUp, Plus, Settings2 } from "lucide-react";
import { useTranslations } from "next-intl";
import type { z } from "zod";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { CRM_STAGE_LABEL_KEYS } from "@/lib/crm/machine";
import {
  CRM_PIPELINE_COLORS,
  CRM_PIPELINE_COLUMN_LIMIT,
  crmPipelineSystemStage,
  type CrmPipelineColor,
  type CrmPipelineColumn,
  type crmPipelineColumnMutationSchema,
} from "@/lib/crm/pipeline-columns";

import { changePipelineColumnsAction } from "./crm-actions";

export const PIPELINE_COLOR_CLASSES: Record<CrmPipelineColor, string> = {
  neutral: "bg-muted-foreground",
  green: "bg-state-healthy",
  amber: "bg-state-caution",
  red: "bg-state-critical",
};

export function pipelineColumnName(column: CrmPipelineColumn, t: ReturnType<typeof useTranslations<"crm">>): string {
  const stage = crmPipelineSystemStage(column.id);
  return column.name ?? (stage ? t(CRM_STAGE_LABEL_KEYS[stage]) : column.id);
}

type Editor =
  | { type: "add"; id: string }
  | { type: "edit" | "remove"; column: CrmPipelineColumn };

const fieldClass = "min-h-11 w-full rounded-md border border-border bg-background px-3 text-foreground";

export function CrmPipelineSettings({
  columns,
  outcomes,
  counts,
  disabled,
  onSaved,
}: {
  columns: CrmPipelineColumn[];
  outcomes: { sold: string | null; lost: string | null };
  counts: Record<string, { totalCount: number }>;
  disabled: boolean;
  onSaved: () => Promise<void>;
}) {
  const t = useTranslations("crm");
  const [open, setOpen] = useState(false);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [error, setError] = useState(false);
  const [saved, setSaved] = useState(false);
  const [pending, startTransition] = useTransition();
  const heading = editor?.type === "add" ? t("pipeline.settings.add")
    : editor?.type === "edit" ? t("pipeline.settings.edit")
      : editor?.type === "remove" ? t("pipeline.settings.remove")
        : t("pipeline.settings.title");

  function selectEditor(next: Editor | null) {
    setError(false);
    setSaved(false);
    setEditor(next);
  }

  function save(mutation: z.infer<typeof crmPipelineColumnMutationSchema>) {
    setError(false);
    setSaved(false);
    startTransition(async () => {
      try {
        if (!await changePipelineColumnsAction(mutation)) {
          setError(true);
          return;
        }
        await onSaved();
        setEditor(null);
        setSaved(true);
      } catch {
        setError(true);
      }
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor || pending) return;
    const data = new FormData(event.currentTarget);
    if (editor.type === "remove") {
      const destination = columns.find(({ id }) => id === data.get("destination"));
      if (destination) save({ type: "remove", id: editor.column.id, destination: destination.id });
      return;
    }
    const name = String(data.get("name") ?? "").trim();
    const color = CRM_PIPELINE_COLORS.find((option) => option === data.get("color"));
    if (!name || !color) {
      setError(true);
      return;
    }
    if (editor.type === "add") {
      save({ type: "add", id: editor.id, name, color });
      return;
    }
    const systemLabel = editor.column.name === null ? pipelineColumnName(editor.column, t) : null;
    save({ type: "edit", id: editor.column.id, name: name === systemLabel ? null : name, color });
  }

  return (
    <Dialog open={open} onOpenChange={(next) => {
      if (pending) return;
      if (!next) selectEditor(null);
      setOpen(next);
    }}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" className="min-h-11 self-start" disabled={disabled}>
          <Settings2 aria-hidden="true" />
          {t("pipeline.settings.title")}
        </Button>
      </DialogTrigger>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle className="text-xl font-bold">{heading}</DialogTitle>
        {error && <p className="mt-3 text-sm text-state-critical" role="alert">{t("pipeline.settings.failed")}</p>}
        {saved && <p className="mt-3 text-sm text-state-healthy" role="status">{t("pipeline.settings.saved")}</p>}
        {editor ? (
          <form onSubmit={submit} className="mt-4 grid gap-4">
            {editor.type === "remove" ? (
              <>
                <p className="break-words text-sm text-muted-foreground">{t("pipeline.settings.moveBeforeRemove", {
                  stage: pipelineColumnName(editor.column, t),
                  count: counts[editor.column.id]?.totalCount ?? 0,
                })}</p>
                <label className="grid gap-1 text-sm font-bold">
                  {t("pipeline.settings.destination")}
                  <select name="destination" className={fieldClass} defaultValue="" required disabled={pending}>
                    <option value="" disabled>{t("pipeline.settings.chooseDestination")}</option>
                    {columns.filter(({ id }) => id !== editor.column.id).map((column) => (
                      <option key={column.id} value={column.id}>{pipelineColumnName(column, t)}</option>
                    ))}
                  </select>
                </label>
              </>
            ) : (
              <>
                <label className="grid gap-1 text-sm font-bold">
                  {t("pipeline.settings.name")}
                  <input name="name" className={fieldClass} maxLength={60} required disabled={pending}
                    defaultValue={editor.type === "edit" ? pipelineColumnName(editor.column, t) : ""} />
                </label>
                <fieldset disabled={pending}>
                  <legend className="mb-2 text-sm font-bold">{t("pipeline.settings.color")}</legend>
                  <div className="flex flex-wrap gap-2">
                    {CRM_PIPELINE_COLORS.map((color) => (
                      <label key={color} className="flex min-h-11 items-center gap-2 rounded-md border border-border px-3 text-sm has-checked:border-foreground has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring">
                        <input type="radio" name="color" value={color} className="sr-only" defaultChecked={color === (editor.type === "edit" ? editor.column.color : "neutral")} />
                        <span aria-hidden="true" className={`size-3 rounded-full ${PIPELINE_COLOR_CLASSES[color]}`} />
                        {t(`pipeline.settings.colors.${color}`)}
                      </label>
                    ))}
                  </div>
                </fieldset>
              </>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" className="min-h-11" disabled={pending} onClick={() => selectEditor(null)}>{t("pipeline.settings.cancel")}</Button>
              <Button type="submit" variant={editor.type === "remove" ? "destructive" : "default"} className="min-h-11" disabled={pending}>
                {pending ? t("pipeline.settings.saving") : editor.type === "remove" ? t("pipeline.settings.remove") : t("pipeline.settings.save")}
              </Button>
            </div>
          </form>
        ) : (
          <div className="mt-4 grid gap-4">
            <div className="grid gap-3 rounded-md border border-border p-3">
              <label className="grid gap-1 text-sm font-bold">
                {t("outcomes.sold")}
                <select aria-label={t("outcomes.sold")} className={fieldClass} value={outcomes.sold ?? ""} disabled={pending} onChange={(event) => {
                  const operational = columns.find(({ id }) => id !== event.target.value && id !== outcomes.lost)?.id;
                  if (operational) save({ type: "outcomes", sold: event.target.value || null, lost: outcomes.lost, soldRedirect: operational, lostRedirect: operational });
                }}>
                  <option value="">{t("salesValidation.none")}</option>
                  {columns.filter(({ id }) => id !== outcomes.lost).map((column) => <option key={column.id} value={column.id}>{pipelineColumnName(column, t)}</option>)}
                </select>
              </label>
              <label className="grid gap-1 text-sm font-bold">
                {t("outcomes.lost")}
                <select aria-label={t("outcomes.lost")} className={fieldClass} value={outcomes.lost ?? ""} disabled={pending} onChange={(event) => {
                  const operational = columns.find(({ id }) => id !== outcomes.sold && id !== event.target.value)?.id;
                  if (operational) save({ type: "outcomes", sold: outcomes.sold, lost: event.target.value || null, soldRedirect: operational, lostRedirect: operational });
                }}>
                  <option value="">{t("salesValidation.none")}</option>
                  {columns.filter(({ id }) => id !== outcomes.sold).map((column) => <option key={column.id} value={column.id}>{pipelineColumnName(column, t)}</option>)}
                </select>
              </label>
            </div>
            <ol className="grid gap-2">
              {columns.map((column, index) => {
                const name = pipelineColumnName(column, t);
                return (
                  <li key={column.id} className="flex flex-wrap items-center gap-2 rounded-md border border-border p-2">
                    <span aria-hidden="true" className={`size-3 shrink-0 rounded-full ${PIPELINE_COLOR_CLASSES[column.color]}`} />
                    <span className="min-w-0 flex-1 break-words text-sm font-bold">{name}</span>
                    <div className="flex flex-wrap gap-2">
                      <Button type="button" variant="outline" className="size-11" aria-label={t("pipeline.settings.up", { stage: name })} disabled={pending || index === 0} onClick={() => save({ type: "reorder", id: column.id, direction: -1 })}><ArrowUp aria-hidden="true" /></Button>
                      <Button type="button" variant="outline" className="size-11" aria-label={t("pipeline.settings.down", { stage: name })} disabled={pending || index === columns.length - 1} onClick={() => save({ type: "reorder", id: column.id, direction: 1 })}><ArrowDown aria-hidden="true" /></Button>
                      <Button type="button" variant="outline" className="min-h-11" aria-label={t("pipeline.settings.editNamed", { stage: name })} disabled={pending} onClick={() => selectEditor({ type: "edit", column })}>{t("pipeline.settings.edit")}</Button>
                      <Button type="button" variant="outline" className="min-h-11" aria-label={t("pipeline.settings.removeNamed", { stage: name })} disabled={pending || columns.length === 1} onClick={() => selectEditor({ type: "remove", column })}>{t("pipeline.settings.remove")}</Button>
                    </div>
                  </li>
                );
              })}
            </ol>
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" className="min-h-11" disabled={pending} onClick={() => setOpen(false)}>{t("pipeline.settings.close")}</Button>
              <Button type="button" className="min-h-11" disabled={pending || columns.length >= CRM_PIPELINE_COLUMN_LIMIT} onClick={() => selectEditor({ type: "add", id: crypto.randomUUID() })}>
                <Plus aria-hidden="true" />
                {t("pipeline.settings.add")}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
