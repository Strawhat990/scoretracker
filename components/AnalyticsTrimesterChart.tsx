"use client";

import {
  Bar,
  BarChart,
  Cell,
  LabelList,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  TrimesterComparisonRow,
  TrimesterComparisonSummary,
  TrimesterMetricMode,
  fmt,
} from "@/lib/analytics";

interface TrimesterTooltipProps {
  active?: boolean;
  payload?: Array<{ payload?: TrimesterComparisonRow }>;
  mode: TrimesterMetricMode;
}

const TrimesterBarTooltip = ({ active, payload, mode }: TrimesterTooltipProps) => {
  if (!active || !payload?.length) return null;
  const row = payload[0]?.payload;
  if (!row) return null;

  return (
    <div
      style={{
        background: "rgba(44,43,48,0.96)",
        border: "1px solid rgba(255,255,255,0.12)",
        borderRadius: 10,
        padding: "10px 12px",
        fontFamily: "var(--font-mono), monospace",
        fontSize: 12,
        minWidth: 185,
        boxShadow: "0 10px 24px rgba(0,0,0,0.45)",
      }}
    >
      <p style={{ color: "#ffffff", marginBottom: 6, fontWeight: 700, fontSize: 12 }}>
        {row.label}
      </p>
      {row.hasMarks ? (
        <>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12, marginBottom: 3 }}>
            <span style={{ color: "#B794FF", fontWeight: 700 }}>
              {mode === "evaluated" ? "Evaluated" : "Total"}
            </span>
            <span style={{ color: "#fff", fontWeight: 700 }}>{fmt(row.activePct)}%</span>
          </div>
          {mode === "total" && row.evaluatedPct != null && row.coveragePct < 99.95 && (
            <div style={{ display: "flex", justifyContent: "space-between", gap: 12, marginBottom: 3 }}>
              <span style={{ color: "rgba(255,255,255,0.6)", fontWeight: 600 }}>Pace</span>
              <span style={{ color: "#fff", fontWeight: 700 }}>{fmt(row.evaluatedPct)}%</span>
            </div>
          )}
          {mode === "evaluated" && row.coveragePct < 99.95 && (
            <div style={{ display: "flex", justifyContent: "space-between", gap: 12, marginBottom: 3 }}>
              <span style={{ color: "rgba(255,255,255,0.6)", fontWeight: 600 }}>Total</span>
              <span style={{ color: "#fff", fontWeight: 700 }}>{fmt(row.totalPct)}%</span>
            </div>
          )}
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12, marginBottom: 3 }}>
            <span style={{ color: "#00C8FF", fontWeight: 700 }}>Internal</span>
            <span style={{ color: "#fff", fontWeight: 700 }}>
              {row.activeInternalPct != null ? `${fmt(row.activeInternalPct)}%` : "—"}
            </span>
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12, marginBottom: 3 }}>
            <span style={{ color: "#9CA3AF", fontWeight: 700 }}>End Sem</span>
            <span style={{ color: "#fff", fontWeight: 700 }}>
              {row.activeEndPct != null ? `${fmt(row.activeEndPct)}%` : "—"}
            </span>
          </div>
          <div
            style={{
              borderTop: "1px solid rgba(255,255,255,0.1)",
              marginTop: 6,
              paddingTop: 6,
              display: "flex",
              justifyContent: "space-between",
              gap: 12,
              fontSize: 11,
              color: "rgba(255,255,255,0.65)",
            }}
          >
            <span>
              {row.evaluatedSubjectCount}/{row.subjectCount} subj
            </span>
            <span>{fmt(row.coveragePct)}% graded</span>
          </div>
          {row.avgRawScore != null && row.uniformTotalMax != null && mode === "total" && (
            <div
              style={{
                marginTop: 3,
                display: "flex",
                justifyContent: "space-between",
                gap: 12,
                fontSize: 11,
                color: "rgba(255,255,255,0.5)",
              }}
            >
              <span>Avg Score</span>
              <span>
                {fmt(row.avgRawScore)}/{row.uniformTotalMax}
              </span>
            </div>
          )}
        </>
      ) : (
        <p style={{ color: "rgba(255,255,255,0.5)", marginBottom: 2 }}>No marks entered</p>
      )}
    </div>
  );
};

export interface AnalyticsTrimesterChartProps {
  rows: TrimesterComparisonRow[];
  summary: TrimesterComparisonSummary | null;
  mode: TrimesterMetricMode;
  showSplit: boolean;
}

export default function AnalyticsTrimesterChart({
  rows,
  summary,
  mode,
  showSplit,
}: AnalyticsTrimesterChartProps) {
  return (
    <div className="h-56 w-full sm:h-60">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart
          data={rows}
          margin={{ top: 20, right: 12, left: -8, bottom: 2 }}
          barCategoryGap={showSplit ? "22%" : "30%"}
        >
          <XAxis
            dataKey="shortLabel"
            interval={0}
            tick={{
              fill: "rgba(255,255,255,0.8)",
              fontSize: 11,
              fontWeight: 700,
              fontFamily: "var(--font-mono), monospace",
            }}
            axisLine={false}
            tickLine={false}
          />
          <YAxis
            domain={[0, 100]}
            tickFormatter={(v) => `${v}%`}
            tick={{
              fill: "rgba(255,255,255,0.55)",
              fontSize: 10,
              fontWeight: 700,
              fontFamily: "var(--font-mono), monospace",
            }}
            axisLine={false}
            tickLine={false}
          />
          {summary && (
            <ReferenceLine
              y={summary.avgPct}
              stroke="#00C8FF"
              strokeDasharray="4 3"
              strokeOpacity={0.85}
              label={{
                value: `AVG ${fmt(summary.avgPct)}%`,
                position: "insideTopRight",
                fill: "#5CE1FF",
                fontSize: 10,
                fontWeight: 700,
                fontFamily: "var(--font-mono), monospace",
              }}
            />
          )}
          <Tooltip
            content={<TrimesterBarTooltip mode={mode} />}
            cursor={{ fill: "rgba(255,255,255,0.05)" }}
          />
          {showSplit ? (
            <>
              <Bar
                dataKey="activeInternalPct"
                name="Internal"
                fill="#00C8FF"
                fillOpacity={0.85}
                radius={[4, 4, 0, 0]}
                maxBarSize={26}
                isAnimationActive={false}
              />
              <Bar
                dataKey="activeEndPct"
                name="End Sem"
                fill="#6E6E76"
                fillOpacity={0.9}
                radius={[4, 4, 0, 0]}
                maxBarSize={26}
                isAnimationActive={false}
              />
              <Bar
                dataKey="activePct"
                name="Overall"
                fill="#9B6BFF"
                fillOpacity={0.9}
                radius={[4, 4, 0, 0]}
                maxBarSize={26}
                isAnimationActive={false}
              />
            </>
          ) : (
            <Bar
              dataKey="activePct"
              name="Overall"
              radius={[4, 4, 0, 0]}
              maxBarSize={48}
              isAnimationActive={false}
            >
              {rows.map((row) => (
                <Cell
                  key={row.trimester}
                  fill="#9B6BFF"
                  fillOpacity={row.hasMarks ? 0.88 : 0.15}
                />
              ))}
              <LabelList
                dataKey="activePct"
                position="top"
                style={{
                  fill: "#ffffff",
                  fontSize: 11,
                  fontFamily: "var(--font-mono), monospace",
                  fontWeight: 700,
                }}
                formatter={(v: unknown) => {
                  const num = Number(v);
                  return Number.isFinite(num) && num > 0 ? `${fmt(num)}%` : "";
                }}
              />
            </Bar>
          )}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
