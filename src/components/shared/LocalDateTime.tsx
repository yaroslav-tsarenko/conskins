"use client";

import { useSyncExternalStore } from "react";

const FORMAT: Intl.DateTimeFormatOptions = {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
};

const noopSubscribe = () => () => {};

/**
 * Date + time in the viewer's own timezone. Formatting on the server would use
 * the server's timezone (UTC on Vercel), so a purchase made at 13:25 in Kyiv
 * would read 11:25. The server pass renders UTC with a "UTC" suffix and the
 * client switches to local time on hydration.
 */
export function LocalDateTime({ value }: { value: string }) {
  const isClient = useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );
  const date = new Date(value);
  const text = isClient
    ? date.toLocaleString(undefined, FORMAT)
    : `${date.toLocaleString("en-GB", { ...FORMAT, timeZone: "UTC" })} UTC`;

  return <time dateTime={value}>{text}</time>;
}
