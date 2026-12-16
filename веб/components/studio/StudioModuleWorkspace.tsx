"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Plus } from "lucide-react";
import { motion, useReducedMotion } from "framer-motion";
import { DraftEmptyBlock } from "@/components/studio/workspace/DraftEmptyBlock";
import type { DraftEmptyMode } from "@/components/studio/workspace/DraftEmptyBlock";

import type { FeedPostCardAspect } from "@/components/studio/workspace/FeedPostCard";
import {
  type StudioModule,
  findStudioModule,
  usesReelEditor,
  STUDIO_MODULES,
} from "@/components/studio/modules";
import { isCapCutModule } from "@/lib/studio/capcut-gate";
import {
  DEFAULT_REELS_PAGE_SIZE,
  readReelsPageSizeFromStorage,
} from "@/lib/settings/reels-display";
import { ArticleChannels } from "./ArticleChannels";
import type { SitePublications } from "@/lib/articles/site-publications";
import { GlowButton } from "@/components/ui/glow-button";
import { ProductionPanel } from "./production/ProductionPanel";
import { ClubReels } from "./reels/ClubReels";
import gallery from "./reels/gallery.module.css";
import type { CarouselDraft } from "@/lib/studio/carousel-draft-types";
import {
  bootstrapFeed,
  FEED_FETCH_TIMEOUT_MS,
  feedHasPosts,
  readFeedCache,
  shouldSkipFeedNetworkFetch,
  writeFeedCache,
} from "@/lib/studio/feed-client-cache";
import type {
  FeedPost,
  FeedResponse,
  FeedSourceMode,
} from "@/lib/studio/feed-types";
import { SCOUT_SNAPSHOT_UPDATED_EVENT } from "@/lib/settings/scout-search-config";
import { useStudioStore } from "@/lib/studio-store";
import { cn } from "@/lib/cn";
import { isMeshPipelineId } from "@/lib/mesh-roles";

const SPRING = { type: "spring" as const, damping: 25, stiffness: 300 };

/** C-63 — defer heavy modals; mount only when open */
const RazborModal = dynamic(
  () =>
    import("@/components/studio/workspace/RazborModal").then(
      (m) => m.RazborModal,
    ),
  { ssr: false },
);

const CreateCarouselModal = dynamic(
  () =>
    import("@/components/studio/workspace/CreateCarouselModal").then(
      (m) => m.CreateCarouselModal,
    ),
  { ssr: false },
);

/** C-142 — drawer not needed for first paint of module feed */
const GenerationDrawer = dynamic(
  () =>
    import("@/components/studio/GenerationDrawer").then(
      (m) => m.GenerationDrawer,
    ),
  { ssr: false },
);

const VerticalPostCarousel = dynamic(() => import("./workspace/VerticalPostCarousel").then(m => m.VerticalPostCarousel));
const PrototypeLibrary = dynamic(() => import("./reels/PrototypeLibrary").then(m => m.PrototypeLibrary));
import type { CardSummary, Format } from "./production/client";

export type StudioModuleWorkspaceProps = {
  format?: Format;
  fallback?: StudioModule;
  catalogUnavailable?: boolean;
  articlePublications?: SitePublications;
  preview?: import("@/lib/studio-production/public-reel-preview").PublicPreview;
  moduleId: string;
};

function newDraftId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return `draft-${crypto.randomUUID()}`;
  }
  return `draft-${Date.now().toString(36)}`;
}

function CreateReelButton({moduleId}: {moduleId: string}) {
  const router = useRouter();

  return <form data-inline-create={moduleId === "custom-reels" ? "true" : undefined} method="get" action={`/studio/${moduleId}`} onSubmit={event => {
    event.preventDefault();
    const url = `/studio/${moduleId}?edit=new&draft=${crypto.randomUUID()}`;
    if (moduleId === "custom-reels") window.history.pushState(null,"",url);
    else router.push(url);
  }}>
    <input type="hidden" name="edit" value="new"/>
    <button type="submit" data-testid="workspace-create-btn" className={gallery.createLink} title={moduleId === "youtube-shorts" ? "Создать Shorts" : "Создать рилс"} aria-label={moduleId === "youtube-shorts" ? "Создать Shorts" : "Создать рилс"}>
      <Plus aria-hidden size={17}/>{moduleId === "youtube-shorts" && "Создать Shorts"}
    </button>
  </form>;
}

export function StudioModuleWorkspace({ moduleId, preview, format, fallback, catalogUnavailable, articlePublications }: StudioModuleWorkspaceProps) {
  const reduceMotion = useReducedMotion();
  const router = useRouter();
  const [ownerCsrf, setOwnerCsrf] = useState<string | null>();
  const [reelDrafts, setReelDrafts] = useState<CardSummary[]>([]);
  const reelEditor = usesReelEditor(moduleId);
  const isShorts = moduleId === "youtube-shorts";
  // Keep navigation in the same document for all Reels sources, including deep links.
  // Only the protected API opens or creates cards. Query strings carry no permissions.
  const params = useSearchParams();
  const edit = params.get("edit");
  const isClub = moduleId === "custom-reels";
  const draft = params.get("draft");
  const draftId = isClub && edit==="new" && draft && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(draft) ? draft : undefined;
  const selectedEditor = reelEditor && edit && (edit !== "new" || draftId) ? edit : null;
  const refId = params.get("reference");
  const referenceId = isClub && !edit && refId && /^[a-f0-9-]{36}$/.test(refId) ? refId : undefined;
  const publication = useMemo(()=>{
    const origin = params.get("publication");
    if (!isClub || edit || referenceId || !origin?.trim()) return null;
    const code = params.get("code") ?? "";
    const count = (key:string) => {
      const n = params.get(key);
      return n && /^\d{1,15}$/.test(n) ? Number(n) : undefined;
    };
    return {origin,id:origin,title:params.get("title")?.trim().slice(0,200) ?? "",
      code:/^[\w-]{1,64}$/.test(code) ? code : undefined,
      views:count("views"),likes:count("likes"),shares:count("shares"),comments:count("comments"),saves:count("saves")};
  },[params,isClub,edit,referenceId]);
  const editing = Boolean(format && (selectedEditor || referenceId || publication));
  const [visited,setVisited] = useState(!editing);
  useEffect(()=>{if (!editing) setVisited(true);},[editing]);
  const openCard = (card: CardSummary, monitor?: "source" | "script") => {
    const query = new URLSearchParams({edit:card.id});
    if (monitor) query.set("monitor",monitor);
    // The authenticated POST has already committed the draft. Open it in the current
    // workspace; a reload uses the same protected editor route on the server.
    window.history.pushState(null,"",`/studio/${moduleId}?` + query);
  };
  const customModules = useStudioStore((s) => s.customModules);
  const hydrateCustomModules = useStudioStore((s) => s.hydrateCustomModules);
  const setSelectedModuleId = useStudioStore((s) => s.setSelectedModuleId);

  const isCore = STUDIO_MODULES.some((m) => m.id === moduleId);
  const [customReady, setCustomReady] = useState(isCore);

  /** C-142 — paint fixtures immediately (same on SSR + client; cache upgrades in layout). */
  const initialBoot = useMemo(() => bootstrapFeed(moduleId), [moduleId]);
  const [ours, setOurs] = useState<FeedPost[]>(() => initialBoot.ours);
  const [competitors, setCompetitors] = useState<FeedPost[]>(
    () => initialBoot.competitors,
  );
  /** Skeleton only when nothing painted yet (empty custom modules). */
  const [feedLoading, setFeedLoading] = useState(
    () => !feedHasPosts(initialBoot),
  );
  /** Soft background refresh — keeps cards visible (refetch hint). */
  const [feedRefreshing, setFeedRefreshing] = useState(true);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [committedTopic, setCommittedTopic] = useState<string | null>(null);
  const [competitorsLoading, setCompetitorsLoading] = useState(false);
  /** C-30 Razbor — isolated from GenerationDrawer / SSE */
  const [razborPost, setRazborPost] = useState<FeedPost | null>(null);
  const [razborPreviewDraft, setRazborPreviewDraft] =
    useState<CarouselDraft | null>(null);
  /** C-65 Create carousel — separate from Razbor / Drafts */
  const [createCarouselOpen, setCreateCarouselOpen] = useState(false);
  /** C-31: open Drafts from empty-draft CTA on carousel (never CapCut) */
  const [openDraftsNonce, setOpenDraftsNonce] = useState(0);
  /** C-50 — dual-feed page size from Settings (localStorage) */
  const [reelsPageSize, setReelsPageSize] = useState(DEFAULT_REELS_PAGE_SIZE);
  const paintedPostsRef = useRef(feedHasPosts(initialBoot));
  const feedAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (isCore) return;
    let cancelled = false;
    void hydrateCustomModules().finally(() => {
      if (!cancelled) setCustomReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [hydrateCustomModules, isCore]);

  useEffect(() => {
    setReelsPageSize(readReelsPageSizeFromStorage());
  }, []);

  const existingModule = findStudioModule(moduleId, customModules);
  const mod = existingModule || fallback;
  const productionOnly = moduleId === "site-articles" || isShorts || (!!format && !existingModule && !isMeshPipelineId(format.id));

  useEffect(() => {
    if (mod) setSelectedModuleId(moduleId);
  }, [mod, moduleId, setSelectedModuleId]);

  /** Apply last-known cache before paint when module changes (no blank wait). */
  useLayoutEffect(() => {
    const boot = bootstrapFeed(moduleId);
    const cached = moduleId === "custom-reels" ? null : readFeedCache(moduleId);
    const next = cached ?? boot;
    setOurs(next.ours);
    setCompetitors(next.competitors);
    paintedPostsRef.current = feedHasPosts(next);
    setFeedLoading(!paintedPostsRef.current);
    setFeedRefreshing(true);
    setFeedError(null);
    setCommittedTopic(null);
  }, [moduleId]);

  const applyFeedResponse = useCallback(
    (data: FeedResponse, mode: "full" | "competitors") => {
      const nextMode: FeedSourceMode =
        data.sourceMode === "live" || data.sourceMode === "mock"
          ? data.sourceMode
          : "mock";
      if (mode === "full") {
        const oursNext = Array.isArray(data.ours) ? data.ours : [];
        const competitorsNext = Array.isArray(data.competitors)
          ? data.competitors
          : [];
        setOurs(oursNext);
        setCompetitors(competitorsNext);
        paintedPostsRef.current =
          oursNext.length > 0 || competitorsNext.length > 0;
        writeFeedCache(moduleId, {
          ours: oursNext,
          competitors: competitorsNext,
          sourceMode: nextMode,
        });
      } else {
        const competitorsNext = Array.isArray(data.competitors)
          ? data.competitors
          : [];
        setCompetitors(competitorsNext);
        paintedPostsRef.current =
          paintedPostsRef.current || competitorsNext.length > 0;
      }
    },
    [moduleId],
  );

  const fetchFeed = useCallback(
    async (topic?: string, mode: "full" | "competitors" = "full") => {
      if (mode === "full") {
        if (!paintedPostsRef.current) setFeedLoading(true);
        setFeedRefreshing(true);
      } else {
        setCompetitorsLoading(true);
      }
      setFeedError(null);

      feedAbortRef.current?.abort();
      const controller = new AbortController();
      feedAbortRef.current = controller;
      const timeoutId = window.setTimeout(() => {
        controller.abort();
      }, FEED_FETCH_TIMEOUT_MS);

      try {
        const params = new URLSearchParams();
        if (topic && topic.trim()) {
          params.set("topic", topic.trim());
        }
        const qs = params.toString() ? `?${params.toString()}` : "";
        const res = await fetch(
          `/api/studio/${encodeURIComponent(moduleId)}/feed${qs}`,
          { signal: controller.signal },
        );

        if (res.status === 404) {
          if (!paintedPostsRef.current) {
            setOurs([]);
            setCompetitors([]);
          }
          setFeedError("module_not_found");
          return;
        }

        if (!res.ok) {
          if (!paintedPostsRef.current) {
            setFeedError(`feed_error_${res.status}`);
          }
          return;
        }

        const data = (await res.json()) as FeedResponse;
        applyFeedResponse(data, mode);
      } catch (err) {
        const aborted =
          err instanceof DOMException
            ? err.name === "AbortError"
            : err instanceof Error && err.name === "AbortError";
        // C-142 soft-fail: timeout/network → keep fixtures/cache; no blank.
        if (!aborted && !paintedPostsRef.current) {
          setFeedError("feed_network");
        }
      } finally {
        window.clearTimeout(timeoutId);
        // Only the active request may clear flags (avoids abort race on module change).
        if (feedAbortRef.current === controller) {
          feedAbortRef.current = null;
          setFeedLoading(false);
          setFeedRefreshing(false);
          setCompetitorsLoading(false);
        }
      }
    },
    [applyFeedResponse, moduleId],
  );

  /**
   * S51 / S52 — mount / module switch: fetch feed snapshot once (0 Apify).
   * Skip network when localStorage live cache is still fresh (no focus refetch).
   * Topic search always forces network via handleCompetitorsTopicSearch.
   * Never calls /scout/run from this surface.
   */
  useEffect(() => {
    if (editing || productionOnly || (moduleId !== "custom-reels" && shouldSkipFeedNetworkFetch(moduleId))) {
      setFeedLoading(false);
      setFeedRefreshing(false);
      return;
    }
    void fetchFeed(undefined, "full");
    return () => {
      feedAbortRef.current?.abort();
    };
  }, [editing,fetchFeed, moduleId, productionOnly]);

  /** S52 — after Scout «Разведать», refresh competitors from new snapshot. */
  useEffect(() => {
    if (editing || productionOnly) return;
    function onScoutSnap(ev: Event) {
      const detail = (ev as CustomEvent<{ moduleId?: string }>).detail;
      if (detail?.moduleId && detail.moduleId !== moduleId) return;
      void fetchFeed(undefined, "competitors");
    }
    window.addEventListener(SCOUT_SNAPSHOT_UPDATED_EVENT, onScoutSnap);
    return () => {
      window.removeEventListener(SCOUT_SNAPSHOT_UPDATED_EVENT, onScoutSnap);
    };
  }, [editing,fetchFeed, moduleId, productionOnly]);

  /**
   * C-49: topic via Competitors search (replaces ModuleIdeaBar).
   * C-61: must be useCallback — unstable fn retriggers carousel debounce forever.
   */
  const handleCompetitorsTopicSearch = useCallback(
    (topic: string) => {
      const next = topic.trim();
      setCommittedTopic(next || null);
      void fetchFeed(next || undefined, "competitors");
    },
    [fetchFeed],
  );

  /** C-31/C-53: CapCut for reels; all other modules open Drafts tab. */
  const openDraftEditor = useCallback(() => {
    if (isCapCutModule(moduleId)) {
      const id = newDraftId();
      router.push(`/studio/${encodeURIComponent(moduleId)}/edit/${id}`);
      return;
    }
    setOpenDraftsNonce((n) => n + 1);
  }, [moduleId, router]);

  /** C-drafts-always: switch Ours → Черновики after Create draw/publish. */
  const bumpOpenDraftsNonce = useCallback(() => {
    setOpenDraftsNonce((n) => n + 1);
  }, []);

  function openCompetitorEditor(post: FeedPost) {
    if (!isCapCutModule(moduleId)) return;
    const draftId = `ref-${post.id}`;
    const qs = `?ref=${encodeURIComponent(post.id)}`;
    router.push(
      `/studio/${encodeURIComponent(moduleId)}/edit/${encodeURIComponent(draftId)}${qs}`,
    );
  }

  function openRazbor(post: FeedPost) {
    setRazborPreviewDraft(null);
    setRazborPost(post);
  }

  function openDraftPreview(draft: CarouselDraft) {
    const source =
      competitors.find((p) => p.id === draft.sourceCompetitorId) ?? null;
    if (source) {
      setRazborPreviewDraft(draft);
      setRazborPost(source);
    } else {
      setRazborPreviewDraft(draft);
      setRazborPost({
        id: draft.sourceCompetitorId,
        source: "competitor",
        title: draft.title,
        thumbUrl: draft.slides[0]?.imageUrl,
        metrics: { likes: 0, views: 0 },
        sourceMode: "mock",
      });
    }
  }

  function closeRazbor() {
    setRazborPost(null);
    setRazborPreviewDraft(null);
  }

  const unknown = customReady && !mod;
  const showDraft = Boolean(committedTopic);
  const isCarouselEngine = moduleId === "carousel-engine";
  /** C-117: custom-reels is not CapCut, but uses the same 9:16 dual-feed chrome. */
  const isCustomReels = moduleId === "custom-reels";
  const isReels = isCapCutModule(moduleId);
  /** C-120: 2-up dense cards in all feed sections (compact grid chrome). */
  const feedLayout = "grid" as const;
  /** C-121: carousel/other = 4:5; reels modules = 9:16. */
  const feedAspect: FeedPostCardAspect =
    isReels || isCustomReels ? "9/16" : "4/5";
  const draftMode: DraftEmptyMode = isReels ? "capcut" : "drafts";
  const competitorsEmptyLabel = isCarouselEngine
    ? committedTopic
      ? "Нет каруселей по этой теме — попробуйте другую формулировку"
      : "Пока нет каруселей ниши"
    : isCustomReels || isReels
      ? committedTopic
        ? "Нет рилсов по этой теме — попробуйте другую формулировку"
        : "Пока нет рилсов ниши"
      : committedTopic
        ? "Нет постов по этой теме — попробуйте другую формулировку"
        : "Пока нет постов ниши";

  /** C-50: client slice after hydrate; both columns share pageSize. */
  const oursView = useMemo(
    () => ours.slice(0, reelsPageSize),
    [ours, reelsPageSize],
  );
  const competitorsView = useMemo(
    () => competitors.slice(0, reelsPageSize),
    [competitors, reelsPageSize],
  );

  const competitorFeed = (
    <VerticalPostCarousel
      title="Конкуренты"
      tone="competitors"
      moduleId={moduleId}
      posts={competitorsView}
      loading={
        competitors.length === 0
          ? feedLoading || competitorsLoading
          : feedRefreshing || competitorsLoading
      }
      emptyLabel={competitorsEmptyLabel}
      testId="carousel-competitors"
      layout={feedLayout}
      aspectRatio={feedAspect}
      showRazborButton={!isCarouselEngine}
      onRazborClick={
        isCarouselEngine ? undefined : openRazbor
      }
      showEditorButton={isReels}
      onEditorClick={isReels ? openCompetitorEditor : undefined}
      onCompetitorsTopicSearch={handleCompetitorsTopicSearch}
    />
  );

  const desk = editing && format && <div data-testid="studio-module-page" data-module-id={moduleId} className={gallery.editorPage}>
    {isClub ? <Link prefetch={false} href="/studio/custom-reels" className={gallery.deskLink} onClick={event=>{
      if (event.button!==0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      window.history.replaceState(null,"",event.currentTarget.href);
    }}>← К рилсам</Link> : <Link href={`/studio/${moduleId}`} className={gallery.deskLink}>← К Shorts</Link>}
    <ProductionPanel key={draftId ?? selectedEditor ?? referenceId ?? publication?.id} format={format}
      onOwnerAccess={setOwnerCsrf} editTarget={selectedEditor} draftId={draftId} referenceId={referenceId} publication={publication}/>
  </div>;
  if (editing && (!visited || !isClub)) return desk;
  const productionPanel = format && <ProductionPanel key={format.id} format={format} onOwnerAccess={setOwnerCsrf} onCards={reelEditor ? setReelDrafts : undefined}/>;

  return (
    <>
      {desk}
      <motion.div
        hidden={editing}
        inert={editing}
        style={editing ? {display:"none"} : undefined}
        data-testid={editing ? undefined : "studio-module-page"}
        data-module-id={moduleId}
        data-capcut-allowed={isReels ? "true" : "false"}
        className={cn("relative flex flex-col gap-3 pb-0", isCustomReels && !editing && gallery.galleryPage)}
        initial={false}
        animate={{ opacity: 1, y: 0 }}
        transition={reduceMotion ? { duration: 0 } : SPRING}
      >
        <header className="flex flex-col gap-3">
          <div className={isCustomReels ? gallery.pageToolbar : "flex flex-wrap items-start justify-between gap-4"}>
            <h1 className="text-3xl font-semibold tracking-tight text-[var(--text-primary)] md:text-4xl">
              {mod?.label ?? moduleId}
            </h1>
            {mod && reelEditor && !isCustomReels && format && <CreateReelButton moduleId={moduleId}/>}
            {mod ? (
              <div
                data-testid="module-top-nav"
                className="flex flex-wrap items-center justify-end gap-2"
              >
                {productionOnly ? null : isCarouselEngine ? (
                  <GlowButton
                    data-testid="create-carousel-btn"
                    onClick={() => setCreateCarouselOpen(true)}
                  >
                    Создать карусель
                  </GlowButton>
                ) : isCustomReels && format ? null : (
                  <GlowButton
                    data-testid="workspace-create-btn"
                    onClick={openDraftEditor}
                  >
                    Создать
                  </GlowButton>
                )}
              </div>
            ) : null}
          </div>
          {mod && !isCarouselEngine && !isCustomReels ? (
            <p className="max-w-2xl text-[var(--text-muted)]">
              {mod.description}
            </p>
          ) : unknown ? (
            <p className="max-w-2xl text-[var(--text-muted)]">
              Модуль с id «{moduleId}» не найден. Вернитесь на Студию и выберите
              канал из сетки.
            </p>
          ) : !mod ? (
            <p className="max-w-2xl text-[var(--text-muted)]">Загрузка модуля…</p>
          ) : null}
        </header>

        {catalogUnavailable && <p role="status">Производственная карточка недоступна. Серверу нужен каталог форматов из STUDIO_REPO_ROOT.</p>}
        {(moduleId === "site-articles" || moduleId === "tg-articles") && <ArticleChannels session={format ? ownerCsrf : null} publications={articlePublications}/>}
        {!reelEditor && productionPanel}
        {isShorts && <ClubReels csrf={ownerCsrf} posts={[]} limit={reelsPageSize} drafts={ownerCsrf ? reelDrafts : []} loading={false} shorts/>}

        {!unknown && !productionOnly ? (
          <>

            {showDraft && committedTopic ? (
              <DraftEmptyBlock
                topic={committedTopic}
                onOpen={openDraftEditor}
                mode={draftMode}
              />
            ) : null}

            {feedError === "module_not_found" ? (
              <p
                data-testid="feed-error"
                className="rounded-lg border border-[var(--border-glass)] bg-[var(--bg-elevated)] px-4 py-3 text-sm text-[var(--text-muted)]"
              >
                Лента для этого модуля недоступна (404). Custom-плагины могут
                быть пустыми.
              </p>
            ) : null}

            <div className={isCustomReels ? gallery.galleryBody : "flex flex-col gap-2"}>
              {/* S50 CRITICAL: push dual-feed near window bottom — no thick black dead band */}
              <div
                data-testid="workspace-dual-carousels"
                className={isCustomReels || isReels ? gallery.lanes : "grid min-h-[28rem] grid-cols-1 gap-3 lg:grid-cols-2 lg:h-[calc(100dvh-11rem)] lg:min-h-0 lg:items-stretch"}
              >
                {isCustomReels ? <ClubReels preview={preview} paused={editing} create={<CreateReelButton moduleId={moduleId}/>} csrf={ownerCsrf} posts={ownerCsrf === undefined ? [] : ours} limit={reelsPageSize} drafts={ownerCsrf ? reelDrafts : []} loading={feedLoading || ownerCsrf === undefined}/> : <VerticalPostCarousel
                  title="Наши"
                  tone="ours"
                  moduleId={moduleId}
                  posts={oursView}
                  loading={
                    ours.length === 0
                      ? feedLoading
                      : feedRefreshing
                  }
                  emptyLabel="Пока нет наших постов"
                  testId="carousel-ours"
                  layout={feedLayout}
                  aspectRatio={feedAspect}
                  showDraftsButton={true}
                  openDraftsNonce={openDraftsNonce}
                  onSelectDraft={openDraftPreview}
                />}
                {isCustomReels ? <PrototypeLibrary paused={editing} csrf={ownerCsrf} onCard={(card, monitor) => openCard(card, monitor || "source")} feed={[...competitors,...ours]}/> : competitorFeed}
              </div>
            </div>
          </>
        ) : null}
        {!editing && reelEditor && productionPanel && <div id="reels-production" tabIndex={-1} className={gallery.productionAnchor}>{productionPanel}</div>}
      </motion.div>
      {!reelEditor && <GenerationDrawer />}
      {razborPost ? (
        <RazborModal
          open
          post={razborPost}
          previewDraft={razborPreviewDraft}
          competitorPosts={competitors}
          onClose={closeRazbor}
          moduleId={moduleId}
        />
      ) : null}
      {createCarouselOpen ? (
        <CreateCarouselModal
          open
          onClose={() => setCreateCarouselOpen(false)}
          onDraftPersisted={bumpOpenDraftsNonce}
        />
      ) : null}
    </>
  );
}
