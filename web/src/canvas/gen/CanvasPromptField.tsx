import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { TbArrowBackUp, TbLoader2, TbPaperclip, TbWand } from "react-icons/tb";
import type { ApiBaseUrl } from "../../api";
import { streamEnhancedPrompt } from "../../client";
import { getPromptTagContext } from "../../components/prompt/tagUtils";
import { chipClass } from "../../components/ui/ChipSelect";
import type { SavedPrompt } from "../../types";
import { extractError } from "../../utils/extractError";

export function usePromptDraft(apiBaseUrl: ApiBaseUrl, setError: (error: string | null) => void) {
  const [prompt, write] = useState("");
  const [original, setOriginal] = useState<string>();
  const [enhancing, setEnhancing] = useState(false);
  const revision = useRef(0);
  useEffect(() => () => { revision.current++; }, []);

  // Editing, loading another prompt or undoing must supersede any in-flight stream.
  function setPrompt(value: string) {
    revision.current++;
    setEnhancing(false);
    setOriginal(undefined);
    setError(null);
    write(value);
  }

  async function enhance() {
    const request = ++revision.current;
    setError(null);
    setEnhancing(true);
    setOriginal(prompt);
    try {
      const result = await streamEnhancedPrompt(apiBaseUrl, { prompt }, (text) => {
        if (request === revision.current) write(text);
      });
      if (!result.trim()) throw new Error("Prompt enhancement returned an empty response.");
      if (request === revision.current) write(result);
    } catch (error) {
      if (request !== revision.current) return;
      write(prompt);
      setOriginal(undefined);
      setError(extractError(error, "Could not enhance the prompt."));
    } finally {
      if (request === revision.current) {
        revision.current++;
        setEnhancing(false);
      }
    }
  }

  return { prompt, setPrompt, enhance, original, enhancing };
}

type Props = {
  draft: ReturnType<typeof usePromptDraft>;
  textareaRef: RefObject<HTMLTextAreaElement>;
  savedPrompts?: SavedPrompt[];
  onAttachImages?: (files: File[]) => void;
  placeholder: string;
  onSubmit: () => void;
  busy: boolean;
};

export function CanvasPromptField({ draft, textareaRef, savedPrompts, onAttachImages, placeholder, onSubmit, busy }: Props) {
  const { prompt, setPrompt, enhance, original, enhancing } = draft;
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [cursor, setCursor] = useState<number | null>(null);
  const [index, setIndex] = useState(0);
  const tag = cursor && savedPrompts?.length ? getPromptTagContext(prompt, cursor) : null;
  const matches = tag ? savedPrompts!.filter((item) => item.name.toLowerCase().includes(tag.query.toLowerCase())).slice(0, 8) : [];
  const active = matches[index];

  function trackCursor(box: HTMLTextAreaElement) {
    setCursor(box.selectionStart === box.selectionEnd ? box.selectionStart : null);
    setIndex(0);
  }

  function insert(item: SavedPrompt) {
    if (!tag || cursor === null) return;
    const prefix = prompt.slice(0, tag.start) + item.text;
    setPrompt(prefix + prompt.slice(cursor));
    setCursor(null);
    requestAnimationFrame(() => textareaRef.current?.setSelectionRange(prefix.length, prefix.length));
  }

  return (
    <div className="relative flex items-start">
      {matches.length > 0 && (
        <div id={listId} role="listbox" aria-label="Saved prompts"
          className="absolute bottom-full left-0 z-40 mb-1 max-h-48 w-80 max-w-full overflow-y-auto rounded-xl border border-zinc-200 bg-white py-1 text-xs shadow-lg dark:border-zinc-700 dark:bg-zinc-900">
          {matches.map((item, i) => (
            <button key={item.id} type="button" role="option" tabIndex={-1} id={`${listId}-${i}`} aria-selected={i === index}
              className="block w-full px-3 py-1.5 text-left hover:bg-zinc-50 aria-selected:bg-zinc-100 dark:hover:bg-zinc-800 dark:aria-selected:bg-zinc-800"
              onMouseDown={(event) => event.preventDefault()} onClick={() => insert(item)}>
              <span className="block truncate font-medium text-zinc-900 dark:text-zinc-100">!{item.name}</span>
              <span className="block truncate text-zinc-500 dark:text-zinc-400">{item.text}</span>
            </button>
          ))}
        </div>
      )}
      <textarea
        ref={textareaRef}
        data-canvas-prompt
        value={prompt}
        rows={1}
        placeholder={placeholder}
        aria-label="Prompt"
        aria-autocomplete="list"
        aria-controls={active ? listId : undefined}
        aria-activedescendant={active ? `${listId}-${index}` : undefined}
        className="min-w-0 flex-1 resize-none bg-transparent pb-1 pl-4 pr-1 pt-3 text-sm leading-6 text-zinc-900 outline-none placeholder:text-zinc-400 dark:text-zinc-100 dark:placeholder:text-zinc-500"
        onChange={(event) => { setPrompt(event.target.value); trackCursor(event.target); }}
        onSelect={(event) => trackCursor(event.currentTarget)}
        onBlur={() => setCursor(null)}
        onPaste={(event) => {
          if (!onAttachImages) return;
          const files = Array.from(event.clipboardData.files).filter((file) => file.type.startsWith("image/"));
          if (!files.length) return;
          event.preventDefault();
          event.stopPropagation();
          onAttachImages(files);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.shiftKey) return;
          if (active) {
            if (event.key === "Escape") {
              event.preventDefault();
              setCursor(null);
              return;
            }
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const next = (index + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length;
              setIndex(next);
              document.getElementById(`${listId}-${next}`)?.scrollIntoView?.({ block: "nearest" });
              return;
            }
            if (event.key === "Enter" || event.key === "Tab") {
              event.preventDefault();
              insert(active);
              return;
            }
          }
          if (event.key === "Enter") {
            event.preventDefault();
            onSubmit();
          }
        }}
      />
      <div className="mr-2 mt-2 flex items-center text-zinc-500 dark:text-zinc-400">
        {onAttachImages && (
          <>
            <input ref={input} hidden type="file" multiple accept="image/*" aria-label="Image files"
              onChange={(event) => {
                const files = Array.from(event.target.files ?? []).filter((file) => file.type.startsWith("image/"));
                event.target.value = "";
                if (files.length) onAttachImages(files);
              }} />
            <button type="button" title="Attach images" aria-label="Attach images" className={chipClass} onClick={() => input.current?.click()}>
              <TbPaperclip size={15} />
            </button>
          </>
        )}
        {original !== undefined && (
          <button type="button" title="Undo enhancement" aria-label="Undo enhancement" className={chipClass} onClick={() => setPrompt(original)}>
            <TbArrowBackUp size={15} />
          </button>
        )}
        <button type="button" title="Enhance prompt with your configured provider" aria-label="Enhance prompt"
          className={`${chipClass} disabled:opacity-40`} onClick={enhance} disabled={busy || enhancing || !prompt.trim()}>
          {enhancing ? <TbLoader2 size={15} className="animate-spin" /> : <TbWand size={15} />}
        </button>
      </div>
    </div>
  );
}
