// NEW: waits until the user has stopped saving for a while (15 seconds by default), then calls back once.
// Every save starts the wait again, so a burst of saves gives one question, not ten.
export const QUIET_MS = 15000;

export class QuietTimer {
	private timer: ReturnType<typeof setTimeout> | undefined;

	constructor(private readonly onQuiet: () => void, private readonly quietMs: number = QUIET_MS) {}

	// NEW: something was saved: start (or restart) the wait
	poke(): void {
		if (this.timer) {
			clearTimeout(this.timer);
		}
		this.timer = setTimeout(() => {
			this.timer = undefined;
			this.onQuiet();
		}, this.quietMs);
	}

	// NEW: true while waiting for the quiet moment
	get waiting(): boolean {
		return this.timer !== undefined;
	}

	// NEW: stop waiting (sign out, unlink, closing the window)
	dispose(): void {
		if (this.timer) {
			clearTimeout(this.timer);
		}
		this.timer = undefined;
	}
}
