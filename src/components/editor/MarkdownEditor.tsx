import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  isolateHistory,
} from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { yamlFrontmatter } from "@codemirror/lang-yaml";
import {
  HighlightStyle,
  bracketMatching,
  indentUnit,
  syntaxHighlighting,
} from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState } from "@codemirror/state";
import {
  EditorView,
  drawSelection,
  highlightActiveLine,
  keymap,
  lineNumbers,
  placeholder as cmPlaceholder,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
} from "react";

import {
  createMarkdownKeymap,
  formatTablesInEditor,
  insertTextAtCursor,
} from "@/lib/markdown/commands";
import {
  convertHtmlToMarkdown,
  shouldConvertHtmlPaste,
} from "@/lib/markdown/htmlToMarkdown";
import * as api from "@/lib/tauri/api";
import {
  DEFAULT_EDITOR_PREFS,
  EDITOR_FONT_STACKS,
  clampEditorFontSize,
  clampEditorLineHeight,
  clampEditorZoomLevel,
  normalizeEditorTabSize,
  type EditorFontFamily,
} from "@/types/settings";

export interface EditorSelectionRect {
  top: number;
  left: number;
  bottom: number;
}

export interface EditorSelectionChange {
  text: string;
  from: number;
  to: number;
  rect: EditorSelectionRect | null;
}

export interface MarkdownEditorHandle {
  getView: () => EditorView | null;
  scrollToSourceLine: (line: number) => void;
  insertText: (text: string) => void;
  replaceRange: (from: number, to: number, text: string) => boolean;
  formatTables: () => number;
  focus: () => void;
}

export interface MarkdownEditorProps {
  value: string;
  onChange: (next: string) => void;
  onCursorChange?: (line: number, col: number) => void;
  onSelectionChange?: (sel: EditorSelectionChange) => void;
  onScrollLine?: (line: number, ratio: number) => void;
  onPasteImageBytes?: (
    bytes: number[],
    extension: string | null,
    preferredName: string | null,
    appendNewline?: boolean
  ) => Promise<boolean | void>;
  onRequestInsertImage?: () => void;
  onFormatTablesTriggered?: () => void;
  onHtmlConverted?: () => void;
  placeholder?: string;
  focusMode?: boolean;
  showLineNumbers?: boolean;
  fontFamily?: EditorFontFamily;
  fontSize?: number;
  lineHeight?: number;
  tabSize?: number;
  zoomLevel?: number;
  tabId?: string;
  openTabIds?: string[];
  isLoading?: boolean;
}

const markdownLanguageExtension = yamlFrontmatter({
  content: markdown({
    base: markdownLanguage,
    codeLanguages: languages,
  }),
});

const lightHighlightStyle = HighlightStyle.define([
  { tag: tags.heading1, fontSize: "1.35em", fontWeight: "700", color: "var(--he-text-primary, #18181b)" },
  { tag: tags.heading2, fontSize: "1.2em", fontWeight: "700", color: "var(--he-text-primary, #18181b)" },
  { tag: tags.heading3, fontSize: "1.08em", fontWeight: "600", color: "var(--he-text-primary, #27272a)" },
  { tag: [tags.heading4, tags.heading5, tags.heading6], fontWeight: "600", color: "var(--he-text-secondary, #3f3f46)" },
  { tag: tags.strong, fontWeight: "700", color: "var(--he-text-primary, #18181b)" },
  { tag: tags.emphasis, fontStyle: "italic", color: "var(--he-text-primary, #27272a)" },
  { tag: tags.strikethrough, textDecoration: "line-through", color: "var(--he-text-muted, #71717a)" },
  { tag: tags.link, color: "var(--he-link, #2563eb)", textDecoration: "underline" },
  { tag: tags.url, color: "var(--he-link, #3b82f6)" },
  { tag: tags.quote, color: "var(--he-text-secondary, #52525b)", fontStyle: "italic" },
  { tag: tags.monospace, color: "var(--he-inline-code-text, #b91c1c)", backgroundColor: "var(--he-code-bg, #f4f4f5)", borderRadius: "3px" },
  { tag: tags.propertyName, color: "var(--he-syntax-property, #0369a1)" },
  { tag: tags.string, color: "var(--he-syntax-string, #15803d)" },
  { tag: tags.number, color: "var(--he-syntax-number, #b45309)" },
  { tag: tags.keyword, color: "var(--he-syntax-keyword, #7c3aed)" },
  { tag: tags.comment, color: "var(--he-text-muted, #a1a1aa)" },
  { tag: tags.meta, color: "var(--he-text-muted, #71717a)" },
  { tag: tags.processingInstruction, color: "var(--he-text-muted, #a1a1aa)" },
]);

const minimalistLightTheme = EditorView.theme({
  "&": {
    height: "100%",
    backgroundColor: "var(--he-bg-editor, #F8F8F9)",
    color: "var(--he-text-primary, #18181b)",
  },
  ".cm-scroller": {
    overflow: "auto",
    padding: "24px 0 40vh 0",
  },
  ".cm-content": {
    padding: "0 36px",
    caretColor: "var(--he-text-primary, #18181b)",
  },
  ".cm-gutters": {
    backgroundColor: "var(--he-bg-editor, #F8F8F9)",
    color: "var(--he-text-muted, #c4c4cc)",
    border: "none",
    paddingLeft: "10px",
    paddingRight: "6px",
    userSelect: "none",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "transparent",
    color: "var(--he-text-secondary, #71717a)",
  },
  ".cm-activeLine": {
    backgroundColor: "var(--he-cm-active-line, rgba(15, 23, 42, 0.028))",
  },
  ".cm-selectionBackground, ::selection": {
    backgroundColor: "var(--he-border-subtle, #e4e4e7) !important",
  },
  "&.cm-focused .cm-selectionBackground": {
    backgroundColor: "var(--he-selection, #dbeafe) !important",
  },
  "&.cm-focused": {
    outline: "none",
  },
  ".cm-cursor": {
    borderLeftColor: "var(--he-text-primary, #18181b)",
    borderLeftWidth: "1.5px",
  },
  ".cm-selectionMatch": {
    backgroundColor:
      "color-mix(in srgb, var(--he-selection, #dbeafe) 70%, transparent)",
  },
  ".cm-panels": {
    backgroundColor: "var(--he-bg-elevated, #ffffff)",
    color: "var(--he-text-primary, #18181b)",
  },
  ".cm-panels.cm-panels-top": {
    borderBottom: "1px solid var(--he-border-subtle, #e4e4e7)",
  },
  ".cm-panels.cm-panels-bottom": {
    borderTop: "1px solid var(--he-border-subtle, #e4e4e7)",
  },
  ".cm-textfield": {
    backgroundColor: "var(--he-bg-app, #ffffff)",
    color: "var(--he-text-primary, #18181b)",
    border: "1px solid var(--he-border-subtle, #e4e4e7)",
    borderRadius: "4px",
  },
  ".cm-button": {
    backgroundImage: "none",
    backgroundColor: "var(--he-bg-muted, #f4f4f5)",
    color: "var(--he-text-primary, #18181b)",
    border: "1px solid var(--he-border-subtle, #e4e4e7)",
    borderRadius: "4px",
  },
});

function createTypographyTheme(
  fontFamily: EditorFontFamily,
  fontSize: number,
  lineHeight: number,
  zoomLevel = 100
) {
  const safeFontSize = clampEditorFontSize(fontSize);
  const safeZoom = clampEditorZoomLevel(zoomLevel);
  const scaledFontSize =
    Math.round(safeFontSize * (safeZoom / 100) * 10) / 10;
  const safeLineHeight = clampEditorLineHeight(lineHeight);
  const fontStack = EDITOR_FONT_STACKS[fontFamily] ?? EDITOR_FONT_STACKS.mono;
  return EditorView.theme({
    "&": {
      fontSize: `${scaledFontSize}px`,
    },
    ".cm-scroller": {
      fontFamily: fontStack,
      lineHeight: String(safeLineHeight),
    },
  });
}

function createTabSizeExtensions(tabSize: number) {
  const safeTabSize = normalizeEditorTabSize(tabSize);
  return [
    EditorState.tabSize.of(safeTabSize),
    indentUnit.of(" ".repeat(safeTabSize)),
  ];
}

function inferExtensionFromMime(mime: string, fallbackName?: string): string {
  if (fallbackName && fallbackName.includes(".")) {
    const ext = fallbackName.split(".").pop()?.toLowerCase();
    if (ext) return ext;
  }
  const map: Record<string, string> = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/gif": "gif",
    "image/webp": "webp",
    "image/svg+xml": "svg",
    "image/bmp": "bmp",
    "image/avif": "avif",
  };
  return map[mime.toLowerCase()] || "png";
}

export const MarkdownEditor = forwardRef<MarkdownEditorHandle, MarkdownEditorProps>(
  function MarkdownEditor(
    {
      value,
      onChange,
      onCursorChange,
      onSelectionChange,
      onScrollLine,
      onPasteImageBytes,
      onRequestInsertImage,
      onFormatTablesTriggered,
      onHtmlConverted,
      placeholder = "开始写作...",
      focusMode = false,
      showLineNumbers = false,
      fontFamily = DEFAULT_EDITOR_PREFS.fontFamily,
      fontSize = DEFAULT_EDITOR_PREFS.fontSize,
      lineHeight = DEFAULT_EDITOR_PREFS.lineHeight,
      tabSize = DEFAULT_EDITOR_PREFS.tabSize,
      zoomLevel = DEFAULT_EDITOR_PREFS.zoomLevel,
      tabId,
      openTabIds,
      isLoading = false,
    },
    ref
  ) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const viewRef = useRef<EditorView | null>(null);
    const lineNumbersCompartmentRef = useRef<Compartment>(new Compartment());
    const typographyCompartmentRef = useRef<Compartment>(new Compartment());
    const tabSizeCompartmentRef = useRef<Compartment>(new Compartment());
    const placeholderCompartmentRef = useRef<Compartment>(new Compartment());
    const initialShowLineNumbersRef = useRef(showLineNumbers);
    const initialTypographyRef = useRef({
      fontFamily,
      fontSize,
      lineHeight,
      zoomLevel,
    });
    const initialTabSizeRef = useRef(tabSize);
    const initialPlaceholderRef = useRef(placeholder);
    const initialValueRef = useRef(value);
    const initialTabIdRef = useRef(tabId);
    const activeTabIdRef = useRef<string | undefined>(tabId);
    const tabStatesRef = useRef<
      Map<string, { state: EditorState; scrollTop: number }>
    >(new Map());
    const buildStateRef = useRef<((docValue: string) => EditorState) | null>(
      null
    );
    const programmaticScrollUntilRef = useRef<number>(0);

    // Latest callbacks stored in refs to avoid re-instantiating CodeMirror
    const callbacksRef = useRef({
      onChange,
      onCursorChange,
      onSelectionChange,
      onScrollLine,
      onPasteImageBytes,
      onRequestInsertImage,
      onFormatTablesTriggered,
      onHtmlConverted,
    });
    callbacksRef.current = {
      onChange,
      onCursorChange,
      onSelectionChange,
      onScrollLine,
      onPasteImageBytes,
      onRequestInsertImage,
      onFormatTablesTriggered,
      onHtmlConverted,
    };

    useImperativeHandle(ref, () => ({
      getView: () => viewRef.current,
      scrollToSourceLine: (line: number) => {
        const view = viewRef.current;
        if (!view) return;
        const clamped = Math.max(1, Math.min(view.state.doc.lines, Math.round(line)));
        const lineInfo = view.state.doc.line(clamped);
        const block = view.lineBlockAt(lineInfo.from);
        programmaticScrollUntilRef.current = performance.now() + 260;
        view.scrollDOM.scrollTop = Math.max(0, block.top - 12);
      },
      insertText: (text: string) => {
        const view = viewRef.current;
        if (!view) return;
        view.focus();
        insertTextAtCursor(view, text);
      },
      replaceRange: (from: number, to: number, text: string) => {
        const view = viewRef.current;
        if (!view) return false;
        const docLen = view.state.doc.length;
        const safeFrom = Math.max(0, Math.min(from, docLen));
        const safeTo = Math.max(safeFrom, Math.min(to, docLen));
        view.focus();
        view.dispatch({
          changes: { from: safeFrom, to: safeTo, insert: text },
          selection: { anchor: safeFrom, head: safeFrom + text.length },
          annotations: isolateHistory.of("full"),
        });
        return true;
      },
      formatTables: () => {
        const view = viewRef.current;
        if (!view) return 0;
        return formatTablesInEditor(view);
      },
      focus: () => {
        viewRef.current?.focus();
      },
    }));

    useEffect(() => {
      const parent = containerRef.current;
      if (!parent) return;
      let disposed = false;

      const mdKeymap = createMarkdownKeymap({
        onInsertImage: () => callbacksRef.current.onRequestInsertImage?.(),
        onFormatTable: () => callbacksRef.current.onFormatTablesTriggered?.(),
      });

      const domHandlers = EditorView.domEventHandlers({
        paste(event, view) {
          const dt = event.clipboardData;
          if (!dt) return false;

          // 1. Check clipboard image items or files
          const items = Array.from(dt.items || []);
          const imageItem = items.find((item) => item.type.startsWith("image/"));
          const imageFile =
            imageItem?.getAsFile() ||
            Array.from(dt.files || []).find(
              (f) =>
                f.type.startsWith("image/") ||
                /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(f.name)
            ) ||
            null;

          if (imageFile && callbacksRef.current.onPasteImageBytes) {
            event.preventDefault();
            void imageFile.arrayBuffer().then((buf) => {
              if (disposed) return;
              const ext = inferExtensionFromMime(imageFile.type, imageFile.name);
              const preferred =
                imageFile.name && !/^image\./i.test(imageFile.name)
                  ? imageFile.name.replace(/\.[^.]+$/, "") || null
                  : null;
              void callbacksRef.current.onPasteImageBytes?.(
                Array.from(new Uint8Array(buf)),
                ext,
                preferred
              );
            });
            return true;
          }

          // 2. Check rich HTML paste -> Markdown conversion
          const html = dt.getData("text/html");
          const plain = dt.getData("text/plain");
          if (html && shouldConvertHtmlPaste(html, plain)) {
            const md = convertHtmlToMarkdown(html);
            if (md) {
              event.preventDefault();
              insertTextAtCursor(view, md);
              callbacksRef.current.onHtmlConverted?.();
              return true;
            }
          }

          // 3. Tauri native clipboard image fallback when WebKit clipboardData has no text/image
          if (!plain && !html && api.isTauriRuntime() && callbacksRef.current.onPasteImageBytes) {
            event.preventDefault();
            void api.readClipboardImagePngBytes().then((pngBytes) => {
              if (disposed) return;
              if (pngBytes && pngBytes.length > 0) {
                void callbacksRef.current.onPasteImageBytes?.(pngBytes, "png", null);
              }
            });
            return true;
          }

          return false;
        },
        drop(event) {
          const files = Array.from(event.dataTransfer?.files || []);
          const imageFiles = files.filter(
            (f) =>
              f.type.startsWith("image/") ||
              /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(f.name)
          );
          if (imageFiles.length > 0 && callbacksRef.current.onPasteImageBytes) {
            event.preventDefault();
            void (async () => {
              for (let i = 0; i < imageFiles.length; i++) {
                if (disposed) break;
                const file = imageFiles[i];
                try {
                  const buf = await file.arrayBuffer();
                  if (disposed) break;
                  const ext = inferExtensionFromMime(file.type, file.name);
                  const preferred = file.name
                    ? file.name.replace(/\.[^.]+$/, "") || null
                    : null;
                  const shouldContinue =
                    await callbacksRef.current.onPasteImageBytes?.(
                      Array.from(new Uint8Array(buf)),
                      ext,
                      preferred,
                      i < imageFiles.length - 1
                    );
                  if (shouldContinue === false) break;
                } catch {
                  // Continue processing remaining dropped images
                }
              }
            })();
            return true;
          }
          return false;
        },
      });

      const buildState = (docValue: string) =>
        EditorState.create({
          doc: docValue,
          extensions: [
            lineNumbersCompartmentRef.current.of(
              initialShowLineNumbersRef.current ? lineNumbers() : []
            ),
            history(),
            drawSelection(),
            bracketMatching(),
            highlightActiveLine(),
            highlightSelectionMatches(),
            EditorView.lineWrapping,
            markdownLanguageExtension,
            syntaxHighlighting(lightHighlightStyle),
            minimalistLightTheme,
            typographyCompartmentRef.current.of(
              createTypographyTheme(
                initialTypographyRef.current.fontFamily,
                initialTypographyRef.current.fontSize,
                initialTypographyRef.current.lineHeight,
                initialTypographyRef.current.zoomLevel
              )
            ),
            tabSizeCompartmentRef.current.of(
              createTabSizeExtensions(initialTabSizeRef.current)
            ),
            placeholderCompartmentRef.current.of(
              cmPlaceholder(initialPlaceholderRef.current)
            ),
            keymap.of([
              ...mdKeymap,
              indentWithTab,
              ...defaultKeymap,
              ...historyKeymap,
              ...searchKeymap,
            ]),
            domHandlers,
            EditorView.updateListener.of((update) => {
              if (update.docChanged) {
                callbacksRef.current.onChange(update.state.doc.toString());
              }
              if (update.selectionSet || update.docChanged) {
                const range = update.state.selection.main;
                const head = range.head;
                const line = update.state.doc.lineAt(head);
                callbacksRef.current.onCursorChange?.(
                  line.number,
                  head - line.from + 1
                );

                if (callbacksRef.current.onSelectionChange) {
                  const text = range.empty
                    ? ""
                    : update.state.sliceDoc(range.from, range.to);
                  let rect: EditorSelectionRect | null = null;
                  try {
                    const coords = update.view.coordsAtPos(range.from);
                    if (
                      coords &&
                      Number.isFinite(coords.top) &&
                      Number.isFinite(coords.left) &&
                      Number.isFinite(coords.bottom)
                    ) {
                      rect = {
                        top: coords.top,
                        left: coords.left,
                        bottom: coords.bottom,
                      };
                    }
                  } catch {
                    rect = null;
                  }
                  callbacksRef.current.onSelectionChange({
                    text,
                    from: range.from,
                    to: range.to,
                    rect,
                  });
                }
              }
            }),
          ],
        });

      buildStateRef.current = buildState;
      activeTabIdRef.current = initialTabIdRef.current;
      const view = new EditorView({
        state: buildState(initialValueRef.current),
        parent,
      });
      viewRef.current = view;

      const handleScroll = () => {
        if (performance.now() < programmaticScrollUntilRef.current) return;
        const scroller = view.scrollDOM;
        const maxScroll = Math.max(1, scroller.scrollHeight - scroller.clientHeight);
        const ratio = Math.min(1, Math.max(0, scroller.scrollTop / maxScroll));
        const block = view.lineBlockAtHeight(scroller.scrollTop + 12);
        const lineNum = view.state.doc.lineAt(block.from).number;
        callbacksRef.current.onScrollLine?.(lineNum, ratio);
      };

      view.scrollDOM.addEventListener("scroll", handleScroll, { passive: true });

      return () => {
        disposed = true;
        view.scrollDOM.removeEventListener("scroll", handleScroll);
        view.destroy();
        viewRef.current = null;
        buildStateRef.current = null;
      };
    }, []);

    // Dynamically update placeholder without recreating EditorView
    useEffect(() => {
      initialPlaceholderRef.current = placeholder;
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({
        effects: placeholderCompartmentRef.current.reconfigure(
          cmPlaceholder(placeholder)
        ),
      });
    }, [placeholder]);

    // Dynamically toggle line numbers via Compartment without recreating EditorView
    useEffect(() => {
      initialShowLineNumbersRef.current = showLineNumbers;
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({
        effects: lineNumbersCompartmentRef.current.reconfigure(
          showLineNumbers ? lineNumbers() : []
        ),
      });
    }, [showLineNumbers]);

    // Dynamically update typography (font family, font size, line height, zoom) without recreating EditorView
    useEffect(() => {
      initialTypographyRef.current = {
        fontFamily,
        fontSize,
        lineHeight,
        zoomLevel,
      };
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({
        effects: typographyCompartmentRef.current.reconfigure(
          createTypographyTheme(fontFamily, fontSize, lineHeight, zoomLevel)
        ),
      });
    }, [fontFamily, fontSize, lineHeight, zoomLevel]);

    // Dynamically update tabSize & indentUnit without recreating EditorView
    useEffect(() => {
      initialTabSizeRef.current = tabSize;
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({
        effects: tabSizeCompartmentRef.current.reconfigure(
          createTabSizeExtensions(tabSize)
        ),
      });
    }, [tabSize]);

    // Prune closed tab states from the in-memory EditorState cache
    useEffect(() => {
      if (!openTabIds) return;
      const validIds = new Set(openTabIds);
      for (const cachedTabId of tabStatesRef.current.keys()) {
        if (!validIds.has(cachedTabId)) {
          tabStatesRef.current.delete(cachedTabId);
        }
      }
    }, [openTabIds]);

    // Swap cached EditorState on tab switch or sync external content updates on the same tab
    useEffect(() => {
      initialValueRef.current = value;
      initialTabIdRef.current = tabId;
      const view = viewRef.current;
      const buildState = buildStateRef.current;
      if (!view || !buildState) return;

      if (isLoading) {
        const prevTabId = activeTabIdRef.current;
        if (prevTabId) {
          if (tabStatesRef.current.has(prevTabId)) {
            tabStatesRef.current.delete(prevTabId);
          } else if (tabStatesRef.current.size >= 30) {
            const oldestKey = tabStatesRef.current.keys().next().value;
            if (oldestKey !== undefined) {
              tabStatesRef.current.delete(oldestKey);
            }
          }
          tabStatesRef.current.set(prevTabId, {
            state: view.state,
            scrollTop: view.scrollDOM.scrollTop,
          });
        }
        activeTabIdRef.current = undefined;
        return;
      }

      if (tabId !== activeTabIdRef.current) {
        const prevTabId = activeTabIdRef.current;
        if (prevTabId) {
          if (tabStatesRef.current.has(prevTabId)) {
            tabStatesRef.current.delete(prevTabId);
          } else if (tabStatesRef.current.size >= 30) {
            const oldestKey = tabStatesRef.current.keys().next().value;
            if (oldestKey !== undefined) {
              tabStatesRef.current.delete(oldestKey);
            }
          }
          tabStatesRef.current.set(prevTabId, {
            state: view.state,
            scrollTop: view.scrollDOM.scrollTop,
          });
        }
        activeTabIdRef.current = tabId;

        const cached = tabId ? tabStatesRef.current.get(tabId) : undefined;
        if (cached && cached.state.doc.toString() === value) {
          view.setState(cached.state);
          view.dispatch({
            effects: [
              lineNumbersCompartmentRef.current.reconfigure(
                initialShowLineNumbersRef.current ? lineNumbers() : []
              ),
              typographyCompartmentRef.current.reconfigure(
                createTypographyTheme(
                  initialTypographyRef.current.fontFamily,
                  initialTypographyRef.current.fontSize,
                  initialTypographyRef.current.lineHeight,
                  initialTypographyRef.current.zoomLevel
                )
              ),
              tabSizeCompartmentRef.current.reconfigure(
                createTabSizeExtensions(initialTabSizeRef.current)
              ),
              placeholderCompartmentRef.current.reconfigure(
                cmPlaceholder(initialPlaceholderRef.current)
              ),
            ],
          });
          view.scrollDOM.scrollTop = cached.scrollTop;
        } else {
          view.setState(buildState(value));
          view.scrollDOM.scrollTop = 0;
        }
        return;
      }

      const current = view.state.doc.toString();
      if (current === value) return;
      const anchor = Math.min(view.state.selection.main.anchor, value.length);
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
        selection: { anchor },
      });
    }, [tabId, value, isLoading]);

    return (
      <div
        className="h-full w-full overflow-hidden bg-[#F8F8F9]"
        style={{ backgroundColor: "var(--he-bg-editor, #F8F8F9)" }}
        data-font-family={fontFamily}
        data-font-size={clampEditorFontSize(fontSize)}
        data-effective-font-size={
          Math.round(
            clampEditorFontSize(fontSize) *
              (clampEditorZoomLevel(zoomLevel) / 100) *
              10
          ) / 10
        }
        data-line-height={clampEditorLineHeight(lineHeight)}
        data-tab-size={normalizeEditorTabSize(tabSize)}
      >
        <div
          ref={containerRef}
          className={`h-full w-full ${focusMode ? "mx-auto max-w-3xl" : ""}`}
        />
      </div>
    );
  }
);
