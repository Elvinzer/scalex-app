"use client";

import Link from "next/link";
import { DndContext, DragOverlay, KeyboardSensor, PointerSensor, TouchSensor, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent, type DragStartEvent } from "@dnd-kit/core";
import { useEffect, useRef, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { useTranslations } from "next-intl";

import { CrmSourceBadge } from "@/components/crm/crm-source-badge";
import { Button } from "@/components/ui/button";
import type { ActiveCloser } from "@/lib/closers/types";
import type { Offer } from "@/lib/business/types";
import { CRM_LEAD_SOURCES, CRM_LEAD_STAGES, type CrmLeadListItem, type CrmLeadSource, type CrmLeadStage } from "@/lib/crm/types";
import type { CrmPipelineBoard, CrmLeadPage } from "@/lib/crm/queries";
import { resolveCrmStageOperation, type PendingCrmStageOperation } from "@/lib/crm/stage-operations";
import { CRM_OUTCOME_LABEL_KEYS } from "@/lib/crm/machine";
import { CRM_PIPELINE_STAGE_PAGE_SIZE } from "@/lib/crm/lead-pagination";
import { createClient } from "@/lib/supabase/client";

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

function DroppablePipelineColumn({ id, children }: { id: string; children: ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id });
  return <div ref={setNodeRef} className={`min-w-0 ${isOver ? "rounded-[var(--radius-card)] ring-2 ring-accent" : ""}`}>{children}</div>;
}

function DroppablePipelineTab({ id, active, onClick, children }: { id: string; active: boolean; onClick: () => void; children: ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id });
  return <Button ref={setNodeRef} type="button" variant="outline" className={`min-h-11 shrink-0 gap-2 aria-pressed:border-accent aria-pressed:bg-accent-soft aria-pressed:text-accent-text ${isOver ? "ring-2 ring-accent" : ""}`} aria-pressed={active} onClick={onClick}>{children}</Button>;
}

function DraggablePipelineLead({ id, disabled, className, children, dragLabel }: { id: string; disabled: boolean; className: string; children: ReactNode; dragLabel: string }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, isDragging } = useDraggable({ id, disabled });
  return <article ref={setNodeRef} className={`${className} ${isDragging ? "opacity-40" : ""}`}>
    <button ref={setActivatorNodeRef} type="button" aria-label={dragLabel} {...listeners} {...attributes} className="mb-1 flex min-h-8 w-full touch-none cursor-grab items-center justify-center rounded text-muted-foreground outline-none active:cursor-grabbing focus-visible:ring-2 focus-visible:ring-accent" aria-roledescription="draggable">
      <span aria-hidden="true">⠿</span>
    </button>
    {children}
  </article>;
}

export function CrmStageBoard({ accountId, initialBoard, setters, offers, closers, canAssign, canManagePipeline, canValidateSale }: { accountId: string; initialBoard: CrmPipelineBoard; setters: Array<{ id: string; name: string; active: boolean }>; offers: Offer[]; closers: ActiveCloser[]; canAssign: boolean; canManagePipeline: boolean; canValidateSale: boolean }) {
  const t = useTranslations("crm");
  const [columns, setColumns] = useState(initialBoard.columns);
  const [outcomes, setOutcomes] = useState(initialBoard.outcomes);
  const [pipelineConfigRevision, setPipelineConfigRevision] = useState(initialBoard.pipelineConfigRevision);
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
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);
  const [isPending, startTransition] = useTransition();
  const [draggedLead, setDraggedLead] = useState<CrmLeadListItem | null>(null);
  const [movingLeadIds, setMovingLeadIds] = useState<Set<string>>(() => new Set());
  const [drawerLead, setDrawerLead] = useState<CrmLeadListItem | null>(null);
  const pendingStageOperations = useRef(new Map<string, PendingCrmStageOperation>());
  const inFlightStageMoves = useRef(new Set<string>());
  const realtimeReadInFlight = useRef(false);
  const realtimeReadGeneration = useRef(0);
  const realtimeBusy = useRef(false);
  const realtimeRefresh = useRef<() => Promise<void>>(async () => undefined);
  const deferredRealtimeRefresh = useRef(false);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 5 } }),
    useSensor(KeyboardSensor),
  );

  useEffect(() => {
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const updatePreference = () => setPrefersReducedMotion(preference.matches);
    updatePreference();
    preference.addEventListener("change", updatePreference);
    return () => preference.removeEventListener("change", updatePreference);
  }, []);

  function sourceLabel(source: string): string {
    const normalizedSource = CRM_LEAD_SOURCES.find((candidate) => candidate === source);
    return normalizedSource ? t(`sources.${normalizedSource}`) : t("sources.autre");
  }

  const filtersDirty = searchTerm.trim() !== appliedSearch || selectedSource !== appliedSource;
  const hasAppliedFilters = Boolean(appliedSearch) || appliedSource !== "all";

  const selectedColumn = columns.find(({ id }) => id === selectedStage) ?? columns[0];

  async function reconcileRealtimeBoard(): Promise<void> {
    if (realtimeBusy.current || isPending || isSearching || isRefreshing || loadingStages.size > 0) {
      deferredRealtimeRefresh.current = true;
      return;
    }
    if (realtimeReadInFlight.current) {
      deferredRealtimeRefresh.current = true;
      realtimeReadGeneration.current += 1;
      return;
    }
    realtimeReadInFlight.current = true;
    const generation = ++realtimeReadGeneration.current;
    deferredRealtimeRefresh.current = false;
    try {
      const result = await getCrmPipelineStagePagesAction({
        search: appliedSearch || undefined,
        source: appliedSource === "all" ? undefined : appliedSource,
      });
      if (result.state !== "ready") return;
      const refreshedPages: PipelinePagesState = {};
      for (const column of result.columns) {
        const base = result.pages[column.id];
        if (!base) continue;
        const desiredCount = Math.max(CRM_PIPELINE_STAGE_PAGE_SIZE, pages[column.id]?.leads.length ?? 0);
        const loaded = [...base.leads];
        let offset = loaded.length;
        while (offset < desiredCount && offset < base.totalCount) {
          const next = await getCrmPipelineStagePageAction({
            stage: column.id,
            search: appliedSearch || undefined,
            source: appliedSource === "all" ? undefined : appliedSource,
            offset,
          });
          if (next.state !== "ready" || next.totalCount !== base.totalCount) break;
          const knownIds = new Set(loaded.map(({ id }) => id));
          const additions = next.leads.filter(({ id }) => !knownIds.has(id));
          if (additions.length === 0) break;
          loaded.push(...additions);
          offset += next.leads.length;
        }
        refreshedPages[column.id] = { leads: loaded, totalCount: base.totalCount, nextOffset: loaded.length };
      }
      if (generation !== realtimeReadGeneration.current || realtimeBusy.current) {
        deferredRealtimeRefresh.current = true;
        return;
      }
      setColumns(result.columns);
      setOutcomes(result.outcomes);
      setPipelineConfigRevision(result.pipelineConfigRevision);
      setPages(refreshedPages);
      setSelectedStage((current) => result.columns.some(({ id }) => id === current) ? current : result.columns[0].id);
      setDrawerLead((current) => current ? Object.values(refreshedPages).flatMap(({ leads }) => leads).find(({ id }) => id === current.id) ?? current : null);
      deferredRealtimeRefresh.current = false;
    } catch {
      deferredRealtimeRefresh.current = false;
    } finally {
      realtimeReadInFlight.current = false;
      if (deferredRealtimeRefresh.current && !realtimeBusy.current) {
        setTimeout(() => { void realtimeRefresh.current(); }, 0);
      }
    }
  }
  useEffect(() => {
    realtimeRefresh.current = reconcileRealtimeBoard;
  });

  useEffect(() => {
    const supabase = createClient();
    const topic = `crm-pipeline:${accountId}`;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const channel = supabase.channel(topic, { config: { private: true } })
      .on("broadcast", { event: "crm_changed" }, () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => { void realtimeRefresh.current(); }, 180);
      })
      .subscribe((status) => {
        if (status === "SUBSCRIBED") void realtimeRefresh.current();
      });
    const onVisible = () => {
      if (document.visibilityState === "visible") void realtimeRefresh.current();
    };
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
      void supabase.removeChannel(channel);
    };
  }, [accountId]);

  useEffect(() => {
    realtimeBusy.current = Boolean(draggedLead) || movingLeadIds.size > 0 || isPending || isSearching || isRefreshing || loadingStages.size > 0;
    if (!realtimeBusy.current && deferredRealtimeRefresh.current) void realtimeRefresh.current();
  }, [draggedLead, movingLeadIds, isPending, isSearching, isRefreshing, loadingStages]);

  function applyBoard(board: CrmPipelineBoard) {
    setColumns(board.columns);
    setOutcomes(board.outcomes);
    setPipelineConfigRevision(board.pipelineConfigRevision);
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
    if (isSearching || isRefreshing || loadingStages.size > 0 || filtersDirty || inFlightStageMoves.current.has(leadId)) return;
    const column = columns.find(({ id }) => id === columnId);
    const sourceColumn = columns.find(({ id }) => pages[id].leads.some((lead) => lead.id === leadId));
    if (!column || !sourceColumn || sourceColumn.id === columnId || pages[columnId].leads.some((lead) => lead.id === leadId)) return;
    const movingLead = pages[sourceColumn.id].leads.find(({ id }) => id === leadId);
    if (!movingLead) return;
    if (outcomes.sold === columnId || outcomes.lost === columnId) {
      setDrawerLead(movingLead);
      return;
    }
    const operation = resolveCrmStageOperation(pendingStageOperations.current, leadId, columnId, () => crypto.randomUUID());
    if (operation.state === "conflict") {
      setError(t("errors.requestFailed"));
      return;
    }
    inFlightStageMoves.current.add(leadId);
    setMovingLeadIds((current) => new Set(current).add(leadId));
    setError(null);
    const destinationStage = CRM_LEAD_STAGES.find((stage) => stage === columnId);
    const optimisticLead = {
      ...movingLead,
      ...(destinationStage ? { stage: destinationStage } : {}),
      pipelinePlacementRevision: (movingLead.pipelinePlacementRevision ?? 1) + 1,
    };
    setPages((current) => ({
      ...current,
      [sourceColumn.id]: {
        ...current[sourceColumn.id],
        leads: current[sourceColumn.id].leads.filter(({ id }) => id !== leadId),
        totalCount: Math.max(0, current[sourceColumn.id].totalCount - 1),
      },
      [columnId]: {
        ...current[columnId],
        leads: [optimisticLead, ...current[columnId].leads],
        totalCount: current[columnId].totalCount + 1,
      },
    }));
    startTransition(async () => {
      try {
        const result = await movePipelineLeadAction({
          leadId,
          columnId,
          fromColumnId: sourceColumn.id,
          expectedLeadRevision: movingLead.pipelinePlacementRevision ?? 1,
          expectedConfigRevision: pipelineConfigRevision,
          operationId: operation.idempotencyKey,
        });
        pendingStageOperations.current.delete(leadId);
        if (result.error) {
          setError(result.error);
          deferredRealtimeRefresh.current = true;
          return;
        }
        setSelectedStage(columnId);
        setAnnouncement(t("pipeline.stageUpdated", { stage: pipelineColumnName(column, t) }));
      } catch {
        setError(t("errors.requestFailed"));
        deferredRealtimeRefresh.current = true;
      } finally {
        inFlightStageMoves.current.delete(leadId);
        setMovingLeadIds((current) => {
          const next = new Set(current);
          next.delete(leadId);
          return next;
        });
      }
    });
  }

  function startDrag(event: DragStartEvent): void {
    const lead = Object.values(pages).flatMap(({ leads }) => leads).find(({ id }) => id === event.active.id);
    setDraggedLead(lead ?? null);
  }

  function endDrag(event: DragEndEvent): void {
    const { active, over } = event;
    setDraggedLead(null);
    if (over && typeof active.id === "string" && typeof over.id === "string") {
      const targetColumnId = over.id.split(":").slice(2).join(":");
      move(active.id, targetColumnId);
    }
  }

  function stageColumn(column: CrmPipelineColumn, viewport: "mobile" | "desktop") {
    const stage = column.id;
    const page = pages[stage];
    const headingId = `crm-stage-${stage}-${viewport}`;
    const isStageLoading = loadingStages.has(stage);
    const hasStageError = stageLoadErrors.has(stage);
    const section = <section className="relative flex min-w-0 flex-col overflow-hidden rounded-[var(--radius-card)] border border-border bg-surface-sunken p-3 pt-4 lg:min-w-[220px]" aria-labelledby={headingId}>
      <span aria-hidden="true" className={`absolute inset-x-0 top-0 h-1 ${PIPELINE_COLOR_CLASSES[column.color]}`} />
      <div className="flex items-center justify-between gap-2">
        <h2 id={headingId} className="min-w-0 break-words text-sm font-bold">{pipelineColumnName(column, t)}</h2>
        <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-bold text-muted-foreground">{page.totalCount}</span>
      </div>
      <div className="mt-3 flex min-h-24 flex-col gap-2">
        {page.leads.map((lead) => <DraggablePipelineLead key={lead.id} id={lead.id} disabled={movingLeadIds.has(lead.id)} className="rounded-[var(--radius-control)] border border-border bg-card p-3 shadow-sm" dragLabel={`${t("pipeline.move")}: ${lead.displayName}`}>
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
            <select aria-label={`${t("pipeline.move")}: ${lead.displayName}`} value={stage} disabled={movingLeadIds.has(lead.id) || isSearching || isRefreshing || loadingStages.size > 0 || filtersDirty} onChange={(event) => {
              move(lead.id, event.target.value);
            }} className="min-h-11 rounded border border-border bg-background px-2 text-xs text-foreground outline-none focus-visible:border-accent">
              {columns.map((option) => <option key={option.id} value={option.id}>{pipelineColumnName(option, t)}</option>)}
            </select>
          </label>
        </DraggablePipelineLead>)}
        {page.leads.length === 0 && <p className="py-5 text-center text-xs text-muted-foreground">{hasAppliedFilters ? t("pipeline.emptyFiltered") : t("pipeline.empty")}</p>}
      </div>
      {page.leads.length < page.totalCount && <div className="mt-3 flex flex-col items-center gap-2">
        {hasStageError && <p className="text-center text-xs text-destructive" role="alert">{t("pipeline.loadFailed")}</p>}
        <Button type="button" variant="outline" className="min-h-11 w-full" onClick={() => void loadMore(column)} disabled={isStageLoading || isSearching || isRefreshing || isPending || filtersDirty} aria-busy={isStageLoading}>
          {isStageLoading ? t("pipeline.loading") : hasStageError ? t("pipeline.retry") : t("pipeline.loadMore", { count: Math.min(CRM_PIPELINE_STAGE_PAGE_SIZE, page.totalCount - page.leads.length) })}
        </Button>
      </div>}
    </section>;
    return viewport === "desktop"
      ? <DroppablePipelineColumn key={`${viewport}-${stage}`} id={`crm:desktop:${stage}`}>{section}</DroppablePipelineColumn>
      : section;
  }

  return (
    <div className="flex flex-col gap-4">
      {error && <p className="text-sm font-bold text-state-critical" role="alert">{error}</p>}
      <p className="sr-only" role="status" aria-live="polite">{announcement}</p>
      {canManagePipeline && <CrmPipelineSettings
        columns={columns}
        outcomes={outcomes}
        counts={pages}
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
      <DndContext sensors={sensors} onDragStart={startDrag} onDragEnd={endDrag} onDragCancel={() => setDraggedLead(null)}>
      <div className="flex gap-2 overflow-x-auto overscroll-x-contain pb-2 lg:hidden" role="group" aria-label={t("pipeline.stageSelector")}>
        {columns.map((column) => <DroppablePipelineTab key={column.id} id={`crm:mobile:${column.id}`} active={selectedColumn.id === column.id} onClick={() => setSelectedStage(column.id)}>
          <span aria-hidden="true" className={`size-2.5 shrink-0 rounded-full ${PIPELINE_COLOR_CLASSES[column.color]}`} />
          <span>{pipelineColumnName(column, t)}</span><span className="text-xs text-muted-foreground">{pages[column.id].totalCount}</span>
        </DroppablePipelineTab>)}
      </div>
      <div className="lg:hidden">{stageColumn(selectedColumn, "mobile")}</div>
      <div className="hidden min-w-0 auto-cols-[minmax(220px,1fr)] grid-flow-col gap-4 overflow-x-auto pb-2 lg:grid" role="region" tabIndex={0} aria-label={t("pipeline.title")}>
        {columns.map((column) => stageColumn(column, "desktop"))}
      </div>
      <DragOverlay dropAnimation={prefersReducedMotion ? null : { duration: 160, easing: "cubic-bezier(0.18, 0.67, 0.6, 1)" }}>
        {draggedLead ? <div className="w-64 rounded-[var(--radius-control)] border border-accent bg-card p-4 shadow-xl"><p className="font-bold">{draggedLead.displayName}</p><p className="mt-1 text-xs text-muted-foreground">{pipelineColumnName(columns.find(({ id }) => pages[id].leads.some(({ id: leadId }) => leadId === draggedLead.id)) ?? columns[0], t)}</p></div> : null}
      </DragOverlay>
      </DndContext>
      <p className="hidden text-xs text-muted-foreground lg:block">{t("pipeline.dragHint")}</p>
      <Button asChild variant="outline" className="min-h-11 self-start"><Link href="/crm/leads">{t("pipeline.manageLeads")}</Link></Button>
      <CrmLeadDrawer lead={drawerLead} open={drawerLead !== null} onOpenChange={(open) => !open && setDrawerLead(null)} onDeleted={removeFromPipeline} onLost={removeFromPipeline} onStageChanged={applyDrawerStageChange} setters={setters} offers={offers} closers={closers} canAssign={canAssign} canManagePipeline={canManagePipeline} canValidateSale={canValidateSale} />
    </div>
  );
}
