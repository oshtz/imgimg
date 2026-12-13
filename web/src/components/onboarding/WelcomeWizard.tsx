import { useState, useCallback, useEffect, useRef } from "react";
import { TbCheck, TbX, TbExternalLink } from "react-icons/tb";
import * as tauri from "../../tauri-api";
import { setOnboardingCompleted } from "../../lib/onboarding";

interface ProviderConfig {
  id: string;
  label: string;
  description: string;
  keyPlaceholder: string;
  signupUrl: string;
  signupLabel: string;
}

const PROVIDERS: ProviderConfig[] = [
  {
    id: "replicate",
    label: "Replicate",
    description: "Images, video, and audio from thousands of models. Pay per generation.",
    keyPlaceholder: "r8_...",
    signupUrl: "https://replicate.com/account/api-tokens",
    signupLabel: "replicate.com",
  },
  {
    id: "fal",
    label: "FAL",
    description: "Fast image, video, and audio generation.",
    keyPlaceholder: "fal_...",
    signupUrl: "https://fal.ai/dashboard/keys",
    signupLabel: "fal.ai",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    description: "LLM-based image generation (Gemini, GPT, etc.)",
    keyPlaceholder: "sk-or-...",
    signupUrl: "https://openrouter.ai/keys",
    signupLabel: "openrouter.ai",
  },
];

type Step = "welcome" | "providers" | "done";

interface ProviderState {
  key: string;
  status: "idle" | "validating" | "verified" | "configured" | "invalid" | "unreachable";
  expanded: boolean;
}

type ComfyCheck = "idle" | "checking" | "offline" | { url: string };

export function WelcomeWizard(props: {
  onComplete: (prompt?: string, openWorkflows?: boolean) => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState<Step>("welcome");
  const [providerStates, setProviderStates] = useState<Record<string, ProviderState>>(() => {
    const initial: Record<string, ProviderState> = {};
    for (const p of PROVIDERS) {
      initial[p.id] = { key: "", status: "idle", expanded: false };
    }
    return initial;
  });
  const [comfy, setComfy] = useState<ComfyCheck>("idle");
  const checking = comfy === "checking" || Object.values(providerStates).some((p) => p.status === "validating");

  async function checkComfy() {
    setComfy("checking");
    try {
      const { comfyui } = await tauri.getProviderStatus();
      const instance = comfyui.instances.find((item) => item.healthy);
      setComfy(instance ? { url: new URL(instance.url).origin } : "offline");
    } catch {
      setComfy("offline");
    }
  }

  function finish(prompt?: string, openWorkflows = false) {
    setOnboardingCompleted();
    props.onComplete(prompt?.trim() || undefined, openWorkflows);
  }

  const handleKeyChange = useCallback((providerId: string, value: string) => {
    setProviderStates((prev) => ({
      ...prev,
      [providerId]: { ...prev[providerId], key: value, status: "idle" },
    }));
  }, []);

  const handleValidateKey = useCallback(async (provider: ProviderConfig) => {
    const state = providerStates[provider.id];
    if (!state?.key) return;

    setProviderStates((prev) => ({
      ...prev,
      [provider.id]: { ...prev[provider.id], status: "validating" },
    }));

    try {
      const result = await tauri.verifyProviderCredential(provider.id, state.key);
      const nextStatus = result.state === "verified"
        ? "verified"
        : result.state === "configured_unverified"
          ? "configured"
          : result.state;

      setProviderStates((prev) => ({
        ...prev,
        [provider.id]: { ...prev[provider.id], status: nextStatus },
      }));
    } catch {
      setProviderStates((prev) => ({
        ...prev,
        [provider.id]: { ...prev[provider.id], status: "invalid" },
      }));
    }
  }, [providerStates]);

  const toggleExpanded = useCallback((providerId: string) => {
    setProviderStates((prev) => ({
      ...prev,
      [providerId]: { ...prev[providerId], expanded: !prev[providerId].expanded },
    }));
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.querySelector<HTMLElement>("button, input, a[href]")?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled]), a[href]"));
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    dialog.addEventListener("keydown", handleKeyDown);
    return () => dialog.removeEventListener("keydown", handleKeyDown);
  }, [step]);

  return (
    <div className="fixed inset-0 z-9999 flex items-center justify-center bg-black/60 backdrop-blur-xs">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="onboarding-title" className="relative mx-4 max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-zinc-200 bg-white p-8 shadow-2xl dark:border-zinc-800 dark:bg-zinc-950">
        {step === "welcome" && (
          <WelcomeStep
            onGetStarted={() => setStep("providers")}
            onSkip={() => finish()}
          />
        )}
        {step === "providers" && (
          <ProvidersStep
            providers={PROVIDERS}
            providerStates={providerStates}
            onKeyChange={handleKeyChange}
            onValidate={handleValidateKey}
            onToggleExpanded={toggleExpanded}
            comfy={comfy}
            onCheckComfy={checkComfy}
            onContinue={() => setStep("done")}
            checking={checking}
          />
        )}
        {step === "done" && (
          <DoneStep local={typeof comfy === "object"} onFinish={finish} />
        )}
      </div>
    </div>
  );
}

function WelcomeStep(props: {
  onGetStarted: () => void;
  onSkip: () => void;
}) {
  return (
    <div className="flex flex-col items-center gap-6 text-center">
      <h1 id="onboarding-title" className="text-2xl font-semibold text-zinc-900 dark:text-zinc-100">
        Welcome to imgimg
      </h1>
      <p className="max-w-sm text-sm text-zinc-500 dark:text-zinc-400">
        Generate on your own hardware with ComfyUI or use a cloud provider.
        Keep your prompts, references and results together on one board.
      </p>
      <div className="flex flex-col gap-2">
        <button
          type="button"
          onClick={props.onGetStarted}
          className="rounded-lg bg-zinc-900 px-6 py-2.5 text-sm font-medium text-white transition-colors hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
        >
          Get Started
        </button>
        <button
          type="button"
          onClick={props.onSkip}
          className="rounded-lg px-6 py-2 text-sm text-zinc-500 transition-colors hover:text-zinc-700 disabled:opacity-50 dark:text-zinc-400 dark:hover:text-zinc-300"
        >
          Skip Setup
        </button>
      </div>
    </div>
  );
}

function ProvidersStep(props: {
  providers: ProviderConfig[];
  providerStates: Record<string, ProviderState>;
  onKeyChange: (providerId: string, value: string) => void;
  onValidate: (provider: ProviderConfig) => void;
  onToggleExpanded: (providerId: string) => void;
  onContinue: () => void;
  comfy: ComfyCheck;
  onCheckComfy: () => void;
  checking: boolean;
}) {
  return (
    <div className="flex flex-col gap-5">
      <div>
        <h2 id="onboarding-title" className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
          Choose where to generate
        </h2>
        <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
          Check your local server or add a cloud API key. You can also explore the board without connecting.
        </p>
      </div>

      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-3 rounded-lg border border-zinc-200 px-4 py-3 dark:border-zinc-800">
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-medium text-zinc-900 dark:text-zinc-100">ComfyUI</h3>
            <p role="status" className="mt-0.5 break-words text-xs text-zinc-500 dark:text-zinc-400">
              {typeof props.comfy === "object" ? `Connected to ${props.comfy.url}`
                : props.comfy === "offline" ? "Start ComfyUI and check again in 10 seconds. The default is localhost:8188."
                : "Use a running server. No API key needed."}
            </p>
          </div>
          <button
            type="button"
            onClick={props.onCheckComfy}
            disabled={props.comfy === "checking"}
            className="rounded-lg bg-zinc-100 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-200 disabled:opacity-50 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700"
          >
            {props.comfy === "checking" ? "Checking…" : "Check connection"}
          </button>
        </div>
        {props.providers.map((provider) => {
          const state = props.providerStates[provider.id];
          return (
            <ProviderCard
              key={provider.id}
              provider={provider}
              state={state}
              onKeyChange={(value) => props.onKeyChange(provider.id, value)}
              onValidate={() => props.onValidate(provider)}
              onToggleExpanded={() => props.onToggleExpanded(provider.id)}
            />
          );
        })}
      </div>

      <button
        type="button"
        onClick={props.onContinue}
        disabled={props.checking}
        className="rounded-lg bg-zinc-900 hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-white disabled:cursor-not-allowed disabled:bg-zinc-100 disabled:text-zinc-400 dark:disabled:bg-zinc-800 dark:disabled:text-zinc-500 px-6 py-2.5 text-sm font-medium text-white transition-colors"
      >
        Continue
      </button>
    </div>
  );
}

function ProviderCard(props: {
  provider: ProviderConfig;
  state: ProviderState;
  onKeyChange: (value: string) => void;
  onValidate: () => void;
  onToggleExpanded: () => void;
}) {
  const { provider, state } = props;

  return (
    <div className="rounded-lg border border-zinc-200 dark:border-zinc-800">
      <button
        type="button"
        onClick={props.onToggleExpanded}
        className="flex w-full items-center gap-3 px-4 py-3 text-left"
      >
        <div className="flex-1">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
              {provider.label}
            </span>
            {state.status === "verified" && (
              <span className="flex items-center gap-1 text-[10px] font-medium text-green-600 dark:text-green-400">
                <TbCheck className="h-3 w-3" /> Verified
              </span>
            )}
            {state.status === "configured" && (
              <span className="flex items-center gap-1 text-[10px] font-medium text-amber-600 dark:text-amber-400">
                <TbCheck className="h-3 w-3" /> Saved, unverified
              </span>
            )}
            {state.status === "invalid" && (
              <span className="flex items-center gap-1 text-[10px] font-medium text-red-500">
                <TbX className="h-3 w-3" /> Invalid
              </span>
            )}
            {state.status === "unreachable" && (
              <span className="flex items-center gap-1 text-[10px] font-medium text-amber-600 dark:text-amber-400">
                <TbX className="h-3 w-3" /> Unreachable
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            {provider.description}
          </p>
        </div>
        <span className="text-zinc-400">
          {state.expanded ? "\u25BE" : "\u25B8"}
        </span>
      </button>

      {state.expanded && (
        <div className="border-t border-zinc-100 px-4 py-3 dark:border-zinc-800">
          <div className="flex gap-2">
            <input
              id={`provider-key-${provider.id}`}
              aria-label={`${provider.label} API key`}
              type="password"
              disabled={state.status === "validating"}
              value={state.key}
              onChange={(e) => props.onKeyChange(e.target.value)}
              placeholder={`API Token: ${provider.keyPlaceholder}`}
              onKeyDown={(e) => {
                if (e.key === "Enter" && state.key) props.onValidate();
              }}
              className="flex-1 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs text-zinc-800 outline-hidden focus:border-zinc-400 focus:ring-2 focus:ring-zinc-400/40 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
            />
            <button
              type="button"
              onClick={props.onValidate}
              disabled={!state.key || state.status === "validating"}
              className="rounded-lg bg-zinc-100 px-3 py-1.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-200 disabled:opacity-50 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700"
            >
              {state.status === "validating" ? "Checking..." : "Verify"}
            </button>
          </div>
          <a
            href={provider.signupUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-2 inline-flex items-center gap-1 text-[11px] text-zinc-400 transition-colors hover:text-zinc-600 dark:hover:text-zinc-300"
          >
            Get a key at {provider.signupLabel} <TbExternalLink className="h-3 w-3" />
          </a>
        </div>
      )}
    </div>
  );
}

function DoneStep(props: {
  local: boolean;
  onFinish: (prompt?: string, openWorkflows?: boolean) => void;
}) {
  const [prompt, setPrompt] = useState("A tiny lighthouse on a rocky island at blue hour, warm windows, hand-painted gouache");
  return (
    <div className="flex flex-col gap-5">
      <div>
        <h2 id="onboarding-title" className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
          Start your first board
        </h2>
        <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
          Edit this example or write your own. Pick a workflow on the board and press Generate when ready.
        </p>
      </div>
      <textarea
        aria-label="First prompt"
        className="w-full resize-none rounded-lg border border-zinc-200 bg-white p-3 text-sm text-zinc-800 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
        rows={3}
        value={prompt}
        onChange={(event) => setPrompt(event.target.value)}
      />
      {props.local && (
        <div className="text-sm text-zinc-500 dark:text-zinc-400">
          <p>For local generation, add a single-image workflow in Settings → Workflows.</p>
          <button
            type="button"
            onClick={() => props.onFinish(prompt, true)}
            className="mt-1 underline underline-offset-2"
          >
            Add a ComfyUI workflow
          </button>
        </div>
      )}
      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={() => props.onFinish()}
          className="rounded-lg px-4 py-2.5 text-sm text-zinc-500 hover:text-zinc-700 dark:text-zinc-400 dark:hover:text-zinc-300"
        >
          Start blank
        </button>
        <button
          type="button"
          onClick={() => props.onFinish(prompt)}
          className="rounded-lg bg-zinc-900 px-6 py-2.5 text-sm font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
        >
          Open board
        </button>
      </div>
    </div>
  );
}
