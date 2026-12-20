const dhakaTimeFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Dhaka",
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: true,
});

export function formatStepTimestamp(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  if (!Number.isFinite(parsed.getTime())) return null;
  return `${dhakaTimeFormatter.format(parsed)} (GMT+6)`;
}

export function StepUpdated({
  label = "Last updated",
  timestamp,
}: {
  label?: string;
  timestamp: string | null | undefined;
}) {
  const formatted = formatStepTimestamp(timestamp);
  return (
    <p className="step-updated">
      {formatted ? `${label}: ${formatted}` : `${label}: Not run yet`}
    </p>
  );
}
