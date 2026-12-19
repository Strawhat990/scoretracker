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
  AnalyticsStackKey,
  BarChartRow,
  DynamicCompDef,
  MultiSubjectRow,
  StackedRow,
  SummaryStats,
  barTextColor,
  fmt,
  getComponentAnalyticsValue,
} from "@/lib/analytics";

const OverviewBarTooltip = ({
  active,
  payload,
  label,
  isNormalized,
  overviewByShortName,
}: {
  active?: boolean;
  payload?: any[];
  label?: string;
  isNormalized: boolean;
  overviewByShortName: Map<string, { grandTotal?: number; totalMax?: number; percentage: number }>;
}) => {
  if (!active || !payload?.length) return null;
  const nonZero = payload.filter((p) => Number(p?.value ?? 0) > 0);
  const summary = label ? overviewByShortName.get(label) : undefined;

  return (
    <div
      style={{
        background: "rgba(44,43,48,0.96)",
        border: "1px solid rgba(255,255,255,0.12)",
        borderRadius: 10,
        padding: "10px 12px",
        fontFamily: "var(--font-mono), monospace",
        fontSize: 12,
        minWidth: 160,
        boxShadow: "0 10px 24px rgba(0,0,0,0.45)",
      }}
    >
      <p style={{ color: "#ffffff", marginBottom: 6, fontWeight: 700, fontSize: 12 }}>
        {label}
      </p>
      {nonZero.length > 0 ? (
        nonZero.map((p: any) => (
          <div
            key={p.dataKey}
            style={{ display: "flex", justifyContent: "space-between", gap: 12, marginBottom: 3 }}
          >
            <span style={{ color: p.fill, fontWeight: 700 }}>{p.name}</span>
            <span style={{ color: "#fff", fontWeight: 700 }}>
              {fmt(Number(p.value))}
              {isNormalized ? "%" : ""}
            </span>
          </div>
        ))
      ) : (
        <p style={{ color: "rgba(255,255,255,0.5)", marginBottom: 3 }}>No marks entered</p>
      )}
      {summary && (
        <div
          style={{
            borderTop: "1px solid rgba(255,255,255,0.1)",
            marginTop: 6,
            paddingTop: 6,
            display: "flex",
            justifyContent: "space-between",
            gap: 12,
          }}
        >
          <span style={{ color: "#B794FF", fontWeight: 700 }}>Total</span>
          <span style={{ color: "#fff", fontWeight: 700 }}>
            {summary.grandTotal != null && summary.totalMax != null
              ? `${fmt(summary.grandTotal)}/${summary.totalMax}`
              : `${fmt(summary.percentage)}%`}
            {isNormalized ? ` (${fmt(summary.percentage)}%)` : ""}
          </span>
        </div>
      )}
    </div>
  );
};

const MultiBarTooltip = ({
  active,
  payload,
  label,
  activeComps,
  selectedMax,
  isNormalized,
}: {
  active?: boolean;
  payload?: any[];
  label?: string;
  activeComps: DynamicCompDef[];
  selectedMax: number;
  isNormalized: boolean;
}) => {
  if (!active || !payload?.length) return null;
  const row = payload[0]?.payload as BarChartRow | undefined;
  const orig = row?.__orig;
  if (!orig) return null;

  const total = orig.__total;
  const pct = orig.__pct;
  const rowSelectedMax = orig.__selectedMax || selectedMax;

  return (
    <div
      style={{
        background: "rgba(44,43,48,0.96)",
        border: "1px solid rgba(255,255,255,0.12)",
        borderRadius: 10,
        padding: "10px 12px",
        fontFamily: "var(--font-mono), monospace",
        fontSize: 12,
        minWidth: 165,
        boxShadow: "0 10px 24px rgba(0,0,0,0.45)",
      }}
    >
      <p style={{ color: "#ffffff", marginBottom: 6, fontWeight: 700, fontSize: 12 }}>
        {label}
      </p>
      {activeComps.map((c) => {
        const subMax = orig.__compMaxes?.[c.key];
        if (subMax == null) return null;
        const rawVal = getComponentAnalyticsValue(orig, c.key);
        return (
          <div
            key={c.key}
            style={{ display: "flex", justifyContent: "space-between", gap: 12, marginBottom: 3 }}
          >
            <span style={{ color: c.color, fontWeight: 700 }}>{c.label}</span>
            <span style={{ color: "#fff", fontWeight: 700 }}>
              {rawVal != null ? `${fmt(rawVal)}/${subMax}` : "—"}
            </span>
          </div>
        );
      })}
      {total != null && (
        <div
          style={{
            borderTop: "1px solid rgba(255,255,255,0.1)",
            marginTop: 6,
            paddingTop: 6,
            display: "flex",
            justifyContent: "space-between",
            gap: 12,
          }}
        >
          <span style={{ color: "#B794FF", fontWeight: 700 }}>Total</span>
          <span style={{ color: "#fff", fontWeight: 700 }}>
            {fmt(total)}/{rowSelectedMax}
            {pct != null ? ` (${fmt(pct)}%)` : isNormalized ? "" : ""}
          </span>
        </div>
      )}
    </div>
  );
};

// Renders the stacked total just above the full bar (attached to the topmost Bar)
const TotalLabel = (props: any) => {
  const { x, y, width, value, suffix = "" } = props;
  if (value == null || value === 0) return null;
  return (
    <text
      x={x + width / 2}
      y={y - 5}
      textAnchor="middle"
      fill="#ffffff"
      fontSize={11}
      fontFamily="var(--font-mono), monospace"
      fontWeight={700}
    >
      {fmt(value)}
      {suffix}
    </text>
  );
};

export interface AnalyticsBarChartProps {
  isOverview: boolean;
  isSingle: boolean;
  isMulti: boolean;
  isOverviewNormalized: boolean;
  isCompNormalized: boolean;
  overviewDenominator: number;
  selectedMax: number;
  singleComp: DynamicCompDef | null;
  activeComps: DynamicCompDef[];
  stackedData: StackedRow[];
  stackComponents: AnalyticsStackKey[];
  overviewStats: SummaryStats | null;
  singleStats: SummaryStats | null;
  multiStats: SummaryStats | null;
  overviewByShortName: Map<string, { grandTotal?: number; totalMax?: number; percentage: number }>;
  barMultiData: BarChartRow[];
  multiData: MultiSubjectRow[];
}

export default function AnalyticsBarChart({
  isOverview,
  isSingle,
  isMulti,
  isOverviewNormalized,
  isCompNormalized,
  overviewDenominator,
  selectedMax,
  singleComp,
  activeComps,
  stackedData,
  stackComponents,
  overviewStats,
  singleStats,
  multiStats,
  overviewByShortName,
  barMultiData,
  multiData,
}: AnalyticsBarChartProps) {
  return (
    <div className="h-56 w-full sm:h-60">
      <ResponsiveContainer width="100%" height="100%">
        {isOverview ? (
          <BarChart
            data={stackedData}
            margin={{ top: 18, right: 12, left: -14, bottom: 2 }}
            barCategoryGap="24%"
          >
            <XAxis
              dataKey="subject"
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
              domain={[0, isOverviewNormalized ? 100 : overviewDenominator]}
              tick={{
                fill: "rgba(255,255,255,0.55)",
                fontSize: 10,
                fontWeight: 700,
                fontFamily: "var(--font-mono), monospace",
              }}
              axisLine={false}
              tickLine={false}
            />
            {overviewStats && (
              <ReferenceLine
                y={overviewStats.avg}
                stroke="#00C8FF"
                strokeDasharray="4 3"
                strokeOpacity={0.85}
                label={{
                  value: `AVG ${fmt(overviewStats.avg)}${isOverviewNormalized ? "%" : ""}`,
                  position: "insideTopRight",
                  fill: "#5CE1FF",
                  fontSize: 10,
                  fontWeight: 700,
                  fontFamily: "var(--font-mono), monospace",
                }}
              />
            )}
            <Tooltip
              content={
                <OverviewBarTooltip
                  isNormalized={isOverviewNormalized}
                  overviewByShortName={overviewByShortName}
                />
              }
              cursor={{ fill: "rgba(255,255,255,0.05)" }}
            />
            {stackComponents.map((sk, idx) => (
              <Bar
                key={sk.key}
                dataKey={sk.key}
                name={sk.label}
                stackId="a"
                fill={sk.color}
                fillOpacity={0.85}
                radius={idx === stackComponents.length - 1 ? [4, 4, 0, 0] : undefined}
                maxBarSize={38}
                isAnimationActive={false}
              />
            ))}
          </BarChart>
        ) : (
          <BarChart
            data={barMultiData}
            margin={{ top: 20, right: 12, left: -14, bottom: 2 }}
            barCategoryGap={isSingle ? "28%" : "24%"}
          >
            <XAxis
              dataKey="subject"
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
              domain={[
                0,
                isCompNormalized
                  ? 100
                  : isSingle
                    ? singleComp!.max
                    : selectedMax,
              ]}
              tick={{
                fill: "rgba(255,255,255,0.55)",
                fontSize: 10,
                fontWeight: 700,
                fontFamily: "var(--font-mono), monospace",
              }}
              axisLine={false}
              tickLine={false}
            />
            {isSingle && singleStats && (
              <ReferenceLine
                y={singleStats.avg}
                stroke={singleComp!.color}
                strokeDasharray="4 3"
                strokeOpacity={0.8}
                label={{
                  value: `AVG ${fmt(singleStats.avg)}${isCompNormalized ? "%" : ""}`,
                  position: "insideTopRight",
                  fill: singleComp!.color,
                  fontSize: 10,
                  fontWeight: 700,
                  fontFamily: "var(--font-mono), monospace",
                }}
              />
            )}
            {isMulti && multiStats && (
              <ReferenceLine
                y={multiStats.avg}
                stroke="#00C8FF"
                strokeDasharray="4 3"
                strokeOpacity={0.85}
                label={{
                  value: `AVG ${fmt(multiStats.avg)}${isCompNormalized ? "%" : ""}`,
                  position: "insideTopRight",
                  fill: "#5CE1FF",
                  fontSize: 10,
                  fontWeight: 700,
                  fontFamily: "var(--font-mono), monospace",
                }}
              />
            )}
            <Tooltip
              content={
                <MultiBarTooltip
                  activeComps={activeComps}
                  selectedMax={selectedMax}
                  isNormalized={isCompNormalized}
                />
              }
              cursor={{ fill: "rgba(255,255,255,0.05)" }}
            />
            {isSingle ? (
              <Bar
                dataKey={`__bar_${singleComp!.key}`}
                name={singleComp!.label}
                radius={[4, 4, 0, 0]}
                maxBarSize={40}
                isAnimationActive={false}
              >
                {barMultiData.map((d) => (
                  <Cell
                    key={d.code}
                    fill={singleComp!.color}
                    fillOpacity={
                      getComponentAnalyticsValue(d.__orig, singleComp!.key) == null
                        ? 0.15
                        : 0.85
                    }
                  />
                ))}
                <LabelList
                  dataKey={`__bar_${singleComp!.key}`}
                  position="inside"
                  style={{
                    fill: barTextColor(singleComp!.color),
                    fontSize: 11,
                    fontFamily: "var(--font-mono), monospace",
                    fontWeight: 700,
                  }}
                  formatter={(v: any) =>
                    v != null ? `${fmt(Number(v))}${isCompNormalized ? "%" : ""}` : ""
                  }
                />
              </Bar>
            ) : (
              activeComps.map((c, idx) => {
                const isTop = idx === activeComps.length - 1;
                return (
                  <Bar
                    key={c.key}
                    dataKey={`__bar_${c.key}`}
                    name={c.label}
                    fill={c.color}
                    fillOpacity={0.88}
                    stackId="multi"
                    radius={isTop ? [4, 4, 0, 0] : undefined}
                    maxBarSize={38}
                    isAnimationActive={false}
                  >
                    <LabelList
                      dataKey={`__bar_${c.key}`}
                      position="inside"
                      style={{
                        fill: barTextColor(c.color),
                        fontSize: 10,
                        fontFamily: "var(--font-mono), monospace",
                        fontWeight: 700,
                      }}
                      formatter={(v: any) =>
                        v != null && Number(v) >= (isCompNormalized ? 4 : 2)
                          ? `${fmt(Number(v))}${isCompNormalized ? "%" : ""}`
                          : ""
                      }
                    />
                    {isTop && (
                      <LabelList
                        dataKey={`__bar_${c.key}`}
                        content={(props: any) => (
                          <TotalLabel
                            {...props}
                            value={
                              isCompNormalized
                                ? multiData[props.index]?.__pct
                                : multiData[props.index]?.__total
                            }
                            suffix={isCompNormalized ? "%" : ""}
                          />
                        )}
                      />
                    )}
                  </Bar>
                );
              })
            )}
          </BarChart>
        )}
      </ResponsiveContainer>
    </div>
  );
}
