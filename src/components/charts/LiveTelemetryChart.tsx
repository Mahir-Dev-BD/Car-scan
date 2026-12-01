import React, { useEffect, useRef, useState } from 'react';
import * as echarts from 'echarts';
import type { PidCode, TelemetrySamplePoint } from '@kurumadiag/diagnostic-core';
import { formatShortTime } from '../../utils/formatters';

interface LiveTelemetryChartProps {
  history: TelemetrySamplePoint[];
  theme: 'light' | 'dark';
  unitSystem: 'metric' | 'imperial';
}

type ChartPreset = 'rpm_load' | 'speed_throttle' | 'thermal';

const PRESET_CONFIG: Record<
  ChartPreset,
  { label: string; pids: [PidCode, PidCode]; names: [string, string] }
> = {
  rpm_load: {
    label: 'RPM & Engine Load',
    pids: ['0C', '04'],
    names: ['Engine RPM', 'Engine Load (%)'],
  },
  speed_throttle: {
    label: 'Speed & Throttle',
    pids: ['0D', '11'],
    names: ['Vehicle Speed', 'Throttle (%)'],
  },
  thermal: {
    label: 'Coolant & Intake Temp',
    pids: ['05', '0F'],
    names: ['Coolant Temp', 'Intake Air Temp'],
  },
};

export const LiveTelemetryChart: React.FC<LiveTelemetryChartProps> = ({
  history,
  theme,
  unitSystem,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartInstanceRef = useRef<echarts.ECharts | null>(null);
  const [preset, setPreset] = useState<ChartPreset>('rpm_load');

  useEffect(() => {
    if (!containerRef.current) return;
    const instance = echarts.init(containerRef.current);
    chartInstanceRef.current = instance;

    const observer = new ResizeObserver(() => {
      instance.resize();
    });
    observer.observe(containerRef.current);

    return () => {
      observer.disconnect();
      instance.dispose();
      chartInstanceRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartInstanceRef.current;
    if (!chart) return;

    const config = PRESET_CONFIG[preset];
    const [pidA, pidB] = config.pids;

    const seriesAData = history
      .filter((p) => p.pid === pidA)
      .slice(-40)
      .map((p) => {
        let val = p.value;
        if (unitSystem === 'imperial') {
          if (p.unit === '°C') val = Number(((val * 9) / 5 + 32).toFixed(1));
          if (p.unit === 'km/h') val = Number((val * 0.621371).toFixed(1));
        }
        return { time: formatShortTime(p.timestamp), value: val };
      });

    const seriesBData = history
      .filter((p) => p.pid === pidB)
      .slice(-40)
      .map((p) => {
        let val = p.value;
        if (unitSystem === 'imperial' && p.unit === '°C') {
          val = Number(((val * 9) / 5 + 32).toFixed(1));
        }
        return { time: formatShortTime(p.timestamp), value: val };
      });

    const xLabels =
      seriesAData.length >= seriesBData.length
        ? seriesAData.map((d) => d.time)
        : seriesBData.map((d) => d.time);

    const isDark = theme === 'dark';
    const textColor = isDark ? '#94A3B8' : '#475569';
    const gridColor = isDark ? '#1E293B' : '#E2E8F0';
    const primaryColor = '#2563EB';
    const secondaryColor = isDark ? '#F59E0B' : '#D97706';

    const unitA =
      pidA === '0C'
        ? 'rpm'
        : pidA === '0D'
        ? unitSystem === 'imperial'
          ? 'mph'
          : 'km/h'
        : unitSystem === 'imperial'
        ? '°F'
        : '°C';

    const unitB =
      pidB === '0F' ? (unitSystem === 'imperial' ? '°F' : '°C') : '%';

    chart.setOption({
      animation: false,
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'axis',
        backgroundColor: isDark ? '#0F172A' : '#FFFFFF',
        borderColor: gridColor,
        borderWidth: 1,
        textStyle: {
          color: isDark ? '#F1F5F9' : '#0F172A',
          fontFamily: 'JetBrains Mono, monospace',
          fontSize: 12,
        },
      },
      legend: {
        top: 0,
        right: 0,
        textStyle: { color: textColor, fontSize: 12 },
      },
      grid: {
        left: 52,
        right: 52,
        top: 36,
        bottom: 28,
      },
      xAxis: {
        type: 'category',
        data: xLabels,
        axisLine: { lineStyle: { color: gridColor } },
        axisLabel: { color: textColor, fontSize: 11, fontFamily: 'JetBrains Mono' },
      },
      yAxis: [
        {
          type: 'value',
          name: unitA,
          nameTextStyle: { color: textColor, fontSize: 11, fontFamily: 'JetBrains Mono' },
          splitLine: { lineStyle: { color: gridColor } },
          axisLabel: { color: textColor, fontSize: 11, fontFamily: 'JetBrains Mono' },
        },
        {
          type: 'value',
          name: unitB,
          nameTextStyle: { color: textColor, fontSize: 11, fontFamily: 'JetBrains Mono' },
          splitLine: { show: false },
          axisLabel: { color: textColor, fontSize: 11, fontFamily: 'JetBrains Mono' },
        },
      ],
      series: [
        {
          name: config.names[0],
          type: 'line',
          yAxisIndex: 0,
          showSymbol: false,
          smooth: false,
          lineStyle: { width: 2, color: primaryColor },
          itemStyle: { color: primaryColor },
          data: seriesAData.map((d) => d.value),
        },
        {
          name: config.names[1],
          type: 'line',
          yAxisIndex: 1,
          showSymbol: false,
          smooth: false,
          lineStyle: { width: 2, type: 'dashed', color: secondaryColor },
          itemStyle: { color: secondaryColor },
          data: seriesBData.map((d) => d.value),
        },
      ],
    });
  }, [history, preset, theme, unitSystem]);

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Live Simulated Telemetry Waveform
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Decoded from raw Mode 01 hexadecimal frames in real time
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Telemetry chart preset"
          className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800/80"
        >
          {(Object.keys(PRESET_CONFIG) as ChartPreset[]).map((key) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={preset === key}
              onClick={() => setPreset(key)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                preset === key
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
              }`}
            >
              {PRESET_CONFIG[key].label}
            </button>
          ))}
        </div>
      </div>

      {history.length === 0 ? (
        <div className="flex h-64 flex-col items-center justify-center rounded-md border border-dashed border-slate-200 text-center dark:border-slate-800">
          <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
            No live sensor samples recorded yet
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Connect the simulated adapter and start a scan or live stream to plot decoded PID values.
          </p>
        </div>
      ) : (
        <div ref={containerRef} className="h-64 w-full" />
      )}
    </div>
  );
};
