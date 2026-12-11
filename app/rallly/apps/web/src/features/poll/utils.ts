import { customAlphabet } from "nanoid";

export const generateAccessToken = customAlphabet(
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz",
  32,
);


export function isLegacyEditToken(token: string) {
  return token.startsWith("Fe26.2*");
}


export function isPollExpired(
  poll: { deadline: Date | null },
  now: Date = new Date(),
) {
  return poll.deadline !== null && poll.deadline.getTime() <= now.getTime();
}

export function isPollAcceptingResponses(
  poll: { status: string; deadline: Date | null },
  now: Date = new Date(),
) {
  return poll.status === "open" && !isPollExpired(poll, now);
}

const pad = (value: number) => String(value).padStart(2, "0");


export function toDateTimeLocalValue(date: Date | null | undefined) {
  if (!date) {
    return "";
  }
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function fromDateTimeLocalValue(value: string) {
  if (!value) {
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}
