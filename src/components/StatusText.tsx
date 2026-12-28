import type { AccountStatus } from '../types';
import { getStatusLabel } from '../lib/format';

interface StatusTextProps {
  status: AccountStatus;
  isExpiringSoon?: boolean;
}

export function StatusText({ status, isExpiringSoon }: StatusTextProps) {
  const label = getStatusLabel(status, isExpiringSoon);

  let colorClass = 'text-emerald-400';
  if (status === 'active' && isExpiringSoon) {
    colorClass = 'text-amber-300';
  } else if (status === 'expired') {
    colorClass = 'text-red-400';
  } else if (status === 'suspended') {
    colorClass = 'text-slate-400';
  }

  return (
    <span className={`text-xs font-semibold whitespace-nowrap ${colorClass}`}>
      {label}
    </span>
  );
}
