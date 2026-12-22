"use client";

import Link from "next/link";
import { CSSProperties, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Subject, SubjectComponent } from "@/types";
import OriginDialog from "@/components/OriginDialog";
import { OriginRect, captureOriginRect } from "@/components/useOriginTransition";
import { getDefaultSplitUp } from "@/lib/grading";
import { DEV_PREVIEW_SUBJECTS, IS_DEV_UI_PREVIEW } from "@/lib/previewData";
import { getSubjectColor, SUBJECT_COLOR_PRESETS } from "@/lib/subjectColors";
import {
  DASHBOARD_CACHE_KEY,
  DEVICE_ID_KEY,
  PROFILE_ID_KEY,
  clearRevokedDeviceSession,
  createSubject,
  deleteSubject,
  ensureSession,
  fetchSubjects,
  formatUserError,
  isAuthRejectionError,
  isNetworkError,
  readDashboardCache,
  reorderOrResetSubjects,
  resetBrowserSession,
  updateCachedSubjectsAndPending,
  updateSubject,
} from "@/lib/device";
import { useUiSound } from "@/lib/sounds/useUiSound";
import Counter from "@/components/reactbits/Counter";
import RubberSegment, { type RubberSegmentItem } from "@/components/reactbits/RubberSegment";
import StatusMark, { type StatusMarkStatus } from "@/components/reactbits/StatusMark";
import Stepper, { Step } from "@/components/reactbits/Stepper";
import { SubjectCardListSkeleton } from "@/components/PageSkeletons";

const TRIMESTER_KEY = "mba-tracker:trimester";
const SUBJECT_CODE_RE = /^[A-Za-z0-9_-]{2,16}$/;
const COMPONENT_KEY_RE = /^[a-z0-9_]{1,32}$/;
const FORBIDDEN_COMPONENT_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "mcq1",
  "mcq2",
  "mcq3",
  "mcq4",
  "mcq5",
]);

interface SplitUpRowDraft {
  id: string;
  key: string;
  label: string;
  shortLabel: string;
  group: "internal" | "end";
  maxRawText: string;
  weightText: string;
  color: string;
  hasSubItems: boolean;
  subCountText: string;
  subMaxEachText: string;
  subMode: "avg" | "sum";
  subLabelPrefix: string;
  subKeyPrefix?: string;
}

interface SplitUpPreset {
  id: string;
  title: string;
  subtitle: string;
  components: SubjectComponent[];
}

const SPLIT_UP_PRESETS: SplitUpPreset[] = [
  {
    id: "standard",
    title: "Standard 70/30 + CP",
    subtitle: "CIA1 15 · CIA2 25 · CP 15 · CIA3 15 · END 30",
    components: getDefaultSplitUp("__STANDARD__"),
  },
  {
    id: "mcq",
    title: "MCQ 5×15 + 70/30",
    subtitle: "Includes 5×15 MCQ CP average · Total 100",
    components: getDefaultSplitUp("MBA134"),
  },
  {
    id: "fifty_fifty",
    title: "50/50 Split",
    subtitle: "CIA1 25 · CIA2 25 · END 50",
    components: [
      {
        key: "cia1",
        label: "CIA 1",
        shortLabel: "CIA1",
        group: "internal",
        maxRaw: 25,
        weight: 25,
        color: "#9B6BFF",
      },
      {
        key: "cia2",
        label: "CIA 2 (Mid Sem)",
        shortLabel: "CIA2",
        group: "internal",
        maxRaw: 25,
        weight: 25,
        color: "#3B48F6",
      },
      {
        key: "end_sem",
        label: "End Sem",
        shortLabel: "END",
        group: "end",
        maxRaw: 50,
        weight: 50,
        color: "#94A3B8",
      },
    ],
  },
  {
    id: "project",
    title: "100% Project",
    subtitle: "Single 100-mark Project & Evaluation",
    components: [
      {
        key: "project",
        label: "Project & Viva",
        shortLabel: "PROJ",
        group: "end",
        maxRaw: 100,
        weight: 100,
        color: "#9B6BFF",
      },
    ],
  },
];

let draftRowUid = 0;
function nextRowId(): string {
  draftRowUid += 1;
  return `row-${draftRowUid}`;
}

function toDraftRows(components: SubjectComponent[]): SplitUpRowDraft[] {
  return components.map((comp) => ({
    id: nextRowId(),
    key: comp.key,
    label: comp.label,
    shortLabel: comp.shortLabel,
    group: comp.group,
    maxRawText: String(comp.maxRaw),
    weightText: String(comp.weight),
    color: comp.color ?? "#9B6BFF",
    hasSubItems: Boolean(comp.subItems && comp.subItems.count > 0),
    subCountText: String(comp.subItems?.count ?? 5),
    subMaxEachText: String(comp.subItems?.maxEach ?? 15),
    subMode: comp.subItems?.mode ?? "avg",
    subLabelPrefix: comp.subItems?.labelPrefix ?? "Q",
    subKeyPrefix: comp.subItems?.keyPrefix,
  }));
}

function generateUniqueComponentKey(seedText: string, taken: Set<string>): string {
  const baseRaw = seedText
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 24);
  const base = !baseRaw || FORBIDDEN_COMPONENT_KEYS.has(baseRaw) ? "comp" : baseRaw;
  if (!taken.has(base) && COMPONENT_KEY_RE.test(base) && !FORBIDDEN_COMPONENT_KEYS.has(base)) {
    taken.add(base);
    return base;
  }
  let idx = 2;
  while (idx < 999) {
    const candidate = `${base.slice(0, 26)}_${idx}`;
    if (!taken.has(candidate) && !FORBIDDEN_COMPONENT_KEYS.has(candidate)) {
      taken.add(candidate);
      return candidate;
    }
    idx += 1;
  }
  const fallback = `comp_${Date.now().toString(36).slice(-6)}`;
  taken.add(fallback);
  return fallback;
}

function parsePositiveNum(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Number(n.toFixed(2));
}

function parseAndValidateRows(rows: SplitUpRowDraft[]):
  | { ok: true; components: SubjectComponent[]; totalWeight: number }
  | { ok: false; error: string } {
  if (rows.length === 0) {
    return { ok: false, error: "Add at least one grading component." };
  }
  if (rows.length > 16) {
    return { ok: false, error: "Maximum 16 components per subject." };
  }

  const seenKeys = new Set<string>();
  const components: SubjectComponent[] = [];
  let totalWeight = 0;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const rowNum = i + 1;
    const label = row.label.trim();
    const shortLabel = row.shortLabel.trim();

    if (!label || label.length > 48) {
      return { ok: false, error: `Row ${rowNum}: Component label must be 1–48 characters.` };
    }
    if (!shortLabel || shortLabel.length > 12) {
      return { ok: false, error: `Row ${rowNum}: Short label must be 1–12 characters.` };
    }

    const maxRaw = parsePositiveNum(row.maxRawText);
    if (maxRaw === null || maxRaw > 999) {
      return { ok: false, error: `Row ${rowNum} (${shortLabel}): Max Raw must be between 0.1 and 999.` };
    }

    const weight = parsePositiveNum(row.weightText);
    if (weight === null || weight > 1000) {
      return { ok: false, error: `Row ${rowNum} (${shortLabel}): Weight must be between 0.1 and 1000.` };
    }

    let key = row.key.trim().toLowerCase();
    if (!COMPONENT_KEY_RE.test(key) || FORBIDDEN_COMPONENT_KEYS.has(key) || seenKeys.has(key)) {
      key = generateUniqueComponentKey(shortLabel || label, seenKeys);
    } else {
      seenKeys.add(key);
    }

    let subItems: SubjectComponent["subItems"] | undefined;
    if (row.hasSubItems) {
      const countNum = Number(row.subCountText.trim());
      if (!Number.isInteger(countNum) || countNum < 1 || countNum > 20) {
        return {
          ok: false,
          error: `Row ${rowNum} (${shortLabel}): Sub-item count must be an integer between 1 and 20.`,
        };
      }
      const maxEach = parsePositiveNum(row.subMaxEachText);
      if (maxEach === null || maxEach > 999) {
        return {
          ok: false,
          error: `Row ${rowNum} (${shortLabel}): Sub-item Max Each must be between 0.1 and 999.`,
        };
      }
      const labelPrefix = row.subLabelPrefix.trim().slice(0, 12) || "Q";
      const keyPrefix =
        key === "class_participation" && countNum <= 5
          ? "mcq"
          : row.subKeyPrefix && COMPONENT_KEY_RE.test(row.subKeyPrefix)
          ? row.subKeyPrefix
          : `${key.slice(0, 24)}_sub`;

      subItems = {
        count: countNum,
        maxEach,
        mode: row.subMode,
        labelPrefix,
        keyPrefix,
      };
    }

    totalWeight += weight;
    components.push({
      key,
      label,
      shortLabel,
      group: row.group,
      maxRaw,
      weight,
      color: row.color || "#9B6BFF",
      ...(subItems ? { subItems } : {}),
    });
  }

  return {
    ok: true,
    components,
    totalWeight: Number(totalWeight.toFixed(1)),
  };
}

function summarizeRowWeights(rows: SplitUpRowDraft[]): {
  totalWeight: number;
  internalWeight: number;
  endWeight: number;
} {
  let internalWeight = 0;
  let endWeight = 0;
  for (const row of rows) {
    const w = parsePositiveNum(row.weightText) ?? 0;
    if (row.group === "internal") internalWeight += w;
    else endWeight += w;
  }
  return {
    totalWeight: Number((internalWeight + endWeight).toFixed(1)),
    internalWeight: Number(internalWeight.toFixed(1)),
    endWeight: Number(endWeight.toFixed(1)),
  };
}

function ColorPresetPicker({
  value,
  onChange,
  onPick,
}: {
  value: string;
  onChange: (hex: string) => void;
  onPick?: () => void;
}) {
  const normalized = value.trim().toUpperCase();
  return (
    <div className="flex flex-wrap items-center gap-2">
      {SUBJECT_COLOR_PRESETS.map((preset) => {
        const selected = preset.hex.toUpperCase() === normalized;
        return (
          <button
            key={preset.hex}
            type="button"
            title={`${preset.name} (${preset.hex})`}
            aria-label={`Select color ${preset.name}`}
            aria-pressed={selected}
            onClick={() => {
              onChange(preset.hex);
              onPick?.();
            }}
            className={`relative flex h-8 w-8 items-center justify-center rounded-full border transition-transform hover:scale-105 ${
              selected ? "border-white ring-2 ring-white/40 scale-105" : "border-white/20"
            }`}
            style={{
              backgroundColor: preset.hex,
              boxShadow: undefined,
            }}
          >
            {selected && (
              <svg className="h-4 w-4 text-white drop-shadow" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
              </svg>
            )}
          </button>
        );
      })}
    </div>
  );
}

function SplitUpBuilder({
  rows,
  onChange,
  showPresets = false,
  onSoundTick,
  error,
}: {
  rows: SplitUpRowDraft[];
  onChange: (next: SplitUpRowDraft[]) => void;
  showPresets?: boolean;
  onSoundTick?: () => void;
  error?: string | null;
}) {
  const { totalWeight, internalWeight, endWeight } = useMemo(() => summarizeRowWeights(rows), [rows]);
  const isExact100 = Math.abs(totalWeight - 100) < 0.05;

  const updateRow = (id: string, patch: Partial<SplitUpRowDraft>) => {
    onChange(rows.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const removeRow = (id: string) => {
    if (rows.length <= 1) return;
    onChange(rows.filter((r) => r.id !== id));
    onSoundTick?.();
  };

  const moveRow = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= rows.length) return;
    const copy = [...rows];
    const [item] = copy.splice(index, 1);
    copy.splice(target, 0, item);
    onChange(copy);
    onSoundTick?.();
  };

  const addRow = () => {
    if (rows.length >= 16) return;
    const taken = new Set(rows.map((r) => r.key.toLowerCase()));
    const idx = rows.length + 1;
    const key = generateUniqueComponentKey(`component_${idx}`, taken);
    onChange([
      ...rows,
      {
        id: nextRowId(),
        key,
        label: `Component ${idx}`,
        shortLabel: `C${idx}`,
        group: "internal",
        maxRawText: "10",
        weightText: "10",
        color: "#9B6BFF",
        hasSubItems: false,
        subCountText: "5",
        subMaxEachText: "15",
        subMode: "avg",
        subLabelPrefix: "Q",
      },
    ]);
    onSoundTick?.();
  };

  return (
    <div className="space-y-4">
      {showPresets && (
        <div>
          <p className="mb-2 font-mono text-[11px] uppercase tracking-widest text-white/50">
            Quick Split-up Presets
          </p>
          <div className="grid gap-2.5 sm:grid-cols-2">
            {SPLIT_UP_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => {
                  onChange(toDraftRows(preset.components));
                  onSoundTick?.();
                }}
                className="btn-press flex h-full w-full flex-col items-start rounded-xl border border-white/10 bg-[#36353B] px-3.5 py-2.5 text-left transition-colors hover:border-[#9B6BFF]/50 hover:bg-[#3F3E45]"
              >
                <span className="text-xs font-semibold text-[#F4F4F6]">{preset.title}</span>
                <span className="mt-0.5 font-mono text-[10px] text-[#A8A8B3]">{preset.subtitle}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Live Total Weight Counter */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-white/[0.035] px-4 py-3">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-widest text-white/45">
            Live Total Weight
          </p>
          <p className="mt-0.5 font-mono text-[11px] text-white/60">
            Internal: <span className="text-white/90">{internalWeight}</span> · End:{" "}
            <span className="text-white/90">{endWeight}</span>
          </p>
        </div>
        <div className="flex items-baseline gap-1">
          <Counter
            value={totalWeight}
            decimals={Number.isInteger(totalWeight) ? 0 : 1}
            fontSize={28}
            fontWeight={700}
            textColor={isExact100 ? "#4ADE80" : "#FBBF24"}
            intro={false}
          />
          <span className="font-mono text-sm text-white/45">/100</span>
        </div>
      </div>

      {!isExact100 && (
        <div
          role="status"
          className="rounded-xl border border-amber-400/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200"
        >
          Total weight is <span className="font-mono font-semibold">{totalWeight}</span> (not 100). This is allowed — grades automatically normalize to percentage out of total weight.
        </div>
      )}

      {/* Component Rows */}
      <div className="space-y-3">
        {rows.map((row, index) => (
          <div
            key={row.id}
            className="rounded-2xl border border-white/10 bg-white/[0.03] p-3.5"
          >
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="inline-flex h-5 min-w-[20px] items-center justify-center rounded-full bg-white/10 px-1.5 font-mono text-[10px] font-bold text-white/75">
                  {index + 1}
                </span>
                <span className="font-mono text-[10px] text-white/45">
                  key: <code className="text-white/70">{row.key}</code>
                </span>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={index === 0}
                  onClick={() => moveRow(index, -1)}
                  title="Move up"
                  aria-label={`Move component ${index + 1} up`}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] text-xs text-white/70 hover:bg-white/10 disabled:opacity-30"
                >
                  ↑
                </button>
                <button
                  type="button"
                  disabled={index === rows.length - 1}
                  onClick={() => moveRow(index, 1)}
                  title="Move down"
                  aria-label={`Move component ${index + 1} down`}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] text-xs text-white/70 hover:bg-white/10 disabled:opacity-30"
                >
                  ↓
                </button>
                <button
                  type="button"
                  disabled={rows.length <= 1}
                  onClick={() => removeRow(row.id)}
                  title="Remove component"
                  aria-label={`Remove component ${row.shortLabel || index + 1}`}
                  className="inline-flex h-7 items-center justify-center rounded-lg border border-rose-400/20 bg-rose-500/10 px-2 font-mono text-[10px] font-semibold text-rose-200 hover:bg-rose-500/20 disabled:opacity-30"
                >
                  Remove
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-12">
              <label className="col-span-2 sm:col-span-4">
                <span className="mb-1 block font-mono text-[10px] uppercase tracking-wider text-white/45">
                  Label
                </span>
                <input
                  type="text"
                  maxLength={48}
                  value={row.label}
                  onChange={(e) => updateRow(row.id, { label: e.target.value })}
                  placeholder="e.g. CIA 1"
                  className="glass-input h-9 px-2.5 text-left font-sans text-xs"
                  style={{ textAlign: "left" }}
                />
              </label>

              <label className="col-span-1 sm:col-span-2">
                <span className="mb-1 block font-mono text-[10px] uppercase tracking-wider text-white/45">
                  Short
                </span>
                <input
                  type="text"
                  maxLength={12}
                  value={row.shortLabel}
                  onChange={(e) => updateRow(row.id, { shortLabel: e.target.value })}
                  placeholder="CIA1"
                  className="glass-input h-9 px-2 font-mono text-xs"
                />
              </label>

              <label className="col-span-1 sm:col-span-2">
                <span className="mb-1 block font-mono text-[10px] uppercase tracking-wider text-white/45">
                  Group
                </span>
                <select
                  value={row.group}
                  onChange={(e) =>
                    updateRow(row.id, { group: e.target.value as "internal" | "end" })
                  }
                  className="glass-input h-9 px-2 text-left font-mono text-xs"
                  style={{ textAlign: "left" }}
                >
                  <option value="internal" className="bg-[#2C2B30] text-white">
                    Internal
                  </option>
                  <option value="end" className="bg-[#2C2B30] text-white">
                    End Sem
                  </option>
                </select>
              </label>

              <label className="col-span-1 sm:col-span-2">
                <span className="mb-1 block font-mono text-[10px] uppercase tracking-wider text-white/45">
                  Max Raw
                </span>
                <input
                  type="text"
                  inputMode="decimal"
                  value={row.maxRawText}
                  onChange={(e) => updateRow(row.id, { maxRawText: e.target.value })}
                  placeholder="15"
                  className="glass-input h-9 px-2 font-mono text-xs"
                />
              </label>

              <label className="col-span-1 sm:col-span-2">
                <span className="mb-1 block font-mono text-[10px] uppercase tracking-wider text-white/45">
                  Weight
                </span>
                <input
                  type="text"
                  inputMode="decimal"
                  value={row.weightText}
                  onChange={(e) => updateRow(row.id, { weightText: e.target.value })}
                  placeholder="15"
                  className="glass-input h-9 px-2 font-mono text-xs"
                />
              </label>
            </div>

            {/* Sub-items toggle */}
            <div className="mt-3 border-t border-white/[0.06] pt-2.5">
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-white/75">
                <input
                  type="checkbox"
                  checked={row.hasSubItems}
                  onChange={(e) => {
                    updateRow(row.id, { hasSubItems: e.target.checked });
                    onSoundTick?.();
                  }}
                  className="h-3.5 w-3.5 rounded border-white/25 bg-white/10 accent-[#3B48F6] text-[#3B48F6]"
                />
                <span>Has sub-items (e.g. 5×15 MCQs or Quizzes)</span>
              </label>

              {row.hasSubItems && (
                <div className="mt-2.5 grid grid-cols-2 gap-2.5 rounded-xl border border-white/[0.07] bg-white/[0.02] p-2.5 sm:grid-cols-4">
                  <label>
                    <span className="mb-1 block font-mono text-[10px] uppercase tracking-wider text-white/45">
                      Count
                    </span>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={row.subCountText}
                      onChange={(e) => updateRow(row.id, { subCountText: e.target.value })}
                      placeholder="5"
                      className="glass-input h-8 px-2 font-mono text-xs"
                    />
                  </label>
                  <label>
                    <span className="mb-1 block font-mono text-[10px] uppercase tracking-wider text-white/45">
                      Max Each
                    </span>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={row.subMaxEachText}
                      onChange={(e) => updateRow(row.id, { subMaxEachText: e.target.value })}
                      placeholder="15"
                      className="glass-input h-8 px-2 font-mono text-xs"
                    />
                  </label>
                  <label>
                    <span className="mb-1 block font-mono text-[10px] uppercase tracking-wider text-white/45">
                      Mode
                    </span>
                    <select
                      value={row.subMode}
                      onChange={(e) =>
                        updateRow(row.id, { subMode: e.target.value as "avg" | "sum" })
                      }
                      className="glass-input h-8 px-2 text-left font-mono text-xs"
                      style={{ textAlign: "left" }}
                    >
                      <option value="avg" className="bg-[#2C2B30] text-white">
                        avg (scaled)
                      </option>
                      <option value="sum" className="bg-[#2C2B30] text-white">
                        sum (scaled)
                      </option>
                    </select>
                  </label>
                  <label>
                    <span className="mb-1 block font-mono text-[10px] uppercase tracking-wider text-white/45">
                      Prefix
                    </span>
                    <input
                      type="text"
                      maxLength={12}
                      value={row.subLabelPrefix}
                      onChange={(e) => updateRow(row.id, { subLabelPrefix: e.target.value })}
                      placeholder="Q"
                      className="glass-input h-8 px-2 font-mono text-xs"
                    />
                  </label>
                </div>
              )}
            </div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={addRow}
          disabled={rows.length >= 16}
          className="btn-press inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#3B48F6]/50 bg-[#3B48F6]/20 px-3.5 font-mono text-xs font-semibold text-white transition-colors hover:bg-[#3B48F6]/35 disabled:opacity-40"
        >
          + Add Component
        </button>
        <span className="font-mono text-[11px] text-white/40">{rows.length}/16 components</span>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-rose-400/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200"
        >
          {error}
        </div>
      )}
    </div>
  );
}

const SUBJECT_CARD_STYLE = {
  "--accent": "#9B6BFF",
  "--glow": "rgba(155,107,255,0.36)",
} as CSSProperties;

interface SubjectCardRowProps {
  subject: Subject;
  mutationsBlocked: boolean;
  onEdit: (subject: Subject, origin?: OriginRect | null) => void;
  onArchive: (subject: Subject) => void;
}

const SubjectCardRow = memo(function SubjectCardRow({
  subject,
  mutationsBlocked,
  onEdit,
  onArchive,
}: SubjectCardRowProps) {
  const color = useMemo(
    () => getSubjectColor(subject.code, subject.color_hex),
    [subject.code, subject.color_hex]
  );
  const splitUp = useMemo(
    () =>
      subject.split_up?.length
        ? subject.split_up
        : getDefaultSplitUp(subject.code),
    [subject.split_up, subject.code]
  );
  const totalWeight = useMemo(
    () => Number(splitUp.reduce((acc, c) => acc + c.weight, 0).toFixed(1)),
    [splitUp]
  );

  return (
    <div
      className="glass-card p-4 sm:p-5"
      style={SUBJECT_CARD_STYLE}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="h-2.5 w-2.5 shrink-0 rounded-full"
              style={{
                backgroundColor: color.accent,
              }}
            />
            <span
              className="font-mono text-xs font-bold tracking-wide"
              style={{ color: color.accent }}
            >
              {subject.code}
            </span>
            <span className="font-mono text-xs text-white/65">
              {subject.short_name}
            </span>
            {subject.is_custom && (
              <span className="rounded-full border border-[#9B6BFF]/45 bg-[#9B6BFF]/20 px-2 py-0.5 font-mono text-[10px] text-white">
                Custom
              </span>
            )}
            <span
              className={`rounded-full px-2 py-0.5 font-mono text-[10px] ${
                Math.abs(totalWeight - 100) < 0.05
                  ? "border border-white/10 bg-white/[0.04] text-white/60"
                  : "border border-amber-400/30 bg-amber-500/10 text-amber-200"
              }`}
            >
              Weight {totalWeight}
            </span>
          </div>

          <h3 className="mt-1 truncate font-serif text-base font-semibold text-white sm:text-lg">
            {subject.full_name}
          </h3>

          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {splitUp.map((comp) => (
              <span
                key={comp.key}
                className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-white/[0.035] px-2 py-0.5 font-mono text-[10px] text-white/75"
              >
                <span>{comp.shortLabel}</span>
                <span className="text-white/45">
                  {comp.weight}
                  {comp.maxRaw !== comp.weight ? `/${comp.maxRaw}` : ""}
                </span>
                {comp.subItems && (
                  <span className="text-[#B794FF]">
                    ({comp.subItems.count}×{comp.subItems.maxEach})
                  </span>
                )}
              </span>
            ))}
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={(e) => onEdit(subject, captureOriginRect(e.currentTarget))}
            className="btn-press inline-flex h-8 items-center rounded-xl border border-white/15 bg-white/[0.06] px-3 font-mono text-[11px] font-semibold text-white/85 transition-colors hover:border-white/30 hover:bg-white/10"
          >
            Edit Split-up
          </button>
          <button
            type="button"
            disabled={mutationsBlocked}
            onClick={() => onArchive(subject)}
            className="btn-press inline-flex h-8 items-center rounded-xl border border-white/10 bg-white/[0.03] px-3 font-mono text-[11px] text-white/60 transition-colors hover:border-amber-400/30 hover:bg-amber-500/10 hover:text-amber-200 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Archive
          </button>
        </div>
      </div>
    </div>
  );
});

export default function SubjectEditorClient({
  initialSubjects = [],
}: {
  initialSubjects?: Subject[];
}) {
  const { enabled: soundEnabled, toggle: toggleSound, playTap, playTick } = useUiSound();

  const [subjects, setSubjects] = useState<Subject[]>(initialSubjects);
  const [extraTrimesters, setExtraTrimesters] = useState<number[]>([]);
  const [activeTrimester, setActiveTrimester] = useState<number>(1);
  const [hydrating, setHydrating] = useState<boolean>(true);
  const [hasSession, setHasSession] = useState<boolean>(true);
  const [isOffline, setIsOffline] = useState<boolean>(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [bannerStatus, setBannerStatus] = useState<{
    status: StatusMarkStatus;
    text: string;
  } | null>(null);

  // Add Subject Wizard state
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardKey, setWizardKey] = useState(0);
  const [wizardStep, setWizardStep] = useState(1);
  const [newCode, setNewCode] = useState("");
  const [newShortName, setNewShortName] = useState("");
  const [newFullName, setNewFullName] = useState("");
  const [newTrimester, setNewTrimester] = useState(1);
  const [newColorHex, setNewColorHex] = useState<string>(SUBJECT_COLOR_PRESETS[0].hex);
  const [wizardRows, setWizardRows] = useState<SplitUpRowDraft[]>(() =>
    toDraftRows(getDefaultSplitUp("__STANDARD__"))
  );
  const [step1Error, setStep1Error] = useState<string | null>(null);
  const [step2Error, setStep2Error] = useState<string | null>(null);
  const [createStatus, setCreateStatus] = useState<StatusMarkStatus>("pending");
  const [createError, setCreateError] = useState<string | null>(null);
  const [createdCode, setCreatedCode] = useState<string | null>(null);

  // Edit Subject Modal state
  const [editingSubject, setEditingSubject] = useState<Subject | null>(null);
  const [editOrigin, setEditOrigin] = useState<OriginRect | null>(null);
  const [editCode, setEditCode] = useState("");
  const [editShortName, setEditShortName] = useState("");
  const [editFullName, setEditFullName] = useState("");
  const [editTrimester, setEditTrimester] = useState(1);
  const [editColorHex, setEditColorHex] = useState<string>(SUBJECT_COLOR_PRESETS[0].hex);
  const [editRows, setEditRows] = useState<SplitUpRowDraft[]>([]);
  const [editStatus, setEditStatus] = useState<StatusMarkStatus>("pending");
  const [editError, setEditError] = useState<string | null>(null);
  const [confirmPurgeInModal, setConfirmPurgeInModal] = useState(false);

  // Archived section & confirm states
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [purgeTarget, setPurgeTarget] = useState<Subject | null>(null);
  const [purgeOrigin, setPurgeOrigin] = useState<OriginRect | null>(null);
  const [purgeBusy, setPurgeBusy] = useState(false);

  // Reset to Default Curriculum modal
  const [resetModalOpen, setResetModalOpen] = useState(false);
  const [resetOrigin, setResetOrigin] = useState<OriginRect | null>(null);
  const [resetStatus, setResetStatus] = useState<StatusMarkStatus>("pending");
  const [resetError, setResetError] = useState<string | null>(null);

  const persistTrimester = useCallback((t: number) => {
    try {
      localStorage.setItem(TRIMESTER_KEY, String(t));
    } catch {
      /* ignore storage quota errors */
    }
  }, []);

  const syncFromServer = useCallback(async () => {
    setHydrating(true);
    setLoadError(null);
    setAuthError(null);
    try {
      let res;
      try {
        res = await fetchSubjects(true);
        setHasSession(true);
      } catch (firstErr: unknown) {
        if (!isAuthRejectionError(firstErr)) {
          throw firstErr;
        }
        const session = await ensureSession();
        setHasSession(Boolean(session?.profileId));
        res = await fetchSubjects(true);
      }
      if (Array.isArray(res.subjects)) {
        setSubjects(res.subjects);
        updateCachedSubjectsAndPending(res.subjects);
      }
      setIsOffline(false);
    } catch (err: unknown) {
      if (isAuthRejectionError(err)) {
        clearRevokedDeviceSession(err);
        setHasSession(false);
        setAuthError(formatUserError(err, "Device session expired or revoked."));
      } else if (isNetworkError(err)) {
        setIsOffline(true);
        setHasSession(Boolean(localStorage.getItem(PROFILE_ID_KEY)));
      } else {
        setLoadError(formatUserError(err, "Failed to load custom subjects."));
        setHasSession(Boolean(localStorage.getItem(PROFILE_ID_KEY)));
      }
    } finally {
      setHydrating(false);
    }
  }, []);

  useEffect(() => {
    if (IS_DEV_UI_PREVIEW) {
      setSubjects(DEV_PREVIEW_SUBJECTS);
      setHasSession(true);
      setHydrating(false);
      return;
    }

    const cached = readDashboardCache();
    if (cached && cached.data.subjects.length > 0) {
      setSubjects(cached.data.subjects);
    }
    setHasSession(Boolean(localStorage.getItem(PROFILE_ID_KEY)));
    const savedTrimesterRaw = localStorage.getItem(TRIMESTER_KEY);
    const savedTrimester = savedTrimesterRaw ? Number(savedTrimesterRaw) : 1;
    if (Number.isInteger(savedTrimester) && savedTrimester >= 1 && savedTrimester <= 12) {
      setActiveTrimester(savedTrimester);
      setNewTrimester(savedTrimester);
    }

    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      setIsOffline(true);
    }

    void syncFromServer();

    const onOnline = () => {
      setIsOffline(false);
      void syncFromServer();
    };
    const onOffline = () => setIsOffline(true);
    const onStorage = (e: StorageEvent) => {
      if (e.key === TRIMESTER_KEY && e.newValue) {
        const parsed = Number(e.newValue);
        if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 12) {
          setActiveTrimester(parsed);
        }
      } else if (e.key === null || e.key === DEVICE_ID_KEY || e.key === PROFILE_ID_KEY) {
        if (e.key === null || e.oldValue !== e.newValue) {
          setHasSession(Boolean(localStorage.getItem(PROFILE_ID_KEY)));
          void syncFromServer();
        }
      } else if (e.key === DASHBOARD_CACHE_KEY) {
        // Re-fetch with ?includeArchived=1 instead of overwriting from active-only cache
        void syncFromServer();
      }
    };
    let bc: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== "undefined") {
      try {
        bc = new BroadcastChannel("mba-tracker-sync");
        bc.onmessage = (msg) => {
          if (msg?.data?.type === "profile-changed") {
            setHasSession(Boolean(localStorage.getItem(PROFILE_ID_KEY)));
            void syncFromServer();
          }
        };
      } catch {
        bc = null;
      }
    }
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener("storage", onStorage);
    return () => {
      bc?.close();
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("storage", onStorage);
    };
  }, [syncFromServer]);

  // Escape & body scroll lock are handled per active OriginDialog (with collapse animation)

  const trimesters = useMemo(() => {
    const set = new Set<number>([1, 2]);
    for (const s of subjects) {
      if (!s.is_archived && s.trimester >= 1 && s.trimester <= 12) {
        set.add(s.trimester);
      }
    }
    for (const t of extraTrimesters) {
      if (t >= 1 && t <= 12) set.add(t);
    }
    return [...set].sort((a, b) => a - b);
  }, [subjects, extraTrimesters]);

  useEffect(() => {
    if (hydrating) return;
    if (trimesters.length > 0 && !trimesters.includes(activeTrimester)) {
      const next = trimesters[0];
      setActiveTrimester(next);
      persistTrimester(next);
    }
  }, [hydrating, trimesters, activeTrimester, persistTrimester]);

  const activeSubjects = useMemo(
    () =>
      subjects
        .filter((s) => !s.is_archived && s.trimester === activeTrimester)
        .sort((a, b) => a.sort_order - b.sort_order || a.code.localeCompare(b.code)),
    [subjects, activeTrimester]
  );

  const archivedSubjects = useMemo(
    () =>
      subjects
        .filter((s) => Boolean(s.is_archived))
        .sort((a, b) => a.trimester - b.trimester || a.code.localeCompare(b.code)),
    [subjects]
  );

  const nextAvailableTrimester = useMemo(() => {
    for (let t = 1; t <= 12; t++) {
      if (!trimesters.includes(t)) return t;
    }
    return null;
  }, [trimesters]);

  const trimesterItems: RubberSegmentItem[] = useMemo(
    () =>
      trimesters.map((t) => ({
        value: String(t),
        label: trimesters.length <= 4 ? `Trimester ${t}` : `T${t}`,
      })),
    [trimesters]
  );

  const refreshSubjectsList = useCallback(async (providedList?: Subject[]) => {
    if (Array.isArray(providedList)) {
      setSubjects(providedList);
      updateCachedSubjectsAndPending(providedList);
      return providedList;
    }
    try {
      const full = await fetchSubjects(true);
      if (Array.isArray(full.subjects)) {
        setSubjects(full.subjects);
        updateCachedSubjectsAndPending(full.subjects);
        return full.subjects;
      }
    } catch {
      /* ignore reload fallback error */
    }
    return [];
  }, []);

  const handleAddTrimester = () => {
    if (nextAvailableTrimester === null) return;
    setExtraTrimesters((prev) =>
      prev.includes(nextAvailableTrimester) ? prev : [...prev, nextAvailableTrimester]
    );
    setActiveTrimester(nextAvailableTrimester);
    setNewTrimester(nextAvailableTrimester);
    persistTrimester(nextAvailableTrimester);
    playTick();
  };

  const resetWizardForm = useCallback(
    (targetTrimester = activeTrimester) => {
      setWizardKey((k) => k + 1);
      setWizardStep(1);
      setNewCode("");
      setNewShortName("");
      setNewFullName("");
      setNewTrimester(targetTrimester);
      setNewColorHex(SUBJECT_COLOR_PRESETS[0].hex);
      setWizardRows(toDraftRows(getDefaultSplitUp("__STANDARD__")));
      setStep1Error(null);
      setStep2Error(null);
      setCreateStatus("pending");
      setCreateError(null);
      setCreatedCode(null);
    },
    [activeTrimester]
  );

  const openWizard = (targetTrimester = activeTrimester) => {
    resetWizardForm(targetTrimester);
    setWizardOpen(true);
    playTick();
  };

  const validateStep1 = (): string | null => {
    const code = newCode.trim();
    const shortName = newShortName.trim();
    const fullName = newFullName.trim();

    if (!SUBJECT_CODE_RE.test(code)) {
      return "Subject Code must be 2–16 characters (letters, numbers, _ or -).";
    }
    const existing = subjects.find((s) => s.code.toLowerCase() === code.toLowerCase());
    if (existing) {
      return existing.is_archived
        ? `Code "${existing.code}" exists in Archived Subjects. Restore or permanently delete it first.`
        : `Code "${existing.code}" already exists in Trimester ${existing.trimester}.`;
    }
    if (!shortName || shortName.length > 24) {
      return "Short Name is required (1–24 characters).";
    }
    if (fullName.length < 2 || fullName.length > 100) {
      return "Full Name must be 2–100 characters.";
    }
    if (!Number.isInteger(newTrimester) || newTrimester < 1 || newTrimester > 12) {
      return "Trimester must be between 1 and 12.";
    }
    return null;
  };

  const handleCreateSubject = async () => {
    const s1Err = validateStep1();
    if (s1Err) {
      setStep1Error(s1Err);
      setWizardStep(1);
      return;
    }
    const parsedSplit = parseAndValidateRows(wizardRows);
    if (!parsedSplit.ok) {
      setStep2Error(parsedSplit.error);
      setWizardStep(2);
      return;
    }
    const offlineNow =
      isOffline || (typeof navigator !== "undefined" && navigator.onLine === false);
    if (offlineNow) {
      setCreateStatus("failed");
      setCreateError("No internet connection. Reconnect to save a new subject.");
      return;
    }
    if (!hasSession || authError) {
      setCreateStatus("failed");
      setCreateError("Device session not initialized yet. Retry loading or recover your account first.");
      return;
    }

    setCreateStatus("running");
    setCreateError(null);

    try {
      const code = newCode.trim();
      const res = await createSubject({
        code,
        short_name: newShortName.trim(),
        full_name: newFullName.trim(),
        trimester: newTrimester,
        color_hex: newColorHex,
        split_up: parsedSplit.components,
      });
      if (Array.isArray(res.subjects)) {
        updateCachedSubjectsAndPending(res.subjects);
      }
      await refreshSubjectsList(Array.isArray(res.subjects) ? res.subjects : undefined);
      setActiveTrimester(newTrimester);
      persistTrimester(newTrimester);
      const finalCode = res.subject?.code ?? code;
      setCreatedCode(finalCode);
      setCreateStatus("done");
      playTap();
      setBannerStatus({ status: "done", text: `Added ${finalCode} to Trimester ${newTrimester}` });
      setWizardStep(4);
    } catch (err: unknown) {
      if (
        (err as { status?: number; data?: { profileChanged?: boolean } })?.status === 409 &&
        (err as { data?: { profileChanged?: boolean } })?.data?.profileChanged === true
      ) {
        void syncFromServer();
      }
      setCreateStatus("failed");
      setCreateError(formatUserError(err, "Failed to create subject."));
    }
  };

  const openEditModal = (subject: Subject, origin?: OriginRect | null) => {
    const color = getSubjectColor(subject.code, subject.color_hex);
    const baseSplit = subject.split_up?.length
      ? subject.split_up
      : getDefaultSplitUp(subject.code);
    setEditOrigin(origin ?? null);
    setEditingSubject(subject);
    setEditCode(subject.code);
    setEditShortName(subject.short_name);
    setEditFullName(subject.full_name);
    setEditTrimester(subject.trimester);
    setEditColorHex(subject.color_hex || color.accent);
    setEditRows(toDraftRows(baseSplit));
    setEditStatus("pending");
    setEditError(null);
    setConfirmPurgeInModal(false);
    playTick();
  };

  const editSafetyChange = useMemo(() => {
    if (!editingSubject) return { reducedMaxRaw: false, changedComponents: false };
    const orig = editingSubject.split_up?.length
      ? editingSubject.split_up
      : getDefaultSplitUp(editingSubject.code);
    const origByKey = new Map(orig.map((c) => [c.key, c]));
    const currentKeys = new Set(editRows.map((r) => r.key));
    let reducedMaxRaw = false;
    let changedComponents = orig.length !== editRows.length;

    for (const origComp of orig) {
      if (!currentKeys.has(origComp.key)) {
        changedComponents = true;
      }
    }
    for (const row of editRows) {
      const prev = origByKey.get(row.key);
      if (!prev) {
        changedComponents = true;
        continue;
      }
      const nextMax = parsePositiveNum(row.maxRawText);
      if (nextMax !== null && nextMax < prev.maxRaw) {
        reducedMaxRaw = true;
      }
    }
    return { reducedMaxRaw, changedComponents };
  }, [editingSubject, editRows]);

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingSubject) return;

    const trimmedCode = editCode.trim();
    const shortName = editShortName.trim();
    const fullName = editFullName.trim();

    if (!SUBJECT_CODE_RE.test(trimmedCode)) {
      setEditError("Subject Code must be 2–16 characters (letters, numbers, _ or -).");
      setEditStatus("failed");
      return;
    }
    const duplicate = subjects.find(
      (s) =>
        s.code.toLowerCase() === trimmedCode.toLowerCase() &&
        s.code !== editingSubject.code
    );
    if (duplicate) {
      setEditError(`Another subject already uses code "${duplicate.code}".`);
      setEditStatus("failed");
      return;
    }
    if (!shortName || shortName.length > 24) {
      setEditError("Short Name must be 1–24 characters.");
      setEditStatus("failed");
      return;
    }
    if (fullName.length < 2 || fullName.length > 100) {
      setEditError("Full Name must be 2–100 characters.");
      setEditStatus("failed");
      return;
    }
    const parsedSplit = parseAndValidateRows(editRows);
    if (!parsedSplit.ok) {
      setEditError(parsedSplit.error);
      setEditStatus("failed");
      return;
    }
    if (isOffline || (typeof navigator !== "undefined" && navigator.onLine === false)) {
      setEditError("No internet connection. Reconnect to save subject edits.");
      setEditStatus("failed");
      return;
    }
    if (!hasSession || authError) {
      setEditError("Device session not initialized yet. Retry loading or recover your account first.");
      setEditStatus("failed");
      return;
    }

    setEditStatus("running");
    setEditError(null);

    try {
      const res = await updateSubject(editingSubject.code, {
        code: trimmedCode,
        short_name: shortName,
        full_name: fullName,
        trimester: editTrimester,
        color_hex: editColorHex,
        split_up: parsedSplit.components,
      });
      if (Array.isArray(res.subjects)) {
        updateCachedSubjectsAndPending(
          res.subjects,
          res.renamedFrom ?? editingSubject.code,
          res.renamedTo ?? res.subject?.code ?? trimmedCode
        );
      }
      await refreshSubjectsList(Array.isArray(res.subjects) ? res.subjects : undefined);
      setActiveTrimester(editTrimester);
      persistTrimester(editTrimester);
      setEditStatus("done");
      playTap();
      setBannerStatus({
        status: "done",
        text: `Saved changes to ${res.subject?.code ?? trimmedCode}`,
      });
      setEditingSubject(null);
    } catch (err: unknown) {
      if (
        (err as { status?: number; data?: { profileChanged?: boolean } })?.status === 409 &&
        (err as { data?: { profileChanged?: boolean } })?.data?.profileChanged === true
      ) {
        void syncFromServer();
      }
      setEditStatus("failed");
      setEditError(formatUserError(err, "Failed to update subject."));
    }
  };

  const handleArchiveSubject = async (subject: Subject) => {
    if (isOffline || (typeof navigator !== "undefined" && navigator.onLine === false)) {
      setBannerStatus({ status: "failed", text: "Offline — cannot archive subject." });
      return;
    }
    if (!hasSession || authError) {
      setBannerStatus({ status: "failed", text: "Session unavailable — retry loading or recover first." });
      return;
    }
    setBannerStatus({ status: "running", text: `Archiving ${subject.code}…` });
    try {
      const res = await deleteSubject(subject.code, false);
      if (Array.isArray(res.subjects)) {
        updateCachedSubjectsAndPending(res.subjects);
      }
      await refreshSubjectsList(Array.isArray(res.subjects) ? res.subjects : undefined);
      playTap();
      setBannerStatus({
        status: "done",
        text: `Archived ${subject.code} (marks kept safely — restore anytime)`,
      });
      if (editingSubject?.code === subject.code) {
        setEditingSubject(null);
      }
    } catch (err: unknown) {
      if (
        (err as { status?: number; data?: { profileChanged?: boolean } })?.status === 409 &&
        (err as { data?: { profileChanged?: boolean } })?.data?.profileChanged === true
      ) {
        void syncFromServer();
      }
      const msg = formatUserError(err, "Failed to archive subject.");
      setBannerStatus({ status: "failed", text: msg });
      if (editingSubject?.code === subject.code) {
        setEditStatus("failed");
        setEditError(msg);
      }
    }
  };

  const handleRestoreSubject = async (subject: Subject) => {
    if (isOffline || (typeof navigator !== "undefined" && navigator.onLine === false)) {
      setBannerStatus({ status: "failed", text: "Offline — cannot restore subject." });
      return;
    }
    if (!hasSession || authError) {
      setBannerStatus({ status: "failed", text: "Session unavailable — retry loading or recover first." });
      return;
    }
    setBannerStatus({ status: "running", text: `Restoring ${subject.code}…` });
    try {
      const res = await updateSubject(subject.code, { is_archived: false });
      if (Array.isArray(res.subjects)) {
        updateCachedSubjectsAndPending(res.subjects);
      }
      await refreshSubjectsList(Array.isArray(res.subjects) ? res.subjects : undefined);
      setActiveTrimester(subject.trimester);
      persistTrimester(subject.trimester);
      playTap();
      setBannerStatus({ status: "done", text: `Restored ${subject.code} to Trimester ${subject.trimester}` });
    } catch (err: unknown) {
      if (
        (err as { status?: number; data?: { profileChanged?: boolean } })?.status === 409 &&
        (err as { data?: { profileChanged?: boolean } })?.data?.profileChanged === true
      ) {
        void syncFromServer();
      }
      setBannerStatus({
        status: "failed",
        text: formatUserError(err, "Failed to restore subject."),
      });
    }
  };

  const handlePermanentDelete = async (subject: Subject) => {
    if (isOffline || (typeof navigator !== "undefined" && navigator.onLine === false)) {
      setBannerStatus({ status: "failed", text: "Offline — cannot delete subject." });
      return;
    }
    if (!hasSession || authError) {
      setBannerStatus({ status: "failed", text: "Session unavailable — retry loading or recover first." });
      return;
    }
    setPurgeBusy(true);
    setBannerStatus({ status: "running", text: `Deleting ${subject.code}…` });
    try {
      const res = await deleteSubject(subject.code, true);
      if (Array.isArray(res.subjects)) {
        updateCachedSubjectsAndPending(res.subjects, undefined, undefined, subject.code);
      }
      await refreshSubjectsList(Array.isArray(res.subjects) ? res.subjects : undefined);
      playTap();
      setBannerStatus({ status: "done", text: `Permanently deleted ${subject.code}` });
      setPurgeTarget(null);
      if (editingSubject?.code === subject.code) {
        setEditingSubject(null);
      }
    } catch (err: unknown) {
      if (
        (err as { status?: number; data?: { profileChanged?: boolean } })?.status === 409 &&
        (err as { data?: { profileChanged?: boolean } })?.data?.profileChanged === true
      ) {
        void syncFromServer();
      }
      const msg = formatUserError(err, "Failed to delete subject.");
      setBannerStatus({ status: "failed", text: msg });
      if (editingSubject?.code === subject.code) {
        setEditStatus("failed");
        setEditError(msg);
      }
    } finally {
      setPurgeBusy(false);
    }
  };

  const handleResetCurriculum = async () => {
    if (isOffline || (typeof navigator !== "undefined" && navigator.onLine === false)) {
      setResetStatus("failed");
      setResetError("No internet connection. Reconnect to reset your curriculum.");
      return;
    }
    if (!hasSession || authError) {
      setResetStatus("failed");
      setResetError("Device session not initialized yet. Retry loading or recover your account first.");
      return;
    }
    setResetStatus("running");
    setResetError(null);
    try {
      const res = await reorderOrResetSubjects({ action: "reset" });
      if (Array.isArray(res.subjects)) {
        updateCachedSubjectsAndPending(res.subjects);
      }
      await refreshSubjectsList(Array.isArray(res.subjects) ? res.subjects : undefined);
      setExtraTrimesters([]);
      setActiveTrimester(1);
      persistTrimester(1);
      setResetStatus("done");
      playTap();
      setBannerStatus({ status: "done", text: "Restored default MBA curriculum" });
      setResetModalOpen(false);
    } catch (err: unknown) {
      if (
        (err as { status?: number; data?: { profileChanged?: boolean } })?.status === 409 &&
        (err as { data?: { profileChanged?: boolean } })?.data?.profileChanged === true
      ) {
        void syncFromServer();
      }
      setResetStatus("failed");
      setResetError(formatUserError(err, "Failed to reset curriculum."));
    }
  };

  const editSubjectHandlerRef = useRef(openEditModal);
  editSubjectHandlerRef.current = openEditModal;
  const archiveSubjectHandlerRef = useRef(handleArchiveSubject);
  archiveSubjectHandlerRef.current = handleArchiveSubject;

  const handleEditSubjectRow = useCallback((subject: Subject) => {
    editSubjectHandlerRef.current(subject);
  }, []);

  const handleArchiveSubjectRow = useCallback((subject: Subject) => {
    void archiveSubjectHandlerRef.current(subject);
  }, []);

  const wizardStep2Summary = useMemo(
    () => parseAndValidateRows(wizardRows),
    [wizardRows]
  );

  const mutationsBlocked = isOffline || (!hydrating && !hasSession) || Boolean(authError);

  return (
    <main id="main-content" tabIndex={-1} className="mx-auto min-h-screen max-w-4xl px-4 pb-28 pt-6 sm:px-6">
      {/* Header */}
      <header className="mb-6">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <Link
            href="/"
            className="btn-press inline-flex h-8 items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.05] px-3 font-mono text-[11px] font-medium text-white/70 transition-colors hover:border-white/25 hover:bg-white/10 hover:text-white"
          >
            <svg aria-hidden="true" className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
            </svg>
            Back to Tracker
          </Link>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleSound}
              aria-pressed={soundEnabled}
              className="btn-press inline-flex h-8 items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.05] px-3 font-mono text-[11px] text-white/65 transition-colors hover:border-white/25 hover:bg-white/10 hover:text-white"
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${soundEnabled ? "bg-emerald-400" : "bg-white/30"}`}
              />
              Sound {soundEnabled ? "On" : "Off"}
            </button>

            <button
              type="button"
              onClick={(e) => {
                setResetOrigin(captureOriginRect(e.currentTarget));
                setResetStatus("pending");
                setResetError(null);
                setResetModalOpen(true);
              }}
              className="btn-press inline-flex h-8 items-center rounded-full border border-white/12 bg-white/[0.04] px-3 font-mono text-[11px] text-white/60 transition-colors hover:border-rose-400/30 hover:bg-rose-500/10 hover:text-rose-200"
            >
              Reset to Default Curriculum
            </button>
          </div>
        </div>

        <p className="mb-1.5 font-mono text-xs uppercase tracking-widest text-white/40">
          MBA · Curriculum &amp; Split-up Editor
        </p>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="font-serif text-[26px] font-bold leading-none text-white sm:text-3xl">
              Subjects &amp; Split-ups
            </h1>
            <p className="mt-2 text-sm text-white/55">
              Add subjects, tailor CIA &amp; End Sem weights, or organize trimesters for your own profile.
            </p>
          </div>

          <button
            type="button"
            onClick={() => (wizardOpen ? setWizardOpen(false) : openWizard(activeTrimester))}
            className="btn-press inline-flex h-10 shrink-0 items-center gap-2 rounded-xl border border-[#3B48F6]/60 bg-[#3B48F6] px-4 font-mono text-xs font-semibold text-white transition-colors hover:bg-[#303CE0]"
          >
            {wizardOpen ? "Close Wizard" : "+ Add Subject"}
          </button>
        </div>
      </header>

      <div className="ledger-rule mb-5" />

      {/* Session / Network / Status Notices */}
      {authError && (
        <div
          role="alert"
          className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-400/30 bg-rose-500/10 px-4 py-3"
        >
          <div>
            <p className="text-xs font-semibold text-rose-100">{authError}</p>
            <p className="text-[11px] text-white/60">
              Recover your account or reset this browser session to manage subjects.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Link
              href="/recover?force=true"
              className="inline-flex h-8 items-center rounded-full border border-[#3B48F6]/50 bg-[#3B48F6]/20 px-3 font-mono text-[11px] font-semibold text-white hover:bg-[#3B48F6]/35"
            >
              Recover
            </Link>
            <button
              type="button"
              onClick={() => {
                void resetBrowserSession().then(() => window.location.reload());
              }}
              className="inline-flex h-8 items-center rounded-full border border-white/15 bg-white/5 px-3 font-mono text-[11px] text-white/70 hover:bg-white/10"
            >
              Reset Session
            </button>
          </div>
        </div>
      )}

      {(isOffline || loadError || (!hydrating && !hasSession)) && !authError && (
        <div
          role="status"
          className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-400/25 bg-amber-500/[0.08] px-4 py-3"
        >
          <div>
            <p className="text-xs font-medium text-amber-100">
              {isOffline
                ? "Offline — showing cached curriculum"
                : !hasSession
                ? "Device session not initialized yet"
                : loadError}
            </p>
            <p className="text-[11px] text-white/60">
              {isOffline
                ? "Connect to the internet to add, edit, archive, or reset subjects."
                : !hasSession
                ? "Retry loading to initialize your session before adding or editing subjects."
                : "Try refreshing your curriculum list."}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void syncFromServer()}
            className="btn-press inline-flex h-8 items-center rounded-full border border-amber-300/30 bg-amber-500/15 px-3 font-mono text-[11px] font-semibold text-amber-200 hover:bg-amber-500/25"
          >
            Retry
          </button>
        </div>
      )}

      {bannerStatus && (
        <div
          role="status"
          className="mb-5 flex items-center justify-between gap-3 rounded-2xl border border-white/10 bg-white/[0.04] px-4 py-2.5"
        >
          <StatusMark
            status={bannerStatus.status}
            strike={false}
            size={16}
            label={bannerStatus.text}
            fontSize={12}
            color="#9B6BFF"
            doneColor="#4ADE80"
            errorColor="#F87171"
          />
          <button
            type="button"
            onClick={() => setBannerStatus(null)}
            className="font-mono text-[11px] text-white/45 hover:text-white/80"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Trimester Switcher Bar */}
      <div className="mb-7 flex flex-wrap items-center justify-between gap-4">
        <div className="max-w-full overflow-x-auto pb-1">
          <RubberSegment
            items={trimesterItems}
            value={String(activeTrimester)}
            onChange={(val) => {
              const num = Number(val);
              setActiveTrimester(num);
              persistTrimester(num);
              playTick();
            }}
            trackColor="#26252B"
            thumbColor="#3B48F6"
            textColor="#ffffff"
            activeTextColor="#ffffff"
            size="md"
            radius={999}
            inset={4}
            equalSlots
            stretch={100}
            squash={3}
            speed={1}
            glide={75}
            draggable
            disabled={false}
            className="border border-white/10"
            aria-label="Select trimester tab"
          />
        </div>

        <button
          type="button"
          onClick={handleAddTrimester}
          disabled={nextAvailableTrimester === null}
          className="btn-press inline-flex h-8 shrink-0 items-center gap-1 rounded-xl border border-white/12 bg-[#36353B] px-3 font-mono text-[11px] font-medium text-[#F4F4F6] transition-colors hover:border-[#9B6BFF]/50 hover:bg-[#3F3E45] hover:text-white disabled:opacity-40"
        >
          + Add Trimester
          {nextAvailableTrimester !== null ? ` (T${nextAvailableTrimester})` : " (Max 12)"}
        </button>
      </div>

      {/* Add Subject Wizard (React Bits Stepper) */}
      {wizardOpen && (
        <section aria-label="Add Subject Wizard" className="mb-8">
          {mutationsBlocked && (
            <div
              role="alert"
              className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-400/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-100"
            >
              <div>
                <p className="font-semibold">
                  {authError || (!hydrating && !hasSession)
                    ? "Session required to create subjects"
                    : "You are offline"}
                </p>
                <p className="mt-0.5 text-[11px] text-white/70">
                  {authError || (!hydrating && !hasSession)
                    ? "Your device session is not active. Retry loading or recover your account before creating a subject."
                    : "You can preview the wizard fields, but saving a new subject requires an internet connection."}
                </p>
              </div>
              {!isOffline && !authError && (
                <button
                  type="button"
                  onClick={() => void syncFromServer()}
                  className="btn-press inline-flex h-8 items-center rounded-full border border-amber-300/35 bg-amber-500/20 px-3 font-mono text-[11px] font-semibold text-amber-100 hover:bg-amber-500/30"
                >
                  Retry Session
                </button>
              )}
            </div>
          )}
          <Stepper
            key={wizardKey}
            indicator="numbers"
            theme="dark"
            accentColor="#3B48F6"
            width="100%"
            linear={true}
            step={wizardStep}
            onStepChange={(next) => {
              if (next > 1 && wizardStep === 1) {
                const err = validateStep1();
                if (err) {
                  setStep1Error(err);
                  return;
                }
                setStep1Error(null);
              }
              if (next > 2 && wizardStep <= 2) {
                const parsed = parseAndValidateRows(wizardRows);
                if (!parsed.ok) {
                  setStep2Error(parsed.error);
                  return;
                }
                setStep2Error(null);
              }
              setWizardStep(next);
              playTick();
            }}
            backButtonText="Back"
            nextButtonText="Continue"
            completeButtonText={createStatus === "running" ? "Saving…" : "Create Subject"}
            nextButtonProps={{
              disabled: wizardStep === 3 && (createStatus === "running" || mutationsBlocked),
              onClick: (e) => {
                if (wizardStep === 1) {
                  const err = validateStep1();
                  if (err) {
                    e.preventDefault();
                    setStep1Error(err);
                  } else {
                    setStep1Error(null);
                  }
                } else if (wizardStep === 2) {
                  const parsed = parseAndValidateRows(wizardRows);
                  if (!parsed.ok) {
                    e.preventDefault();
                    setStep2Error(parsed.error);
                  } else {
                    setStep2Error(null);
                  }
                } else if (wizardStep === 3) {
                  e.preventDefault();
                  void handleCreateSubject();
                }
              },
            }}
            completedContent={
              <div className="flex flex-col items-center gap-4 py-6 text-center">
                <StatusMark status="done" strike={false} size={32} doneColor="#4ADE80" />
                <div>
                  <h3 className="font-serif text-lg font-bold text-white">
                    {createdCode ? `${createdCode} Created!` : "Subject Created!"}
                  </h3>
                  <p className="mt-1 text-xs text-white/60">
                    Your subject and mark split-up are saved and synced to the tracker.
                  </p>
                </div>
                <div className="flex flex-wrap justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => resetWizardForm(activeTrimester)}
                    className="btn-press rounded-xl border border-[#3B48F6]/60 bg-[#3B48F6] px-4 py-2 font-mono text-xs font-semibold text-white hover:bg-[#303CE0]"
                  >
                    + Add Another Subject
                  </button>
                  <button
                    type="button"
                    onClick={() => setWizardOpen(false)}
                    className="btn-press rounded-xl border border-white/15 bg-white/[0.06] px-4 py-2 font-mono text-xs text-white/80 hover:bg-white/10"
                  >
                    Done
                  </button>
                </div>
              </div>
            }
            style={
              {
                "--stepper-frame": "rgba(24, 24, 27, 0.88)",
                "--stepper-frame-edge": "rgba(255, 255, 255, 0.10)",
              } as CSSProperties
            }
          >
            {/* Step 1: Subject Details */}
            <Step title="Subject Details">
              <div className="space-y-4">
                <div className="grid gap-3.5 sm:grid-cols-2">
                  <label className="block">
                    <span className="mb-1 block font-mono text-[10px] uppercase tracking-widest text-white/50">
                      Subject Code <span className="text-rose-300">*</span>
                    </span>
                    <input
                      type="text"
                      maxLength={16}
                      value={newCode}
                      onChange={(e) => {
                        setNewCode(e.target.value.replace(/[^A-Za-z0-9_-]/g, ""));
                        setStep1Error(null);
                      }}
                      placeholder="e.g. MBA301"
                      className="glass-input h-10 px-3 text-left font-mono text-sm"
                      style={{ textAlign: "left" }}
                    />
                    <span className="mt-1 block text-[10px] text-white/40">
                      2–16 chars: letters, numbers, _ or -
                    </span>
                  </label>

                  <label className="block">
                    <span className="mb-1 block font-mono text-[10px] uppercase tracking-widest text-white/50">
                      Short Name <span className="text-rose-300">*</span>
                    </span>
                    <input
                      type="text"
                      maxLength={24}
                      value={newShortName}
                      onChange={(e) => {
                        setNewShortName(e.target.value);
                        setStep1Error(null);
                      }}
                      placeholder="e.g. FIN"
                      className="glass-input h-10 px-3 text-left font-sans text-sm"
                      style={{ textAlign: "left" }}
                    />
                  </label>
                </div>

                <div className="grid gap-3.5 sm:grid-cols-[1fr_160px]">
                  <label className="block">
                    <span className="mb-1 block font-mono text-[10px] uppercase tracking-widest text-white/50">
                      Full Name <span className="text-rose-300">*</span>
                    </span>
                    <input
                      type="text"
                      maxLength={100}
                      value={newFullName}
                      onChange={(e) => {
                        setNewFullName(e.target.value);
                        setStep1Error(null);
                      }}
                      placeholder="e.g. Corporate Financial Strategy"
                      className="glass-input h-10 px-3 text-left font-sans text-sm"
                      style={{ textAlign: "left" }}
                    />
                  </label>

                  <label className="block">
                    <span className="mb-1 block font-mono text-[10px] uppercase tracking-widest text-white/50">
                      Trimester
                    </span>
                    <select
                      value={newTrimester}
                      onChange={(e) => setNewTrimester(Number(e.target.value))}
                      className="glass-input h-10 px-3 text-left font-mono text-sm"
                      style={{ textAlign: "left" }}
                    >
                      {Array.from({ length: 12 }, (_, i) => i + 1).map((t) => (
                        <option key={t} value={t} className="bg-[#2C2B30] text-white">
                          Trimester {t}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div>
                  <span className="mb-2 block font-mono text-[10px] uppercase tracking-widest text-white/50">
                    Accent Color
                  </span>
                  <ColorPresetPicker
                    value={newColorHex}
                    onChange={setNewColorHex}
                    onPick={playTick}
                  />
                </div>

                {step1Error && (
                  <div
                    role="alert"
                    className="rounded-xl border border-rose-400/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200"
                  >
                    {step1Error}
                  </div>
                )}
              </div>
            </Step>

            {/* Step 2: Mark Split-up Builder */}
            <Step title="Mark Split-up">
              <SplitUpBuilder
                rows={wizardRows}
                onChange={(next) => {
                  setWizardRows(next);
                  setStep2Error(null);
                }}
                showPresets={true}
                onSoundTick={playTick}
                error={step2Error}
              />
            </Step>

            {/* Step 3: Confirm & Save */}
            <Step title="Confirm & Save">
              <div className="space-y-4">
                <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <span
                        className="h-3.5 w-3.5 rounded-full"
                        style={{
                          backgroundColor: newColorHex,
                          boxShadow: undefined,
                        }}
                      />
                      <span className="font-mono text-sm font-bold" style={{ color: newColorHex }}>
                        {newCode.trim() || "CODE"}
                      </span>
                      <span className="font-mono text-xs text-white/65">
                        {newShortName.trim() || "Short"}
                      </span>
                    </div>
                    <span className="rounded-full border border-white/15 bg-white/[0.05] px-2.5 py-0.5 font-mono text-[11px] text-white/75">
                      Trimester {newTrimester}
                    </span>
                  </div>
                  <p className="mt-1.5 font-serif text-base font-semibold text-white">
                    {newFullName.trim() || "Subject Full Name"}
                  </p>

                  {wizardStep2Summary.ok && (
                    <div className="mt-3 space-y-1.5 border-t border-white/[0.08] pt-3">
                      <div className="flex items-center justify-between text-[11px] text-white/55">
                        <span className="font-mono uppercase tracking-wider">Split-up Components</span>
                        <span className="font-mono font-semibold text-white/85">
                          Total Weight: {wizardStep2Summary.totalWeight}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {wizardStep2Summary.components.map((c) => (
                          <span
                            key={c.key}
                            className="rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1 font-mono text-[11px] text-white/80"
                          >
                            {c.shortLabel}: {c.weight}
                            {c.maxRaw !== c.weight ? ` (raw/${c.maxRaw})` : ""}
                            {c.subItems ? ` · ${c.subItems.count}×${c.subItems.maxEach}` : ""}
                            <span className="ml-1 text-[9px] uppercase text-white/40">
                              {c.group}
                            </span>
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5">
                  <StatusMark
                    status={createStatus}
                    strike={false}
                    size={18}
                    label={
                      createStatus === "running"
                        ? "Saving subject to profile…"
                        : createStatus === "failed"
                        ? "Could not save subject"
                        : createStatus === "done"
                        ? "Saved!"
                        : "Ready to create subject"
                    }
                    fontSize={12}
                    color="#9B6BFF"
                    doneColor="#4ADE80"
                    errorColor="#F87171"
                  />
                </div>

                {createError && (
                  <div
                    role="alert"
                    className="rounded-xl border border-rose-400/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200"
                  >
                    {createError}
                  </div>
                )}
              </div>
            </Step>
          </Stepper>
        </section>
      )}

      {/* Active Subjects List */}
      <section aria-label={`Trimester ${activeTrimester} subjects`}>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-mono text-xs uppercase tracking-widest text-white/50">
            Trimester {activeTrimester} · {activeSubjects.length}{" "}
            {activeSubjects.length === 1 ? "Subject" : "Subjects"}
          </h2>
          {hydrating && (
            <span className="font-mono text-[11px] text-white/40">Syncing curriculum…</span>
          )}
        </div>

        {hydrating && activeSubjects.length === 0 ? (
          <SubjectCardListSkeleton count={4} />
        ) : activeSubjects.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-white/12 bg-white/[0.02] px-4 py-12 text-center">
            <p className="font-serif text-lg font-semibold text-white/75">
              No subjects in Trimester {activeTrimester} yet
            </p>
            <p className="mt-1 max-w-sm text-xs text-white/45">
              Add a custom subject with your own CIA, Quiz, or End Sem grading split-up.
            </p>
            <button
              type="button"
              onClick={() => openWizard(activeTrimester)}
              className="btn-press mt-4 inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#3B48F6]/60 bg-[#3B48F6] px-4 font-mono text-xs font-semibold text-white hover:bg-[#303CE0]"
            >
              + Add Subject to Trimester {activeTrimester}
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            {activeSubjects.map((subject) => (
              <SubjectCardRow
                key={subject.code}
                subject={subject}
                mutationsBlocked={mutationsBlocked}
                onEdit={handleEditSubjectRow}
                onArchive={handleArchiveSubjectRow}
              />
            ))}
          </div>
        )}
      </section>

      {/* Archived Subjects Section */}
      {archivedSubjects.length > 0 && (
        <section aria-label="Archived subjects" className="mt-8">
          <button
            type="button"
            aria-expanded={archivedOpen}
            onClick={() => setArchivedOpen((v) => !v)}
            className="flex w-full items-center justify-between rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-3 text-left transition-colors hover:bg-white/[0.05]"
          >
            <div>
              <p className="font-mono text-xs font-semibold uppercase tracking-wider text-white/75">
                Archived Subjects ({archivedSubjects.length})
              </p>
              <p className="text-[11px] text-white/45">
                Hidden from the main tracker while preserving saved marks. Restore or delete permanently.
              </p>
            </div>
            <span className="font-mono text-xs text-white/60">
              {archivedOpen ? "Hide ▲" : "Show ▼"}
            </span>
          </button>

          {archivedOpen && (
            <div className="mt-3 space-y-2.5">
              {archivedSubjects.map((subject) => {
                const color = getSubjectColor(subject.code, subject.color_hex);
                return (
                  <div
                    key={subject.code}
                    className="glass-card p-4 opacity-85"
                    style={
                      {
                        "--accent": "#9B6BFF",
                        "--glow": "rgba(155,107,255,0.28)",
                      } as CSSProperties
                    }
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-bold" style={{ color: color.accent }}>
                            {subject.code}
                          </span>
                          <span className="font-mono text-[11px] text-white/55">
                            {subject.short_name} · Trimester {subject.trimester}
                          </span>
                        </div>
                        <p className="truncate font-serif text-sm font-semibold text-white/85">
                          {subject.full_name}
                        </p>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <button
                          type="button"
                          disabled={mutationsBlocked}
                          onClick={() => void handleRestoreSubject(subject)}
                          className="btn-press inline-flex h-8 items-center rounded-xl border border-emerald-400/30 bg-emerald-500/15 px-3 font-mono text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          Restore
                        </button>
                        <button
                          type="button"
                          disabled={mutationsBlocked}
                          onClick={(e) => {
                            setPurgeOrigin(captureOriginRect(e.currentTarget));
                            setPurgeTarget(subject);
                          }}
                          className="btn-press inline-flex h-8 items-center rounded-xl border border-rose-400/25 bg-rose-500/10 px-3 font-mono text-[11px] font-semibold text-rose-200 hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          Delete Forever
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Edit Subject Modal */}
      {editingSubject && (
        <OriginDialog
          originRect={editOrigin}
          onClose={() => setEditingSubject(null)}
          canClose={() => editStatus !== "running"}
          labelledBy="edit-subject-title"
          containerClassName="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5"
          panelClassName="max-h-[90vh] w-full max-w-2xl overflow-y-auto overscroll-contain rounded-2xl border border-white/10 bg-[#2C2B30] p-5 shadow-2xl sm:p-6"
        >
          {(requestClose) => (
            <>
              <div className="mb-4 flex items-start justify-between gap-3">
                <div>
                  <p className="font-mono text-[10px] uppercase tracking-widest text-white/45">
                    Editing {editingSubject.code}
                  </p>
                  <h2 id="edit-subject-title" className="font-serif text-xl font-bold text-white">
                    Edit Subject &amp; Split-up
                  </h2>
                </div>
                <button
                  type="button"
                  disabled={editStatus === "running"}
                  onClick={requestClose}
                  className="rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1 font-mono text-xs text-white/65 hover:bg-white/10 hover:text-white"
                >
                  ✕
                </button>
              </div>

            <form onSubmit={handleSaveEdit} className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block font-mono text-[10px] uppercase tracking-widest text-white/45">
                    Subject Code
                  </span>
                  <input
                    type="text"
                    maxLength={16}
                    value={editCode}
                    onChange={(e) => {
                      setEditCode(e.target.value.replace(/[^A-Za-z0-9_-]/g, ""));
                      setEditError(null);
                    }}
                    className="glass-input h-9 px-3 text-left font-mono text-xs"
                    style={{ textAlign: "left" }}
                  />
                </label>

                <label className="block">
                  <span className="mb-1 block font-mono text-[10px] uppercase tracking-widest text-white/45">
                    Short Name
                  </span>
                  <input
                    type="text"
                    maxLength={24}
                    value={editShortName}
                    onChange={(e) => {
                      setEditShortName(e.target.value);
                      setEditError(null);
                    }}
                    className="glass-input h-9 px-3 text-left font-sans text-xs"
                    style={{ textAlign: "left" }}
                  />
                </label>
              </div>

              <div className="grid gap-3 sm:grid-cols-[1fr_150px]">
                <label className="block">
                  <span className="mb-1 block font-mono text-[10px] uppercase tracking-widest text-white/45">
                    Full Name
                  </span>
                  <input
                    type="text"
                    maxLength={100}
                    value={editFullName}
                    onChange={(e) => {
                      setEditFullName(e.target.value);
                      setEditError(null);
                    }}
                    className="glass-input h-9 px-3 text-left font-sans text-xs"
                    style={{ textAlign: "left" }}
                  />
                </label>

                <label className="block">
                  <span className="mb-1 block font-mono text-[10px] uppercase tracking-widest text-white/45">
                    Trimester
                  </span>
                  <select
                    value={editTrimester}
                    onChange={(e) => setEditTrimester(Number(e.target.value))}
                    className="glass-input h-9 px-3 text-left font-mono text-xs"
                    style={{ textAlign: "left" }}
                  >
                    {Array.from({ length: 12 }, (_, i) => i + 1).map((t) => (
                      <option key={t} value={t} className="bg-[#2C2B30] text-white">
                        Trimester {t}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div>
                <span className="mb-2 block font-mono text-[10px] uppercase tracking-widest text-white/45">
                  Accent Color
                </span>
                <ColorPresetPicker
                  value={editColorHex}
                  onChange={setEditColorHex}
                  onPick={playTick}
                />
              </div>

              {/* Safety notice */}
              <div
                role="note"
                className={`rounded-xl border px-3.5 py-2.5 text-xs ${
                  editSafetyChange.reducedMaxRaw || editSafetyChange.changedComponents
                    ? "border-amber-400/35 bg-amber-500/12 text-amber-100"
                    : "border-[#9B6BFF]/35 bg-[#9B6BFF]/14 text-white"
                }`}
              >
                <p className="font-semibold">
                  {editSafetyChange.reducedMaxRaw || editSafetyChange.changedComponents
                    ? "Mark Preservation Notice"
                    : "Safe Editing Guarantee"}
                </p>
                <p className="mt-0.5 text-[11px] opacity-85">
                  Reducing Max Raw or changing/removing components never deletes existing entered marks in the database — saved marks remain preserved and cap/scale dynamically.
                </p>
              </div>

              <SplitUpBuilder
                rows={editRows}
                onChange={(next) => {
                  setEditRows(next);
                  setEditError(null);
                }}
                showPresets={false}
                onSoundTick={playTick}
                error={editError}
              />

              {/* Danger Zone inside Edit Modal */}
              <div className="rounded-xl border border-white/10 bg-white/[0.025] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-mono text-[11px] font-semibold text-white/75">
                      Archive or Delete
                    </p>
                    <p className="text-[11px] text-white/45">
                      Archive hides this subject while keeping marks; permanent delete purges marks too.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={editStatus === "running" || mutationsBlocked}
                      onClick={() => void handleArchiveSubject(editingSubject)}
                      className="btn-press rounded-lg border border-amber-400/30 bg-amber-500/10 px-3 py-1.5 font-mono text-[11px] font-semibold text-amber-200 hover:bg-amber-500/20 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      Archive Subject
                    </button>
                    <button
                      type="button"
                      disabled={editStatus === "running" || mutationsBlocked}
                      onClick={() => setConfirmPurgeInModal((v) => !v)}
                      className="btn-press rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-1.5 font-mono text-[11px] font-semibold text-rose-200 hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      Delete Forever
                    </button>
                  </div>
                </div>

                {confirmPurgeInModal && (
                  <div className="mt-3 rounded-xl border border-rose-400/35 bg-rose-500/15 p-3 text-xs text-rose-100">
                    <p className="font-medium">
                      Permanently delete <span className="font-mono font-bold">{editingSubject.code}</span> and purge all saved marks for this subject? This cannot be undone.
                    </p>
                    <div className="mt-2.5 flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={purgeBusy}
                        onClick={() => void handlePermanentDelete(editingSubject)}
                        className="rounded-lg bg-rose-500/40 px-3 py-1.5 font-mono text-[11px] font-semibold text-white hover:bg-rose-500/55"
                      >
                        {purgeBusy ? "Deleting…" : "Yes, Delete & Purge Marks"}
                      </button>
                      <button
                        type="button"
                        disabled={purgeBusy}
                        onClick={() => setConfirmPurgeInModal(false)}
                        className="rounded-lg border border-white/15 px-3 py-1.5 font-mono text-[11px] text-white/75 hover:bg-white/10"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <StatusMark
                  status={editStatus}
                  strike={false}
                  size={18}
                  label={
                    editStatus === "running"
                      ? "Saving changes…"
                      : editStatus === "failed"
                      ? "Fix errors to save"
                      : editStatus === "done"
                      ? "Saved!"
                      : "Ready"
                  }
                  fontSize={12}
                  color="#9B6BFF"
                  doneColor="#4ADE80"
                  errorColor="#F87171"
                />
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={editStatus === "running"}
                    onClick={requestClose}
                    className="btn-press h-9 rounded-xl border border-white/15 bg-white/[0.05] px-4 font-mono text-xs text-white/75 hover:bg-white/10"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={editStatus === "running" || mutationsBlocked}
                    className="btn-press h-9 rounded-xl border border-[#3B48F6]/60 bg-[#3B48F6] px-4 font-mono text-xs font-semibold text-white hover:bg-[#303CE0] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {editStatus === "running" ? "Saving…" : "Save Changes"}
                  </button>
                </div>
              </div>
            </form>
            </>
          )}
        </OriginDialog>
      )}

      {/* Permanent Delete Confirmation Modal (from Archived list) */}
      {purgeTarget && (
        <OriginDialog
          originRect={purgeOrigin}
          onClose={() => setPurgeTarget(null)}
          canClose={() => !purgeBusy}
          labelledBy="purge-subject-title"
          panelClassName="w-full max-w-md rounded-2xl border border-white/12 bg-[#2C2B30] p-5 shadow-2xl"
        >
          {(requestClose) => (
            <>
              <h2 id="purge-subject-title" className="font-serif text-lg font-bold text-white">
                Permanently Delete {purgeTarget.code}?
              </h2>
              <p className="mt-2 text-xs leading-relaxed text-white/65">
                This will permanently remove{" "}
                <span className="font-semibold text-white">{purgeTarget.full_name}</span> and purge any marks saved for{" "}
                <span className="font-mono text-rose-200">{purgeTarget.code}</span>. This action cannot be undone.
              </p>
              <div className="mt-5 flex justify-end gap-2">
                <button
                  type="button"
                  disabled={purgeBusy}
                  onClick={requestClose}
                  className="btn-press h-9 rounded-xl border border-white/15 bg-white/[0.05] px-4 font-mono text-xs text-white/80 hover:bg-white/10"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={purgeBusy}
                  onClick={() => void handlePermanentDelete(purgeTarget)}
                  className="btn-press h-9 rounded-xl border border-rose-400/35 bg-rose-500/30 px-4 font-mono text-xs font-semibold text-rose-100 hover:bg-rose-500/45 disabled:opacity-50"
                >
                  {purgeBusy ? "Deleting…" : "Delete Permanently"}
                </button>
              </div>
            </>
          )}
        </OriginDialog>
      )}

      {/* Reset to Default Curriculum Confirmation Modal */}
      {resetModalOpen && (
        <OriginDialog
          originRect={resetOrigin}
          onClose={() => setResetModalOpen(false)}
          canClose={() => resetStatus !== "running"}
          labelledBy="reset-curriculum-title"
          panelClassName="w-full max-w-md rounded-2xl border border-white/10 bg-[#2C2B30] p-5 shadow-2xl sm:p-6"
        >
          {(requestClose) => (
            <>
            <p className="font-mono text-[10px] uppercase tracking-widest text-rose-300/80">
              Confirm Curriculum Reset
            </p>
            <h2 id="reset-curriculum-title" className="mt-1 font-serif text-lg font-bold text-white">
              Reset to Default Curriculum?
            </h2>
            <p className="mt-2 text-xs leading-relaxed text-white/65">
              This removes all custom subjects, restores archived default subjects, and resets modified grading split-ups back to the standard MBA curriculum. Marks entered on standard subject codes stay preserved.
            </p>

            {resetError && (
              <div
                role="alert"
                className="mt-3 rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
              >
                {resetError}
              </div>
            )}

            <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
              <StatusMark
                status={resetStatus}
                strike={false}
                size={16}
                label={resetStatus === "running" ? "Resetting…" : "Requires confirmation"}
                fontSize={11}
                color="#9B6BFF"
                doneColor="#4ADE80"
                errorColor="#F87171"
              />
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={resetStatus === "running"}
                  onClick={requestClose}
                  className="btn-press h-9 rounded-xl border border-white/15 bg-white/[0.05] px-4 font-mono text-xs text-white/80 hover:bg-white/10"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={resetStatus === "running" || mutationsBlocked}
                  onClick={() => void handleResetCurriculum()}
                  className="btn-press h-9 rounded-xl border border-rose-400/35 bg-rose-500/30 px-4 font-mono text-xs font-semibold text-rose-100 hover:bg-rose-500/45 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {resetStatus === "running" ? "Resetting…" : "Confirm Reset"}
                </button>
              </div>
            </div>
            </>
          )}
        </OriginDialog>
      )}
    </main>
  );
}
