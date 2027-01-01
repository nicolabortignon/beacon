import {POLL_LIMITS} from '@beacon/core';
import {
  type DateValue,
  getLocalTimeZone,
  now,
  parseAbsoluteToLocal,
  toZoned
} from '@internationalized/date';
import {DatePicker} from '@react-spectrum/s2';

// The poll's closing date and time. It loads in a chunk of its own, with the date library, only
// when someone chooses "On a date and time".

export interface ClosingDatePickerProps {
  /** The chosen time (RFC 3339), or null. */
  value: string | null;
  onChange: (value: string | null) => void;
  error: string | null;
}

export default function ClosingDatePicker({value, onChange, error}: ClosingDatePickerProps) {
  const zone = getLocalTimeZone();
  return (
    <DatePicker
      label="Closes on"
      granularity="minute"
      hideTimeZone
      value={value ? parseAbsoluteToLocal(value) : null}
      minValue={now(zone).add({minutes: POLL_LIMITS.minDurationMinutes})}
      maxValue={now(zone).add({days: POLL_LIMITS.maxDurationDays})}
      onChange={(next: DateValue | null) =>
        onChange(next ? toZoned(next, zone).toDate().toISOString() : null)
      }
      validationBehavior="aria"
      isInvalid={error !== null}
      errorMessage={error ?? undefined}
    />
  );
}
