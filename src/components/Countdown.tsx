import { useEffect, useRef } from 'react';
import type { AccountStatus } from '../types';
import { computeRemaining } from '../lib/format';

interface CountdownProps {
  endDate: string;
  status: AccountStatus;
  nowMs: number;
  variant?: 'compact' | 'expanded';
  onExpire?: () => void;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function Countdown({
  endDate,
  status,
  nowMs,
  variant = 'compact',
  onExpire,
}: CountdownProps) {
  const firedRef = useRef(false);
  const parts = computeRemaining(endDate, nowMs);

  useEffect(() => {
    if (status === 'active' && parts.expired && !firedRef.current && onExpire) {
      firedRef.current = true;
      onExpire();
    }
    if (!parts.expired) {
      firedRef.current = false;
    }
  }, [parts.expired, status, onExpire]);

  if (status === 'suspended') {
    return (
      <span className="font-mono text-xs text-slate-500 tabular-nums whitespace-nowrap">
        Wstrzymane
      </span>
    );
  }

  if (status === 'expired' || parts.expired) {
    return (
      <span className="font-mono text-xs text-red-400 tabular-nums whitespace-nowrap">
        0d 00:00:00
      </span>
    );
  }

  const isUrgent = parts.days < 3;
  const isWarning = parts.days < 7;
  const colorClass = isUrgent
    ? 'text-red-400'
    : isWarning
      ? 'text-amber-300'
      : 'text-[#E6ECF5]';

  if (variant === 'expanded') {
    return (
      <div className={`grid grid-cols-4 gap-2 font-mono tabular-nums ${colorClass}`}>
        <div className="bg-[#0B1323] border border-[#1D2E4E] rounded-lg px-2 py-2.5 text-center">
          <div className="text-lg sm:text-xl font-semibold leading-tight">{parts.days}</div>
          <div className="text-[11px] text-slate-400 font-sans mt-0.5">
            {parts.days === 1 ? 'dzień' : 'dni'}
          </div>
        </div>
        <div className="bg-[#0B1323] border border-[#1D2E4E] rounded-lg px-2 py-2.5 text-center">
          <div className="text-lg sm:text-xl font-semibold leading-tight">{pad2(parts.hours)}</div>
          <div className="text-[11px] text-slate-400 font-sans mt-0.5">godz.</div>
        </div>
        <div className="bg-[#0B1323] border border-[#1D2E4E] rounded-lg px-2 py-2.5 text-center">
          <div className="text-lg sm:text-xl font-semibold leading-tight">{pad2(parts.minutes)}</div>
          <div className="text-[11px] text-slate-400 font-sans mt-0.5">min.</div>
        </div>
        <div className="bg-[#0B1323] border border-[#1D2E4E] rounded-lg px-2 py-2.5 text-center">
          <div className="text-lg sm:text-xl font-semibold leading-tight">{pad2(parts.seconds)}</div>
          <div className="text-[11px] text-slate-400 font-sans mt-0.5">sek.</div>
        </div>
      </div>
    );
  }

  return (
    <span
      className={`font-mono text-xs sm:text-[13px] font-medium tabular-nums whitespace-nowrap ${colorClass}`}
      title={`${parts.days} dni, ${parts.hours} godz., ${parts.minutes} min., ${parts.seconds} sek.`}
    >
      {parts.days}d {pad2(parts.hours)}g {pad2(parts.minutes)}m {pad2(parts.seconds)}s
    </span>
  );
}
