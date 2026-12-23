import { EXTRA_ITEMS, ExtraKey, getExtraItemsForTrimester } from "@/lib/extraMarks";
import {
  computeGrade,
  getComponentRawValue,
  getComponentScaledValue,
  getDefaultSplitUp,
} from "@/lib/grading";
import { Marks, Subject, SubjectComponent } from "@/types";

/** Neutralizes spreadsheet formula injection (CWE-1236) and quotes RFC 4180 CSV cells. */
export function sanitizeCsvCell(raw: string): string {
  const normalized = String(raw ?? "").replace(/[\r\n]+/g, " ");
  const safe = /^[\s\u00A0\u200B-\u200D\uFEFF\t]*[=+\-@|]|^[\t\r\n]/.test(normalized)
    ? `'${normalized}`
    : normalized;
  return `"${safe.replace(/"/g, '""')}"`;
}

function fmtCsvNum(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "";
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function getEffectiveSplitUp(subject: Subject): SubjectComponent[] {
  return Array.isArray(subject.split_up) && subject.split_up.length > 0
    ? subject.split_up
    : getDefaultSplitUp(subject.code);
}

export interface BuildStudentMarksCsvInput {
  subjects: Subject[];
  marks: Record<string, Partial<Marks>>;
  extraMarks?: Partial<Record<ExtraKey, number | null>>;
  profileName?: string | null;
  profileRegNo?: string | null;
  scope: "trimester" | "allTrimesters";
  activeTrimester?: number;
}

export function buildStudentMarksCsv({
  subjects,
  marks,
  extraMarks = {},
  profileName,
  profileRegNo,
  scope,
  activeTrimester,
}: BuildStudentMarksCsvInput): string {
  const sortedSubjects = [...subjects]
    .filter((s) => !s.is_archived)
    .sort((a, b) => a.trimester - b.trimester || a.sort_order - b.sort_order || a.code.localeCompare(b.code));

  // Deduplicate ordered component columns across exported subjects
  const compColMap = new Map<string, { key: string; label: string; group: "internal" | "end" }>();
  for (const s of sortedSubjects) {
    for (const c of getEffectiveSplitUp(s)) {
      if (!compColMap.has(c.key)) {
        compColMap.set(c.key, { key: c.key, label: c.shortLabel || c.label, group: c.group });
      }
    }
  }
  const compCols = [
    ...[...compColMap.values()].filter((c) => c.group === "internal"),
    ...[...compColMap.values()].filter((c) => c.group === "end"),
  ];

  const headers = [
    "Trimester",
    "Code",
    "Short Name",
    "Subject",
    ...compCols.map((c) => c.label),
    "Grand Total",
    "Total Max",
    "Percentage",
    "Status",
  ];

  const lines: string[] = [];

  if (profileName || profileRegNo) {
    const label = [profileName?.trim(), profileRegNo?.trim()].filter(Boolean).join(" · ");
    const scopeLabel =
      scope === "allTrimesters"
        ? "All Trimesters"
        : activeTrimester != null
          ? `Trimester ${activeTrimester}`
          : "Current Trimester";
    lines.push([`Student: ${label}`, `Scope: ${scopeLabel}`].map(sanitizeCsvCell).join(","));
  }

  lines.push(headers.map(sanitizeCsvCell).join(","));

  let pctSum = 0;
  let evaluatedSubjects = 0;

  for (const s of sortedSubjects) {
    const splitUp = getEffectiveSplitUp(s);
    const subjMarks = marks[s.code] ?? {};
    const grade = computeGrade(subjMarks, splitUp);
    const byKey = new Map(splitUp.map((c) => [c.key, c]));

    const compValues = compCols.map((col) => {
      const comp = byKey.get(col.key);
      if (!comp) return "";
      const raw = getComponentRawValue(subjMarks, comp);
      if (raw == null) return "";
      if (comp.weight !== comp.maxRaw) {
        const scaled = getComponentScaledValue(subjMarks, comp);
        return `${fmtCsvNum(raw)}/${fmtCsvNum(comp.maxRaw)} (${fmtCsvNum(scaled)}/${fmtCsvNum(comp.weight)})`;
      }
      return fmtCsvNum(raw);
    });

    const status =
      grade.evaluatedMax <= 0
        ? "Pending"
        : grade.evaluatedMax >= grade.totalMax
          ? "Complete"
          : "In Progress";

    if (grade.evaluatedMax > 0) {
      pctSum += grade.percentage;
      evaluatedSubjects += 1;
    }

    lines.push(
      [
        `Trimester ${s.trimester}`,
        s.code,
        s.short_name,
        s.full_name,
        ...compValues,
        grade.evaluatedMax > 0 ? grade.grandTotal.toFixed(1) : "",
        fmtCsvNum(grade.totalMax),
        grade.evaluatedMax > 0 ? `${grade.percentage.toFixed(1)}%` : "",
        status,
      ]
        .map(sanitizeCsvCell)
        .join(",")
    );
  }

  if (sortedSubjects.length > 0) {
    const avgPct = evaluatedSubjects > 0 ? (pctSum / evaluatedSubjects).toFixed(1) : "";
    lines.push(
      [
        "SUMMARY",
        "",
        "",
        scope === "allTrimesters"
          ? "Overall Subject Average"
          : activeTrimester != null
            ? `Trimester ${activeTrimester} Average`
            : "Average",
        ...compCols.map(() => ""),
        "",
        "",
        avgPct ? `${avgPct}%` : "",
        `${evaluatedSubjects}/${sortedSubjects.length} entered`,
      ]
        .map(sanitizeCsvCell)
        .join(",")
    );
  }

  const relevantExtraItems =
    scope === "allTrimesters"
      ? EXTRA_ITEMS
      : activeTrimester != null
        ? getExtraItemsForTrimester(activeTrimester)
        : [];
  const enteredExtras = relevantExtraItems.filter(
    (item) => typeof extraMarks[item.key] === "number" && Number.isFinite(extraMarks[item.key])
  );

  if (enteredExtras.length > 0) {
    lines.push("");
    lines.push(["Extra Marks", "Trimester", "Score", "Max", "Percentage"].map(sanitizeCsvCell).join(","));
    for (const item of enteredExtras) {
      const val = extraMarks[item.key] as number;
      const pct = item.max > 0 ? ((val / item.max) * 100).toFixed(1) : "0.0";
      lines.push(
        [
          item.label,
          `Trimester ${item.trimester}`,
          fmtCsvNum(val),
          fmtCsvNum(item.max),
          `${pct}%`,
        ]
          .map(sanitizeCsvCell)
          .join(",")
      );
    }
  }

  return lines.join("\r\n");
}

export function downloadCsvFile(filename: string, csv: string): void {
  if (typeof document === "undefined" || typeof URL === "undefined") return;
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
