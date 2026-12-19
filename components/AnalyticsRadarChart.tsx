"use client";

import {
  PolarAngleAxis,
  PolarGrid,
  PolarRadiusAxis,
  Radar,
  RadarChart,
  ResponsiveContainer,
  Tooltip,
} from "recharts";
import { OverviewRow, fmt } from "@/lib/analytics";

export interface DeepDiveRadarPoint {
  key: string;
  component: string;
  label: string;
  percentage: number;
  raw: number | null;
  maxRaw: number;
  scaled: number | null;
  weight: number;
  hasMark: boolean;
  color: string;
}

export type AnalyticsRadarChartProps =
  | {
      mode: "deepDive";
      shortName: string;
      accentColor: string;
      points: DeepDiveRadarPoint[];
    }
  | {
      mode: "overview";
      overviewData: OverviewRow[];
    };

export default function AnalyticsRadarChart(props: AnalyticsRadarChartProps) {
  if (props.mode === "deepDive") {
    return (
      <div className="h-56 w-full sm:h-60">
        <ResponsiveContainer width="100%" height="100%">
          <RadarChart cx="50%" cy="50%" outerRadius="72%" data={props.points}>
            <PolarGrid stroke="rgba(255,255,255,0.1)" />
            <PolarAngleAxis
              dataKey="component"
              tick={{
                fill: "rgba(255,255,255,0.8)",
                fontSize: 11,
                fontWeight: 700,
                fontFamily: "var(--font-mono), monospace",
              }}
            />
            <PolarRadiusAxis angle={90} domain={[0, 100]} tick={false} axisLine={false} />
            <Radar
              name={props.shortName}
              dataKey="percentage"
              stroke={props.accentColor}
              strokeWidth={2.5}
              fill={props.accentColor}
              fillOpacity={0.22}
              isAnimationActive={false}
            />
            <Tooltip
              contentStyle={{
                backgroundColor: "rgba(44,43,48,0.96)",
                border: "1px solid rgba(255,255,255,0.12)",
                borderRadius: 10,
                fontFamily: "var(--font-mono), monospace",
                fontSize: 12,
                fontWeight: 700,
              }}
              itemStyle={{ color: props.accentColor }}
              labelStyle={{ color: "#ffffff", marginBottom: 4, fontWeight: 700 }}
              formatter={(v: any, _name: any, entry: any) => {
                const p = entry?.payload;
                if (p?.scaled != null) {
                  return [`${fmt(p.scaled)}/${p.weight} (${fmt(Number(v))}%)`, p.label];
                }
                return [`${fmt(Number(v))}%`, p?.label ?? "Component"];
              }}
            />
          </RadarChart>
        </ResponsiveContainer>
      </div>
    );
  }

  return (
    <div className="h-56 w-full sm:h-60">
      <ResponsiveContainer width="100%" height="100%">
        <RadarChart cx="50%" cy="50%" outerRadius="72%" data={props.overviewData}>
          <PolarGrid stroke="rgba(255,255,255,0.1)" />
          <PolarAngleAxis
            dataKey="subject"
            tick={{
              fill: "rgba(255,255,255,0.8)",
              fontSize: 11,
              fontWeight: 700,
              fontFamily: "var(--font-mono), monospace",
            }}
          />
          <PolarRadiusAxis angle={90} domain={[0, 100]} tick={false} axisLine={false} />
          <Radar
            name="Total"
            dataKey="percentage"
            stroke="#9B6BFF"
            strokeWidth={2.5}
            fill="#9B6BFF"
            fillOpacity={0.25}
            isAnimationActive={false}
          />
          <Tooltip
            contentStyle={{
              backgroundColor: "rgba(44,43,48,0.96)",
              border: "1px solid rgba(255,255,255,0.12)",
              borderRadius: 10,
              fontFamily: "var(--font-mono), monospace",
              fontSize: 12,
              fontWeight: 700,
            }}
            itemStyle={{ color: "#B794FF" }}
            labelStyle={{ color: "#ffffff", marginBottom: 4, fontWeight: 700 }}
            formatter={(v: any, _name: any, entry: any) => {
              const p = entry?.payload;
              if (p?.grandTotal != null && p?.totalMax != null) {
                return [`${fmt(p.grandTotal)}/${p.totalMax} (${fmt(Number(v))}%)`, "Score"];
              }
              return [`${fmt(Number(v))}%`, "Score"];
            }}
          />
        </RadarChart>
      </ResponsiveContainer>
    </div>
  );
}
