import type { PeriodPreset } from '../lib/format';
import { businessDateLabel } from '../lib/format';
import type { PeriodSelection } from '../lib/analytics';
import { rangeFor } from '../lib/analytics';
import { t } from '../lib/i18n';
import { Input, SegmentedControl } from './ui';

export const PRESETS: Array<{ value: PeriodPreset; label: string }> = [
  { value: 'today', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: 'week', label: 'This week' },
  { value: 'month', label: 'This month' },
  { value: 'lastMonth', label: 'Last month' },
  { value: 'custom', label: 'Custom' },
];

/** Period presets (business days 08:00 → 08:00 Cairo) with an optional custom date range. */
export function PeriodFilter({ value, onChange }: { value: PeriodSelection; onChange: (value: PeriodSelection) => void }) {
  const range = rangeFor(value);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <SegmentedControl
        label={t('Date range')}
        value={value.preset}
        options={PRESETS.map((preset) => ({ value: preset.value, label: t(preset.label) }))}
        onChange={(preset) => onChange({ ...value, preset })}
      />
      {value.preset === 'custom' && (
        <div className="flex items-center gap-2">
          <Input type="date" aria-label={t('From')} value={value.customFrom} max={value.customTo || undefined} onChange={(event) => onChange({ ...value, customFrom: event.target.value })} className="w-[150px]" />
          <span className="text-xs text-cafe-muted">→</span>
          <Input type="date" aria-label={t('To')} value={value.customTo} min={value.customFrom || undefined} onChange={(event) => onChange({ ...value, customTo: event.target.value })} className="w-[150px]" />
        </div>
      )}
      <span className="text-xs text-cafe-muted">
        {range.fromDate === range.toDate
          ? businessDateLabel(range.fromDate, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
          : `${businessDateLabel(range.fromDate)} – ${businessDateLabel(range.toDate)}`}
        {' · 08:00 → 08:00'}
      </span>
    </div>
  );
}
