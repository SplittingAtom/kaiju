import type { BackgroundTasks } from "../background.js";
import type { MailMessage, Mailer } from "../mail/mailer.js";

/** In-memory mailer for tests (no SMTP server in tests). */
export class MemoryMailer implements Mailer {
  readonly sent: MailMessage[] = [];
  /** When set, the next send fails with this error. */
  failNext: Error | undefined;
  /**
   * Per address: the next send to that address fails with this error. Use it when several
   * background sends race (KOBE-945), so the failure lands on the intended message.
   */
  private readonly failTo = new Map<string, Error>();
  /** While set, sends wait for it (an SMTP server that is slow to accept). */
  hold: Promise<void> | undefined;

  /** `background`: the server's off-request-path tasks, which settle() waits on. */
  constructor(private readonly background?: BackgroundTasks) {}

  async send(message: MailMessage): Promise<void> {
    await this.hold;
    const to = message.to.toLowerCase();
    const targeted = this.failTo.get(to);
    if (targeted) {
      this.failTo.delete(to);
      throw targeted;
    }
    const failure = this.failNext;
    this.failNext = undefined;
    if (failure) throw failure;
    this.sent.push(message);
  }

  /** The next send to `address` fails with `error`; sends to other addresses are unaffected. */
  failNextTo(address: string, error: Error): void {
    this.failTo.set(address.toLowerCase(), error);
  }

  /** Targeted failures set with `failNextTo` that no send has hit yet. */
  get pendingTargetedFailures(): number {
    return this.failTo.size;
  }

  close(): void {}

  /** Messages to one address, oldest first. */
  to(address: string): MailMessage[] {
    return this.sent.filter((m) => m.to === address.toLowerCase());
  }

  /** The token from the fragment of the newest link sent to `address` (`…#token=…`). */
  lastToken(address: string): string {
    const text = this.to(address).at(-1)?.text ?? "";
    const match = /#token=([A-Za-z0-9_-]+)/.exec(text);
    if (!match?.[1]) throw new Error(`no token mailed to ${address}`);
    return match[1];
  }

  /**
   * Waits until the server's off-request-path work (sends and what follows them, such as recording
   * a delivered reset link) has finished: on the work itself, not a guessed delay.
   */
  async settle(): Promise<void> {
    if (!this.background)
      throw new Error("MemoryMailer.settle() needs the server's BackgroundTasks");
    await this.background.idle();
  }
}
