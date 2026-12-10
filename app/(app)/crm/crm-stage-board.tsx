"use client";

import Link from "next/link";
import { useRef, useState, useTransition, type DragEvent, type FormEvent } from "react";
import { useTranslations } from "next-intl";

import { CrmSourceBadge } from "@/components/crm/crm-source-badge";
import { Button } from "@/components/ui/button";
import type { ActiveCloser } from "@/lib/closers/types";
import type { Offer } from "@/lib/business/types";
import { CRM_LEAD_SOURCES, type CrmLeadListItem, type CrmLeadSource, type CrmLeadStage } from "@/lib/crm/types";
import type { CrmPipelineBoard, CrmLeadPage } from "@/lib/crm/queries";
import { resolveCrmStageOperation, type PendingCrmStageOperation } from "@/lib/crm/stage-operations";
import { CRM_OUTCOME_LABEL_KEYS } from "@/lib/crm/machine";
import { CRM_PIPELINE_STAGE_PAGE_SIZE } from "@/lib/crm/lead-pagination";

import { movePipelineLeadAction, getCrmPipelineStagePageAction, getCrmPipelineStagePagesAction } from "./crm-actions";
import { CrmLeadDrawer } from "./crm-lead-drawer";
import { CrmProfileLink } from "./crm-profile-link";
import { CrmPipelineSettings, PIPELINE_COLOR_CLASSES, pipelineColumnName } from "./crm-pipeline-settings";
import type { CrmPipelineColumn } from "@/lib/crm/pipeline-columns";

type PipelineSourceFilter = CrmLeadSource | "all";
type PipelineStagePageState = CrmLeadPage & { nextOffset: number };
type PipelinePagesState = Record<string, PipelineStagePageState>;

function toPipelinePagesState(pages: CrmPipelineBoard["pages"]): PipelinePagesState {
  return Object.fromEntries(Object.entries(pages).map(([id, page]) => [id, {
    ...page,
    nextOffset: page.leads.length,
  }]));
}

export function CrmStageBoard({ initialBoard, setters, offers, closers, canAssign, canManagePipeline, canValidateSale }: { initialBoard: CrmPipelineBoard; setters: Array<{ id: string; name: string; active: boolean }>; offers: Offer[]; closers: ActiveCloser[]; canAssign: boolean; canManagePipeline: boolean; canValidateSale: boolean }) {
  const t = useTranslations("crm");
  const [columns, setColumns] = useState(initialBoard.columns);
  const [pages, setPages] = useState(() => toPipelinePagesState(initialBoard.pages));
  const [selectedStage, setSelectedStage] = useState(initialBoard.columns[0].id);
  const [selectedSource, setSelectedSource] = useState<PipelineSourceFilter>("all");
  const [appliedSource, setAppliedSource] = useState<PipelineSourceFilter>("all");
  const [searchTerm, setSearchTerm] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [searchError, setSearchError] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [loadingStages, setLoadingStages] = useState<Set<string>>(() => new Set());
  const [stageLoadErrors, setStageLoadErrors] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [isPending, startTransition] = useTransition();
  const [draggedLeadId, setDraggedLeadId] = useState<string | null>(null);
  const [drawerLead, setDrawerLead] = useState<CrmLeadListItem | null>(null);
  const pendingStageOperations = useRef(new Map<string, PendingCrmStageOperation>());
  const inFlightStageMoves = useRef(new Set<string>());

  function sourceLabel(source: string): string {
    const normalizedSource = CRM_LEAD_SOURCES.find((candidate) => candidate === source);
    return normalizedSource ? t(`sources.${normalizedSource}`) : t("sources.autre");
  }

  const filtersDirty = searchTerm.trim() !== appliedSearch || selectedSource !== appliedSource;
  const hasAppliedFilters = Boolean(appliedSearch) || appliedSource !== "all";

  const selectedColumn = columns.find(({ id }) => id === selectedStage) ?? columns[0];

  function applyBoard(board: CrmPipelineBoard) {
    setColumns(board.columns);
    setPages(toPipelinePagesState(board.pages));
    setStageLoadErrors(new Set());
  }

  async function applyFilters(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (isSearching || isRefreshing || isPending || loadingStages.size > 0) return;
    const nextSearch = searchTerm.trim();
    setSearchError(false);
    setIsSearching(true);
    try {
      const result = await getCrmPipelineStagePagesAction({
        search: nextSearch || undefined,
        source: selectedSource === "all" ? undefined : selectedSource,
      });
      if (result.state !== "ready") {
        setSearchError(true);
        return;
      }
      applyBoard(result);
      setAppliedSearch(nextSearch);
      setAppliedSource(selectedSource);
      setAnnouncement(t("pipeline.resultsUpdated"));
    } catch {
      setSearchError(true);
    } finally {
      setIsSearching(false);
    }
  }

  async function loadMore(column: CrmPipelineColumn): Promise<void> {
    const stage = column.id;
    const page = pages[stage];
    if (loadingStages.has(stage) || page.leads.length >= page.totalCount || isSearching || isRefreshing || isPending || filtersDirty) return;

    setLoadingStages((current) => new Set(current).add(stage));
    setStageLoadErrors((current) => {
      const next = new Set(current);
      next.delete(stage);
      return next;
    });
    try {
      const result = await getCrmPipelineStagePageAction({
        stage,
        search: appliedSearch || undefined,
        source: appliedSource === "all" ? undefined : appliedSource,
        offset: page.nextOffset,
      });
      if (result.state !== "ready") {
        setStageLoadErrors((current) => new Set(current).add(stage));
        return;
      }
      setPages((current) => {
        const currentPage = current[stage];
        const knownIds = new Set(currentPage.leads.map((lead) => lead.id));
        const additions = result.leads.filter((lead) => !knownIds.has(lead.id));
        return {
          ...current,
          [stage]: {
            leads: [...currentPage.leads, ...additions],
            totalCount: result.totalCount,
            nextOffset: currentPage.nextOffset + result.leads.length,
          },
        };
      });
      setAnnouncement(t("pipeline.moreLoaded", { count: result.leads.length, stage: pipelineColumnName(column, t) }));
    } catch {
      setStageLoadErrors((current) => new Set(current).add(stage));
    } finally {
      setLoadingStages((current) => {
        const next = new Set(current);
        next.delete(stage);
        return next;
      });
    }
  }

  function applyDrawerStageChange(leadId: string, stage: CrmLeadStage): void {
    setDrawerLead((current) => current?.id === leadId ? { ...current, stage } : current);
    void refreshBoard();
  }

  async function refreshBoard(): Promise<void> {
    setError(null);
    setIsRefreshing(true);
    try {
      const result = await getCrmPipelineStagePagesAction({
        search: appliedSearch || undefined,
        source: appliedSource === "all" ? undefined : appliedSource,
      });
      if (result.state !== "ready") {
        setError(t("pipeline.refreshFailed"));
        return;
      }
      applyBoard(result);
    } catch {
      setError(t("pipeline.refreshFailed"));
    } finally {
      setIsRefreshing(false);
    }
  }

  function removeFromPipeline(leadId: string): void {
    setDrawerLead((current) => current?.id === leadId ? null : current);
    void refreshBoard();
  }

  function move(leadId: string, columnId: string): void {
    if (isSearching || isRefreshing || isPending || loadingStages.size > 0 || filtersDirty || inFlightStageMoves.current.has(leadId)) return;
    const column = columns.find(({ id }) => id === columnId);
    if (!column || pages[columnId].leads.some((lead) => lead.id === leadId)) return;
    const operation = resolveCrmStageOperation(pendingStageOperations.current, leadId, columnId, () => crypto.randomUUID());
    if (operation.state === "conflict") {
      setError(t("errors.requestFailed"));
      return;
    }
    inFlightStageMoves.current.add(leadId);
    setError(null);
    startTransition(async () => {
      try {
        const result = await movePipelineLeadAction({ leadId, columnId, operationId: operation.idempotencyKey });
        pendingStageOperations.current.delete(leadId);
        if (result.error) {
          setError(result.error);
          return;
        }
        setSelectedStage(columnId);
        await refreshBoard();
        setAnnouncement(t("pipeline.stageUpdated", { stage: pipelineColumnName(column, t) }));
      } catch {
        setError(t("errors.requestFailed"));
      } finally {
        inFlightStageMoves.current.delete(leadId);
      }
    });
  }

  function startDrag(event: DragEvent<HTMLElement>, leadId: string): void {
    setDraggedLeadId(leadId);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", leadId);
  }

  function dropOnStage(event: DragEvent<HTMLElement>, stage: string): void {
    event.preventDefault();
    const leadId = event.dataTransfer.getData("text/plain") || draggedLeadId;
    setDraggedLeadId(null);
    if (leadId) move(leadId, stage);
  }

  function stageColumn(column: CrmPipelineColumn, viewport: "mobile" | "desktop") {
    const stage = column.id;
    const page = pages[stage];
    const headingId = `crm-stage-${stage}-${viewport}`;
    const isStageLoading = loadingStages.has(stage);
    const hasStageError = stageLoadErrors.has(stage);
    return <section key={`${viewport}-${stage}`} className="relative flex min-w-0 flex-col overflow-hidden rounded-[var(--radius-card)] border border-border bg-surface-sunken p-3 pt-4 lg:min-w-[220px]" aria-labelledby={headingId} onDragOver={viewport === "desktop" ? (event) => event.preventDefault() : undefined} onDrop={viewport === "desktop" ? (event) => dropOnStage(event, stage) : undefined}>
      <span aria-hidden="true" className={`absolute inset-x-0 top-0 h-1 ${PIPELINE_COLOR_CLASSES[column.color]}`} />
      <div className="flex items-center justify-between gap-2">
        <h2 id={headingId} className="min-w-0 break-words text-sm font-bold">{pipelineColumnName(column, t)}</h2>
        <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-bold text-muted-foreground">{page.totalCount}</span>
      </div>
      <div className="mt-3 flex min-h-24 flex-col gap-2">
        {page.leads.map((lead) => <article key={lead.id} draggable={viewport === "desktop" && !isPending} onDragStart={viewport === "desktop" ? (event) => startDrag(event, lead.id) : undefined} onDragEnd={viewport === "desktop" ? () => setDraggedLeadId(null) : undefined} className={`rounded-[var(--radius-control)] border border-border bg-card p-3 shadow-sm ${draggedLeadId === lead.id ? "opacity-50" : ""}`}>
          <div className="flex items-start gap-2">
            <button type="button" onClick={() => setDrawerLead(lead)} className="inline-flex min-h-11 min-w-0 flex-1 flex-col justify-center rounded text-left outline-none focus-visible:ring-3 focus-visible:ring-accent/20">
              <p className="font-bold">{lead.displayName}</p>
              <div className="mt-1 flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                {lead.platform && lead.platform === lead.source ? <CrmSourceBadge source={lead.source} label={`${t("leads.channelAndSourceShort")}: ${sourceLabel(lead.source)}`} /> : <>
                  {lead.platform && <CrmSourceBadge source={lead.platform} label={`${t("leads.channelShort")}: ${sourceLabel(lead.platform)}`} />}
                  <CrmSourceBadge source={lead.source} label={`${t("leads.sourceShort")}: ${sourceLabel(lead.source)}`} />
                </>}
              </div>
              {lead.responsibleSetterName && <p className="mt-1 text-xs text-muted-foreground">{t("pipeline.responsible")}: {lead.responsibleSetterName}</p>}
              {lead.outcome !== "none" && <p className="mt-2 text-xs font-bold text-accent-text">{t(CRM_OUTCOME_LABEL_KEYS[lead.outcome])}</p>}
            </button>
            <CrmProfileLink href={lead.canonicalProfileUrl} label={t("leads.openProfile")} iconOnly />
          </div>
          <label className="mt-3 flex flex-col gap-1 text-xs font-bold text-muted-foreground">
            {t("pipeline.move")}
            <select aria-label={`${t("pipeline.move")}: ${lead.displayName}`} value={stage} disabled={isPending || isSearching || isRefreshing || loadingStages.size > 0 || filtersDirty} onChange={(event) => {
              move(lead.id, event.target.value);
            }} className="min-h-11 rounded border border-border bg-background px-2 text-xs text-foreground outline-none focus-visible:border-accent">
              {columns.map((option) => <option key={option.id} value={option.id}>{pipelineColumnName(option, t)}</option>)}
            </select>
          </label>
        </article>)}
        {page.leads.length === 0 && <p className="py-5 text-center text-xs text-muted-foreground">{hasAppliedFilters ? t("pipeline.emptyFiltered") : t("pipeline.empty")}</p>}
      </div>
      {page.leads.length < page.totalCount && <div className="mt-3 flex flex-col items-center gap-2">
        {hasStageError && <p className="text-center text-xs text-destructive" role="alert">{t("pipeline.loadFailed")}</p>}
        <Button type="button" variant="outline" className="min-h-11 w-full" onClick={() => void loadMore(column)} disabled={isStageLoading || isSearching || isRefreshing || isPending || filtersDirty} aria-busy={isStageLoading}>
          {isStageLoading ? t("pipeline.loading") : hasStageError ? t("pipeline.retry") : t("pipeline.loadMore", { count: Math.min(CRM_PIPELINE_STAGE_PAGE_SIZE, page.totalCount - page.leads.length) })}
        </Button>
      </div>}
    </section>;
  }

  return (
    <div className="flex flex-col gap-4">
      {error && <p className="text-sm font-bold text-state-critical" role="alert">{error}</p>}
      <p className="sr-only" role="status" aria-live="polite">{announcement}</p>
      {canManagePipeline && <CrmPipelineSettings
        columns={columns}
        counts={initialBoard.pages}
        disabled={isSearching || isRefreshing || isPending || loadingStages.size > 0}
        onSaved={refreshBoard}
      />}
      <form onSubmit={(event) => void applyFilters(event)} className="grid gap-3 rounded-[var(--radius-card)] border border-border bg-card p-4 sm:grid-cols-[minmax(0,1fr)_minmax(12rem,0.45fr)] sm:items-end">
        <label className="flex min-w-0 flex-col gap-1 text-xs font-bold text-muted-foreground">
          <span>{t("pipeline.search")}</span>
          <input value={searchTerm} onChange={(event) => setSearchTerm(event.target.value)} disabled={isSearching || isRefreshing || isPending || loadingStages.size > 0} placeholder={t("pipeline.searchPlaceholder")} className="min-h-11 rounded border border-border bg-background px-3 text-sm font-normal text-foreground placeholder:text-muted-foreground outline-none focus-visible:border-accent focus-visible:ring-3 focus-visible:ring-accent/20" />
        </label>
        <label className="flex min-w-0 flex-col gap-1 text-xs font-bold text-muted-foreground">
          <span>{t("leads.sourceFilter")}</span>
          <select value={selectedSource} disabled={isSearching || isRefreshing || isPending || loadingStages.size > 0} onChange={(event) => setSelectedSource(CRM_LEAD_SOURCES.find((source) => source === event.target.value) ?? "all")} className="min-h-11 rounded border border-border bg-background px-2 text-sm font-normal text-foreground outline-none focus-visible:border-accent focus-visible:ring-3 focus-visible:ring-accent/20">
            <option value="all">{t("leads.allSources")}</option>
            {CRM_LEAD_SOURCES.map((source) => <option key={source} value={source}>{sourceLabel(source)}</option>)}
          </select>
        </label>
        <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
          <Button type="submit" variant="outline" className="min-h-11" disabled={isSearching || isRefreshing || isPending || loadingStages.size > 0} aria-busy={isSearching}>{isSearching ? t("pipeline.searching") : t("pipeline.applyFilters")}</Button>
        </div>
        {searchError && <p className="text-sm text-destructive sm:col-span-2" role="alert">{t("pipeline.searchFailed")}</p>}
      </form>
      {filtersDirty && <p className="text-sm text-muted-foreground" role="status">{t("pipeline.applyBeforeLoadMore")}</p>}
      <div className="flex gap-2 overflow-x-auto overscroll-x-contain pb-2 lg:hidden" role="group" aria-label={t("pipeline.stageSelector")}>
        {columns.map((column) => <Button key={column.id} type="button" variant="outline" className="min-h-11 shrink-0 gap-2 aria-pressed:border-accent aria-pressed:bg-accent-soft aria-pressed:text-accent-text" aria-pressed={selectedColumn.id === column.id} onClick={() => setSelectedStage(column.id)}>
          <span aria-hidden="true" className={`size-2.5 shrink-0 rounded-full ${PIPELINE_COLOR_CLASSES[column.color]}`} />
          <span>{pipelineColumnName(column, t)}</span><span className="text-xs text-muted-foreground">{pages[column.id].totalCount}</span>
        </Button>)}
      </div>
      <div className="lg:hidden">{stageColumn(selectedColumn, "mobile")}</div>
      <div className="hidden min-w-0 auto-cols-[minmax(220px,1fr)] grid-flow-col gap-4 overflow-x-auto pb-2 lg:grid" role="region" tabIndex={0} aria-label={t("pipeline.title")}>
        {columns.map((column) => stageColumn(column, "desktop"))}
      </div>
      <p className="hidden text-xs text-muted-foreground lg:block">{t("pipeline.dragHint")}</p>
      <Button asChild variant="outline" className="min-h-11 self-start"><Link href="/crm/leads">{t("pipeline.manageLeads")}</Link></Button>
      <CrmLeadDrawer lead={drawerLead} open={drawerLead !== null} onOpenChange={(open) => !open && setDrawerLead(null)} onDeleted={removeFromPipeline} onLost={removeFromPipeline} onStageChanged={applyDrawerStageChange} setters={setters} offers={offers} closers={closers} canAssign={canAssign} canManagePipeline={canManagePipeline} canValidateSale={canValidateSale} />
    </div>
  );
}
