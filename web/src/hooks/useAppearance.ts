import { useEffect, useRef } from "react";
import type { CardSize, CardThumbnailMode, PromptPosition, ThemePreference, WidthPreference } from "../components/preferences";
import { clampPromptSidebarWidth, DEFAULT_PROMPT_SIDEBAR_WIDTH, parsePromptPosition } from "../lib/promptPosition";
import {
  applyUiScaleShortcut,
  clampUiScale,
  DEFAULT_UI_SCALE,
  parseUiScale,
  UI_SCALE_STORAGE_KEY,
} from "../lib/uiScale";
import { usePersistedState } from "./usePersistedState";

/** Theme, scale and layout preferences, applied to the document. */
export function useAppearance() {
  const [theme, setTheme] = usePersistedState<ThemePreference>("imgimg.theme.v1", "dark", {
    serialize: (v) => v,
    deserialize: (v) => (v === "light" ? "light" : "dark"),
  });
  const [uiScale, setUiScale] = usePersistedState<number>(UI_SCALE_STORAGE_KEY, DEFAULT_UI_SCALE, {
    serialize: (v) => String(clampUiScale(v)),
    deserialize: parseUiScale,
  });
  const uiScaleRef = useRef(uiScale);
  const [widthPreference, setWidthPreference] = usePersistedState<WidthPreference>("imgimg.widthPreference.v1", "fixed", {
    serialize: (v) => v,
    deserialize: (v) => (v === "full" ? "full" : "fixed"),
  });
  const [promptPosition, setPromptPosition] = usePersistedState<PromptPosition>("imgimg.promptPosition.v1", "bottom", {
    serialize: (v) => v,
    deserialize: parsePromptPosition,
  });
  const [promptSidebarWidth, setPromptSidebarWidth] = usePersistedState<number>("imgimg.promptSidebarWidth.v1", DEFAULT_PROMPT_SIDEBAR_WIDTH, {
    serialize: (v) => String(clampPromptSidebarWidth(v)),
    deserialize: clampPromptSidebarWidth,
  });
  const [cardSize, setCardSize] = usePersistedState<CardSize>("imgimg.cardSize.v1", "medium", {
    serialize: (v) => v,
    deserialize: (v) => (v === "small" || v === "large" ? v : "medium"),
  });
  const [cardThumbnailMode, setCardThumbnailMode] = usePersistedState<CardThumbnailMode>("imgimg.cardThumbnailMode.v1", "latest", {
    serialize: (v) => v,
    deserialize: (v) => (v === "gradient" || v === "random-gradient" ? v : "latest"),
  });

  // Apply theme to document
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", theme === "dark");
    root.style.colorScheme = theme;
  }, [theme]);

  useEffect(() => {
    const scale = clampUiScale(uiScale);
    uiScaleRef.current = scale;
    document.documentElement.style.setProperty("--imgimg-ui-scale", String(scale));
  }, [uiScale]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const nextScale = applyUiScaleShortcut(uiScaleRef.current, event);
      if (nextScale === null) return;

      event.preventDefault();
      uiScaleRef.current = nextScale;
      setUiScale(nextScale);
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [setUiScale]);

  return {
    theme, setTheme,
    widthPreference, setWidthPreference,
    promptPosition, setPromptPosition,
    promptSidebarWidth, setPromptSidebarWidth,
    cardSize, setCardSize,
    cardThumbnailMode, setCardThumbnailMode,
  };
}

export type Appearance = ReturnType<typeof useAppearance>;
