import type { Version } from "../domain/types.ts";

const TIME = { hour: "2-digit", minute: "2-digit" } as const;
const DAY = { day: "numeric", month: "short" } as const;

function describeTime(date: Date, now: Date): string {
	const format = (options: Intl.DateTimeFormatOptions) =>
		new Intl.DateTimeFormat("en-GB", options).format(date);
	const isDay = (day: Date) => date.toDateString() === day.toDateString();
	const yesterday = new Date(
		now.getFullYear(),
		now.getMonth(),
		now.getDate() - 1,
	);
	if (isDay(now)) return `${format(TIME)} today`;
	if (isDay(yesterday)) return `${format(TIME)} yesterday`;
	if (date.getFullYear() === now.getFullYear())
		return format({ ...DAY, ...TIME });
	return format({ ...DAY, ...TIME, year: "numeric" });
}

/** When a version was pushed and its number, such as "13:00 yesterday (version 3)". */
export const describeVersion = (
	{ number, pushedAt }: Version,
	now = new Date(),
): string =>
	pushedAt
		? `${describeTime(pushedAt, now)} (version ${number})`
		: `version ${number}`;
