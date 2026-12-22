import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { TbMenu2 } from "react-icons/tb";
import { getCurrentUser, getFeatureWorkflowConfig, getHealth, type ApiBaseUrl } from "./client";
import { GenerationDetailPanel } from "./components/GenerationDetailPanel";
import { Sidebar, MobileSidebarOverlay } from "./components/Sidebar";
import { TitleBar } from "./components/TitleBar";
import type { SettingsTab } from "./components/admin/AdminPanel";
import { ConfirmDialog } from "./components/admin/ConfirmDialog";
import { CommandPalette } from "./components/CommandPalette";
import { WelcomeWizard } from "./components/onboarding/WelcomeWizard";
import { createCanvas as createCanvasRecord } from "./canvas/canvasStorage";
import { pickHomeCanvas, STARTER_BOARD_NAME } from "./canvas/starterBoard";
import { GenerateView } from "./generate/GenerateView";
import { useGenerateForm } from "./generate/useGenerateForm";
import { useGenerationActions, type FeatureWorkflows } from "./generate/useGenerationActions";
import { useGenerationHistory } from "./generate/useGenerationHistory";
import { useAppearance } from "./hooks/useAppearance";
import { useRestoreNotice } from "./hooks/useRestoreNotice";
import { useCanvasManager } from "./hooks/useCanvasManager";
import { usePersistedState, usePersistedBoolean, usePersistedNumber } from "./hooks/usePersistedState";
import { useSavedPrompts } from "./hooks/useSavedPrompts";
import { useWorkflowManager } from "./hooks/useWorkflowManager";
import { useIterateThreads } from "./iterate/useIterateThreads";
import type { AppView } from "./lib/appView";
import { buildAppCommands, CANVAS_COMMAND_EVENT, isPaletteShortcut, PALETTE_OPEN_EVENT, parseCommandId, type CanvasCommandDetail, type PaletteCommand } from "./lib/commandPalette";
import { isOnboardingCompleted } from "./lib/onboarding";
import { isPromptSidebarPosition } from "./lib/promptPosition";
import type { CurrentUser } from "./types";
import { assetUrl, initStorageBasePath, onStorageBasePathReady } from "./utils/assets";
import { cn } from "./utils/cn";

const GalleryPanel = lazy(() => import("./components/GalleryPanel").then((module) => ({ default: module.GalleryPanel })));
const AdminPanel = lazy(() => import("./components/admin/AdminPanel").then((module) => ({ default: module.AdminPanel })));
const CanvasWorkspace = lazy(() => import("./canvas").then((module) => ({ default: module.CanvasWorkspace })));
const PromptManagerPanel = lazy(() => import("./components/PromptManagerPanel").then((module) => ({ default: module.PromptManagerPanel })));
const AudioDesk = lazy(() => import("./audioDesk/AudioDesk").then((module) => ({ default: module.AudioDesk })));

function SurfaceFallback() {
  return <div className="flex min-h-48 flex-1 items-center justify-center text-sm text-zinc-500">Loading…</div>;
}

export default function App() {
  const apiBaseUrl = (import.meta.env.VITE_API_BASE_URL ?? "http://127.0.0.1:3001") as ApiBaseUrl;

  const [storageReady, setStorageReady] = useState(false);
  const [currentUser, setCurrentUser] = useState<CurrentUser | null>(null);
  const [enabledProviders, setEnabledProviders] = usePersistedState<Record<string, boolean>>(
    "imgimg.enabledProviders",
    { comfyui: true, openrouter: true, replicate: true, fal: true, kie: true },
  );

  const [showOnboarding, setShowOnboarding] = useState(() => !isOnboardingCompleted());
  const [adminPanelOpen, setAdminPanelOpen] = useState(false);
  const [adminPanelTab, setAdminPanelTab] = useState<SettingsTab | undefined>(undefined);
  const [activeView, setActiveView] = useState<AppView>("generate");
  const [savedPrompts, setSavedPrompts] = useSavedPrompts();
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = usePersistedBoolean("imgimg.sidebarCollapsed", false);
  const [sidebarWidth, setSidebarWidth] = usePersistedNumber("imgimg.sidebarWidth", 288);

  // ── Multi-canvas state ──
  const {
    canvases,
    activeCanvasId,
    setActiveCanvasId,
    refreshCanvasList,
    canvasPreviews,
    handleCanvasCreate,
    handleCanvasDelete,
    handleCanvasRename,
    handleCanvasSelect,
  } = useCanvasManager(apiBaseUrl, storageReady, setActiveView, setSidebarCollapsed);

  // The canvas is home: at launch, reopen the board the user was last on.
  const homeOpenedRef = useRef(false);
  useEffect(() => {
    if (homeOpenedRef.current || canvases.length === 0) return;
    homeOpenedRef.current = true;
    const home = pickHomeCanvas(canvases, activeCanvasId);
    if (!home) return;
    if (home !== activeCanvasId) setActiveCanvasId(home);
    setActiveView("canvas");
  }, [canvases, activeCanvasId, setActiveCanvasId]);

  const [starterDraft, setStarterDraft] = useState<{ canvasId: string; prompt: string } | null>(null);
  const createStarterBoard = useCallback(async (prompt?: string) => {
    try {
      const canvas = await createCanvasRecord(STARTER_BOARD_NAME);
      if (prompt) setStarterDraft({ canvasId: canvas.id, prompt });
      await refreshCanvasList();
      homeOpenedRef.current = true;
      setActiveCanvasId(canvas.id);
      setActiveView("canvas");
    } catch (error) {
      console.error("Could not create the starter board:", error);
    }
  }, [refreshCanvasList, setActiveCanvasId]);

  const [paletteOpen, setPaletteOpen] = useState(false);
  // Where the palette was asked for with a right-click; null when opened from the keyboard.
  const [paletteAnchor, setPaletteAnchor] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const onOpen = (event: Event) => {
      setPaletteAnchor((event as CustomEvent<{ x: number; y: number } | null>).detail ?? null);
      setPaletteOpen(true);
    };
    window.addEventListener(PALETTE_OPEN_EVENT, onOpen);
    return () => window.removeEventListener(PALETTE_OPEN_EVENT, onOpen);
  }, []);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isPaletteShortcut(event)) return;
      event.preventDefault();
      setPaletteAnchor(null);
      setPaletteOpen((open) => !open);
    };
    // Capture phase: text fields on the canvas stop key events from bubbling.
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  const appearance = useAppearance();
  useRestoreNotice();
  const { theme, setTheme } = appearance;

  // ── Workflow & asset type management ──
  const workflowManager = useWorkflowManager(apiBaseUrl);
  const {
    workflowsRemote,
    pinnedWorkflowIds,
    workflowOrg,
    providerStatus,
    assetTypeRegistry,
    refreshWorkflows,
    refreshAssetTypes,
    refreshWorkflowPreviews,
    handleTogglePin,
    handleReorderWorkflows,
    handleCreateFolder,
    handleRenameFolder,
    handleDeleteFolder,
  } = workflowManager;

  const threadStore = useIterateThreads();

  const [generationToDelete, setGenerationToDelete] = useState<string | null>(null);
  // Feature workflow configuration (inpaint/outpaint/rembg)
  const [featureWorkflows, setFeatureWorkflows] = useState<FeatureWorkflows>({
    inpaintWorkflowId: null, outpaintWorkflowId: null, rembgWorkflowId: null,
  });

  const generations = useGenerationHistory(apiBaseUrl, () => void refreshWorkflowPreviews());
  const { history, detail, setDetail, clearSelection, loading, openAsset, registerGeneration } = generations;
  const form = useGenerateForm(apiBaseUrl, workflowsRemote, generations);
  const actions = useGenerationActions(apiBaseUrl, workflowsRemote, featureWorkflows, form, generations);

  const openSettings = useCallback((tab?: SettingsTab) => {
    setAdminPanelTab(tab);
    setAdminPanelOpen(true);
  }, []);

  /** Switch surface and leave whatever generation was open on the last one. */
  function showView(view: AppView) {
    setActiveView(view);
    clearSelection();
    setMobileSidebarOpen(false);
  }

  function showWorkflow(id: string) {
    form.selectWorkflow(id);
    showView("generate");
  }

  function showDashboard() {
    form.setWorkflow("");
    showView("generate");
  }

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const me = await getCurrentUser(apiBaseUrl);
        if (active) setCurrentUser(me);
      } catch {
        if (active) setCurrentUser(null);
      }
    })();
    return () => {
      active = false;
    };
  }, [apiBaseUrl]);

  const isCanvasMode = activeView === "canvas" && activeCanvasId != null;

  const paletteCommands = useMemo(
    () =>
      buildAppCommands({
        canvases,
        activeCanvasId,
        canvasOpen: isCanvasMode,
        workflows: workflowsRemote.filter((w) => w.providerAvailable !== false).map((w) => ({ id: w.id, label: w.label })),
        theme,
      }),
    [canvases, activeCanvasId, isCanvasMode, workflowsRemote, theme],
  );

  const runPaletteCommand = useCallback(
    (command: PaletteCommand) => {
      const { kind, arg } = parseCommandId(command.id);
      switch (kind) {
        case "canvas":
          window.dispatchEvent(new CustomEvent<CanvasCommandDetail>(CANVAS_COMMAND_EVENT, { detail: { id: arg, at: paletteAnchor ?? undefined } }));
          break;
        case "board":
          handleCanvasSelect(arg);
          break;
        case "board-new":
          void handleCanvasCreate();
          break;
        case "view":
          if (arg === "generate") showDashboard();
          else showView(arg as AppView);
          break;
        case "workflow":
          showWorkflow(arg);
          break;
        case "settings":
          openSettings(arg as SettingsTab);
          break;
        case "theme":
          setTheme(theme === "dark" ? "light" : "dark");
          break;
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [handleCanvasSelect, handleCanvasCreate, theme, paletteAnchor],
  );

  // Health check on startup + init Tauri storage path + load feature workflow config
  useEffect(() => {
    void getHealth(apiBaseUrl).catch(() => {});
    void initStorageBasePath();
    void getFeatureWorkflowConfig(apiBaseUrl).then(setFeatureWorkflows).catch(() => {});
    return onStorageBasePathReady(() => setStorageReady(true));
  }, [apiBaseUrl]);

  const promptIsSidebar = form.selectedWorkflow !== null && isPromptSidebarPosition(appearance.promptPosition);

  // Shared by the desktop sidebar and its mobile overlay.
  const sidebarProps = {
    workflow: form.workflow,
    onWorkflowChange: showWorkflow,
    workflows: workflowsRemote.map((w) => ({ id: w.id, label: w.label, providerAvailable: w.providerAvailable, engine: w.engine })),
    pinnedWorkflowIds,
    onTogglePin: handleTogglePin,
    organization: workflowOrg,
    onReorderWorkflows: handleReorderWorkflows,
    onCreateFolder: handleCreateFolder,
    onRenameFolder: handleRenameFolder,
    onDeleteFolder: handleDeleteFolder,
    activeView,
    onGalleryOpen: () => showView("gallery"),
    onPromptsOpen: () => showView("prompts"),
    onAudioOpen: () => showView("audio"),
    canvases,
    activeCanvasId,
    onCanvasDelete: handleCanvasDelete,
    onCanvasRename: handleCanvasRename,
    enabledProviders,
  };

  return (
    <main className="flex h-screen flex-col overflow-hidden bg-zinc-50 text-zinc-900 dark:bg-black dark:text-zinc-100">
      <TitleBar apiBaseUrl={apiBaseUrl} enabledProviders={enabledProviders} />
      {/* Skip navigation link for accessibility */}
      <a href="#main-content" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-100 focus:rounded-lg focus:bg-zinc-600 focus:px-4 focus:py-2 focus:text-white focus:shadow-lg">
        Skip to main content
      </a>
      <div className="flex min-h-0 flex-1">
        {/* Desktop sidebar (hidden below lg) */}
        <Sidebar
          {...sidebarProps}
          onSettingsOpen={() => openSettings()}
          onLogoClick={() => { showDashboard(); setSidebarCollapsed(false); }}
          onCanvasSelect={handleCanvasSelect}
          onCanvasCreate={handleCanvasCreate}
          collapsed={sidebarCollapsed}
          onToggleCollapse={() => setSidebarCollapsed((p) => !p)}
          width={sidebarWidth}
          onWidthChange={setSidebarWidth}
        />

        {/* Mobile sidebar overlay (visible below lg) */}
        <MobileSidebarOverlay open={mobileSidebarOpen} onClose={() => setMobileSidebarOpen(false)}>
          <Sidebar
            {...sidebarProps}
            className="flex h-full w-full flex-col border-r border-zinc-200 bg-white dark:border-zinc-800 dark:bg-black"
            onSettingsOpen={() => { openSettings(); setMobileSidebarOpen(false); }}
            onLogoClick={showDashboard}
            onCanvasSelect={(id) => { handleCanvasSelect(id); setMobileSidebarOpen(false); }}
            onCanvasCreate={() => { handleCanvasCreate(); setMobileSidebarOpen(false); }}
          />
        </MobileSidebarOverlay>

        <div id="main-content" className="relative flex min-w-0 flex-1 flex-col">
          {/* Mobile hamburger button (visible below lg) */}
          <button
            type="button"
            onClick={() => setMobileSidebarOpen(true)}
            className="absolute top-3 left-3 z-10 rounded-lg p-2 text-zinc-600 hover:bg-zinc-100 lg:hidden dark:text-zinc-400 dark:hover:bg-zinc-900"
            aria-label="Open sidebar"
          >
            <TbMenu2 className="h-5 w-5" />
          </button>
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
             <div
              className={cn(
                "mx-auto flex w-full min-h-0 flex-1 flex-col overflow-hidden",
                isCanvasMode ? "max-w-none p-0" : "px-6 pb-6 pt-4",
                !isCanvasMode && (
                  appearance.widthPreference === "full" || activeView === "audio"
                    ? "max-w-none"
                    : promptIsSidebar ? "max-w-none" : "max-w-6xl"
                )
              )}
            >
              {activeView === "gallery" ? (
                <Suspense fallback={<SurfaceFallback />}><GalleryPanel
                  apiBaseUrl={apiBaseUrl}
                  workflows={workflowsRemote}
                  assetTypeRegistry={assetTypeRegistry}
                  models={form.models}
                  items={generations.galleryItems}
                  onItemsChange={generations.setGalleryItems}
                  selectedGenerationId={detail?.generationId ?? null}
                  assetUrl={assetUrl}
                  onOpenAsset={(g, asset) => {
                    setDetail({ generationId: g.id, assetKey: `${asset.type}:${asset.itemIndex ?? "null"}` });
                  }}
                  eventsEnabled={true}
                /></Suspense>
              ) : activeView === "prompts" ? (
                <Suspense fallback={<SurfaceFallback />}><PromptManagerPanel
                  savedPrompts={savedPrompts}
                  onSavedPromptsChange={setSavedPrompts}
                /></Suspense>
              ) : activeView === "audio" ? (
                <Suspense fallback={<SurfaceFallback />}><AudioDesk
                  apiBaseUrl={apiBaseUrl}
                  workflows={workflowsRemote}
                  history={history}
                  enabledProviders={enabledProviders}
                  loading={loading}
                  assetUrl={(asset) => assetUrl(apiBaseUrl, asset)}
                  onRegisterGeneration={registerGeneration}
                  onOpenAsset={openAsset}
                /></Suspense>
              ) : isCanvasMode ? (
                <Suspense fallback={<SurfaceFallback />}><CanvasWorkspace
                  key={activeCanvasId!}
                  threadStore={threadStore}
                  presets={form.presets}
                  apiBaseUrl={apiBaseUrl}
                  canvasWorkflowId={workflowsRemote.find((w) => w.ui?.canvasMode)?.id ?? workflowsRemote[0]?.id ?? ""}
                  canvasId={activeCanvasId!}
                  starterPrompt={!adminPanelOpen && starterDraft?.canvasId === activeCanvasId ? starterDraft?.prompt : undefined}
                  onStarterPromptUsed={() => setStarterDraft(null)}
                  boardName={canvases.find((c) => c.id === activeCanvasId)?.name}
                  selectedModelId={form.selectedModelId}
                  models={form.models}
                  featureWorkflows={featureWorkflows}
                  history={history}
                  workflows={workflowsRemote}
                  assetUrl={(asset) => assetUrl(apiBaseUrl, asset)}
                  onRegisterGeneration={registerGeneration}
                  currentUser={currentUser ? { id: currentUser.id, email: currentUser.email } : null}
                  providerStatus={providerStatus}
                  pinnedReplicateModels={form.pinnedReplicateModels}
                  onPinReplicateModel={form.handlePinReplicateModel}
                  onUnpinReplicateModel={form.handleUnpinReplicateModel}
                  savedPrompts={savedPrompts}
                  onSavedPromptsChange={setSavedPrompts}
                /></Suspense>
              ) : (
                <GenerateView
                  apiBaseUrl={apiBaseUrl}
                  form={form}
                  generations={generations}
                  workflowManager={workflowManager}
                  appearance={appearance}
                  currentUser={currentUser}
                  enabledProviders={enabledProviders}
                  savedPrompts={savedPrompts}
                  storageReady={storageReady}
                  canvases={canvases}
                  canvasPreviews={canvasPreviews}
                  onCanvasSelect={handleCanvasSelect}
                  onCanvasCreate={handleCanvasCreate}
                  onWorkflowOpened={() => setSidebarCollapsed(true)}
                  onSetUpProviders={() => setShowOnboarding(true)}
                  onOpenSettings={openSettings}
                  onRequestDelete={setGenerationToDelete}
                  onFillSlot={(generationId, slotIndex, assetType) => void actions.onRegen(generationId, slotIndex, assetType)}
                />
              )}
            </div>
          </div>
        </div>
      </div>

      <GenerationDetailPanel
        open={detail !== null}
        selection={detail}
        generation={generations.detailGeneration}
        workflows={workflowsRemote}
        assetTypeRegistry={assetTypeRegistry}
        apiBaseUrl={apiBaseUrl}
        assetUrl={assetUrl}
        modelNameById={form.modelNameById}
        isAdmin={true}
        loading={loading}
        onClose={() => setDetail(null)}
        onSelectAssetKey={(next) => setDetail((prev) => (prev ? { ...prev, assetKey: next } : prev))}
        onDeleteGeneration={setGenerationToDelete}
        onCancelGeneration={(generationId) => void generations.onCancelGeneration(generationId)}
        onRetryGeneration={(generationId) => void generations.onRetryGeneration(generationId)}
        onUsePrompt={form.reusePrompt}
        onGenerateAgain={(g) => void actions.onGenerateAgain(g)}
        onRegenerateItem={(generationId, itemIndex, assetType, promptPrefix) =>
          void actions.onRegen(generationId, itemIndex, assetType, { closeDetail: true, promptPrefix })
        }
        onSendToWorkflow={form.sendToWorkflow}
        onOutpaint={featureWorkflows.outpaintWorkflowId ? (imageUrl, params, sourcePrompt) => void actions.onOutpaint(imageUrl, params, sourcePrompt) : undefined}
        onInpaint={featureWorkflows.inpaintWorkflowId ? (params) => void actions.onInpaint(params) : undefined}
        onDownloadAll={(generationId) => void actions.onDownloadAll(generationId)}
        onRemoveBackground={featureWorkflows.rembgWorkflowId ? (generationId, itemIndex) => actions.onRemoveBackground(generationId, itemIndex) : undefined}
        rembgProcessing={actions.detailRembgProcessing}
        featureWorkflowStatus={{
          inpaintConfigured: !!featureWorkflows.inpaintWorkflowId,
          outpaintConfigured: !!featureWorkflows.outpaintWorkflowId,
          rembgConfigured: !!featureWorkflows.rembgWorkflowId,
        }}
        assetVersions={generations.assetVersions}
        onSetActiveVersion={generations.onSetActiveVersion}
        versionSwitching={generations.versionSwitching}
      />

      <Suspense fallback={null}><AdminPanel
        isOpen={adminPanelOpen}
        onClose={() => { setAdminPanelOpen(false); setAdminPanelTab(undefined); void refreshWorkflows(); void refreshAssetTypes(); void form.refreshModels(); void getFeatureWorkflowConfig(apiBaseUrl).then(setFeatureWorkflows).catch(() => {}); }}
        apiBaseUrl={apiBaseUrl}
        theme={theme}
        onThemeChange={setTheme}
        widthPreference={appearance.widthPreference}
        onWidthPreferenceChange={appearance.setWidthPreference}
        enabledProviders={enabledProviders}
        onEnabledProvidersChange={setEnabledProviders}
        cardSize={appearance.cardSize}
        onCardSizeChange={appearance.setCardSize}
        cardThumbnailMode={appearance.cardThumbnailMode}
        onCardThumbnailModeChange={appearance.setCardThumbnailMode}
        promptPosition={appearance.promptPosition}
        onPromptPositionChange={appearance.setPromptPosition}
        onWorkflowsChanged={() => void refreshWorkflows()}
        initialTab={adminPanelTab}
      /></Suspense>

      <ConfirmDialog
        isOpen={generationToDelete !== null}
        title="Delete generation?"
        message="This permanently removes the generation and its local assets."
        confirmLabel="Delete"
        onCancel={() => setGenerationToDelete(null)}
        onConfirm={() => {
          const id = generationToDelete;
          setGenerationToDelete(null);
          if (id) void generations.onDelete(id);
        }}
      />

      {showOnboarding && (
        <WelcomeWizard
          onComplete={(prompt, openWorkflows) => {
            setShowOnboarding(false);
            void refreshWorkflows();
            if (canvases.length === 0 || prompt) void createStarterBoard(prompt);
            if (openWorkflows) openSettings("workflows");
          }}
        />
      )}

      {paletteOpen && (
        <CommandPalette commands={paletteCommands} onRun={runPaletteCommand} onClose={() => setPaletteOpen(false)} anchor={paletteAnchor} />
      )}
    </main>
  );
}
