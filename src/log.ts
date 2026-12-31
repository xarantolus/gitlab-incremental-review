const PREFIX = "[GitLab Incremental Review]";

/** Messages for finding problems. They never contain code or comments. */
export const log = {
	info: (message: string) => console.info(PREFIX, message),
	warn: (message: string, error?: unknown) =>
		error === undefined
			? console.warn(PREFIX, message)
			: console.warn(PREFIX, message, error),
};
