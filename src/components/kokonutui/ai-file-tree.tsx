"use client";

/**
 * @author: @kokonutui
 * @description: AI File Tree
 * @version: 1.0.0
 * @date: 2026-12-07
 * @license: MIT
 * @website: https://kokonutui.com
 * @github: https://github.com/kokonut-labs/kokonutui
 */

import {
  ChevronRight,
  FileCode2,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
} from "lucide-react";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { createElement, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

export interface TreeFile {
  /** The file's path, e.g. `app/checkout/page.tsx`. */
  path: string;
  reads: number;
  writes: number;
}

export interface AIFileTreeProps {
  title: string;
  files: TreeFile[];
  /** The selected file's path. */
  selected?: string | null;
  /** Called with a file's path when it is picked. */
  onSelect?: (path: string) => void;
  className?: string;
}

const EASE_OUT = [0.23, 1, 0.32, 1] as const;
const INDENT = 16;

interface DirNode {
  kind: "dir";
  /** One or more path segments: single-child folders are joined. */
  name: string;
  path: string;
  children: TreeNode[];
}
interface FileNode {
  kind: "file";
  name: string;
  file: TreeFile;
}
type TreeNode = DirNode | FileNode;

/** Builds the tree, folders first, and joins folders that hold one folder. */
function buildTree(files: TreeFile[]): TreeNode[] {
  const root: DirNode = { kind: "dir", name: "", path: "", children: [] };
  for (const file of files) {
    const parts = file.path.split("/");
    let dir = root;
    parts.slice(0, -1).forEach((part, i) => {
      const path = parts.slice(0, i + 1).join("/");
      let next = dir.children.find(
        (c): c is DirNode => c.kind === "dir" && c.path === path
      );
      if (!next) {
        next = { kind: "dir", name: part, path, children: [] };
        dir.children.push(next);
      }
      dir = next;
    });
    dir.children.push({ kind: "file", name: parts.at(-1) ?? file.path, file });
  }

  const compact = (node: TreeNode): TreeNode => {
    if (node.kind === "file") {
      return node;
    }
    let dir = node;
    while (dir.children.length === 1 && dir.children[0].kind === "dir") {
      const only = dir.children[0];
      dir = { ...only, name: `${dir.name}/${only.name}` };
    }
    const children = dir.children.map(compact).sort((a, b) => {
      if (a.kind !== b.kind) {
        return a.kind === "dir" ? -1 : 1;
      }
      return load(b) - load(a) || a.name.localeCompare(b.name);
    });
    return { ...dir, children };
  };

  // The root itself is never joined: its folders are the tree's top rows.
  return root.children.map(compact).sort((a, b) => {
    if (a.kind !== b.kind) {
      return a.kind === "dir" ? -1 : 1;
    }
    return load(b) - load(a) || a.name.localeCompare(b.name);
  });
}

/** Touches under a node. The busiest folders and files come first. */
const load = (node: TreeNode): number => {
  const t = totals(node);
  return t.reads + t.writes;
};

const totals = (node: TreeNode): { reads: number; writes: number } => {
  if (node.kind === "file") {
    return { reads: node.file.reads, writes: node.file.writes };
  }
  return node.children
    .map(totals)
    .reduce(
      (sum, t) => ({ reads: sum.reads + t.reads, writes: sum.writes + t.writes }),
      { reads: 0, writes: 0 }
    );
};

function iconOf(name: string) {
  const ext = name.split(".").at(-1) ?? "";
  if (ext === "json") {
    return FileJson;
  }
  return ["tsx", "jsx", "ts", "js", "mjs", "css", "py", "go", "rs", "swift"].includes(ext)
    ? FileCode2
    : FileText;
}

/** ↑ and ↓ move between rows while focus is inside the tree. */
function useArrowKeys() {
  const ref = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const list = ref.current;
      if (
        !list?.contains(document.activeElement) ||
        (event.key !== "ArrowDown" && event.key !== "ArrowUp")
      ) {
        return;
      }
      const rows = [...list.querySelectorAll<HTMLElement>("[data-row]")];
      const at = rows.indexOf(document.activeElement as HTMLElement);
      const next = rows[at + (event.key === "ArrowDown" ? 1 : -1)];
      if (next) {
        event.preventDefault();
        next.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  return ref;
}

export default function AIFileTree({
  title,
  files,
  selected: selectedProp,
  onSelect,
  className,
}: AIFileTreeProps) {
  const [ownSelected, setOwnSelected] = useState<string | null>(null);
  const selected = selectedProp === undefined ? ownSelected : selectedProp;
  const tree = buildTree(files);
  const list = useArrowKeys();
  const peak = Math.max(1, ...files.map((f) => f.reads + f.writes));

  const select = (path: string) => {
    setOwnSelected(path);
    onSelect?.(path);
  };

  return (
    <MotionConfig reducedMotion="user">
      <div className={cn("w-full text-ink", className)}>
        <div className="flex items-center justify-between gap-4 pb-3 text-[14px]">
          <span className="font-semibold text-[16px] tracking-[-0.02em]">
            {title}
          </span>
          <span className="flex gap-4 text-[13px] text-muted">
            <span className="flex items-center gap-1.5">
              <span aria-hidden="true" className="size-2 rounded-[2px] bg-ink/80" />
              Reads
            </span>
            <span className="flex items-center gap-1.5">
              <span aria-hidden="true" className="size-2 rounded-[2px] bg-ink/30" />
              Edits
            </span>
          </span>
        </div>
        <ul className="-mx-2" ref={list}>
          <Nodes
            depth={0}
            nodes={tree}
            onSelect={select}
            peak={peak}
            selected={selected}
          />
        </ul>
      </div>
    </MotionConfig>
  );
}

function Nodes({
  nodes,
  depth,
  peak,
  selected,
  onSelect,
}: {
  nodes: TreeNode[];
  depth: number;
  peak: number;
  selected: string | null;
  onSelect: (path: string) => void;
}) {
  return (
    <AnimatePresence initial={false}>
      {nodes.map((node) =>
        node.kind === "dir" ? (
          <Dir
            depth={depth}
            key={`d:${node.path}`}
            node={node}
            onSelect={onSelect}
            peak={peak}
            selected={selected}
          />
        ) : (
          <File
            depth={depth}
            key={`f:${node.file.path}`}
            node={node}
            onSelect={onSelect}
            peak={peak}
            selected={selected === node.file.path}
          />
        )
      )}
    </AnimatePresence>
  );
}

const rowEnter = {
  initial: { opacity: 0, height: 0 },
  animate: { opacity: 1, height: "auto" },
  exit: { opacity: 0, height: 0 },
  transition: { duration: 0.28, ease: EASE_OUT },
} as const;

const ROW =
  "flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg pr-2 text-left text-[14px] -outline-offset-2 transition-colors duration-150";

function Dir({
  node,
  depth,
  peak,
  selected,
  onSelect,
}: {
  node: DirNode;
  depth: number;
  peak: number;
  selected: string | null;
  onSelect: (path: string) => void;
}) {
  const [open, setOpen] = useState(true);
  const sum = totals(node);
  return (
    <motion.li {...rowEnter} className="list-none overflow-hidden">
      <button
        aria-expanded={open}
        className={cn(ROW, "text-muted hover:bg-wash hover:text-ink")}
        data-row=""
        onClick={() => setOpen((o) => !o)}
        style={{ paddingLeft: 8 + depth * INDENT }}
        type="button"
      >
        <ChevronRight
          aria-hidden="true"
          className={cn(
            "size-3 shrink-0 transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)]",
            open && "rotate-90"
          )}
        />
        {open ? (
          <FolderOpen aria-hidden="true" className="size-4 shrink-0 fill-ink/10" />
        ) : (
          <Folder aria-hidden="true" className="size-4 shrink-0 fill-ink/10" />
        )}
        <span className="min-w-0 truncate">{node.name}</span>
        {open ? null : <Counts {...sum} peak={peak} />}
      </button>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.ul
            animate={{ height: "auto", opacity: 1 }}
            className="relative overflow-hidden"
            exit={{ height: 0, opacity: 0 }}
            initial={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.25, ease: EASE_OUT }}
          >
            {/* Indent guide */}
            <span
              aria-hidden="true"
              className="absolute top-0 bottom-1 w-px bg-rule"
              style={{ left: 13.5 + depth * INDENT }}
            />
            <Nodes
              depth={depth + 1}
              nodes={node.children}
              onSelect={onSelect}
              peak={peak}
              selected={selected}
            />
          </motion.ul>
        ) : null}
      </AnimatePresence>
    </motion.li>
  );
}

function File({
  node,
  depth,
  peak,
  selected,
  onSelect,
}: {
  node: FileNode;
  depth: number;
  peak: number;
  selected: boolean;
  onSelect: (path: string) => void;
}) {
  const { file } = node;
  return (
    <motion.li {...rowEnter} className="list-none overflow-hidden">
      <button
        aria-current={selected ? "true" : undefined}
        className={cn(ROW, selected ? "bg-ink text-paper" : "hover:bg-wash")}
        data-row=""
        onClick={() => onSelect(file.path)}
        style={{ paddingLeft: 8 + depth * INDENT + 18 }}
        type="button"
      >
        {createElement(iconOf(node.name), {
          "aria-hidden": "true",
          className: cn("size-3.5 shrink-0", !selected && "text-muted"),
        })}
        <span className="min-w-0 truncate">{node.name}</span>
        <Counts
          inverted={selected}
          peak={peak}
          reads={file.reads}
          writes={file.writes}
        />
      </button>
    </motion.li>
  );
}

const SQUARES = 8;

/** Touches with a row of squares, like a diffstat: reads first, then edits. */
function Counts({
  reads,
  writes,
  peak,
  inverted = false,
}: {
  reads: number;
  writes: number;
  peak: number;
  inverted?: boolean;
}) {
  const total = reads + writes;
  const filled =
    total === 0
      ? 0
      : Math.min(SQUARES, Math.max(1, Math.round((total / peak) * SQUARES)));
  const read = total === 0 ? 0 : Math.round((reads / total) * filled);
  const on = inverted ? "bg-paper" : "bg-ink/80";
  const half = inverted ? "bg-paper/55" : "bg-ink/30";
  const off = inverted ? "bg-paper/20" : "bg-ink/10";
  return (
    <span className="ml-auto flex shrink-0 items-center gap-3 pl-3">
      <span className="font-mono text-[13px]">
        {total.toLocaleString("en-US")}
      </span>
      <span aria-hidden="true" className="hidden gap-[2px] sm:flex">
        {Array.from({ length: SQUARES }, (_, i) => (
          <span
            className={cn(
              "size-[7px] rounded-[1.5px] transition-colors duration-300",
              i < read ? on : i < filled ? half : off
            )}
            // biome-ignore lint/suspicious/noArrayIndexKey: a fixed row of squares
            key={i}
          />
        ))}
      </span>
    </span>
  );
}
